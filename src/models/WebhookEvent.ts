import mongoose, { Schema, Document } from 'mongoose';
import { NormalizedShipmentStatus, SHIPMENT_STATUSES } from '../types/logistics.js';

export interface IWebhookEvent extends Document {
  provider: 'mock' | 'shiprocket' | 'porter';
  dedupHash: string;
  awbNumber?: string;
  providerBookingId?: string;
  externalShipmentId?: string;
  redactedPayload: Record<string, unknown>;
  processingStatus: 'received' | 'processed' | 'ignored_duplicate' | 'failed';
  receivedAt: Date;
  processedAt?: Date;
  associatedShipmentId?: mongoose.Types.ObjectId;
  normalizedStatus?: NormalizedShipmentStatus;
  processingError?: string;
}

const webhookEventSchema = new Schema<IWebhookEvent>(
  {
    provider: { type: String, enum: ['mock', 'shiprocket', 'porter'], required: true },
    dedupHash: { type: String, required: true, unique: true, index: true },
    awbNumber: { type: String, index: true },
    providerBookingId: { type: String, index: true },
    externalShipmentId: { type: String },
    redactedPayload: { type: Schema.Types.Mixed, required: true },
    processingStatus: {
      type: String,
      enum: ['received', 'processed', 'ignored_duplicate', 'failed'],
      default: 'received',
      index: true,
    },
    receivedAt: { type: Date, default: Date.now, index: true },
    processedAt: { type: Date },
    associatedShipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment' },
    normalizedStatus: { type: String, enum: SHIPMENT_STATUSES },
    processingError: { type: String },
  },
  { timestamps: true }
);

export const WebhookEvent = mongoose.model<IWebhookEvent>('WebhookEvent', webhookEventSchema);

