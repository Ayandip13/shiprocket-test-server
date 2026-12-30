import mongoose, { Schema, Document } from 'mongoose';
import { NormalizedShipmentStatus, OperatingMode, ProviderName, SHIPMENT_STATUSES } from '../types/logistics.js';

export interface IShipment extends Document {
  fulfillmentOrderId: mongoose.Types.ObjectId;
  parentOrderId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  buyerId: mongoose.Types.ObjectId;
  logisticsProvider: ProviderName;
  provider?: 'shiprocket' | 'porter' | 'shiprocket_quick';
  bookingChannel?: string;
  operatingMode: OperatingMode;
  executionMode?: OperatingMode;
  isSimulated: boolean;
  externalOrderReference: string;
  externalOrderId?: string;
  externalShipmentId?: string;
  providerBookingId?: string;
  providerQuoteReference?: string;
  serviceType?: string;
  vehicleType?: string;
  courierId?: number;
  courierName?: string;
  expectedCourierId?: number;
  expectedCourierName?: string;
  awbNumber?: string;
  awbAssignedAt?: Date;
  driverAssignmentStatus?: string;
  driverInfo?: {
    name?: string;
    phone?: string;
    vehicleNumber?: string;
    assignedAt?: Date;
  };
  estimatedPickupAt?: Date;
  estimatedDeliveryAt?: Date;
  bookedAt?: Date;
  pickedUpAt?: Date;
  deliveredAt?: Date;
  quotedChargePaise?: number;
  actualChargePaise?: number;
  fareAdjustmentPaise?: number;
  cancellationChargePaise?: number;
  shippingQuotation: number;
  estimatedDeliveryDate?: string;
  actualDeliveryDate?: Date;
  pickupStatus: 'NOT_REQUESTED' | 'REQUESTED' | 'SCHEDULED' | 'PICKED_UP' | 'FAILED';
  pickupReference?: string;
  pickupScheduledDate?: string;
  trackingUrl?: string;
  shippingLabelUrl?: string;
  manifestUrl?: string;
  invoiceUrl?: string;
  normalizedStatus: NormalizedShipmentStatus;
  originalProviderStatus?: string;
  originalProviderStatusCode?: string | number;
  lastSyncedAt?: Date;
  errorDetails?: {
    code: string;
    message: string;
    step: string;
    occurredAt: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const shipmentSchema = new Schema<IShipment>(
  {
    fulfillmentOrderId: {
      type: Schema.Types.ObjectId,
      ref: 'FulfillmentOrder',
      required: true,
      unique: true,
      index: true,
    },
    parentOrderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    logisticsProvider: { type: String, enum: ['mock', 'shiprocket', 'porter', 'shiprocket_quick'], required: true, index: true },
    provider: { type: String, enum: ['shiprocket', 'porter', 'shiprocket_quick'], index: true },
    bookingChannel: { type: String },
    operatingMode: { type: String, enum: ['mock', 'live_readonly', 'live_write'], required: true },
    executionMode: { type: String, enum: ['mock', 'live_readonly', 'live_write'] },
    isSimulated: { type: Boolean, required: true, default: true },
    externalOrderReference: { type: String, required: true, unique: true, index: true },
    externalOrderId: { type: String, index: true },
    externalShipmentId: { type: String, index: true },
    providerBookingId: { type: String, sparse: true, index: true },
    providerQuoteReference: { type: String },
    serviceType: { type: String },
    vehicleType: { type: String },
    courierId: { type: Number },
    courierName: { type: String },
    expectedCourierId: { type: Number },
    expectedCourierName: { type: String },
    awbNumber: { type: String, sparse: true, index: true },
    awbAssignedAt: { type: Date },
    driverAssignmentStatus: { type: String },
    driverInfo: {
      name: String,
      phone: String,
      vehicleNumber: String,
      assignedAt: Date,
    },
    estimatedPickupAt: { type: Date },
    estimatedDeliveryAt: { type: Date },
    bookedAt: { type: Date },
    pickedUpAt: { type: Date },
    deliveredAt: { type: Date },
    quotedChargePaise: { type: Number },
    actualChargePaise: { type: Number },
    fareAdjustmentPaise: { type: Number },
    cancellationChargePaise: { type: Number },
    shippingQuotation: { type: Number, required: true },
    estimatedDeliveryDate: { type: String },
    actualDeliveryDate: { type: Date },
    pickupStatus: {
      type: String,
      enum: ['NOT_REQUESTED', 'REQUESTED', 'SCHEDULED', 'PICKED_UP', 'FAILED'],
      default: 'NOT_REQUESTED',
    },
    pickupReference: { type: String },
    pickupScheduledDate: { type: String },
    trackingUrl: { type: String },
    shippingLabelUrl: { type: String },
    manifestUrl: { type: String },
    invoiceUrl: { type: String },
    normalizedStatus: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'ORDER_PLACED',
      index: true,
    },
    originalProviderStatus: { type: String },
    originalProviderStatusCode: { type: Schema.Types.Mixed },
    lastSyncedAt: { type: Date },
    errorDetails: {
      code: String,
      message: String,
      step: String,
      occurredAt: Date,
    },
  },
  { timestamps: true }
);

export const Shipment = mongoose.model<IShipment>('Shipment', shipmentSchema);

