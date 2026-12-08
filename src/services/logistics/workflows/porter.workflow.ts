import { IFulfillmentOrder } from '../../../models/FulfillmentOrder.js';
import { Shipment } from '../../../models/Shipment.js';
import { TrackingEvent } from '../../../models/TrackingEvent.js';
import { PickupAddress } from '../../../models/PickupAddress.js';
import { DeliveryBookingAttempt } from '../../../models/DeliveryBookingAttempt.js';
import { getPorterProvider } from '../core/logistics.registry.js';
import { calculateRouteDistance } from '../geo/distance.service.js';
import { getEffectiveRoutingPolicy } from '../orchestration/delivery-eligibility.service.js';
import { syncParentOrderStatus } from '../../fulfillment.service.js';
import { AppError } from '../../../utils/errors.js';
import { env } from '../../../config/env.js';

export async function acceptPorterFulfillment(fulfillment: IFulfillmentOrder) {
  if (
    fulfillment.fulfillmentStatus !== 'ORDER_PLACED' &&
    fulfillment.fulfillmentStatus !== 'SELLER_CONFIRMATION_PENDING'
  ) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Cannot accept fulfillment in status ${fulfillment.fulfillmentStatus}`,
      400
    );
  }
  fulfillment.sellerConfirmationStatus = 'CONFIRMED';
  fulfillment.fulfillmentStatus = 'SELLER_CONFIRMED';
  await fulfillment.save();
  await syncParentOrderStatus(fulfillment.parentOrderId);
  return fulfillment;
}

export async function rejectPorterFulfillment(fulfillment: IFulfillmentOrder, reason: string) {
  if (
    fulfillment.fulfillmentStatus !== 'ORDER_PLACED' &&
    fulfillment.fulfillmentStatus !== 'SELLER_CONFIRMATION_PENDING'
  ) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Cannot reject fulfillment in status ${fulfillment.fulfillmentStatus}`,
      400
    );
  }
  fulfillment.sellerConfirmationStatus = 'REJECTED';
  fulfillment.sellerRejectionReason = reason;
  fulfillment.fulfillmentStatus = 'CANCELLED';
  await fulfillment.save();
  await syncParentOrderStatus(fulfillment.parentOrderId);
  return fulfillment;
}

export async function startPreparingPorterFulfillment(fulfillment: IFulfillmentOrder) {
  if (fulfillment.fulfillmentStatus !== 'SELLER_CONFIRMED') {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Seller must accept the order before preparing (${fulfillment.fulfillmentStatus})`,
      400
    );
  }
  fulfillment.sellerConfirmationStatus = 'PREPARING';
  fulfillment.fulfillmentStatus = 'PACKAGE_PREPARING';
  await fulfillment.save();
  return fulfillment;
}

export async function markPorterPackageReady(
  fulfillment: IFulfillmentOrder,
  verifiedWeightGrams?: number
) {
  if (
    fulfillment.fulfillmentStatus !== 'SELLER_CONFIRMED' &&
    fulfillment.fulfillmentStatus !== 'PACKAGE_PREPARING'
  ) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Cannot mark package ready from status ${fulfillment.fulfillmentStatus}`,
      400
    );
  }
  if (verifiedWeightGrams) {
    fulfillment.packageDetails.weightGrams = verifiedWeightGrams;
    fulfillment.packageDetails.weightKg = Math.max(
      0.1,
      Number((verifiedWeightGrams / 1000).toFixed(3))
    );
  }
  fulfillment.packageDetails.verifiedBySeller = true;
  fulfillment.packageReadyConfirmed = true;
  fulfillment.packageReadyAt = new Date();
  fulfillment.fulfillmentStatus = 'PACKAGE_READY';
  await fulfillment.save();
  return fulfillment;
}

export async function dispatchPorterBooking(
  fulfillment: IFulfillmentOrder,
  options: {
    correlationId?: string;
    writeAuthorized?: boolean;
    approveFareChange?: boolean;
  } = {}
) {
  // Prevent duplicate active bookings first
  const existingShipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
  if (existingShipment && existingShipment.providerBookingId) {
    throw new AppError(
      'DUPLICATE_OPERATION',
      `Active Porter booking ${existingShipment.providerBookingId} already exists for this fulfillment`,
      409
    );
  }

  // Enforce seller readiness before dispatching on-demand Porter driver
  if (!fulfillment.packageReadyConfirmed || fulfillment.fulfillmentStatus !== 'PACKAGE_READY') {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'Seller must mark the package ready (PACKAGE_READY) before dispatching a Porter booking',
      400
    );
  }

  const attemptKey = `PORTER_BOOKING:${fulfillment.fulfillmentNumber}`;
  const existingAttempt = await DeliveryBookingAttempt.findOne({ idempotencyKey: attemptKey });
  if (existingAttempt?.attemptStatus === 'RECONCILIATION_REQUIRED') {
    throw new AppError(
      'RECONCILIATION_REQUIRED',
      'Previous Porter booking timed out and requires reconciliation before retrying or switching providers',
      409
    );
  }
  if (existingAttempt?.attemptStatus === 'SUCCEEDED') {
    return { fulfillment, shipment: existingShipment, deduplicated: true };
  }

  const pickup = await PickupAddress.findById(fulfillment.pickupAddressId).lean();
  if (!pickup || typeof pickup.latitude !== 'number' || typeof pickup.longitude !== 'number') {
    throw new AppError(
      'PICKUP_ADDRESS_NOT_ELIGIBLE',
      'Verified pickup coordinates are required for Porter booking',
      400
    );
  }

  const dropLat = (fulfillment.deliveryAddressSnapshot as { latitude?: number }).latitude;
  const dropLng = (fulfillment.deliveryAddressSnapshot as { longitude?: number }).longitude;
  if (typeof dropLat !== 'number' || typeof dropLng !== 'number') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Verified delivery coordinates are required for Porter booking',
      400
    );
  }

  const porterProvider = getPorterProvider();
  const policy = await getEffectiveRoutingPolicy();
  const quotedPaise =
    fulfillment.quotedShippingChargePaise ??
    Math.round(fulfillment.selectedCourier.shippingCharge * 100);

  const attempt =
    existingAttempt ||
    (await DeliveryBookingAttempt.create({
      fulfillmentOrderId: fulfillment._id,
      provider: 'porter',
      operation: 'CREATE_BOOKING',
      idempotencyKey: attemptKey,
      attemptStatus: 'STARTED',
      quotedChargePaise: quotedPaise,
    }));

  try {
    // Stage 2: Revalidate quotation before booking using actual route distance
    const dist = calculateRouteDistance({
      pickupCoords: { latitude: pickup.latitude, longitude: pickup.longitude },
      dropCoords: { latitude: dropLat, longitude: dropLng },
      pickupPincode: pickup.pincode,
      deliveryPincode: fulfillment.deliveryAddressSnapshot.pincode,
      allowMockOverride: env.PORTER_MODE === 'mock',
    });

    const freshQuote = await porterProvider.getQuote({
      pickup: {
        addressLine1: pickup.addressLine1,
        city: pickup.city,
        pincode: pickup.pincode,
        latitude: pickup.latitude,
        longitude: pickup.longitude,
      },
      drop: {
        addressLine1: fulfillment.deliveryAddressSnapshot.addressLine1,
        city: fulfillment.deliveryAddressSnapshot.city,
        pincode: fulfillment.deliveryAddressSnapshot.pincode,
        latitude: dropLat,
        longitude: dropLng,
      },
      distanceKm: dist.distanceKm ?? 5,
      estimatedTravelMinutes: dist.estimatedTravelMinutes ?? 25,
      weightKg: fulfillment.packageDetails.weightKg,
      declaredValueInr: fulfillment.packageDetails.declaredValue,
      cod: fulfillment.paymentMethod === 'COD',
      correlationId: options.correlationId,
    });

    const fareDelta = freshQuote.estimatedChargePaise - quotedPaise;
    attempt.revalidatedChargePaise = freshQuote.estimatedChargePaise;

    if (fareDelta > policy.fareAdjustmentTolerancePaise && !options.approveFareChange) {
      attempt.attemptStatus = 'FAILED';
      attempt.errorCategory = 'PRICE_CHANGED';
      attempt.errorMessage = `Porter fare increased by ₹${(fareDelta / 100).toFixed(2)} (from ₹${(quotedPaise / 100).toFixed(2)} to ₹${(freshQuote.estimatedChargePaise / 100).toFixed(2)}). Approval required.`;
      await attempt.save();
      fulfillment.fulfillmentStatus = 'QUOTE_REVALIDATION_REQUIRED';
      await fulfillment.save();

      throw new AppError(
        'PRICE_CHANGED',
        attempt.errorMessage,
        409,
        {
          quotedChargePaise: quotedPaise,
          newChargePaise: freshQuote.estimatedChargePaise,
          fareDeltaPaise: fareDelta,
        }
      );
    }

    // Stage 3: Create authorized Porter booking
    const booking = await porterProvider.createBooking({
      externalOrderReference: fulfillment.fulfillmentNumber,
      quoteRef: freshQuote.quoteRef,
      pickup: {
        contactName: pickup.contactName,
        phone: pickup.phone,
        addressLine1: pickup.addressLine1,
        city: pickup.city,
        pincode: pickup.pincode,
        latitude: pickup.latitude,
        longitude: pickup.longitude,
      },
      drop: {
        contactName: fulfillment.deliveryAddressSnapshot.contactName,
        phone: fulfillment.deliveryAddressSnapshot.phone,
        addressLine1: fulfillment.deliveryAddressSnapshot.addressLine1,
        city: fulfillment.deliveryAddressSnapshot.city,
        pincode: fulfillment.deliveryAddressSnapshot.pincode,
        latitude: dropLat,
        longitude: dropLng,
      },
      parcelDescription: fulfillment.items.map((i) => `${i.title} x${i.quantity}`).join(', '),
      weightKg: fulfillment.packageDetails.weightKg,
      declaredValueInr: fulfillment.packageDetails.declaredValue,
      quotedChargePaise: freshQuote.estimatedChargePaise,
      correlationId: options.correlationId,
      writeAuthorized: options.writeAuthorized,
    });

    const shipment =
      existingShipment ||
      new Shipment({
        fulfillmentOrderId: fulfillment._id,
        parentOrderId: fulfillment.parentOrderId,
        sellerId: fulfillment.sellerId,
        buyerId: fulfillment.buyerId,
        logisticsProvider: 'porter',
        provider: 'porter',
        operatingMode: env.PORTER_MODE,
        executionMode: env.PORTER_MODE,
        isSimulated: booking.isMock,
        externalOrderReference: fulfillment.fulfillmentNumber,
        shippingQuotation: Math.round(freshQuote.estimatedChargePaise / 100),
      });

    shipment.provider = 'porter';
    shipment.logisticsProvider = 'porter';
    shipment.providerBookingId = booking.providerBookingId;
    shipment.providerQuoteReference = freshQuote.quoteRef;
    shipment.serviceType = 'HYPERLOCAL_EXPRESS';
    shipment.vehicleType = booking.vehicleType;
    shipment.trackingUrl = booking.trackingUrl;
    shipment.driverAssignmentStatus = 'PENDING_DRIVER';
    shipment.estimatedPickupAt = booking.estimatedPickupAt;
    shipment.estimatedDeliveryAt = booking.estimatedDeliveryAt;
    shipment.bookedAt = new Date();
    shipment.quotedChargePaise = quotedPaise;
    shipment.actualChargePaise = booking.estimatedChargePaise;
    shipment.fareAdjustmentPaise = Math.max(0, fareDelta);
    shipment.normalizedStatus = booking.status;
    shipment.originalProviderStatus = booking.originalStatus;
    shipment.lastSyncedAt = new Date();
    await shipment.save();

    fulfillment.shipmentId = shipment._id;
    fulfillment.fulfillmentStatus = booking.status;
    await fulfillment.save();

    attempt.shipmentId = shipment._id;
    attempt.attemptStatus = 'SUCCEEDED';
    attempt.externalReference = booking.providerBookingId;
    await attempt.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: booking.status,
      originalStatus: booking.originalStatus,
      eventDescription: `Porter Two-Wheeler booking created (${booking.providerBookingId})`,
      location: `${pickup.city} (${pickup.pincode})`,
      eventTimestamp: new Date(),
      eventSource: booking.isMock ? 'mock_simulation' : 'provider_api',
    });

    await syncParentOrderStatus(fulfillment.parentOrderId);
    return { fulfillment, shipment, deduplicated: false };
  } catch (err) {
    const appErr = err as AppError;
    if (appErr.code !== 'PRICE_CHANGED') {
      if (appErr.code === 'PROVIDER_TIMEOUT') {
        attempt.attemptStatus = 'RECONCILIATION_REQUIRED';
        attempt.reconciliationStatus = 'PENDING';
      } else {
        attempt.attemptStatus = 'FAILED';
      }
      attempt.errorCategory = appErr.code || 'PROVIDER_ERROR';
      attempt.errorMessage = (err as Error).message;
      attempt.retryCount += 1;
      await attempt.save();

      if (appErr.code !== 'LIVE_WRITES_DISABLED') {
        fulfillment.fulfillmentStatus = 'BOOKING_FAILED';
        await fulfillment.save();
      }
    }
    throw err;
  }
}

export async function cancelPorterBookingForShipment(
  fulfillment: IFulfillmentOrder,
  reason = 'Cancelled',
  options: { correlationId?: string; writeAuthorized?: boolean } = {}
) {
  const shipment = fulfillment.shipmentId ? await Shipment.findById(fulfillment.shipmentId) : null;
  if (shipment && shipment.providerBookingId) {
    const porter = getPorterProvider();
    const res = await porter.cancelBooking(shipment.providerBookingId, reason, options);
    shipment.normalizedStatus = 'CANCELLED';
    shipment.originalProviderStatus = 'CANCELLED';
    shipment.cancellationChargePaise = res.cancellationChargePaise;
    shipment.lastSyncedAt = new Date();
    await shipment.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'CANCELLED',
      originalStatus: 'CANCELLED',
      eventDescription: `Porter booking cancelled: ${reason}`,
      location: fulfillment.pickupAddressSnapshot.city,
      eventTimestamp: new Date(),
      eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
    });
  }

  fulfillment.fulfillmentStatus = 'CANCELLED';
  await fulfillment.save();
  await syncParentOrderStatus(fulfillment.parentOrderId);
  return { cancelled: true };
}
