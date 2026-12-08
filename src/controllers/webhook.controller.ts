import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { env } from '../config/env.js';
import { WebhookEvent } from '../models/WebhookEvent.js';
import { Shipment } from '../models/Shipment.js';
import { FulfillmentOrder } from '../models/FulfillmentOrder.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { mapShiprocketStatus, shouldAcceptStatusTransition } from '../services/logistics/statusMapper.js';
import { syncParentOrderStatus } from '../services/fulfillment.service.js';
import { redactSensitiveData } from '../utils/redact.js';
import { AppError } from '../utils/errors.js';

export async function processWebhookPayload(
  payload: Record<string, unknown>,
  provider: 'mock' | 'shiprocket' | 'porter' = 'shiprocket'
) {
  const awb = typeof payload.awb === 'string' ? payload.awb : undefined;
  const srOrderId = payload.sr_order_id ? String(payload.sr_order_id) : undefined;
  const orderRef = typeof payload.order_id === 'string' ? payload.order_id : undefined;
  const statusText =
    (payload.current_status as string) ||
    (payload.shipment_status as string) ||
    (payload.event as string) ||
    '';
  const statusId =
    (payload.current_status_id as number | string | undefined) ??
    (payload.shipment_status_id as number | string | undefined);
  const timestampRaw = (payload.current_timestamp as string) || '';

  const dedupInput = `${provider}|${awb || ''}|${srOrderId || ''}|${statusText}|${statusId || ''}|${timestampRaw}`;
  const dedupHash = crypto.createHash('sha256').update(dedupInput).digest('hex');

  const existing = await WebhookEvent.findOne({ dedupHash });
  if (existing) {
    return { status: 'ignored_duplicate' as const, event: existing };
  }

  const redactedPayload = redactSensitiveData(payload) as Record<string, unknown>;
  const webhookEvent = await WebhookEvent.create({
    provider,
    dedupHash,
    awbNumber: awb,
    externalShipmentId: srOrderId,
    redactedPayload,
    processingStatus: 'received',
    receivedAt: new Date(),
  });

  try {
    const shipmentQuery: Record<string, unknown>[] = [];
    if (awb) shipmentQuery.push({ awbNumber: awb });
    if (srOrderId) shipmentQuery.push({ externalOrderId: srOrderId });
    if (orderRef) shipmentQuery.push({ externalOrderReference: orderRef });

    const shipment =
      shipmentQuery.length > 0 ? await Shipment.findOne({ $or: shipmentQuery }) : null;

    if (!shipment) {
      webhookEvent.processingStatus = 'failed';
      webhookEvent.processingError = 'No matching shipment found for webhook identifiers';
      webhookEvent.processedAt = new Date();
      await webhookEvent.save();
      return { status: 'failed' as const, event: webhookEvent };
    }

    const normalized = mapShiprocketStatus(statusText, statusId);
    webhookEvent.associatedShipmentId = shipment._id;
    webhookEvent.normalizedStatus = normalized;

    const eventTime = timestampRaw && !Number.isNaN(Date.parse(timestampRaw))
      ? new Date(timestampRaw)
      : new Date();

    const accepted = shouldAcceptStatusTransition(shipment.normalizedStatus, normalized);

    if (accepted) {
      shipment.normalizedStatus = normalized;
      shipment.originalProviderStatus = statusText;
      shipment.originalProviderStatusCode = statusId;
      shipment.lastSyncedAt = new Date();
      if (normalized === 'DELIVERED') {
        shipment.actualDeliveryDate = eventTime;
      }
      await shipment.save();

      await FulfillmentOrder.findByIdAndUpdate(shipment.fulfillmentOrderId, {
        fulfillmentStatus: normalized,
      });
      await syncParentOrderStatus(shipment.parentOrderId);
    }

    await TrackingEvent.create({
      shipmentId: shipment._id,
      providerEventId: dedupHash.slice(0, 16),
      eventStatus: normalized,
      originalStatus: statusText,
      eventDescription: accepted
        ? `Webhook update: ${statusText || normalized}`
        : `Ignored out-of-order/duplicate status: ${statusText || normalized}`,
      location: typeof payload.location === 'string' ? payload.location : '',
      eventTimestamp: eventTime,
      eventSource: 'webhook',
      dedupHash: `TE:${dedupHash}`,
    });

    webhookEvent.processingStatus = 'processed';
    webhookEvent.processedAt = new Date();
    await webhookEvent.save();

    return { status: 'processed' as const, event: webhookEvent, accepted };
  } catch (err) {
    webhookEvent.processingStatus = 'failed';
    webhookEvent.processingError = (err as Error).message;
    webhookEvent.processedAt = new Date();
    await webhookEvent.save();
    return { status: 'failed' as const, event: webhookEvent };
  }
}

export async function receivePorterWebhook(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Only allow live Porter webhooks when PORTER_WEBHOOK_SECRET is configured and verified
    if (env.PORTER_MODE !== 'mock') {
      if (!env.PORTER_WEBHOOK_SECRET) {
        throw new AppError(
          'UNSUPPORTED_OPERATION',
          'Live Porter webhook verification secret is not configured',
          501
        );
      }
      const providedKey = req.headers['x-api-key'] || req.headers['x-porter-signature'];
      if (providedKey !== env.PORTER_WEBHOOK_SECRET) {
        throw new AppError('UNAUTHORIZED', 'Invalid Porter webhook authentication', 401);
      }
    }

    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AppError('VALIDATION_ERROR', 'Webhook payload must be a JSON object', 400);
    }

    const bookingId =
      (payload.order_id as string) ||
      (payload.booking_id as string) ||
      (payload.providerBookingId as string) ||
      '';
    const statusText = (payload.status as string) || (payload.event as string) || '';
    const timestampRaw = (payload.timestamp as string) || (payload.event_timestamp as string) || '';

    const dedupInput = `porter|${bookingId}|${statusText}|${timestampRaw}`;
    const dedupHash = crypto.createHash('sha256').update(dedupInput).digest('hex');

    const existing = await WebhookEvent.findOne({ dedupHash });
    if (existing) {
      res.status(200).json({
        success: true,
        data: { processingStatus: 'ignored_duplicate', webhookEventId: existing._id },
        message: 'Duplicate Porter webhook ignored',
      });
      return;
    }

    const redactedPayload = redactSensitiveData(payload) as Record<string, unknown>;
    const webhookEvent = await WebhookEvent.create({
      provider: 'porter',
      dedupHash,
      providerBookingId: bookingId,
      redactedPayload,
      processingStatus: 'received',
      receivedAt: new Date(),
    });

    const shipment = bookingId ? await Shipment.findOne({ providerBookingId: bookingId }) : null;
    if (!shipment) {
      webhookEvent.processingStatus = 'failed';
      webhookEvent.processingError = `No Porter shipment found for booking ID ${bookingId}`;
      webhookEvent.processedAt = new Date();
      await webhookEvent.save();
      res.status(200).json({
        success: true,
        data: { processingStatus: 'failed', webhookEventId: webhookEvent._id },
        message: 'Webhook received (booking not matched)',
      });
      return;
    }

    const porterStatusMap: Record<string, import('../types/logistics.js').NormalizedShipmentStatus> = {
      OPEN: 'BOOKING_CREATED',
      ACCEPTED: 'DRIVER_ASSIGNED',
      DRIVER_ASSIGNED: 'DRIVER_ASSIGNED',
      EN_ROUTE_TO_PICKUP: 'DRIVER_EN_ROUTE_TO_PICKUP',
      ARRIVED_AT_PICKUP: 'DRIVER_ARRIVED_AT_PICKUP',
      LIVE: 'IN_TRANSIT',
      PICKED_UP: 'PICKED_UP',
      IN_TRANSIT: 'IN_TRANSIT',
      ENDED: 'DELIVERED',
      DELIVERED: 'DELIVERED',
      CANCELLED: 'CANCELLED',
    };

    const normalized = porterStatusMap[statusText.toUpperCase()] || 'UNKNOWN_PROVIDER_STATUS';
    const eventTime =
      timestampRaw && !Number.isNaN(Date.parse(timestampRaw)) ? new Date(timestampRaw) : new Date();
    const accepted = shouldAcceptStatusTransition(shipment.normalizedStatus, normalized);

    if (accepted) {
      shipment.normalizedStatus = normalized;
      shipment.originalProviderStatus = statusText;
      shipment.lastSyncedAt = new Date();
      if (normalized === 'PICKED_UP') shipment.pickedUpAt = eventTime;
      if (normalized === 'DELIVERED') {
        shipment.deliveredAt = eventTime;
        shipment.actualDeliveryDate = eventTime;
      }
      await shipment.save();

      await FulfillmentOrder.findByIdAndUpdate(shipment.fulfillmentOrderId, {
        fulfillmentStatus: normalized,
      });
      await syncParentOrderStatus(shipment.parentOrderId);
    }

    await TrackingEvent.create({
      shipmentId: shipment._id,
      providerEventId: dedupHash.slice(0, 16),
      eventStatus: normalized,
      originalStatus: statusText,
      eventDescription: accepted
        ? `Porter webhook: ${statusText}`
        : `Ignored out-of-order Porter status: ${statusText}`,
      location: typeof payload.location === 'string' ? payload.location : '',
      eventTimestamp: eventTime,
      eventSource: 'webhook',
      dedupHash: `TE:${dedupHash}`,
    });

    webhookEvent.associatedShipmentId = shipment._id;
    webhookEvent.normalizedStatus = normalized;
    webhookEvent.processingStatus = 'processed';
    webhookEvent.processedAt = new Date();
    await webhookEvent.save();

    res.status(200).json({
      success: true,
      data: { processingStatus: 'processed', webhookEventId: webhookEvent._id, accepted },
      message: 'Porter webhook processed',
    });
  } catch (err) {
    next(err);
  }
}

export async function receiveShiprocketWebhook(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Shiprocket passes the configured webhook secret in x-api-key header
    if (env.SHIPROCKET_WEBHOOK_SECRET) {
      const providedKey = req.headers['x-api-key'];
      if (providedKey !== env.SHIPROCKET_WEBHOOK_SECRET) {
        throw new AppError('UNAUTHORIZED', 'Invalid webhook x-api-key', 401);
      }
    }

    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AppError('VALIDATION_ERROR', 'Webhook payload must be a JSON object', 400);
    }

    const result = await processWebhookPayload(
      payload as Record<string, unknown>,
      env.LOGISTICS_PROVIDER
    );

    res.status(200).json({
      success: true,
      data: {
        processingStatus: result.status,
        webhookEventId: result.event._id,
      },
      message: 'Webhook received',
    });
  } catch (err) {
    next(err);
  }
}

