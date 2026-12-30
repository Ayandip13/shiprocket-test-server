import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import mongoose from 'mongoose';
import { Order } from '../models/Order.js';
import { FulfillmentOrder } from '../models/FulfillmentOrder.js';
import { Product } from '../models/Product.js';
import { ShippingQuote } from '../models/ShippingQuote.js';
import { DeliveryQuotation } from '../models/DeliveryQuotation.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { Seller } from '../models/Seller.js';
import { Cart } from '../models/Cart.js';
import { Shipment } from '../models/Shipment.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { getLogisticsProvider } from '../services/logistics/logistics.factory.js';
import { syncParentOrderStatus } from '../services/fulfillment.service.js';
import { cancelPorterBookingForShipment } from '../services/logistics/workflows/porter.workflow.js';
import { ShiprocketQuickProvider } from '../services/logistics/providers/shiprocket/shiprocket-quick.provider.js';
import { MockLogisticsProvider } from '../services/logistics/mock/mockLogistics.provider.js';
import { ShiprocketProvider } from '../services/logistics/shiprocket/shiprocket.provider.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const createOrderSchema = z.object({
  idempotencyKey: z.string().min(6).max(120),
  paymentMethod: z.enum(['PREPAID_MOCK', 'COD_MOCK', 'LIVE_TEST_PREPAID', 'LIVE_TEST_COD']),
  deliveryAddress: z.object({
    contactName: z.string().min(2),
    phone: z.string().regex(/^[6-9][0-9]{9}$/),
    email: z.string().email().optional(),
    addressLine1: z.string().min(5),
    addressLine2: z.string().optional().default(''),
    landmark: z.string().optional().default(''),
    city: z.string().min(2),
    state: z.string().min(2),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/),
    country: z.string().default('India'),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  }),
  fulfillments: z
    .array(
      z.object({
        sellerId: z.string().min(1),
        pickupAddressId: z.string().min(1),
        quoteId: z.string().optional(),
        selectedCourierId: z.number().int().positive().optional(),
        unifiedQuoteId: z.string().optional(),
        selectedOptionQuoteId: z.string().optional(),
        items: z
          .array(
            z.object({
              productId: z.string().min(1),
              quantity: z.number().int().min(1).max(20),
            })
          )
          .min(1),
      })
    )
    .min(1),
  clearCart: z.boolean().optional().default(true),
});

export async function createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  const buyerId = req.user!.userId;
  const body = req.body as z.infer<typeof createOrderSchema>;

  try {
    // 1. Duplicate submission protection
    const existingOrder = await Order.findOne({ idempotencyKey: body.idempotencyKey })
      .populate('fulfillmentOrderIds')
      .lean();
    if (existingOrder) {
      sendSuccess(
        res,
        { order: existingOrder, deduplicated: true },
        'Order already submitted (idempotent replay)'
      );
      return;
    }

    // Guard against live payment methods in mock mode or vice versa
    if (
      (body.paymentMethod === 'LIVE_TEST_PREPAID' || body.paymentMethod === 'LIVE_TEST_COD') &&
      env.LOGISTICS_MODE !== 'live_write'
    ) {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        'Live test payment methods are only allowed when LOGISTICS_MODE=live_write',
        403
      );
    }

    // 2. Validate every fulfillment group's quote, courier, and stock
    const reservedItems: Array<{ productId: mongoose.Types.ObjectId; quantity: number }> = [];
    const preparedFulfillments: Array<{
      sellerId: mongoose.Types.ObjectId;
      pickupAddressId: mongoose.Types.ObjectId;
      pickupAddressSnapshot: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
      packageDetails: Record<string, unknown>;
      selectedCourier: Record<string, unknown>;
      selectedLogisticsProvider: 'shiprocket' | 'porter' | 'shiprocket_quick';
      bookingChannel: string;
      deliveryServiceType: string;
      selectedQuoteId?: mongoose.Types.ObjectId;
      quotedShippingChargePaise: number;
      sellerPreparationMinutes: number;
      estimatedArrivalAt?: Date;
      providerEligibilitySnapshot?: Record<string, unknown>;
      providerExecutionMode: 'mock' | 'live_readonly' | 'live_write';
      subtotal: number;
      paymentMethod: 'PREPAID' | 'COD';
    }> = [];

    let orderSubtotal = 0;
    let orderShippingCharges = 0;
    const allOrderItems: Array<Record<string, unknown>> = [];

    try {
      for (const group of body.fulfillments) {
        const pickup = await PickupAddress.findOne({
          _id: group.pickupAddressId,
          sellerId: group.sellerId,
        }).lean();
        if (!pickup) {
          throw new AppError(
            'PICKUP_ADDRESS_NOT_ELIGIBLE',
            'Seller pickup address is invalid',
            400
          );
        }
        const sellerDoc = await Seller.findById(group.sellerId).lean();
        const sellerPrepMins = sellerDoc?.averagePreparationMinutes ?? 30;

        let selectedProvider: 'shiprocket' | 'porter' | 'shiprocket_quick' = 'shiprocket';
        let selectedBookingChannel = 'SHIPROCKET_STANDARD';
        let selectedServiceType = 'STANDARD_COURIER';
        let shippingChargeInr = 0;
        let shippingChargePaise = 0;
        let selectedCourierSnapshot: Record<string, unknown> = {};
        let parcelDetailsSnapshot: Record<string, unknown> = {};
        let unifiedQuoteObjId: mongoose.Types.ObjectId | undefined;
        let eligibilitySnap: Record<string, unknown> | undefined;
        let execMode: 'mock' | 'live_readonly' | 'live_write' = env.SHIPROCKET_MODE;
        let estArrivalAt: Date | undefined;

        if (group.unifiedQuoteId && group.selectedOptionQuoteId) {
          const uQuote = await DeliveryQuotation.findById(group.unifiedQuoteId);
          if (!uQuote) {
            throw new AppError('NOT_FOUND', 'Delivery quotation not found', 404);
          }
          if (uQuote.buyerId && String(uQuote.buyerId) !== buyerId) {
            throw new AppError('FORBIDDEN', 'Delivery quotation belongs to another buyer', 403);
          }
          const opt = uQuote.options.find((o) => o.quoteId === group.selectedOptionQuoteId);
          if (!opt) {
            throw new AppError(
              'COURIER_UNAVAILABLE',
              'Selected delivery option is not part of this quotation',
              400
            );
          }
          if (new Date() > new Date(opt.expiresAt)) {
            throw new AppError(
              'QUOTE_EXPIRED',
              'Delivery quotation has expired. Please refresh delivery options.',
              409
            );
          }
          if (uQuote.deliveryPincode !== body.deliveryAddress.pincode) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Delivery PIN code changed since quotation was generated.',
              400
            );
          }
          if (body.paymentMethod.includes('COD') && !opt.supportsCOD) {
            throw new AppError(
              'VALIDATION_ERROR',
              `${opt.serviceName} does not support Cash on Delivery`,
              400
            );
          }

          selectedProvider = opt.provider;
          selectedBookingChannel =
            opt.bookingChannel ||
            (opt.provider === 'porter'
              ? 'PORTER_DIRECT'
              : opt.provider === 'shiprocket_quick'
              ? 'SHIPROCKET_QUICK'
              : 'SHIPROCKET_STANDARD');
          selectedServiceType = opt.serviceType;
          shippingChargePaise = opt.estimatedChargePaise;
          shippingChargeInr = Math.round(opt.estimatedChargePaise / 100);
          unifiedQuoteObjId = uQuote._id;
          eligibilitySnap = uQuote.eligibilitySnapshot;
          execMode =
            selectedProvider === 'porter'
              ? uQuote.executionModes?.porter || env.PORTER_MODE
              : selectedProvider === 'shiprocket_quick'
              ? uQuote.executionModes?.shiprocketQuick || env.SHIPROCKET_QUICK_MODE
              : uQuote.executionModes?.shiprocket || env.SHIPROCKET_MODE;
          if (opt.isMock && execMode === 'live_write') {
            throw new AppError(
              'FORBIDDEN',
              'Mock quotations can never trigger live bookings',
              403
            );
          }
          if (opt.isMock) {
            execMode = 'mock';
          }
          if (opt.estimatedDeliveryAt && !Number.isNaN(Date.parse(opt.estimatedDeliveryAt))) {
            estArrivalAt = new Date(opt.estimatedDeliveryAt);
          }

          selectedCourierSnapshot = {
            quoteId: uQuote._id,
            courierId: opt.courierId ?? 0,
            courierName: opt.serviceName,
            shippingCharge: shippingChargeInr,
            codCharge: Math.round((opt.codChargePaise || 0) / 100),
            estimatedDeliveryDate: opt.estimatedDeliveryDate || '',
            estimatedDays: opt.estimatedDeliveryDays ?? 0,
            transportMode: opt.transportMode,
          };

          uQuote.selectedOptionQuoteId = opt.quoteId;
          uQuote.selectedProvider = opt.provider;
          await uQuote.save();
        } else if (group.quoteId && group.selectedCourierId) {
          const quote = await ShippingQuote.findById(group.quoteId);
          if (!quote) {
            throw new AppError('NOT_FOUND', 'Shipping quote not found', 404);
          }
          if (quote.buyerId && String(quote.buyerId) !== buyerId) {
            throw new AppError('FORBIDDEN', 'Shipping quote belongs to another buyer', 403);
          }
          if (new Date() > new Date(quote.expiresAt)) {
            throw new AppError(
              'QUOTE_EXPIRED',
              'Shipping quotation has expired. Please refresh delivery options and confirm again.',
              409
            );
          }
          if (quote.deliveryPincode !== body.deliveryAddress.pincode) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Delivery PIN code changed since quotation was generated. Please refresh shipping options.',
              400
            );
          }

          const courier = quote.availableCouriers.find(
            (c) => c.courierId === group.selectedCourierId
          );
          if (!courier) {
            throw new AppError(
              'COURIER_UNAVAILABLE',
              `Selected courier ${group.selectedCourierId} is not part of this quotation`,
              400
            );
          }

          shippingChargeInr = courier.totalCharge;
          shippingChargePaise = Math.round(courier.totalCharge * 100);
          parcelDetailsSnapshot = quote.parcelDetails;
          selectedCourierSnapshot = {
            quoteId: quote._id,
            courierId: courier.courierId,
            courierName: courier.courierName,
            shippingCharge: courier.totalCharge,
            codCharge: courier.codCharge,
            estimatedDeliveryDate: courier.estimatedDeliveryDate,
            estimatedDays: courier.estimatedDeliveryDays,
            transportMode: courier.transportMode,
          };

          quote.selectedCourierId = courier.courierId;
          quote.estimatedShippingCost = courier.totalCharge;
          quote.estimatedDeliveryDate = courier.estimatedDeliveryDate;
          await quote.save();
        } else {
          throw new AppError(
            'VALIDATION_ERROR',
            'Each fulfillment must include either (unifiedQuoteId, selectedOptionQuoteId) or (quoteId, selectedCourierId)',
            400
          );
        }

        let groupSubtotal = 0;
        let totalWeightGrams = 0;
        let maxL = 0;
        let maxB = 0;
        let totalH = 0;
        const groupItems: Array<Record<string, unknown>> = [];

        for (const itemReq of group.items) {
          const product = await Product.findOneAndUpdate(
            {
              _id: itemReq.productId,
              sellerId: group.sellerId,
              isActive: true,
              stock: { $gte: itemReq.quantity },
            },
            { $inc: { stock: -itemReq.quantity } },
            { new: true }
          ).lean();

          if (!product) {
            throw new AppError(
              'OUT_OF_STOCK',
              `Insufficient stock or unavailable listing for product ${itemReq.productId}`,
              409
            );
          }

          reservedItems.push({ productId: product._id, quantity: itemReq.quantity });

          const lineTotal = product.price * itemReq.quantity;
          groupSubtotal += lineTotal;
          totalWeightGrams += product.packedWeightGrams * itemReq.quantity;
          maxL = Math.max(maxL, product.packageLengthCm);
          maxB = Math.max(maxB, product.packageBreadthCm);
          totalH += product.packageHeightCm * itemReq.quantity;

          const snapshot = {
            productId: product._id,
            sellerId: product.sellerId,
            pickupAddressId: product.pickupAddressId,
            title: product.title,
            author: product.author,
            sku: product.sku,
            isbn: product.isbn,
            coverImage: product.coverImage,
            quantity: itemReq.quantity,
            unitPrice: product.price,
            lineTotal,
            packedWeightGrams: product.packedWeightGrams,
          };
          groupItems.push(snapshot);
          allOrderItems.push(snapshot);
        }

        orderSubtotal += groupSubtotal;
        orderShippingCharges += shippingChargeInr;

        if (!parcelDetailsSnapshot || Object.keys(parcelDetailsSnapshot).length === 0) {
          parcelDetailsSnapshot = {
            weightGrams: totalWeightGrams,
            weightKg: Math.max(0.1, Number((totalWeightGrams / 1000).toFixed(3))),
            lengthCm: Math.ceil(maxL + 2),
            breadthCm: Math.ceil(maxB + 2),
            heightCm: Math.ceil(totalH + 2),
            declaredValue: groupSubtotal,
          };
        }

        preparedFulfillments.push({
          sellerId: new mongoose.Types.ObjectId(group.sellerId),
          pickupAddressId: new mongoose.Types.ObjectId(group.pickupAddressId),
          pickupAddressSnapshot: {
            pickupLocationName: pickup.pickupLocationName,
            contactName: pickup.contactName,
            phone: pickup.phone,
            email: pickup.email,
            addressLine1: pickup.addressLine1,
            addressLine2: pickup.addressLine2,
            city: pickup.city,
            state: pickup.state,
            pincode: pickup.pincode,
            country: pickup.country,
            latitude: pickup.latitude,
            longitude: pickup.longitude,
          },
          items: groupItems,
          packageDetails: {
            ...parcelDetailsSnapshot,
            packingStrategy: 'flat_stack_corrugated_mailer',
            verifiedBySeller: false,
          },
          selectedCourier: selectedCourierSnapshot,
          selectedLogisticsProvider: selectedProvider,
          bookingChannel: selectedBookingChannel,
          deliveryServiceType: selectedServiceType,
          selectedQuoteId: unifiedQuoteObjId,
          quotedShippingChargePaise: shippingChargePaise,
          sellerPreparationMinutes: sellerPrepMins,
          estimatedArrivalAt: estArrivalAt,
          providerEligibilitySnapshot: eligibilitySnap,
          providerExecutionMode: execMode,
          subtotal: groupSubtotal,
          paymentMethod: body.paymentMethod.includes('COD') ? 'COD' : 'PREPAID',
        });
      }
    } catch (err) {
      // Rollback reserved stock if any step failed
      for (const resItem of reservedItems) {
        await Product.findByIdAndUpdate(resItem.productId, { $inc: { stock: resItem.quantity } });
      }
      throw err;
    }

    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const randPart = Math.floor(1000 + Math.random() * 9000);
    const orderNumber = `BM-${datePart}-${randPart}`;
    const grandTotal = orderSubtotal + orderShippingCharges;

    const order = await Order.create({
      orderNumber,
      buyerId,
      items: allOrderItems,
      deliveryAddress: body.deliveryAddress,
      subtotal: orderSubtotal,
      shippingCharges: orderShippingCharges,
      discounts: 0,
      grandTotal,
      paymentMethod: body.paymentMethod,
      paymentStatus: body.paymentMethod.includes('COD') ? 'COD_PENDING' : 'SIMULATED_PAID',
      overallStatus: 'PLACED',
      operatingMode: env.LOGISTICS_MODE,
      idempotencyKey: body.idempotencyKey,
    });

    const fulfillmentDocs = [];
    for (let idx = 0; idx < preparedFulfillments.length; idx++) {
      const f = preparedFulfillments[idx];
      const fDoc = await FulfillmentOrder.create({
        fulfillmentNumber: `${orderNumber}-F${idx + 1}`,
        parentOrderId: order._id,
        buyerId,
        sellerId: f.sellerId,
        pickupAddressId: f.pickupAddressId,
        items: f.items,
        pickupAddressSnapshot: f.pickupAddressSnapshot,
        deliveryAddressSnapshot: body.deliveryAddress,
        packageDetails: f.packageDetails,
        selectedCourier: f.selectedCourier,
        selectedLogisticsProvider: f.selectedLogisticsProvider,
        bookingChannel: f.bookingChannel,
        deliveryServiceType: f.deliveryServiceType,
        selectedQuoteId: f.selectedQuoteId,
        quotedShippingChargePaise: f.quotedShippingChargePaise,
        sellerPreparationMinutes: f.sellerPreparationMinutes,
        estimatedArrivalAt: f.estimatedArrivalAt,
        providerEligibilitySnapshot: f.providerEligibilitySnapshot,
        providerExecutionMode: f.providerExecutionMode,
        subtotal: f.subtotal,
        paymentMethod: f.paymentMethod,
        sellerConfirmationStatus: 'PENDING',
        fulfillmentStatus: 'ORDER_PLACED',
      });
      fulfillmentDocs.push(fDoc);
    }

    order.fulfillmentOrderIds = fulfillmentDocs.map((f) => f._id);
    await order.save();

    if (body.clearCart) {
      await Cart.findOneAndUpdate({ buyerId }, { $set: { items: [] } });
    }

    const populated = await Order.findById(order._id)
      .populate({
        path: 'fulfillmentOrderIds',
        populate: { path: 'sellerId', select: 'shopName' },
      })
      .lean();

    sendSuccess(res, { order: populated }, 'Order placed successfully', 201);
  } catch (err) {
    next(err);
  }
}

export async function listBuyerOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const orders = await Order.find({ buyerId: req.user!.userId })
      .populate({
        path: 'fulfillmentOrderIds',
        populate: [
          { path: 'sellerId', select: 'shopName' },
          { path: 'shipmentId' },
        ],
      })
      .sort({ createdAt: -1 })
      .lean();

    sendSuccess(res, { orders }, 'Orders fetched');
  } catch (err) {
    next(err);
  }
}

export async function getOrderById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const order = await Order.findById(req.params.id)
      .populate({
        path: 'fulfillmentOrderIds',
        populate: [
          { path: 'sellerId', select: 'shopName contactPhone' },
          { path: 'shipmentId' },
        ],
      })
      .lean();

    if (!order) throw new AppError('NOT_FOUND', 'Order not found', 404);
    if (req.user!.role === 'buyer' && String(order.buyerId) !== req.user!.userId) {
      throw new AppError('FORBIDDEN', 'Unauthorized access to order', 403);
    }

    sendSuccess(res, { order }, 'Order fetched');
  } catch (err) {
    next(err);
  }
}

export async function cancelOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { fulfillmentOrderId, reason = 'Cancelled by buyer', writeAuthorized } = req.body || {};
    const order = await Order.findById(req.params.id);
    if (!order) throw new AppError('NOT_FOUND', 'Order not found', 404);

    if (req.user!.role === 'buyer' && String(order.buyerId) !== req.user!.userId) {
      throw new AppError('FORBIDDEN', 'Unauthorized to cancel this order', 403);
    }

    const filter: Record<string, unknown> = { parentOrderId: order._id };
    if (fulfillmentOrderId) filter._id = fulfillmentOrderId;

    const fulfillments = await FulfillmentOrder.find(filter);
    if (fulfillments.length === 0) {
      throw new AppError('NOT_FOUND', 'No matching fulfillment orders found', 404);
    }

    const nonCancellable = new Set([
      'PICKED_UP',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'RTO_INITIATED',
      'RTO_DELIVERED',
      'CANCELLED',
    ]);

    const results = [];
    for (const f of fulfillments) {
      if (nonCancellable.has(f.fulfillmentStatus)) {
        throw new AppError(
          'INVALID_STATE_TRANSITION',
          `Fulfillment ${f.fulfillmentNumber} cannot be cancelled in status ${f.fulfillmentStatus}`,
          400
        );
      }

      if (f.selectedLogisticsProvider === 'porter' && f.shipmentId) {
        await cancelPorterBookingForShipment(f, reason, {
          correlationId: req.requestId,
          writeAuthorized: Boolean(writeAuthorized),
        });
      } else if (f.selectedLogisticsProvider === 'shiprocket_quick' && f.shipmentId) {
        const shipment = await Shipment.findById(f.shipmentId);
        if (shipment) {
          const quick = new ShiprocketQuickProvider(shipment.operatingMode);
          await quick.cancelBooking(
            shipment.externalOrderId || shipment.externalShipmentId || '',
            reason,
            req.requestId
          );
          shipment.normalizedStatus = 'CANCELLED';
          shipment.originalProviderStatus = 'CANCELLED';
          shipment.lastSyncedAt = new Date();
          await shipment.save();

          await TrackingEvent.create({
            shipmentId: shipment._id,
            eventStatus: 'CANCELLED',
            originalStatus: 'CANCELLED',
            eventDescription: `Shiprocket Quick booking cancelled: ${reason}`,
            location: f.pickupAddressSnapshot.city,
            eventTimestamp: new Date(),
            eventSource: shipment.operatingMode === 'mock' ? 'mock_simulation' : 'provider_api',
          });
        }
      } else if (f.shipmentId) {
        const shipment = await Shipment.findById(f.shipmentId);
        if (shipment && shipment.externalOrderId) {
          const provider = getLogisticsProvider({
            provider: shipment.logisticsProvider,
            mode: shipment.operatingMode,
          });
          await provider.cancelShipment({
            externalOrderId: shipment.externalOrderId,
            awbNumbers: shipment.awbNumber ? [shipment.awbNumber] : undefined,
            reason,
            correlationId: req.requestId,
            writeAuthorized: Boolean(writeAuthorized),
          });
          shipment.normalizedStatus = 'CANCELLED';
          shipment.originalProviderStatus = 'CANCELLED';
          shipment.lastSyncedAt = new Date();
          await shipment.save();

          await TrackingEvent.create({
            shipmentId: shipment._id,
            eventStatus: 'CANCELLED',
            originalStatus: 'CANCELLED',
            eventDescription: `Shipment cancelled: ${reason}`,
            location: f.pickupAddressSnapshot.city,
            eventTimestamp: new Date(),
            eventSource: 'system',
          });
        }
      }

      f.fulfillmentStatus = 'CANCELLED';
      await f.save();

      // Restore stock
      for (const item of f.items) {
        await Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } });
      }
      results.push({ fulfillmentNumber: f.fulfillmentNumber, status: 'CANCELLED' });
    }

    await syncParentOrderStatus(order._id);
    sendSuccess(res, { cancelled: results }, 'Cancellation processed');
  } catch (err) {
    next(err);
  }
}

export async function requestReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { fulfillmentOrderId, reason = 'Buyer requested return', writeAuthorized } = req.body || {};
    const order = await Order.findById(req.params.id);
    if (!order) throw new AppError('NOT_FOUND', 'Order not found', 404);
    if (req.user!.role === 'buyer' && String(order.buyerId) !== req.user!.userId) {
      throw new AppError('FORBIDDEN', 'Unauthorized to request return', 403);
    }

    const fulfillment = await FulfillmentOrder.findOne({
      _id: fulfillmentOrderId || order.fulfillmentOrderIds[0],
      parentOrderId: order._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    if (fulfillment.fulfillmentStatus !== 'DELIVERED') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        'Return can only be requested after delivery is completed',
        400
      );
    }

    const shipment = fulfillment.shipmentId ? await Shipment.findById(fulfillment.shipmentId) : null;
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment record not found', 404);

    const provider = getLogisticsProvider({
      provider: shipment.logisticsProvider,
      mode: shipment.operatingMode,
    });

    await provider.createReturn({
      originalOrderReference: `${fulfillment.fulfillmentNumber}-RET`,
      orderDate: new Date().toISOString().slice(0, 16).replace('T', ' '),
      pickupCustomerName: fulfillment.deliveryAddressSnapshot.contactName,
      pickupAddress: fulfillment.deliveryAddressSnapshot.addressLine1,
      pickupCity: fulfillment.deliveryAddressSnapshot.city,
      pickupState: fulfillment.deliveryAddressSnapshot.state,
      pickupPincode: fulfillment.deliveryAddressSnapshot.pincode,
      pickupEmail: fulfillment.deliveryAddressSnapshot.email || 'buyer@bookmart.example',
      pickupPhone: fulfillment.deliveryAddressSnapshot.phone,
      returnLocationName: fulfillment.pickupAddressSnapshot.pickupLocationName,
      returnAddress: fulfillment.pickupAddressSnapshot.addressLine1,
      returnCity: fulfillment.pickupAddressSnapshot.city,
      returnState: fulfillment.pickupAddressSnapshot.state,
      returnPincode: fulfillment.pickupAddressSnapshot.pincode,
      returnEmail: fulfillment.pickupAddressSnapshot.email || 'seller@bookmart.example',
      returnPhone: fulfillment.pickupAddressSnapshot.phone,
      orderItems: fulfillment.items.map((i) => ({
        name: i.title,
        sku: i.sku,
        units: i.quantity,
        sellingPrice: i.unitPrice,
      })),
      subTotal: fulfillment.subtotal,
      parcel: {
        weightKg: fulfillment.packageDetails.weightKg,
        lengthCm: fulfillment.packageDetails.lengthCm,
        breadthCm: fulfillment.packageDetails.breadthCm,
        heightCm: fulfillment.packageDetails.heightCm,
        declaredValue: fulfillment.packageDetails.declaredValue,
      },
      correlationId: req.requestId,
      writeAuthorized: Boolean(writeAuthorized),
    });

    fulfillment.fulfillmentStatus = 'RETURN_REQUESTED';
    await fulfillment.save();
    shipment.normalizedStatus = 'RETURN_REQUESTED';
    shipment.originalProviderStatus = 'RETURN REQUESTED';
    await shipment.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'RETURN_REQUESTED',
      originalStatus: 'RETURN REQUESTED',
      eventDescription: `Reverse pickup requested: ${reason}`,
      location: fulfillment.deliveryAddressSnapshot.city,
      eventTimestamp: new Date(),
      eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
    });

    await syncParentOrderStatus(order._id);
    sendSuccess(res, { fulfillmentStatus: 'RETURN_REQUESTED' }, 'Return requested');
  } catch (err) {
    next(err);
  }
}

export async function createExchange(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const {
      fulfillmentOrderId,
      reason = 'Incorrect edition / damaged book',
      writeAuthorized,
    } = req.body || {};
    const order = await Order.findById(req.params.id);
    if (!order) throw new AppError('NOT_FOUND', 'Order not found', 404);
    if (req.user!.role === 'buyer' && String(order.buyerId) !== req.user!.userId) {
      throw new AppError('FORBIDDEN', 'Unauthorized to request exchange', 403);
    }

    const fulfillment = await FulfillmentOrder.findOne({
      _id: fulfillmentOrderId || order.fulfillmentOrderIds[0],
      parentOrderId: order._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    if (fulfillment.fulfillmentStatus !== 'DELIVERED') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        'Exchange can only be requested after delivery is completed',
        400
      );
    }

    const shipment = fulfillment.shipmentId ? await Shipment.findById(fulfillment.shipmentId) : null;
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment record not found', 404);

    if (shipment.isSimulated && shipment.operatingMode === 'live_write') {
      throw new AppError('FORBIDDEN', 'Mock shipments cannot trigger live exchange orders', 403);
    }

    const exchangeOrderId = `${fulfillment.fulfillmentNumber}-EXC`;
    const isMockMode = shipment.isSimulated || shipment.operatingMode === 'mock';
    const provider = isMockMode
      ? new MockLogisticsProvider()
      : new ShiprocketProvider(shipment.operatingMode);

    const exchangeRes = await provider.createExchangeOrder({
      exchangeOrderId,
      returnOrderId: `${fulfillment.fulfillmentNumber}-RET`,
      orderDate: new Date().toISOString().slice(0, 16).replace('T', ' '),
      sellerPickupLocationId: fulfillment.pickupAddressSnapshot.pickupLocationName,
      sellerShippingLocationId: fulfillment.pickupAddressSnapshot.pickupLocationName,
      paymentMethod: fulfillment.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
      buyerShippingFirstName: fulfillment.deliveryAddressSnapshot.contactName,
      buyerShippingEmail: fulfillment.deliveryAddressSnapshot.email || 'buyer@bookmart.example',
      buyerShippingAddress: fulfillment.deliveryAddressSnapshot.addressLine1,
      buyerShippingCity: fulfillment.deliveryAddressSnapshot.city,
      buyerShippingState: fulfillment.deliveryAddressSnapshot.state,
      buyerShippingPincode: fulfillment.deliveryAddressSnapshot.pincode,
      buyerShippingPhone: fulfillment.deliveryAddressSnapshot.phone,
      orderItems: fulfillment.items.map((i) => ({
        name: i.title,
        sku: i.sku,
        units: i.quantity,
        sellingPrice: i.unitPrice,
      })),
      subTotal: fulfillment.subtotal,
      parcel: {
        weightKg: fulfillment.packageDetails.weightKg,
        lengthCm: fulfillment.packageDetails.lengthCm,
        breadthCm: fulfillment.packageDetails.breadthCm,
        heightCm: fulfillment.packageDetails.heightCm,
        declaredValue: fulfillment.packageDetails.declaredValue,
      },
      correlationId: req.requestId,
      writeAuthorized: Boolean(writeAuthorized),
    });

    fulfillment.fulfillmentStatus = 'RETURN_REQUESTED';
    await fulfillment.save();
    shipment.normalizedStatus = 'RETURN_REQUESTED';
    shipment.originalProviderStatus = 'EXCHANGE REQUESTED';
    await shipment.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'RETURN_REQUESTED',
      originalStatus: 'EXCHANGE REQUESTED',
      eventDescription: `Exchange order ${exchangeOrderId} created: ${reason}`,
      location: fulfillment.deliveryAddressSnapshot.city,
      eventTimestamp: new Date(),
      eventSource: isMockMode ? 'mock_simulation' : 'provider_api',
    });

    await syncParentOrderStatus(order._id);
    sendSuccess(
      res,
      {
        exchange: exchangeRes,
        fulfillmentStatus: fulfillment.fulfillmentStatus,
      },
      'Exchange order requested',
      201
    );
  } catch (err) {
    next(err);
  }
}

