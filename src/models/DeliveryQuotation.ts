import mongoose, { Schema, Document } from 'mongoose';
import { DistanceSource, OperatingMode } from '../types/logistics.js';

export interface INormalizedDeliveryOptionDoc {
  quoteId: string;
  provider: 'shiprocket' | 'porter' | 'shiprocket_quick';
  bookingChannel?: 'SHIPROCKET_STANDARD' | 'SHIPROCKET_NATIVE_HYPERLOCAL' | 'SHIPROCKET_QUICK' | 'PORTER_DIRECT';
  serviceCategory?: string;
  serviceType: 'HYPERLOCAL_EXPRESS' | 'STANDARD_COURIER';
  serviceName: string;
  courierId: number | null;
  vehicleType?: string | null;
  currency: 'INR';
  estimatedChargePaise: number;
  freightChargePaise: number;
  codChargePaise: number;
  distanceKm: number | null;
  distanceSource: DistanceSource;
  estimatedPickupAt: string | null;
  estimatedDeliveryAt: string | null;
  estimatedDeliveryDate: string | null;
  estimatedTransitMinutes: number | null;
  estimatedTotalMinutes: number | null;
  estimatedDeliveryDays: number | null;
  supportsCOD: boolean;
  transportMode: string;
  recommendationTags: string[];
  expiresAt: string;
  isMock: boolean;
  availabilityStatus: 'AVAILABLE' | 'UNAVAILABLE';
  providerQuoteRef?: string;
}

export interface IDeliveryQuotation extends Document {
  buyerId?: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  pickupFingerprint: string;
  dropFingerprint: string;
  packageFingerprint: string;
  pickupPincode: string;
  deliveryPincode: string;
  distanceKm: number | null;
  distanceSource: DistanceSource;
  paymentMethod: 'PREPAID' | 'COD';
  sellerPreparationMinutes: number;
  eligibilitySnapshot: Record<string, unknown>;
  options: INormalizedDeliveryOptionDoc[];
  selectedOptionQuoteId?: string;
  selectedProvider?: 'shiprocket' | 'porter' | 'shiprocket_quick';
  executionModes: {
    shiprocket: OperatingMode;
    porter: OperatingMode;
    shiprocketQuick?: OperatingMode;
  };
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const deliveryQuotationSchema = new Schema<IDeliveryQuotation>(
  {
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true },
    pickupFingerprint: { type: String, required: true },
    dropFingerprint: { type: String, required: true },
    packageFingerprint: { type: String, required: true },
    pickupPincode: { type: String, required: true },
    deliveryPincode: { type: String, required: true },
    distanceKm: { type: Number, default: null },
    distanceSource: {
      type: String,
      enum: ['ROAD_ROUTE', 'PROVIDER_RESPONSE', 'STRAIGHT_LINE_ESTIMATE', 'MOCK', 'UNAVAILABLE'],
      default: 'UNAVAILABLE',
    },
    paymentMethod: { type: String, enum: ['PREPAID', 'COD'], required: true },
    sellerPreparationMinutes: { type: Number, default: 30 },
    eligibilitySnapshot: { type: Schema.Types.Mixed, default: {} },
    options: { type: [Schema.Types.Mixed] as unknown as INormalizedDeliveryOptionDoc[], default: [] },
    selectedOptionQuoteId: { type: String },
    selectedProvider: { type: String, enum: ['shiprocket', 'porter', 'shiprocket_quick'] },
    executionModes: {
      shiprocket: { type: String, enum: ['mock', 'live_readonly', 'live_write'] },
      porter: { type: String, enum: ['mock', 'live_readonly', 'live_write'] },
      shiprocketQuick: { type: String, enum: ['mock', 'live_readonly', 'live_write'] },
    },
    expiresAt: { type: Date, required: true, index: true },
  },
  { timestamps: true }
);

export const DeliveryQuotation = mongoose.model<IDeliveryQuotation>(
  'DeliveryQuotation',
  deliveryQuotationSchema
);

