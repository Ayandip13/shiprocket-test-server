import mongoose from 'mongoose';
import { Order, OverallOrderStatus } from '../models/Order.js';
import { FulfillmentOrder, IFulfillmentOrder } from '../models/FulfillmentOrder.js';
import { Shipment, IShipment } from '../models/Shipment.js';
import { TrackingEvent } from '../models/TrackingEvent.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { OperationRecord, OperationType } from '../models/OperationRecord.js';
import { getLogisticsProvider } from './logistics/logistics.factory.js';
import { AppError } from '../utils/errors.js';
import { env } from '../config/env.js';

async function claimOperation(
  operationType: OperationType,
  idempotencyKey: string,
  fulfillmentOrderId: mongoose.Types.ObjectId,
  shipmentId?: mongoose.Types.ObjectId
) {
  const existing = await OperationRecord.findOne({ idempotencyKey });
  if (existing) {
    if (existing.status === 'SUCCEEDED') {
      return { alreadySucceeded: true, record: existing };
    }
    if (existing.status === 'RECONCILIATION_REQUIRED') {
      throw new AppError(
        'RECONCILIATION_REQUIRED',
        `Operation ${operationType} previously timed out and requires reconciliation before retrying`,
        409,
        { operationRecordId: existing._id }
      );
    }
    if (existing.status === 'CLAIMED') {
      throw new AppError(
        'DUPLICATE_OPERATION',
        `Operation ${operationType} is already in progress`,
        409
      );
    }
    // FAILED -> allow resuming
    existing.status = 'CLAIMED';
    existing.retryAttempts += 1;
    await existing.save();
    return { alreadySucceeded: false, record: existing };
  }

  const record = await OperationRecord.create({
    operationType,
    idempotencyKey,
    fulfillmentOrderId,
    shipmentId,
    status: 'CLAIMED',
    retryAttempts: 0,
  });
  return { alreadySucceeded: false, record };
}

export async function syncParentOrderStatus(parentOrderId: mongoose.Types.ObjectId): Promise<void> {
  const fulfillments = await FulfillmentOrder.find({ parentOrderId }).lean();
  if (fulfillments.length === 0) return;

  const statuses = fulfillments.map((f) => f.fulfillmentStatus);
  let overallStatus: OverallOrderStatus = 'PLACED';

  const allDelivered = statuses.every((s) => s === 'DELIVERED');
  const someDelivered = statuses.some((s) => s === 'DELIVERED');
  const allCancelled = statuses.every((s) => s === 'CANCELLED');
  const allReturned = statuses.every((s) => s === 'RETURN_COMPLETED' || s === 'RTO_DELIVERED');
  const shippedStates = new Set([
    'PICKED_UP',
    'IN_TRANSIT',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
  ]);
  const allShipped = statuses.every((s) => shippedStates.has(s));
  const someShipped = statuses.some((s) => shippedStates.has(s));
  const allConfirmedOrBeyond = statuses.every((s) => s !== 'ORDER_PLACED');

  if (allCancelled) overallStatus = 'CANCELLED';
  else if (allReturned) overallStatus = 'RETURNED';
  else if (allDelivered) overallStatus = 'DELIVERED';
  else if (someDelivered) overallStatus = 'PARTIALLY_DELIVERED';
  else if (allShipped) overallStatus = 'SHIPPED';
  else if (someShipped) overallStatus = 'PARTIALLY_SHIPPED';
  else if (allConfirmedOrBeyond) overallStatus = 'CONFIRMED';

  await Order.findByIdAndUpdate(parentOrderId, { overallStatus });
}

export async function confirmFulfillmentBySeller(
  fulfillment: IFulfillmentOrder,
  options: {
    verifiedWeightGrams?: number;
    lengthCm?: number;
    breadthCm?: number;
    heightCm?: number;
    correlationId?: string;
    writeAuthorized?: boolean;
  }
) {
  if (fulfillment.fulfillmentStatus !== 'ORDER_PLACED') {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Cannot confirm fulfillment in status ${fulfillment.fulfillmentStatus}`,
      400
    );
  }

  // Update verified parcel details if provided
  if (options.verifiedWeightGrams) {
    fulfillment.packageDetails.weightGrams = options.verifiedWeightGrams;
    fulfillment.packageDetails.weightKg = Math.max(
      0.1,
      Number((options.verifiedWeightGrams / 1000).toFixed(3))
    );
  }
  if (options.lengthCm) fulfillment.packageDetails.lengthCm = options.lengthCm;
  if (options.breadthCm) fulfillment.packageDetails.breadthCm = options.breadthCm;
  if (options.heightCm) fulfillment.packageDetails.heightCm = options.heightCm;
  fulfillment.packageDetails.verifiedBySeller = true;
  fulfillment.sellerConfirmationStatus = 'CONFIRMED';
  fulfillment.fulfillmentStatus = 'SELLER_CONFIRMED';
  await fulfillment.save();

  // Create Shipment record if not already present
  let shipment = await Shipment.findOne({ fulfillmentOrderId: fulfillment._id });
  const provider = getLogisticsProvider();

  if (!shipment) {
    shipment = await Shipment.create({
      fulfillmentOrderId: fulfillment._id,
      parentOrderId: fulfillment.parentOrderId,
      sellerId: fulfillment.sellerId,
      buyerId: fulfillment.buyerId,
      logisticsProvider: provider.providerName,
      operatingMode: provider.mode,
      isSimulated: provider.providerName === 'mock',
      externalOrderReference: fulfillment.fulfillmentNumber,
      expectedCourierId: fulfillment.selectedCourier.courierId,
      expectedCourierName: fulfillment.selectedCourier.courierName,
      shippingQuotation: fulfillment.selectedCourier.shippingCharge,
      estimatedDeliveryDate: fulfillment.selectedCourier.estimatedDeliveryDate,
      normalizedStatus: 'SELLER_CONFIRMED',
      originalProviderStatus: 'CONFIRMED',
      lastSyncedAt: new Date(),
    });
    fulfillment.shipmentId = shipment._id;
    await fulfillment.save();
  }

  await TrackingEvent.create({
    shipmentId: shipment._id,
    eventStatus: 'SELLER_CONFIRMED',
    originalStatus: 'CONFIRMED',
    eventDescription: `Seller confirmed order and verified parcel (${fulfillment.packageDetails.weightKg} kg)`,
    location: `${fulfillment.pickupAddressSnapshot.city}, ${fulfillment.pickupAddressSnapshot.state}`,
    eventTimestamp: new Date(),
    eventSource: 'system',
  });

  await syncParentOrderStatus(fulfillment.parentOrderId);

  // Stage 3: Create External Shipment Order
  await createExternalShipmentOrder(fulfillment, shipment, {
    correlationId: options.correlationId,
    writeAuthorized: options.writeAuthorized,
  });

  // Stage 4: Assign Selected Courier & AWB
  await assignCourierToShipment(fulfillment, shipment, {
    correlationId: options.correlationId,
    writeAuthorized: options.writeAuthorized,
  });

  // Stage 5: Generate Shipping Label
  await generateLabelForShipment(fulfillment, shipment, {
    correlationId: options.correlationId,
    writeAuthorized: options.writeAuthorized,
  });

  const updatedFulfillment = await FulfillmentOrder.findById(fulfillment._id).lean();
  const updatedShipment = await Shipment.findById(shipment._id).lean();
  return { fulfillment: updatedFulfillment, shipment: updatedShipment };
}

export async function createExternalShipmentOrder(
  fulfillment: IFulfillmentOrder,
  shipment: IShipment,
  options: { correlationId?: string; writeAuthorized?: boolean } = {}
): Promise<IShipment> {
  if (shipment.externalOrderId && shipment.externalShipmentId) {
    return shipment;
  }

  const pickupAddress = await PickupAddress.findById(fulfillment.pickupAddressId).lean();
  if (!pickupAddress) {
    throw new AppError(
      'PICKUP_ADDRESS_NOT_ELIGIBLE',
      'Seller pickup address record is missing',
      400
    );
  }
  if (
    env.LOGISTICS_PROVIDER === 'shiprocket' &&
    env.LOGISTICS_MODE === 'live_write' &&
    pickupAddress.registrationStatus !== 'registered'
  ) {
    throw new AppError(
      'PICKUP_ADDRESS_NOT_ELIGIBLE',
      `Pickup address "${pickupAddress.pickupLocationName}" is not registered with Shiprocket. Register it before creating a live shipment.`,
      400
    );
  }

  const opKey = `CREATE_ORDER:${fulfillment.fulfillmentNumber}`;
  const { alreadySucceeded, record } = await claimOperation(
    'CREATE_ORDER',
    opKey,
    fulfillment._id,
    shipment._id
  );
  if (alreadySucceeded) return shipment;

  const provider = getLogisticsProvider({
    provider: shipment.logisticsProvider,
    mode: shipment.operatingMode,
  });

  try {
    const nameParts = fulfillment.deliveryAddressSnapshot.contactName.trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.slice(1).join(' ');

    const created = await provider.createShipmentOrder({
      externalOrderReference: fulfillment.fulfillmentNumber,
      orderDate: new Date().toISOString().slice(0, 16).replace('T', ' '),
      pickupLocationName: pickupAddress.pickupLocationName,
      billingCustomerName: firstName,
      billingLastName: lastName,
      billingAddress: fulfillment.deliveryAddressSnapshot.addressLine1,
      billingAddress2: fulfillment.deliveryAddressSnapshot.addressLine2,
      billingCity: fulfillment.deliveryAddressSnapshot.city,
      billingPincode: fulfillment.deliveryAddressSnapshot.pincode,
      billingState: fulfillment.deliveryAddressSnapshot.state,
      billingCountry: fulfillment.deliveryAddressSnapshot.country || 'India',
      billingEmail: fulfillment.deliveryAddressSnapshot.email || 'buyer@bookmart.example',
      billingPhone: fulfillment.deliveryAddressSnapshot.phone,
      shippingIsBilling: true,
      orderItems: fulfillment.items.map((item) => ({
        name: item.title,
        sku: item.sku,
        units: item.quantity,
        sellingPrice: item.unitPrice,
      })),
      paymentMethod: fulfillment.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
      shippingCharges: fulfillment.selectedCourier.shippingCharge,
      subTotal: fulfillment.subtotal,
      parcel: {
        weightKg: fulfillment.packageDetails.weightKg,
        lengthCm: fulfillment.packageDetails.lengthCm,
        breadthCm: fulfillment.packageDetails.breadthCm,
        heightCm: fulfillment.packageDetails.heightCm,
        declaredValue: fulfillment.packageDetails.declaredValue,
      },
      correlationId: options.correlationId,
      writeAuthorized: options.writeAuthorized,
    });

    shipment.externalOrderId = created.externalOrderId;
    shipment.externalShipmentId = created.externalShipmentId;
    shipment.normalizedStatus = 'SHIPMENT_CREATED';
    shipment.originalProviderStatus = created.originalStatus || 'NEW';
    shipment.errorDetails = undefined;
    shipment.lastSyncedAt = new Date();
    await shipment.save();

    fulfillment.fulfillmentStatus = 'SHIPMENT_CREATED';
    await fulfillment.save();

    record.status = 'SUCCEEDED';
    record.resultSnapshot = {
      externalOrderId: created.externalOrderId,
      externalShipmentId: created.externalShipmentId,
    };
    await record.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'SHIPMENT_CREATED',
      originalStatus: created.originalStatus || 'NEW',
      eventDescription: `External shipment created (${created.externalShipmentId})`,
      location: `${pickupAddress.city} (${pickupAddress.pincode})`,
      eventTimestamp: new Date(),
      eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
    });

    return shipment;
  } catch (err) {
    const appErr = err as AppError;
    if (appErr.code === 'PROVIDER_TIMEOUT') {
      record.status = 'RECONCILIATION_REQUIRED';
      record.reconciliationNotes =
        'Order creation timed out. Reconcile externalOrderReference before retrying.';
    } else {
      record.status = 'FAILED';
    }
    record.lastError = (err as Error).message;
    await record.save();

    shipment.errorDetails = {
      code: appErr.code || 'PROVIDER_ERROR',
      message: (err as Error).message,
      step: 'CREATE_ORDER',
      occurredAt: new Date(),
    };
    await shipment.save();
    throw err;
  }
}

export async function assignCourierToShipment(
  fulfillment: IFulfillmentOrder,
  shipment: IShipment,
  options: { correlationId?: string; writeAuthorized?: boolean } = {}
): Promise<IShipment> {
  if (shipment.awbNumber) return shipment;
  if (!shipment.externalShipmentId) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'Cannot assign courier before external shipment is created',
      400
    );
  }

  const opKey = `ASSIGN_AWB:${fulfillment.fulfillmentNumber}`;
  const { alreadySucceeded, record } = await claimOperation(
    'ASSIGN_AWB',
    opKey,
    fulfillment._id,
    shipment._id
  );
  if (alreadySucceeded) return shipment;

  const provider = getLogisticsProvider({
    provider: shipment.logisticsProvider,
    mode: shipment.operatingMode,
  });

  try {
    const assigned = await provider.assignCourier({
      externalShipmentId: shipment.externalShipmentId,
      courierId: shipment.expectedCourierId ?? fulfillment.selectedCourier.courierId,
      correlationId: options.correlationId,
      writeAuthorized: options.writeAuthorized,
    });

    shipment.awbNumber = assigned.awbNumber;
    shipment.courierId = assigned.courierId;
    shipment.courierName = assigned.courierName;
    shipment.awbAssignedAt = assigned.assignedAt;
    shipment.normalizedStatus = 'AWB_ASSIGNED';
    shipment.originalProviderStatus = 'AWB ASSIGNED';
    shipment.errorDetails = undefined;
    shipment.lastSyncedAt = new Date();
    await shipment.save();

    fulfillment.fulfillmentStatus = 'AWB_ASSIGNED';
    await fulfillment.save();

    record.status = 'SUCCEEDED';
    record.resultSnapshot = {
      awbNumber: assigned.awbNumber,
      courierId: assigned.courierId,
      courierName: assigned.courierName,
    };
    await record.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'AWB_ASSIGNED',
      originalStatus: 'AWB ASSIGNED',
      eventDescription: `Assigned AWB ${assigned.awbNumber} (${assigned.courierName})`,
      location: `${fulfillment.pickupAddressSnapshot.city} (${fulfillment.pickupAddressSnapshot.pincode})`,
      eventTimestamp: new Date(),
      eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
    });

    return shipment;
  } catch (err) {
    const appErr = err as AppError;
    record.status = 'FAILED';
    record.lastError = (err as Error).message;
    await record.save();

    shipment.errorDetails = {
      code: appErr.code || 'PROVIDER_ERROR',
      message: (err as Error).message,
      step: 'ASSIGN_AWB',
      occurredAt: new Date(),
    };
    await shipment.save();
    throw err;
  }
}

export async function generateLabelForShipment(
  fulfillment: IFulfillmentOrder,
  shipment: IShipment,
  options: { correlationId?: string; writeAuthorized?: boolean } = {}
): Promise<IShipment> {
  if (shipment.shippingLabelUrl) return shipment;
  if (!shipment.externalShipmentId || !shipment.awbNumber) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'AWB must be assigned before generating a shipping label',
      400
    );
  }

  const provider = getLogisticsProvider({
    provider: shipment.logisticsProvider,
    mode: shipment.operatingMode,
  });

  const doc = await provider.generateShippingLabel(shipment.externalShipmentId, options);
  shipment.shippingLabelUrl = doc.url;
  shipment.normalizedStatus = 'LABEL_GENERATED';
  shipment.originalProviderStatus = 'LABEL GENERATED';
  shipment.lastSyncedAt = new Date();
  await shipment.save();

  fulfillment.fulfillmentStatus = 'LABEL_GENERATED';
  await fulfillment.save();

  await TrackingEvent.create({
    shipmentId: shipment._id,
    eventStatus: 'LABEL_GENERATED',
    originalStatus: 'LABEL GENERATED',
    eventDescription: 'Shipping label generated for seller printing',
    location: `${fulfillment.pickupAddressSnapshot.city}`,
    eventTimestamp: new Date(),
    eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
  });

  return shipment;
}

export async function markPackageReadyBySeller(
  fulfillment: IFulfillmentOrder,
  shipment: IShipment
): Promise<{ fulfillment: IFulfillmentOrder; shipment: IShipment }> {
  if (!shipment.awbNumber) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'Cannot mark package ready before AWB is assigned',
      400
    );
  }
  if (
    fulfillment.fulfillmentStatus === 'PICKUP_REQUESTED' ||
    fulfillment.fulfillmentStatus === 'PICKUP_SCHEDULED' ||
    fulfillment.fulfillmentStatus === 'DELIVERED'
  ) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `Package is already in status ${fulfillment.fulfillmentStatus}`,
      400
    );
  }

  fulfillment.packageReadyConfirmed = true;
  fulfillment.packageReadyAt = new Date();
  fulfillment.fulfillmentStatus = 'PACKED';
  await fulfillment.save();

  shipment.normalizedStatus = 'PACKED';
  shipment.originalProviderStatus = 'PACKED BY SELLER';
  shipment.lastSyncedAt = new Date();
  await shipment.save();

  await TrackingEvent.create({
    shipmentId: shipment._id,
    eventStatus: 'PACKED',
    originalStatus: 'PACKED',
    eventDescription: 'Seller confirmed book is packed, labeled, and ready for pickup',
    location: `${fulfillment.pickupAddressSnapshot.city} (${fulfillment.pickupAddressSnapshot.pincode})`,
    eventTimestamp: new Date(),
    eventSource: 'system',
  });

  return { fulfillment, shipment };
}

export async function schedulePickupForShipment(
  fulfillment: IFulfillmentOrder,
  shipment: IShipment,
  options: { correlationId?: string; writeAuthorized?: boolean } = {}
): Promise<{ fulfillment: IFulfillmentOrder; shipment: IShipment }> {
  if (!fulfillment.packageReadyConfirmed) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'Seller must mark the package ready before requesting pickup',
      400
    );
  }
  if (!shipment.externalShipmentId || !shipment.awbNumber) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      'Shipment and AWB are required before scheduling pickup',
      400
    );
  }

  const opKey = `SCHEDULE_PICKUP:${fulfillment.fulfillmentNumber}`;
  const { alreadySucceeded, record } = await claimOperation(
    'SCHEDULE_PICKUP',
    opKey,
    fulfillment._id,
    shipment._id
  );
  if (alreadySucceeded) return { fulfillment, shipment };

  const provider = getLogisticsProvider({
    provider: shipment.logisticsProvider,
    mode: shipment.operatingMode,
  });

  try {
    const pickup = await provider.schedulePickup({
      externalShipmentId: shipment.externalShipmentId,
      correlationId: options.correlationId,
      writeAuthorized: options.writeAuthorized,
    });

    shipment.pickupStatus = pickup.pickupStatus;
    shipment.pickupReference = pickup.pickupReference;
    shipment.pickupScheduledDate = pickup.pickupScheduledDate;
    shipment.normalizedStatus = 'PICKUP_SCHEDULED';
    shipment.originalProviderStatus = 'PICKUP SCHEDULED';
    shipment.lastSyncedAt = new Date();
    await shipment.save();

    fulfillment.fulfillmentStatus = 'PICKUP_SCHEDULED';
    await fulfillment.save();

    // Generate manifest & invoice
    const [manifestDoc, invoiceDoc] = await Promise.all([
      provider.generateManifest(shipment.externalShipmentId, options),
      shipment.externalOrderId
        ? provider.generateInvoice(shipment.externalOrderId, options)
        : Promise.resolve(null),
    ]);

    shipment.manifestUrl = manifestDoc.url;
    if (invoiceDoc) shipment.invoiceUrl = invoiceDoc.url;
    await shipment.save();

    record.status = 'SUCCEEDED';
    record.resultSnapshot = {
      pickupReference: pickup.pickupReference,
      pickupScheduledDate: pickup.pickupScheduledDate,
    };
    await record.save();

    await TrackingEvent.create({
      shipmentId: shipment._id,
      eventStatus: 'PICKUP_SCHEDULED',
      originalStatus: 'PICKUP SCHEDULED',
      eventDescription: `Pickup scheduled (Ref: ${pickup.pickupReference || 'N/A'})`,
      location: `${fulfillment.pickupAddressSnapshot.city} (${fulfillment.pickupAddressSnapshot.pincode})`,
      eventTimestamp: new Date(),
      eventSource: shipment.isSimulated ? 'mock_simulation' : 'provider_api',
    });

    await syncParentOrderStatus(fulfillment.parentOrderId);
    return { fulfillment, shipment };
  } catch (err) {
    record.status = 'FAILED';
    record.lastError = (err as Error).message;
    await record.save();
    throw err;
  }
}

