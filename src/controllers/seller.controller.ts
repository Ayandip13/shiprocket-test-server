import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Seller } from '../models/Seller.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { FulfillmentOrder } from '../models/FulfillmentOrder.js';
import { Shipment } from '../models/Shipment.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { Product } from '../models/Product.js';
import { getLogisticsProvider } from '../services/logistics/logistics.factory.js';
import { ShiprocketQuickProvider } from '../services/logistics/providers/shiprocket/shiprocket-quick.provider.js';
import { geocodeAddress } from '../services/logistics/geo/geocoding.service.js';
import {
  assignCourierToShipment,
  confirmFulfillmentBySeller,
  createExternalShipmentOrder,
  generateLabelForShipment,
  markPackageReadyBySeller,
  schedulePickupForShipment,
  syncParentOrderStatus,
} from '../services/fulfillment.service.js';
import {
  acceptPorterFulfillment,
  dispatchPorterBooking,
  markPorterPackageReady,
  rejectPorterFulfillment,
  startPreparingPorterFulfillment,
} from '../services/logistics/workflows/porter.workflow.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const createPickupSchema = z.object({
  pickupLocationName: z
    .string()
    .min(3)
    .max(36)
    .regex(/^[A-Za-z0-9_ -]+$/, 'Alphanumeric, spaces, hyphens, or underscores only'),
  contactName: z.string().min(2).max(100),
  phone: z.string().regex(/^[6-9][0-9]{9}$/),
  email: z.string().email(),
  addressLine1: z.string().min(5).max(200),
  addressLine2: z.string().max(200).optional().default(''),
  city: z.string().min(2).max(80),
  state: z.string().min(2).max(80),
  pincode: z.string().regex(/^[1-9][0-9]{5}$/),
  country: z.string().default('India'),
  landmark: z.string().max(150).optional().default(''),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  setAsDefault: z.boolean().optional().default(false),
});

export const confirmFulfillmentSchema = z.object({
  verifiedWeightGrams: z.number().min(50).max(50000).optional(),
  lengthCm: z.number().min(5).max(200).optional(),
  breadthCm: z.number().min(5).max(200).optional(),
  heightCm: z.number().min(1).max(200).optional(),
  writeAuthorized: z.boolean().optional().default(false),
});

async function getSellerOrThrow(userId: string) {
  const seller = await Seller.findOne({ userId });
  if (!seller) throw new AppError('FORBIDDEN', 'Seller profile not found', 403);
  return seller;
}

export async function getSellerDashboard(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const [totalListings, fulfillments, pickupAddresses] = await Promise.all([
      Product.countDocuments({ sellerId: seller._id }),
      FulfillmentOrder.find({ sellerId: seller._id }).select('fulfillmentStatus').lean(),
      PickupAddress.find({ sellerId: seller._id }).lean(),
    ]);

    const stats = {
      totalListings,
      newOrders: fulfillments.filter((f) => f.fulfillmentStatus === 'ORDER_PLACED').length,
      awaitingPack: fulfillments.filter((f) =>
        ['SELLER_CONFIRMED', 'SHIPMENT_CREATED', 'AWB_ASSIGNED', 'LABEL_GENERATED'].includes(
          f.fulfillmentStatus
        )
      ).length,
      readyForPickup: fulfillments.filter((f) => f.fulfillmentStatus === 'PACKED').length,
      inTransit: fulfillments.filter((f) =>
        ['PICKUP_REQUESTED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(
          f.fulfillmentStatus
        )
      ).length,
      delivered: fulfillments.filter((f) => f.fulfillmentStatus === 'DELIVERED').length,
    };

    sendSuccess(res, { seller, stats, pickupAddresses }, 'Seller dashboard fetched');
  } catch (err) {
    next(err);
  }
}

export async function updateSellerProfile(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const { shopName, shopDescription, contactEmail, contactPhone, contactPerson } = req.body;
    if (shopName) seller.shopName = shopName;
    if (shopDescription !== undefined) seller.shopDescription = shopDescription;
    if (contactEmail) seller.contactEmail = contactEmail;
    if (contactPhone) seller.contactPhone = contactPhone;
    if (contactPerson) seller.contactPerson = contactPerson;
    await seller.save();
    sendSuccess(res, { seller }, 'Seller profile updated');
  } catch (err) {
    next(err);
  }
}

export async function listPickupAddresses(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const addresses = await PickupAddress.find({ sellerId: seller._id })
      .sort({ createdAt: -1 })
      .lean();
    sendSuccess(res, { pickupAddresses: addresses }, 'Pickup addresses fetched');
  } catch (err) {
    next(err);
  }
}

export async function createPickupAddress(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const body = req.body as z.infer<typeof createPickupSchema>;
    const provider = getLogisticsProvider();

    const internalPickupId = `PKP-${Date.now().toString().slice(-6)}`;
    const pickup = await PickupAddress.create({
      sellerId: seller._id,
      internalPickupId,
      pickupLocationName: body.pickupLocationName,
      contactName: body.contactName,
      phone: body.phone,
      email: body.email,
      addressLine1: body.addressLine1,
      addressLine2: body.addressLine2,
      city: body.city,
      state: body.state,
      pincode: body.pincode,
      country: body.country,
      landmark: body.landmark,
      latitude: body.latitude,
      longitude: body.longitude,
      geocodingStatus: typeof body.latitude === 'number' ? 'verified' : 'unverified',
      providerName: provider.providerName,
      registrationStatus: provider.providerName === 'mock' ? 'registered' : 'local_only',
      verificationStatus: provider.providerName === 'mock' ? 'verified' : 'unverified',
    });

    if (provider.providerName === 'mock') {
      const reg = await provider.createPickupAddress({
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
      });
      if ('externalPickupId' in reg) {
        pickup.externalPickupId = reg.externalPickupId;
        await pickup.save();
      }
    }

    if (body.setAsDefault || !seller.defaultPickupAddressId) {
      seller.defaultPickupAddressId = pickup._id;
      await seller.save();
    }

    sendSuccess(res, { pickupAddress: pickup }, 'Pickup address created', 201);
  } catch (err) {
    next(err);
  }
}

export async function registerPickupAddressWithProvider(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const pickup = await PickupAddress.findOne({ _id: req.params.id, sellerId: seller._id });
    if (!pickup) throw new AppError('NOT_FOUND', 'Pickup address not found', 404);

    const provider = getLogisticsProvider();
    const result = await provider.createPickupAddress(
      {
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
      },
      {
        correlationId: req.requestId,
        writeAuthorized: Boolean(req.body?.writeAuthorized),
      }
    );

    if ('supported' in result && !result.supported) {
      pickup.registrationStatus = 'failed';
      pickup.registrationError = result.reason;
      await pickup.save();
      throw new AppError('UNSUPPORTED_OPERATION', result.reason, 400);
    }

    const registered = result as { externalPickupId?: string; verified?: boolean };
    pickup.providerName = provider.providerName;
    pickup.externalPickupId = registered.externalPickupId;
    pickup.registrationStatus = 'registered';
    pickup.verificationStatus = registered.verified ? 'verified' : 'unverified';
    pickup.registrationError = undefined;
    await pickup.save();

    sendSuccess(res, { pickupAddress: pickup }, 'Pickup address registered with logistics provider');
  } catch (err) {
    next(err);
  }
}

export async function listSellerFulfillments(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillments = await FulfillmentOrder.find({ sellerId: seller._id })
      .populate('parentOrderId', 'orderNumber paymentMethod paymentStatus createdAt')
      .populate('shipmentId')
      .sort({ createdAt: -1 })
      .lean();

    sendSuccess(res, { fulfillments }, 'Seller fulfillments fetched');
  } catch (err) {
    next(err);
  }
}

export async function confirmSellerFulfillment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const result = await confirmFulfillmentBySeller(fulfillment, {
      ...req.body,
      correlationId: req.requestId,
    });

    sendSuccess(res, result, 'Order confirmed, shipment created, AWB & label generated');
  } catch (err) {
    next(err);
  }
}

export async function markFulfillmentReady(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    if (
      fulfillment.selectedLogisticsProvider === 'porter' ||
      fulfillment.selectedLogisticsProvider === 'shiprocket_quick'
    ) {
      const updated = await markPorterPackageReady(fulfillment, req.body?.verifiedWeightGrams);
      sendSuccess(res, { fulfillment: updated }, 'Hyperlocal package marked ready for dispatch');
      return;
    }

    const shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    const result = await markPackageReadyBySeller(fulfillment, shipment);
    sendSuccess(res, result, 'Package marked ready for pickup');
  } catch (err) {
    next(err);
  }
}

export async function acceptSellerFulfillment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const updated = await acceptPorterFulfillment(fulfillment);
    sendSuccess(res, { fulfillment: updated }, 'Order accepted by seller');
  } catch (err) {
    next(err);
  }
}

export async function rejectSellerFulfillment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const updated = await rejectPorterFulfillment(
      fulfillment,
      req.body?.reason || 'Rejected by seller'
    );
    sendSuccess(res, { fulfillment: updated }, 'Order rejected by seller');
  } catch (err) {
    next(err);
  }
}

export async function startPreparingFulfillment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const updated = await startPreparingPorterFulfillment(fulfillment);
    sendSuccess(res, { fulfillment: updated }, 'Package preparation started');
  } catch (err) {
    next(err);
  }
}

export async function dispatchFulfillment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    if (fulfillment.selectedLogisticsProvider === 'porter') {
      const result = await dispatchPorterBooking(fulfillment, {
        correlationId: req.requestId,
        writeAuthorized: Boolean(req.body?.writeAuthorized),
        approveFareChange: Boolean(req.body?.approveFareChange),
      });
      sendSuccess(res, result, 'Porter booking dispatched');
      return;
    }

    if (fulfillment.selectedLogisticsProvider === 'shiprocket_quick') {
      if (fulfillment.fulfillmentStatus !== 'PACKAGE_READY') {
        throw new AppError(
          'INVALID_STATE_TRANSITION',
          `Shiprocket Quick dispatch requires PACKAGE_READY status (current: ${fulfillment.fulfillmentStatus})`,
          400
        );
      }
      if (fulfillment.shipmentId) {
        const existing = await Shipment.findById(fulfillment.shipmentId);
        if (existing) {
          sendSuccess(res, { fulfillment, shipment: existing }, 'Shiprocket Quick booking already exists');
          return;
        }
      }
      const mode = fulfillment.providerExecutionMode || 'mock';
      const quick = new ShiprocketQuickProvider(mode);
      const pSnap = fulfillment.pickupAddressSnapshot as unknown as {
        latitude?: number | null;
        longitude?: number | null;
      };
      const dSnap = fulfillment.deliveryAddressSnapshot as unknown as {
        latitude?: number | null;
        longitude?: number | null;
      };
      let pLat = pSnap.latitude ?? null;
      let pLng = pSnap.longitude ?? null;
      let dLat = dSnap.latitude ?? null;
      let dLng = dSnap.longitude ?? null;
      if ((pLat == null || pLng == null) && mode === 'mock') {
        const pg = await geocodeAddress({
          addressLine1: fulfillment.pickupAddressSnapshot.addressLine1,
          city: fulfillment.pickupAddressSnapshot.city,
          state: fulfillment.pickupAddressSnapshot.state,
          pincode: fulfillment.pickupAddressSnapshot.pincode,
        });
        pLat = pg.latitude ?? null;
        pLng = pg.longitude ?? null;
      }
      if ((dLat == null || dLng == null) && mode === 'mock') {
        const dg = await geocodeAddress({
          addressLine1: fulfillment.deliveryAddressSnapshot.addressLine1,
          city: fulfillment.deliveryAddressSnapshot.city,
          state: fulfillment.deliveryAddressSnapshot.state,
          pincode: fulfillment.deliveryAddressSnapshot.pincode,
        });
        dLat = dg.latitude ?? null;
        dLng = dg.longitude ?? null;
      }
      if (pLat == null || pLng == null || dLat == null || dLng == null) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Verified pickup and delivery coordinates are required for Shiprocket Quick dispatch',
          400
        );
      }

      const booking = await quick.createBooking({
        externalOrderReference: fulfillment.fulfillmentNumber,
        quoteRef: String(fulfillment.selectedQuoteId || fulfillment.fulfillmentNumber),
        courierName: fulfillment.selectedCourier?.courierName || 'Shiprocket Quick Rider',
        vehicleType: fulfillment.selectedCourier?.transportMode === 'Three-Wheeler' ? 'THREE_WHEELER' : 'TWO_WHEELER',
        pickup: {
          contactName: fulfillment.pickupAddressSnapshot.contactName,
          phone: fulfillment.pickupAddressSnapshot.phone,
          addressLine1: fulfillment.pickupAddressSnapshot.addressLine1,
          city: fulfillment.pickupAddressSnapshot.city,
          pincode: fulfillment.pickupAddressSnapshot.pincode,
          latitude: pLat,
          longitude: pLng,
        },
        drop: {
          contactName: fulfillment.deliveryAddressSnapshot.contactName,
          phone: fulfillment.deliveryAddressSnapshot.phone,
          addressLine1: fulfillment.deliveryAddressSnapshot.addressLine1,
          city: fulfillment.deliveryAddressSnapshot.city,
          pincode: fulfillment.deliveryAddressSnapshot.pincode,
          latitude: dLat,
          longitude: dLng,
        },
        weightKg: fulfillment.packageDetails.weightKg,
        declaredValueInr: fulfillment.packageDetails.declaredValue,
        quotedChargePaise: fulfillment.quotedShippingChargePaise || 0,
        correlationId: req.requestId,
        writeAuthorized: Boolean(req.body?.writeAuthorized),
      });

      const shippingInr = Math.round((fulfillment.quotedShippingChargePaise || 0) / 100);
      const shipment = await Shipment.create({
        fulfillmentOrderId: fulfillment._id,
        parentOrderId: fulfillment.parentOrderId,
        sellerId: fulfillment.sellerId,
        buyerId: fulfillment.buyerId,
        logisticsProvider: 'shiprocket_quick',
        provider: 'shiprocket_quick',
        bookingChannel: 'SHIPROCKET_QUICK',
        operatingMode: mode,
        isSimulated: booking.isMock,
        externalOrderReference: fulfillment.fulfillmentNumber,
        externalOrderId: booking.providerBookingId,
        externalShipmentId: booking.providerBookingId,
        providerBookingId: booking.providerBookingId,
        courierId: 0,
        courierName: booking.courierName,
        shippingQuotation: shippingInr,
        shippingCharge: shippingInr,
        quotedChargePaise: fulfillment.quotedShippingChargePaise || 0,
        actualShippingChargePaise: fulfillment.quotedShippingChargePaise || 0,
        trackingUrl: booking.trackingUrl,
        pickupStatus: 'REQUESTED',
        pickupReference: booking.providerBookingId,
        normalizedStatus: 'BOOKING_CREATED',
        originalProviderStatus: booking.status,
        lastSyncedAt: new Date(),
      });

      fulfillment.shipmentId = shipment._id;
      fulfillment.fulfillmentStatus = 'PICKUP_SCHEDULED';
      await fulfillment.save();

      await TrackingEvent.create({
        shipmentId: shipment._id,
        eventStatus: 'BOOKING_CREATED',
        originalStatus: booking.status,
        eventDescription: `Shiprocket Quick booking created (${booking.courierName})`,
        location: fulfillment.pickupAddressSnapshot.city,
        eventTimestamp: new Date(),
        eventSource: booking.isMock ? 'mock_simulation' : 'provider_api',
      });

      await syncParentOrderStatus(fulfillment.parentOrderId);
      sendSuccess(res, { fulfillment, shipment, booking }, 'Shiprocket Quick booking dispatched');
      return;
    }

    const shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    const result = await schedulePickupForShipment(fulfillment, shipment, {
      correlationId: req.requestId,
      writeAuthorized: Boolean(req.body?.writeAuthorized),
    });
    sendSuccess(res, result, 'Shiprocket pickup dispatched');
  } catch (err) {
    next(err);
  }
}

export async function requestFulfillmentPickup(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    const result = await schedulePickupForShipment(fulfillment, shipment, {
      correlationId: req.requestId,
      writeAuthorized: Boolean(req.body?.writeAuthorized),
    });
    sendSuccess(res, result, 'Pickup scheduled and manifest/invoice generated');
  } catch (err) {
    next(err);
  }
}

export async function resumeFulfillmentStep(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    });
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    const writeAuthorized = Boolean(req.body?.writeAuthorized);
    if (!shipment.externalOrderId) {
      await createExternalShipmentOrder(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
    }
    if (!shipment.awbNumber) {
      await assignCourierToShipment(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
    }
    if (!shipment.shippingLabelUrl) {
      await generateLabelForShipment(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
    }

    sendSuccess(res, { fulfillment, shipment }, 'Fulfillment step resumed successfully');
  } catch (err) {
    next(err);
  }
}

export async function getFulfillmentDocuments(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const seller = await getSellerOrThrow(req.user!.userId);
    const fulfillment = await FulfillmentOrder.findOne({
      _id: req.params.id,
      sellerId: seller._id,
    }).lean();
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id }).lean();
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not yet created', 404);

    sendSuccess(
      res,
      {
        isSimulated: shipment.isSimulated,
        awbNumber: shipment.awbNumber,
        shippingLabelUrl: shipment.shippingLabelUrl || null,
        manifestUrl: shipment.manifestUrl || null,
        invoiceUrl: shipment.invoiceUrl || null,
      },
      'Shipping documents fetched'
    );
  } catch (err) {
    next(err);
  }
}

