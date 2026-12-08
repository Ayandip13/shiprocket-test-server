import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Product } from '../models/Product.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { ShippingQuote } from '../models/ShippingQuote.js';
import { Shipment } from '../models/Shipment.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { getLogisticsProvider, getRuntimeLogisticsConfig } from '../services/logistics/logistics.factory.js';
import { getAllProviderCapabilities } from '../services/logistics/core/logistics.registry.js';
import { evaluateDeliveryEligibility } from '../services/logistics/orchestration/delivery-eligibility.service.js';
import { getUnifiedDeliveryOptions } from '../services/logistics/orchestration/hybrid-logistics.service.js';
import { DeliveryQuotation } from '../models/DeliveryQuotation.js';
import { FulfillmentOrder } from '../models/FulfillmentOrder.js';
import { cancelPorterBookingForShipment } from '../services/logistics/workflows/porter.workflow.js';
import { syncParentOrderStatus } from '../services/fulfillment.service.js';
import { calculateParcelDetails } from '../services/packing.service.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const checkServiceabilitySchema = z.object({
  productId: z.string().optional(),
  pickupPincode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
  deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit delivery PIN code is required'),
  weightKg: z.number().positive().max(50).optional(),
  lengthCm: z.number().positive().max(200).optional(),
  breadthCm: z.number().positive().max(200).optional(),
  heightCm: z.number().positive().max(200).optional(),
  declaredValue: z.number().positive().optional(),
  cod: z.boolean().optional().default(false),
});

export const createQuotesSchema = z.object({
  deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit delivery PIN code is required'),
  paymentMethod: z.enum(['PREPAID', 'COD']).default('PREPAID'),
  groups: z
    .array(
      z.object({
        sellerId: z.string().min(1),
        pickupAddressId: z.string().min(1),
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
});

export async function getLogisticsConfig(_req: Request, res: Response): Promise<void> {
  const base = getRuntimeLogisticsConfig();
  sendSuccess(
    res,
    {
      ...base,
      shiprocketMode: env.SHIPROCKET_MODE,
      porterMode: env.PORTER_MODE,
      shiprocketEnabled: env.SHIPROCKET_ENABLED,
      porterEnabled: env.PORTER_ENABLED,
      hyperlocalMaxDistanceKm: env.HYPERLOCAL_MAX_DISTANCE_KM,
      hyperlocalRoutingMode: env.HYPERLOCAL_ROUTING_MODE,
    },
    'Logistics configuration fetched'
  );
}

export async function listProviders(_req: Request, res: Response): Promise<void> {
  sendSuccess(res, { providers: getAllProviderCapabilities() }, 'Providers and capabilities fetched');
}

export const deliveryOptionsSchema = z.object({
  deliveryAddress: z.object({
    addressLine1: z.string().optional().default(''),
    city: z.string().optional().default(''),
    state: z.string().optional().default(''),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit delivery PIN code is required'),
    latitude: z.number().optional().nullable(),
    longitude: z.number().optional().nullable(),
  }),
  paymentMethod: z.enum(['PREPAID', 'COD']).default('PREPAID'),
  groups: z
    .array(
      z.object({
        sellerId: z.string().min(1),
        pickupAddressId: z.string().min(1),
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
});

export async function fetchUnifiedDeliveryOptions(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const body = req.body as z.infer<typeof deliveryOptionsSchema>;
    const quotes = await getUnifiedDeliveryOptions({
      buyerId: req.user?.userId,
      deliveryAddress: {
        addressLine1: body.deliveryAddress.addressLine1,
        city: body.deliveryAddress.city,
        state: body.deliveryAddress.state,
        pincode: body.deliveryAddress.pincode,
        latitude: body.deliveryAddress.latitude,
        longitude: body.deliveryAddress.longitude,
      },
      paymentMethod: body.paymentMethod,
      groups: body.groups,
      correlationId: req.requestId,
    });
    sendSuccess(res, { quotes }, 'Unified delivery options fetched', 200);
  } catch (err) {
    next(err);
  }
}

export const eligibilityCheckSchema = z.object({
  pickup: z.object({
    pincode: z.string().regex(/^[1-9][0-9]{5}$/),
    city: z.string().optional(),
    latitude: z.number().optional().nullable(),
    longitude: z.number().optional().nullable(),
  }),
  drop: z.object({
    pincode: z.string().regex(/^[1-9][0-9]{5}$/),
    city: z.string().optional(),
    latitude: z.number().optional().nullable(),
    longitude: z.number().optional().nullable(),
  }),
  parcel: z.object({
    weightKg: z.number().positive(),
    lengthCm: z.number().positive().default(22),
    breadthCm: z.number().positive().default(15),
    heightCm: z.number().positive().default(4),
    declaredValue: z.number().positive().default(300),
  }),
  paymentMethod: z.enum(['PREPAID', 'COD']).default('PREPAID'),
});

export async function checkEligibility(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await evaluateDeliveryEligibility(req.body);
    sendSuccess(res, result, 'Eligibility evaluated');
  } catch (err) {
    next(err);
  }
}

export async function revalidateQuote(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const existing = await DeliveryQuotation.findById(req.params.id).lean();
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Delivery quotation not found', 404);
    }
    sendSuccess(
      res,
      {
        quoteId: existing._id,
        expired: new Date() > new Date(existing.expiresAt),
        expiresAt: existing.expiresAt,
        options: existing.options,
      },
      'Quotation status checked'
    );
  } catch (err) {
    next(err);
  }
}

export async function cancelShipmentById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);
    if (req.user!.role === 'buyer' && String(shipment.buyerId) !== req.user!.userId) {
      throw new AppError('FORBIDDEN', 'Unauthorized to cancel this shipment', 403);
    }
    const fulfillment = await FulfillmentOrder.findById(shipment.fulfillmentOrderId);
    if (!fulfillment) throw new AppError('NOT_FOUND', 'Fulfillment order not found', 404);

    const { reason = 'Cancelled', writeAuthorized } = req.body || {};
    if (shipment.logisticsProvider === 'porter' || shipment.provider === 'porter') {
      await cancelPorterBookingForShipment(fulfillment, reason, {
        correlationId: req.requestId,
        writeAuthorized: Boolean(writeAuthorized),
      });
    } else if (shipment.externalOrderId) {
      const provider = getLogisticsProvider({
        provider: shipment.logisticsProvider,
        mode: shipment.operatingMode,
      });
      await provider.cancelShipment({
        externalOrderId: shipment.externalOrderId,
        reason,
        correlationId: req.requestId,
        writeAuthorized: Boolean(writeAuthorized),
      });
      shipment.normalizedStatus = 'CANCELLED';
      await shipment.save();
      fulfillment.fulfillmentStatus = 'CANCELLED';
      await fulfillment.save();
      await syncParentOrderStatus(fulfillment.parentOrderId);
    }

    sendSuccess(res, { cancelled: true, shipmentId: shipment._id }, 'Shipment cancelled');
  } catch (err) {
    next(err);
  }
}

export async function checkServiceability(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const {
      productId,
      pickupPincode: rawPickupPin,
      deliveryPincode,
      weightKg: rawWeight,
      lengthCm: rawL,
      breadthCm: rawB,
      heightCm: rawH,
      declaredValue: rawVal,
      cod,
    } = req.body;

    let pickupPincode = rawPickupPin;
    let weightKg = rawWeight || 0.5;
    let lengthCm = rawL || 22;
    let breadthCm = rawB || 15;
    let heightCm = rawH || 3;
    let declaredValue = rawVal || 300;
    let sellerInfo = null;

    if (productId) {
      const product = await Product.findById(productId)
        .populate('pickupAddressId')
        .populate('sellerId', 'shopName')
        .lean();
      if (!product) throw new AppError('NOT_FOUND', 'Book not found', 404);
      const pickup = product.pickupAddressId as unknown as {
        pincode: string;
        city: string;
        state: string;
        pickupLocationName: string;
      };
      pickupPincode = pickup.pincode;
      weightKg = Math.max(0.1, Number((product.packedWeightGrams / 1000).toFixed(3)));
      lengthCm = product.packageLengthCm;
      breadthCm = product.packageBreadthCm;
      heightCm = product.packageHeightCm;
      declaredValue = product.price;
      sellerInfo = {
        sellerId: product.sellerId,
        pickupCity: pickup.city,
        pickupState: pickup.state,
        pickupPincode: pickup.pincode,
      };
    }

    if (!pickupPincode) {
      throw new AppError('VALIDATION_ERROR', 'Either productId or pickupPincode is required', 400);
    }

    const provider = getLogisticsProvider();
    const result = await provider.getCourierOptions({
      pickupPincode,
      deliveryPincode,
      parcel: { weightKg, lengthCm, breadthCm, heightCm, declaredValue },
      cod,
      correlationId: req.requestId,
    });

    sendSuccess(res, { ...result, sellerInfo }, 'Serviceability checked');
  } catch (err) {
    next(err);
  }
}

export async function createShippingQuotes(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { deliveryPincode, paymentMethod, groups } = req.body as z.infer<typeof createQuotesSchema>;
    const provider = getLogisticsProvider();
    const cod = paymentMethod === 'COD';
    const expiresAt = new Date(Date.now() + env.SHIPPING_QUOTE_TTL_SECONDS * 1000);

    const quoteResults = [];

    for (const group of groups) {
      const pickup = await PickupAddress.findOne({
        _id: group.pickupAddressId,
        sellerId: group.sellerId,
      }).lean();

      if (!pickup) {
        throw new AppError(
          'PICKUP_ADDRESS_NOT_ELIGIBLE',
          'Pickup address not found for seller',
          400
        );
      }

      const productIds = group.items.map((i) => i.productId);
      const products = await Product.find({ _id: { $in: productIds }, isActive: true }).lean();
      const prodMap = new Map(products.map((p) => [String(p._id), p]));

      const packItems = group.items.map((i) => {
        const p = prodMap.get(i.productId);
        if (!p) throw new AppError('NOT_FOUND', `Book ${i.productId} not found`, 404);
        if (p.stock < i.quantity) {
          throw new AppError('OUT_OF_STOCK', `Insufficient stock for "${p.title}"`, 400);
        }
        return {
          quantity: i.quantity,
          unitPrice: p.price,
          packedWeightGrams: p.packedWeightGrams,
          lengthCm: p.packageLengthCm,
          breadthCm: p.packageBreadthCm,
          heightCm: p.packageHeightCm,
        };
      });

      const parcel = calculateParcelDetails(packItems);
      const svc = await provider.getCourierOptions({
        pickupPincode: pickup.pincode,
        deliveryPincode,
        parcel: {
          weightKg: parcel.weightKg,
          lengthCm: parcel.lengthCm,
          breadthCm: parcel.breadthCm,
          heightCm: parcel.heightCm,
          declaredValue: parcel.declaredValue,
        },
        cod,
        correlationId: req.requestId,
      });

      const quote = await ShippingQuote.create({
        buyerId: req.user!.userId,
        sellerId: group.sellerId,
        pickupAddressId: group.pickupAddressId,
        pickupPincode: pickup.pincode,
        deliveryPincode,
        parcelDetails: {
          weightGrams: parcel.weightGrams,
          weightKg: parcel.weightKg,
          lengthCm: parcel.lengthCm,
          breadthCm: parcel.breadthCm,
          heightCm: parcel.heightCm,
          declaredValue: parcel.declaredValue,
        },
        paymentMethod,
        availableCouriers: svc.couriers,
        expiresAt,
        mode: svc.mode,
        providerName: svc.provider,
        providerResponseRef: svc.providerRef,
      });

      quoteResults.push({
        quoteId: quote._id,
        sellerId: group.sellerId,
        pickupAddressId: group.pickupAddressId,
        pickupCity: pickup.city,
        pickupState: pickup.state,
        pickupPincode: pickup.pincode,
        deliveryPincode,
        parcelDetails: quote.parcelDetails,
        serviceable: svc.serviceable,
        couriers: svc.couriers,
        expiresAt: quote.expiresAt,
        mode: quote.mode,
        provider: quote.providerName,
      });
    }

    sendSuccess(res, { quotes: quoteResults }, 'Shipping quotes generated', 201);
  } catch (err) {
    next(err);
  }
}

export async function getQuoteById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const quote = await ShippingQuote.findById(req.params.id).lean();
    if (!quote) throw new AppError('NOT_FOUND', 'Shipping quote not found', 404);
    if (quote.buyerId && String(quote.buyerId) !== req.user!.userId && req.user!.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'You do not have access to this shipping quote', 403);
    }
    sendSuccess(
      res,
      {
        quote,
        isExpired: new Date() > new Date(quote.expiresAt),
      },
      'Shipping quote fetched'
    );
  } catch (err) {
    next(err);
  }
}

export async function getShipmentById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const shipment = await Shipment.findById(req.params.id)
      .populate('sellerId', 'shopName contactPhone')
      .lean();
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    if (
      req.user!.role === 'buyer' &&
      String(shipment.buyerId) !== req.user!.userId
    ) {
      throw new AppError('FORBIDDEN', 'Unauthorized access to shipment', 403);
    }

    const events = await TrackingEvent.find({ shipmentId: shipment._id })
      .sort({ eventTimestamp: 1 })
      .lean();

    sendSuccess(res, { shipment, events }, 'Shipment fetched');
  } catch (err) {
    next(err);
  }
}

export async function getShipmentTracking(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);

    if (
      req.user!.role === 'buyer' &&
      String(shipment.buyerId) !== req.user!.userId
    ) {
      throw new AppError('FORBIDDEN', 'Unauthorized access to tracking', 403);
    }

    const refresh = req.query.refresh === 'true';
    if (refresh && shipment.awbNumber && !shipment.isSimulated) {
      const provider = getLogisticsProvider({
        provider: shipment.logisticsProvider,
        mode: shipment.operatingMode,
      });
      const liveTrack = await provider.trackShipment(shipment.awbNumber, req.requestId);
      shipment.lastSyncedAt = new Date();
      if (liveTrack.originalStatus) {
        shipment.originalProviderStatus = liveTrack.originalStatus;
      }
      await shipment.save();
    } else if (refresh) {
      shipment.lastSyncedAt = new Date();
      await shipment.save();
    }

    const events = await TrackingEvent.find({ shipmentId: shipment._id })
      .sort({ eventTimestamp: 1 })
      .lean();

    sendSuccess(res, { shipment, events }, 'Tracking timeline fetched');
  } catch (err) {
    next(err);
  }
}

export async function renderMockDocument(req: Request, res: Response): Promise<Response> {
  const { type, id } = req.params;
  const safeType = String(type).toUpperCase();
  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>SIMULATED ${safeType} - ${safeId}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; background: #f8fafc; color: #0f172a; }
    .card { max-width: 640px; margin: 0 auto; background: #fff; border: 2px dashed #dc2626; padding: 24px; border-radius: 8px; }
    .banner { background: #fee2e2; color: #991b1b; padding: 10px 14px; font-weight: bold; border-radius: 6px; margin-bottom: 16px; }
    .meta { font-size: 14px; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="banner">SIMULATED ${safeType} — NOT VALID FOR REAL SHIPPING</div>
    <h2>Bookmart Logistics Lab — Mock ${safeType}</h2>
    <div class="meta">
      <p><strong>Reference ID:</strong> ${safeId}</p>
      <p><strong>Mode:</strong> Mock Simulation Mode</p>
      <p><strong>Generated At:</strong> ${new Date().toISOString()}</p>
      <p>This document is generated deterministically for local testing and must never be affixed to a real parcel.</p>
    </div>
  </div>
</body>
</html>`;

  return res.status(200).type('text/html').send(html);
}

