import mongoose, { Schema, Document } from 'mongoose';
import { OperatingMode, ProviderName } from '../types/logistics.js';

export interface IShippingQuote extends Document {
  buyerId?: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  pickupPincode: string;
  deliveryPincode: string;
  parcelDetails: {
    weightGrams: number;
    weightKg: number;
    lengthCm: number;
    breadthCm: number;
    heightCm: number;
    declaredValue: number;
  };
  paymentMethod: 'PREPAID' | 'COD';
  availableCouriers: Array<{
    courierId: number;
    courierName: string;
    freightCharge: number;
    codCharge: number;
    totalCharge: number;
    estimatedDeliveryDays: number;
    estimatedDeliveryDate: string;
    etdHours?: number;
    codAvailable: boolean;
    transportMode: string;
    rating?: number;
    recommendationTag?: string;
    isSimulated: boolean;
  }>;
  selectedCourierId?: number;
  estimatedShippingCost?: number;
  estimatedDeliveryDate?: string;
  expiresAt: Date;
  mode: OperatingMode;
  providerName: ProviderName;
  providerResponseRef?: string;
  createdAt: Date;
  updatedAt: Date;
}

const shippingQuoteSchema = new Schema<IShippingQuote>(
  {
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true },
    pickupPincode: { type: String, required: true },
    deliveryPincode: { type: String, required: true },
    parcelDetails: {
      weightGrams: Number,
      weightKg: Number,
      lengthCm: Number,
      breadthCm: Number,
      heightCm: Number,
      declaredValue: Number,
    },
    paymentMethod: { type: String, enum: ['PREPAID', 'COD'], required: true },
    availableCouriers: {
      type: [Schema.Types.Mixed] as unknown as IShippingQuote['availableCouriers'],
      default: [],
    },
    selectedCourierId: { type: Number },
    estimatedShippingCost: { type: Number },
    estimatedDeliveryDate: { type: String },
    expiresAt: { type: Date, required: true, index: true },
    mode: { type: String, enum: ['mock', 'live_readonly', 'live_write'], required: true },
    providerName: { type: String, enum: ['mock', 'shiprocket'], required: true },
    providerResponseRef: { type: String },
  },
  { timestamps: true }
);

export const ShippingQuote = mongoose.model<IShippingQuote>('ShippingQuote', shippingQuoteSchema);
