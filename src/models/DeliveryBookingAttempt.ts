import mongoose, { Schema, Document } from 'mongoose';

export interface IDeliveryBookingAttempt extends Document {
  fulfillmentOrderId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  provider: 'shiprocket' | 'porter';
  operation: 'CREATE_BOOKING' | 'REVALIDATE_QUOTE' | 'CANCEL_BOOKING' | 'SWITCH_PROVIDER';
  idempotencyKey: string;
  attemptStatus: 'STARTED' | 'SUCCEEDED' | 'FAILED' | 'RECONCILIATION_REQUIRED';
  externalReference?: string;
  quotedChargePaise?: number;
  revalidatedChargePaise?: number;
  errorCategory?: string;
  errorMessage?: string;
  retryCount: number;
  reconciliationStatus: 'NONE' | 'PENDING' | 'RESOLVED';
  createdAt: Date;
  updatedAt: Date;
}

const deliveryBookingAttemptSchema = new Schema<IDeliveryBookingAttempt>(
  {
    fulfillmentOrderId: {
      type: Schema.Types.ObjectId,
      ref: 'FulfillmentOrder',
      required: true,
      index: true,
    },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', index: true },
    provider: { type: String, enum: ['shiprocket', 'porter'], required: true, index: true },
    operation: {
      type: String,
      enum: ['CREATE_BOOKING', 'REVALIDATE_QUOTE', 'CANCEL_BOOKING', 'SWITCH_PROVIDER'],
      required: true,
    },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    attemptStatus: {
      type: String,
      enum: ['STARTED', 'SUCCEEDED', 'FAILED', 'RECONCILIATION_REQUIRED'],
      default: 'STARTED',
      index: true,
    },
    externalReference: { type: String },
    quotedChargePaise: { type: Number },
    revalidatedChargePaise: { type: Number },
    errorCategory: { type: String },
    errorMessage: { type: String },
    retryCount: { type: Number, default: 0 },
    reconciliationStatus: {
      type: String,
      enum: ['NONE', 'PENDING', 'RESOLVED'],
      default: 'NONE',
    },
  },
  { timestamps: true }
);

export const DeliveryBookingAttempt = mongoose.model<IDeliveryBookingAttempt>(
  'DeliveryBookingAttempt',
  deliveryBookingAttemptSchema
);

