import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { APIRequestLog } from '../models/APIRequestLog.js';
import { WebhookEvent } from '../models/WebhookEvent.js';
import { Shipment } from '../models/Shipment.js';
import { FulfillmentOrder } from '../models/FulfillmentOrder.js';
import { Order } from '../models/Order.js';
import { User } from '../models/User.js';
import { Seller } from '../models/Seller.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { OperationRecord } from '../models/OperationRecord.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { ProviderConfiguration } from '../models/ProviderConfiguration.js';
import { DeliveryQuotation } from '../models/DeliveryQuotation.js';
import { DeliveryBookingAttempt } from '../models/DeliveryBookingAttempt.js';
import {
  getLogisticsProvider,
  getRuntimeLogisticsConfig,
} from '../services/logistics/logistics.factory.js';
import { getAllProviderCapabilities, getPorterProvider, getShiprocketProvider } from '../services/logistics/core/logistics.registry.js';
import { ShiprocketQuickProvider } from '../services/logistics/providers/shiprocket/shiprocket-quick.provider.js';
import { env } from '../config/env.js';
import {
  evaluateDeliveryEligibility,
  getEffectiveRoutingPolicy,
} from '../services/logistics/orchestration/delivery-eligibility.service.js';
import {
  compareProvidersDirect,
  getUnifiedDeliveryOptions,
} from '../services/logistics/orchestration/hybrid-logistics.service.js';
import {
  clearMockDistanceOverride,
  setMockDistanceOverride,
} from '../services/logistics/geo/distance.service.js';
import { shouldAcceptStatusTransition } from '../services/logistics/statusMapper.js';
import {
  assignCourierToShipment,
  createExternalShipmentOrder,
  generateLabelForShipment,
  syncParentOrderStatus,
} from '../services/fulfillment.service.js';
import { SHIPMENT_STATUSES, NormalizedShipmentStatus } from '../types/logistics.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';
import { processWebhookPayload } from './webhook.controller.js';

export const simulateEventSchema = z.object({
  shipmentId: z.string().min(1),
  status: z.enum(SHIPMENT_STATUSES),
  description: z.string().min(2).max(300).optional(),
  location: z.string().max(120).optional(),
});

export const adminServiceabilitySchema = z.object({
  pickupPincode: z.string().regex(/^[1-9][0-9]{5}$/),
  deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/),
  weightKg: z.number().positive().max(50),
  lengthCm: z.number().positive().max(200),
  breadthCm: z.number().positive().max(200),
  heightCm: z.number().positive().max(200),
  declaredValue: z.number().positive(),
  cod: z.boolean().default(false),
});

export async function getLogisticsHealth(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const config = getRuntimeLogisticsConfig();
    const [
      totalApiCalls,
      failedApiCalls,
      recentLogs,
      avgLatencyAgg,
      endpointCounts,
      pendingReconciliations,
      totalShipments,
      totalWebhooks,
    ] = await Promise.all([
      APIRequestLog.countDocuments(),
      APIRequestLog.countDocuments({
        $or: [{ httpStatus: { $gte: 400 } }, { errorCategory: { $exists: true, $ne: null } }],
      }),
      APIRequestLog.find().sort({ timestamp: -1 }).limit(5).lean(),
      APIRequestLog.aggregate([
        { $group: { _id: null, avgMs: { $avg: '$responseDurationMs' } } },
      ]),
      APIRequestLog.aggregate([
        { $group: { _id: '$endpoint', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),
      OperationRecord.countDocuments({
        status: { $in: ['FAILED', 'RECONCILIATION_REQUIRED'] },
      }),
      Shipment.countDocuments(),
      WebhookEvent.countDocuments(),
    ]);

    const avgLatencyMs = Math.round(avgLatencyAgg[0]?.avgMs || 0);
    const lastSuccess = recentLogs.find((l) => !l.errorCategory && (l.httpStatus ?? 200) < 400);

    sendSuccess(
      res,
      {
        config,
        metrics: {
          totalApiCalls,
          successfulCalls: totalApiCalls - failedApiCalls,
          failedApiCalls,
          avgLatencyMs,
          pendingReconciliations,
          totalShipments,
          totalWebhooks,
          lastSuccessfulRequestAt: lastSuccess?.timestamp || null,
        },
        endpointCounts,
      },
      'Logistics health fetched'
    );
  } catch (err) {
    next(err);
  }
}

export async function testConnection(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const provider = getLogisticsProvider();
    const result = await provider.authenticate(req.requestId);
    sendSuccess(res, result, 'Connection test completed');
  } catch (err) {
    next(err);
  }
}

export async function testServiceability(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const body = req.body as z.infer<typeof adminServiceabilitySchema>;
    const provider = getLogisticsProvider();
    const result = await provider.getCourierOptions({
      pickupPincode: body.pickupPincode,
      deliveryPincode: body.deliveryPincode,
      parcel: {
        weightKg: body.weightKg,
        lengthCm: body.lengthCm,
        breadthCm: body.breadthCm,
        heightCm: body.heightCm,
        declaredValue: body.declaredValue,
      },
      cod: body.cod,
      correlationId: req.requestId,
    });
    sendSuccess(res, result, 'Admin serviceability check completed');
  } catch (err) {
    next(err);
  }
}

export async function getAdminPickupAddresses(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const provider = getLogisticsProvider();
    const [localAddresses, providerAddresses] = await Promise.all([
      PickupAddress.find().populate('sellerId', 'shopName').lean(),
      provider.getPickupAddresses(req.requestId),
    ]);
    sendSuccess(
      res,
      { localAddresses, providerAddresses, provider: provider.providerName },
      'Pickup addresses fetched'
    );
  } catch (err) {
    next(err);
  }
}

export async function getApiLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const logs = await APIRequestLog.find().sort({ timestamp: -1 }).limit(limit).lean();
    sendSuccess(res, { logs }, 'API logs fetched');
  } catch (err) {
    next(err);
  }
}

export async function getAdminShipments(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const shipments = await Shipment.find()
      .populate('sellerId', 'shopName')
      .populate('buyerId', 'name email')
      .populate('parentOrderId', 'orderNumber grandTotal')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { shipments }, 'Shipments fetched');
  } catch (err) {
    next(err);
  }
}

export async function getAdminOrders(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orders = await Order.find()
      .populate('buyerId', 'name email')
      .populate({
        path: 'fulfillmentOrderIds',
        populate: { path: 'sellerId', select: 'shopName' },
      })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { orders }, 'Orders fetched');
  } catch (err) {
    next(err);
  }
}

export async function getAdminUsers(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const [users, sellers] = await Promise.all([
      User.find().select('-passwordHash').sort({ createdAt: -1 }).lean(),
      Seller.find().populate('defaultPickupAddressId', 'pickupLocationName city pincode').lean(),
    ]);
    sendSuccess(res, { users, sellers }, 'Users and sellers fetched');
  } catch (err) {
    next(err);
  }
}

export async function getAdminOperations(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const operations = await OperationRecord.find()
      .populate('fulfillmentOrderId', 'fulfillmentNumber')
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { operations }, 'Operation records fetched');
  } catch (err) {
    next(err);
  }
}

export async function retryOperation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const op = await OperationRecord.findById(req.params.id);
    if (!op) throw new AppError('NOT_FOUND', 'Operation record not found', 404);

    const fulfillment = await FulfillmentOrder.findById(op.fulfillmentOrderId);
    const shipment = op.shipmentId ? await Shipment.findById(op.shipmentId) : null;
    if (!fulfillment || !shipment) {
      throw new AppError('NOT_FOUND', 'Associated fulfillment or shipment not found', 404);
    }

    const writeAuthorized = Boolean(req.body?.writeAuthorized);

    // For RECONCILIATION_REQUIRED on CREATE_ORDER, first check provider before recreating
    if (op.operationType === 'CREATE_ORDER' && op.status === 'RECONCILIATION_REQUIRED') {
      const provider = getLogisticsProvider({
        provider: shipment.logisticsProvider,
        mode: shipment.operatingMode,
      });
      if (shipment.externalOrderId) {
        const existing = await provider.getShipmentDetails(shipment.externalOrderId, req.requestId);
        if (existing) {
          op.status = 'SUCCEEDED';
          op.reconciliationNotes = 'Reconciled with existing external order';
          await op.save();
          sendSuccess(res, { operation: op, reconciled: true }, 'Operation reconciled');
          return;
        }
      }
      op.status = 'FAILED';
      await op.save();
      await createExternalShipmentOrder(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
      sendSuccess(res, { operation: op }, 'Order creation retried');
      return;
    }

    if (op.operationType === 'ASSIGN_AWB') {
      await assignCourierToShipment(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
      await generateLabelForShipment(fulfillment, shipment, {
        correlationId: req.requestId,
        writeAuthorized,
      });
    }

    sendSuccess(res, { operation: op, shipment }, 'Operation retried');
  } catch (err) {
    next(err);
  }
}

export async function getAdminWebhooks(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const webhooks = await WebhookEvent.find()
      .populate('associatedShipmentId', 'awbNumber externalOrderReference normalizedStatus')
      .sort({ receivedAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { webhooks }, 'Webhook events fetched');
  } catch (err) {
    next(err);
  }
}

export async function replayWebhook(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const event = await WebhookEvent.findById(req.params.id);
    if (!event) throw new AppError('NOT_FOUND', 'Webhook event not found', 404);

    // Safe replay: updates tracking/status from stored payload, never creates orders or pickups
    const payload = {
      ...event.redactedPayload,
      replay_timestamp: new Date().toISOString(),
    };
    const result = await processWebhookPayload(payload, event.provider);
    sendSuccess(res, result, 'Webhook event replayed safely');
  } catch (err) {
    next(err);
  }
}

export async function simulateMockEvent(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { shipmentId, status, description, location } = req.body as z.infer<
      typeof simulateEventSchema
    >;

    const shipment = await Shipment.findById(shipmentId);
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);
    if (!shipment.isSimulated || shipment.operatingMode !== 'mock') {
      throw new AppError(
        'FORBIDDEN',
        'Event simulation is strictly limited to mock-mode simulated shipments',
        403
      );
    }

    const accepted = shouldAcceptStatusTransition(
      shipment.normalizedStatus,
      status as NormalizedShipmentStatus
    );
    if (!accepted) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Cannot transition simulated shipment from ${shipment.normalizedStatus} to ${status}`,
        400
      );
    }

    shipment.normalizedStatus = status;
    shipment.originalProviderStatus = `${status.replace(/_/g, ' ')} (SIMULATED)`;
    shipment.lastSyncedAt = new Date();
    if (status === 'DELIVERED') {
      shipment.actualDeliveryDate = new Date();
    }
    if (status === 'PICKED_UP') {
      shipment.pickupStatus = 'PICKED_UP';
    }
    await shipment.save();

    await FulfillmentOrder.findByIdAndUpdate(shipment.fulfillmentOrderId, {
      fulfillmentStatus: status,
    });
    await syncParentOrderStatus(shipment.parentOrderId);

    const event = await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: status,
      originalStatus: shipment.originalProviderStatus,
      eventDescription:
        description || `Simulated logistics event: ${status.replace(/_/g, ' ')}`,
      location: location || 'Simulated Transit Hub, West Bengal',
      eventTimestamp: new Date(),
      eventSource: 'mock_simulation',
    });

    sendSuccess(res, { shipment, event }, 'Simulated logistics event applied');
  } catch (err) {
    next(err);
  }
}

export async function getAdminProviders(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const capabilities = getAllProviderCapabilities();
    const policy = await getEffectiveRoutingPolicy();

    const [srLogs, porterLogs, srShipments, porterShipments, quoteCount] = await Promise.all([
      APIRequestLog.find({ provider: 'shiprocket' }).sort({ timestamp: -1 }).limit(20).lean(),
      APIRequestLog.find({ provider: 'porter' }).sort({ timestamp: -1 }).limit(20).lean(),
      Shipment.countDocuments({ $or: [{ provider: 'shiprocket' }, { logisticsProvider: 'shiprocket' }] }),
      Shipment.countDocuments({ $or: [{ provider: 'porter' }, { logisticsProvider: 'porter' }] }),
      DeliveryQuotation.countDocuments(),
    ]);

    const summarizeLogs = (logs: typeof srLogs) => {
      const lastSuccess = logs.find((l) => !l.errorCategory && (l.httpStatus ?? 200) < 400);
      const failures = logs.filter((l) => l.errorCategory || (l.httpStatus ?? 200) >= 400).length;
      const avgLatencyMs =
        logs.length > 0
          ? Math.round(logs.reduce((s, l) => s + l.responseDurationMs, 0) / logs.length)
          : 0;
      return {
        lastSuccessAt: lastSuccess?.timestamp || null,
        recentFailures: failures,
        avgLatencyMs,
      };
    };

    sendSuccess(
      res,
      {
        providers: capabilities.map((p) => ({
          ...p,
          metrics:
            p.provider === 'shiprocket'
              ? { ...summarizeLogs(srLogs), activeShipments: srShipments, quotations: quoteCount }
              : { ...summarizeLogs(porterLogs), activeShipments: porterShipments, quotations: quoteCount },
        })),
        policy,
      },
      'Provider statuses fetched'
    );
  } catch (err) {
    next(err);
  }
}

export async function getAdminRoutingConfig(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const policy = await getEffectiveRoutingPolicy();
    const doc = await ProviderConfiguration.findOne({ key: 'default' }).lean();
    sendSuccess(res, { policy, history: doc?.history || [] }, 'Routing configuration fetched');
  } catch (err) {
    next(err);
  }
}

export async function updateAdminRoutingConfig(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const schema = z.object({
      porterEnabled: z.boolean().optional(),
      shiprocketEnabled: z.boolean().optional(),
      hyperlocalMaxDistanceKm: z.number().min(1).max(100).optional(),
      hyperlocalRoutingMode: z.enum(['offer_both', 'prefer_porter', 'porter_only_local']).optional(),
      fareAdjustmentTolerancePaise: z.number().min(0).optional(),
      priceWeightInRanking: z.number().min(0).max(1).optional(),
      speedWeightInRanking: z.number().min(0).max(1).optional(),
    });
    const parsed = schema.parse(req.body);
    await getEffectiveRoutingPolicy(); // ensure doc exists

    const updated = await ProviderConfiguration.findOneAndUpdate(
      { key: 'default' },
      {
        $set: { ...parsed, updatedBy: req.user!.userId },
        $push: {
          history: {
            changedAt: new Date(),
            changedBy: req.user!.email,
            summary: JSON.stringify(parsed),
          },
        },
      },
      { new: true }
    ).lean();

    sendSuccess(res, { policy: updated }, 'Routing configuration updated');
  } catch (err) {
    next(err);
  }
}

export async function adminTestEligibility(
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

export async function adminCompareProviders(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (req.body.groups) {
      const quotes = await getUnifiedDeliveryOptions({
        buyerId: req.user!.userId,
        deliveryAddress: req.body.deliveryAddress,
        paymentMethod: req.body.paymentMethod || 'PREPAID',
        groups: req.body.groups,
        correlationId: req.requestId,
      });
      sendSuccess(res, { comparison: quotes }, 'Providers compared');
      return;
    }

    const schema = z.object({
      pickupPincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit pickup PIN required'),
      deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit delivery PIN required'),
      weightKg: z.coerce.number().positive().max(50).default(0.5),
      lengthCm: z.coerce.number().positive().max(200).default(22),
      breadthCm: z.coerce.number().positive().max(200).default(15),
      heightCm: z.coerce.number().positive().max(200).default(4),
      declaredValue: z.coerce.number().positive().default(350),
      paymentMethod: z.enum(['PREPAID', 'COD']).default('PREPAID'),
      pickupLatitude: z.number().optional().nullable(),
      pickupLongitude: z.number().optional().nullable(),
      dropLatitude: z.number().optional().nullable(),
      dropLongitude: z.number().optional().nullable(),
    });
    const parsed = schema.parse(req.body);

    const direct = await compareProvidersDirect({
      ...parsed,
      correlationId: req.requestId,
    });
    sendSuccess(res, { comparison: [direct] }, 'Providers compared');
  } catch (err) {
    next(err);
  }
}

export async function adminTestPorterQuote(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const porter = getPorterProvider();
    const quote = await porter.getQuote({
      ...req.body,
      correlationId: req.requestId,
    });
    sendSuccess(res, { quote }, 'Porter quote tested');
  } catch (err) {
    next(err);
  }
}

export async function getAdminPorterBookings(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const [shipments, attempts] = await Promise.all([
      Shipment.find({ $or: [{ provider: 'porter' }, { logisticsProvider: 'porter' }] })
        .populate('sellerId', 'shopName')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      DeliveryBookingAttempt.find().sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    sendSuccess(res, { shipments, attempts }, 'Porter bookings and attempts fetched');
  } catch (err) {
    next(err);
  }
}

export async function simulateMockPorterEvent(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { shipmentId, status, driverName, driverPhone, vehicleNumber, description } = req.body;
    const shipment = await Shipment.findById(shipmentId);
    if (!shipment) throw new AppError('NOT_FOUND', 'Shipment not found', 404);
    if (!shipment.isSimulated || (shipment.provider !== 'porter' && shipment.logisticsProvider !== 'porter')) {
      throw new AppError('FORBIDDEN', 'Only simulated Porter shipments can be simulated', 403);
    }

    const accepted = shouldAcceptStatusTransition(shipment.normalizedStatus, status);
    if (!accepted) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Cannot transition Porter shipment from ${shipment.normalizedStatus} to ${status}`,
        400
      );
    }

    shipment.normalizedStatus = status;
    shipment.originalProviderStatus = `${status} (SIMULATED)`;
    shipment.lastSyncedAt = new Date();
    if (status === 'DRIVER_ASSIGNED') {
      shipment.driverAssignmentStatus = 'ASSIGNED';
      shipment.driverInfo = {
        name: driverName || 'Arjun Das (Simulated Rider)',
        phone: driverPhone || '9000000000',
        vehicleNumber: vehicleNumber || 'WB-02-SIM-4521',
        assignedAt: new Date(),
      };
    }
    if (status === 'PICKED_UP') shipment.pickedUpAt = new Date();
    if (status === 'DELIVERED') {
      shipment.deliveredAt = new Date();
      shipment.actualDeliveryDate = new Date();
    }
    await shipment.save();

    await FulfillmentOrder.findByIdAndUpdate(shipment.fulfillmentOrderId, {
      fulfillmentStatus: status,
    });
    await syncParentOrderStatus(shipment.parentOrderId);

    const event = await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: status,
      originalStatus: shipment.originalProviderStatus,
      eventDescription: description || `Simulated Porter event: ${status.replace(/_/g, ' ')}`,
      location: 'Kolkata Hyperlocal Zone (Simulated)',
      eventTimestamp: new Date(),
      eventSource: 'mock_simulation',
    });

    sendSuccess(res, { shipment, event }, 'Simulated Porter event applied');
  } catch (err) {
    next(err);
  }
}

export async function adminSetMockDistanceOverride(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { pickupPincode, deliveryPincode, distanceKm, routeAvailable = true, clear = false } =
      req.body;
    if (clear) {
      clearMockDistanceOverride(pickupPincode, deliveryPincode);
      sendSuccess(res, { cleared: true }, 'Mock distance override cleared');
      return;
    }
    setMockDistanceOverride(pickupPincode, deliveryPincode, distanceKm, routeAvailable);
    sendSuccess(
      res,
      { pickupPincode, deliveryPincode, distanceKm, routeAvailable },
      'Mock distance override set'
    );
  } catch (err) {
    next(err);
  }
}

export async function adminTestShiprocketHyperlocal(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const schema = z.object({
      pickupPincode: z.string().regex(/^[1-9][0-9]{5}$/),
      deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/),
      pickupLat: z.number().optional().nullable(),
      pickupLng: z.number().optional().nullable(),
      dropLat: z.number().optional().nullable(),
      dropLng: z.number().optional().nullable(),
      weightKg: z.coerce.number().positive().default(0.5),
      lengthCm: z.coerce.number().positive().default(22),
      breadthCm: z.coerce.number().positive().default(15),
      heightCm: z.coerce.number().positive().default(4),
      declaredValue: z.coerce.number().positive().default(350),
      cod: z.boolean().default(false),
      strategy: z.enum(['only_local', 'coordinate_hyperlocal']).default('only_local'),
    });
    const parsed = schema.parse(req.body);
    const sr = getShiprocketProvider(env.SHIPROCKET_HYPERLOCAL_MODE);

    if (!('getHyperlocalCourierOptions' in sr)) {
      throw new AppError('UNSUPPORTED_OPERATION', 'Active Shiprocket provider does not support hyperlocal', 501);
    }

    const result = await (
      sr as unknown as {
        getHyperlocalCourierOptions: (arg: unknown) => Promise<unknown>;
      }
    ).getHyperlocalCourierOptions({
      pickupPincode: parsed.pickupPincode,
      deliveryPincode: parsed.deliveryPincode,
      pickupCoords:
        typeof parsed.pickupLat === 'number' && typeof parsed.pickupLng === 'number'
          ? { latitude: parsed.pickupLat, longitude: parsed.pickupLng }
          : null,
      dropCoords:
        typeof parsed.dropLat === 'number' && typeof parsed.dropLng === 'number'
          ? { latitude: parsed.dropLat, longitude: parsed.dropLng }
          : null,
      parcel: {
        weightKg: parsed.weightKg,
        lengthCm: parsed.lengthCm,
        breadthCm: parsed.breadthCm,
        heightCm: parsed.heightCm,
        declaredValue: parsed.declaredValue,
      },
      cod: parsed.cod,
      strategy: parsed.strategy,
      correlationId: req.requestId,
    });

    sendSuccess(res, result, 'Shiprocket native hyperlocal check completed');
  } catch (err) {
    next(err);
  }
}

export async function adminTestShiprocketQuickQuote(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const quick = new ShiprocketQuickProvider(env.SHIPROCKET_QUICK_MODE);
    const quotes = await quick.getQuotes({
      ...req.body,
      correlationId: req.requestId,
    });
    sendSuccess(res, { mode: env.SHIPROCKET_QUICK_MODE, quotes }, 'Shiprocket Quick quotes fetched');
  } catch (err) {
    next(err);
  }
}

export async function adminTestReverseServiceability(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const schema = z.object({
      pickupPincode: z.string().regex(/^[1-9][0-9]{5}$/),
      deliveryPincode: z.string().regex(/^[1-9][0-9]{5}$/),
      weightKg: z.coerce.number().positive().default(0.5),
      lengthCm: z.coerce.number().positive().default(22),
      breadthCm: z.coerce.number().positive().default(15),
      heightCm: z.coerce.number().positive().default(4),
      declaredValue: z.coerce.number().positive().default(350),
      qcCheck: z.boolean().default(false),
    });
    const parsed = schema.parse(req.body);
    const sr = getShiprocketProvider(env.SHIPROCKET_MODE);
    const result = await (
      sr as unknown as {
        getReverseServiceability: (arg: unknown) => Promise<unknown>;
      }
    ).getReverseServiceability({
      pickupPincode: parsed.pickupPincode,
      deliveryPincode: parsed.deliveryPincode,
      parcel: {
        weightKg: parsed.weightKg,
        lengthCm: parsed.lengthCm,
        breadthCm: parsed.breadthCm,
        heightCm: parsed.heightCm,
        declaredValue: parsed.declaredValue,
      },
      qcCheck: parsed.qcCheck,
      correlationId: req.requestId,
    });
    sendSuccess(res, result, 'Reverse serviceability checked');
  } catch (err) {
    next(err);
  }
}

export async function adminGetNdrOverview(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const [ndrShipments, rtoShipments] = await Promise.all([
      Shipment.find({ normalizedStatus: { $in: ['NDR', 'DELIVERY_FAILED'] } })
        .populate('sellerId', 'shopName')
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean(),
      Shipment.find({ normalizedStatus: { $in: ['RTO_INITIATED', 'RTO_DELIVERED'] } })
        .populate('sellerId', 'shopName')
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean(),
    ]);

    let providerNdr: unknown = null;
    try {
      const sr = getShiprocketProvider(env.SHIPROCKET_MODE);
      if ('getNdrShipments' in sr) {
        providerNdr = await (
          sr as unknown as { getNdrShipments: (c?: string) => Promise<unknown> }
        ).getNdrShipments(req.requestId);
      }
    } catch (e) {
      providerNdr = { unavailableReason: (e as Error).message };
    }

    sendSuccess(res, { ndrShipments, rtoShipments, providerNdr }, 'NDR & RTO overview fetched');
  } catch (err) {
    next(err);
  }
}

export async function adminGetBillingReconciliation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const shipments = await Shipment.find()
      .populate('sellerId', 'shopName')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    const ledger = shipments.map((s) => {
      const quotedPaise = s.quotedChargePaise ?? Math.round((s.shippingQuotation || 0) * 100);
      const actualPaise = s.actualChargePaise ?? quotedPaise;
      const fareAdjustmentPaise = s.fareAdjustmentPaise ?? Math.max(0, actualPaise - quotedPaise);
      const cancellationChargePaise = s.cancellationChargePaise ?? 0;
      const rtoChargePaise =
        s.normalizedStatus === 'RTO_DELIVERED' || s.normalizedStatus === 'RTO_INITIATED'
          ? actualPaise
          : 0;
      return {
        shipmentId: s._id,
        orderRef: s.externalOrderReference,
        provider: s.provider || s.logisticsProvider,
        mode: s.operatingMode,
        status: s.normalizedStatus,
        quotedPaise,
        actualPaise,
        differencePaise: actualPaise - quotedPaise,
        fareAdjustmentPaise,
        rtoChargePaise,
        cancellationChargePaise,
        totalLogisticsExpensePaise: actualPaise + rtoChargePaise + cancellationChargePaise,
      };
    });

    let walletBalance: unknown = null;
    let statement: unknown = null;
    try {
      const sr = getShiprocketProvider(env.SHIPROCKET_MODE);
      if ('getWalletBalance' in sr) {
        walletBalance = await (
          sr as unknown as { getWalletBalance: (c?: string) => Promise<unknown> }
        ).getWalletBalance(req.requestId);
      }
      if ('getBillingStatement' in sr) {
        statement = await (
          sr as unknown as { getBillingStatement: (c?: string) => Promise<unknown> }
        ).getBillingStatement(req.requestId);
      }
    } catch (e) {
      walletBalance = walletBalance ?? { unavailableReason: (e as Error).message };
      statement = statement ?? { unavailableReason: (e as Error).message };
    }

    sendSuccess(res, { ledger, walletBalance, statement }, 'Billing & reconciliation fetched');
  } catch (err) {
    next(err);
  }
}

export async function adminRunWestBengalSuite(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const scenarios = [
      { id: 'A', name: 'Nearby Delivery (Sodepur -> Khardaha)', pickupPincode: '700110', deliveryPincode: '700114' },
      { id: 'B', name: 'Reverse Nearby (Khardaha -> Sodepur)', pickupPincode: '700114', deliveryPincode: '700110' },
      { id: 'C', name: 'Same PIN Delivery (700110 -> 700110)', pickupPincode: '700110', deliveryPincode: '700110' },
      { id: 'D', name: 'Kolkata City (College St -> Park St)', pickupPincode: '700073', deliveryPincode: '700016' },
      { id: 'E', name: 'College St -> Naihati', pickupPincode: '700073', deliveryPincode: '743165' },
      { id: 'F', name: 'Regional (Kolkata -> Krishnanagar)', pickupPincode: '700073', deliveryPincode: '741101' },
      { id: 'G', name: 'Long Distance (Kolkata -> Siliguri)', pickupPincode: '700073', deliveryPincode: '734001' },
    ];

    const results = await Promise.all(
      scenarios.map(async (sc) => {
        const cmp = await compareProvidersDirect({
          pickupPincode: sc.pickupPincode,
          deliveryPincode: sc.deliveryPincode,
          weightKg: 0.5,
          lengthCm: 22,
          breadthCm: 15,
          heightCm: 4,
          declaredValue: 350,
          paymentMethod: 'PREPAID',
          correlationId: req.requestId,
        });
        return { scenarioId: sc.id, name: sc.name, ...cmp };
      })
    );

    sendSuccess(res, { scenarios: results }, 'West Bengal serviceability suite completed');
  } catch (err) {
    next(err);
  }
}

export async function adminTestForwardShipmentWrapper(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const body = req.body || {};
    const requestedMode = body.mode === 'mock' ? 'mock' : env.SHIPROCKET_MODE;
    const sr = getShiprocketProvider(requestedMode);

    if (!('createForwardShipmentWrapper' in sr)) {
      throw new AppError('UNSUPPORTED_OPERATION', 'Forward shipment wrapper not supported by provider', 400);
    }

    const result = await (
      sr as unknown as {
        createForwardShipmentWrapper: (input: Record<string, unknown>) => Promise<unknown>;
      }
    ).createForwardShipmentWrapper({
      externalOrderReference: body.orderId || `BM-WRAP-${Date.now()}`,
      orderDate: body.orderDate || new Date().toISOString().slice(0, 16).replace('T', ' '),
      pickupLocationName: body.pickupLocation || 'CollegeStreet_Primary',
      billingCustomerName: body.billingCustomerName || 'Ayan Paul',
      billingAddress: body.billingAddress || '42 Station Road, Naihati',
      billingCity: body.billingCity || 'Naihati',
      billingPincode: body.billingPincode || '743165',
      billingState: body.billingState || 'West Bengal',
      billingCountry: 'India',
      billingEmail: body.billingEmail || 'buyer@bookmart.example',
      billingPhone: body.billingPhone || '9876543210',
      shippingIsBilling: true,
      orderItems: body.orderItems || [
        { name: 'Pather Panchali', sku: 'BK-001', units: 1, sellingPrice: 350 },
      ],
      paymentMethod: body.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
      shippingCharges: Number(body.shippingCharges ?? 45),
      subTotal: Number(body.subTotal ?? 350),
      parcel: {
        weightKg: Number(body.weightKg ?? 0.5),
        lengthCm: Number(body.lengthCm ?? 22),
        breadthCm: Number(body.breadthCm ?? 15),
        heightCm: Number(body.heightCm ?? 4),
        declaredValue: Number(body.subTotal ?? 350),
      },
      courierId: body.courierId ? Number(body.courierId) : undefined,
      requestPickup: Boolean(body.requestPickup),
      generateLabel: Boolean(body.generateLabel),
      generateManifest: Boolean(body.generateManifest),
      correlationId: req.requestId,
      writeAuthorized: Boolean(body.writeAuthorized),
    });

    sendSuccess(res, { mode: requestedMode, result }, 'Forward shipment wrapper executed');
  } catch (err) {
    next(err);
  }
}

export async function adminTestExchangeOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const body = req.body || {};
    const requestedMode = body.mode === 'mock' ? 'mock' : env.SHIPROCKET_MODE;
    const sr = getShiprocketProvider(requestedMode);

    if (!('createExchangeOrder' in sr)) {
      throw new AppError('UNSUPPORTED_OPERATION', 'Exchange order not supported by provider', 400);
    }

    const result = await (
      sr as unknown as {
        createExchangeOrder: (input: Record<string, unknown>) => Promise<unknown>;
      }
    ).createExchangeOrder({
      exchangeOrderId: body.orderId || `BM-EXC-${Date.now()}`,
      returnOrderId: body.returnOrderId || `BM-RET-${Date.now()}`,
      orderDate: body.orderDate || new Date().toISOString().slice(0, 16).replace('T', ' '),
      sellerPickupLocationId: body.sellerLocationName || 'CollegeStreet_Primary',
      sellerShippingLocationId: body.sellerLocationName || 'CollegeStreet_Primary',
      paymentMethod: body.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
      buyerShippingFirstName: body.buyerPickupName || 'Ayan Paul',
      buyerShippingEmail: body.buyerPickupEmail || 'buyer@bookmart.example',
      buyerShippingAddress: body.buyerPickupAddress || '42 Station Road, Naihati',
      buyerShippingCity: body.buyerPickupCity || 'Naihati',
      buyerShippingState: body.buyerPickupState || 'West Bengal',
      buyerShippingPincode: body.buyerPickupPincode || '743165',
      buyerShippingPhone: body.buyerPickupPhone || '9876543210',
      orderItems: body.orderItems || [
        { name: 'Pather Panchali', sku: 'BK-001', units: 1, sellingPrice: 350 },
      ],
      subTotal: Number(body.subTotal ?? 350),
      parcel: {
        weightKg: Number(body.weightKg ?? 0.5),
        lengthCm: Number(body.lengthCm ?? 22),
        breadthCm: Number(body.breadthCm ?? 15),
        heightCm: Number(body.heightCm ?? 4),
        declaredValue: Number(body.subTotal ?? 350),
      },
      correlationId: req.requestId,
      writeAuthorized: Boolean(body.writeAuthorized),
    });

    sendSuccess(res, { mode: requestedMode, result }, 'Exchange order executed');
  } catch (err) {
    next(err);
  }
}

