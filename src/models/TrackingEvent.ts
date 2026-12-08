import mongoose, { Schema, Document } from 'mongoose';
import { NormalizedShipmentStatus, SHIPMENT_STATUSES } from '../types/logistics.js';

export interface ITrackingEvent extends Document {
  shipmentId: mongoose.Types.ObjectId;
  providerEventId?: string;
  eventStatus: NormalizedShipmentStatus;
  originalStatus?: string;
  eventDescription: string;
  location: string;
  eventTimestamp: Date;
  receivedTimestamp: Date;
  eventSource: 'provider_api' | 'webhook' | 'mock_simulation' | 'system';
  dedupHash?: string;
}

const trackingEventSchema = new Schema<ITrackingEvent>(
  {
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: true, index: true },
    providerEventId: { type: String },
    eventStatus: { type: String, enum: SHIPMENT_STATUSES, required: true },
    originalStatus: { type: String },
    eventDescription: { type: String, required: true },
    location: { type: String, default: '' },
    eventTimestamp: { type: Date, required: true, index: true },
    receivedTimestamp: { type: Date, default: Date.now },
    eventSource: {
      type: String,
      enum: ['provider_api', 'webhook', 'mock_simulation', 'system'],
      required: true,
    },
    dedupHash: { type: String, unique: true, sparse: true },
  },
  { timestamps: true }
);

export const TrackingEvent = mongoose.model<ITrackingEvent>('TrackingEvent', trackingEventSchema);

