import mongoose, { Schema, Document } from 'mongoose';

export type PickupRegistrationStatus = 'local_only' | 'registered' | 'failed';
export type PickupVerificationStatus = 'unverified' | 'verified' | 'rejected';

export interface IPickupAddress extends Document {
  sellerId: mongoose.Types.ObjectId;
  internalPickupId: string;
  pickupLocationName: string;
  contactName: string;
  phone: string;
  email: string;
  addressLine1: string;
  addressLine2?: string;
  landmark?: string;
  city: string;
  district?: string;
  state: string;
  pincode: string;
  country: string;
  latitude?: number;
  longitude?: number;
  geocodingStatus?: 'unverified' | 'verified' | 'failed';
  locationAccuracyMeters?: number;
  locationVerifiedAt?: Date;
  geocodingProvider?: string;
  providerName: 'mock' | 'shiprocket' | 'porter' | 'shiprocket_quick';
  externalPickupId?: string;
  registrationStatus: PickupRegistrationStatus;
  verificationStatus: PickupVerificationStatus;
  registrationError?: string;
  providerMetadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const pickupAddressSchema = new Schema<IPickupAddress>(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    internalPickupId: { type: String, required: true, unique: true, trim: true },
    pickupLocationName: { type: String, required: true, unique: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    addressLine1: { type: String, required: true, trim: true },
    addressLine2: { type: String, trim: true, default: '' },
    landmark: { type: String, trim: true, default: '' },
    city: { type: String, required: true, trim: true },
    district: { type: String, trim: true, default: '' },
    state: { type: String, required: true, trim: true },
    pincode: { type: String, required: true, match: /^[1-9][0-9]{5}$/, index: true },
    country: { type: String, required: true, default: 'India' },
    latitude: { type: Number },
    longitude: { type: Number },
    geocodingStatus: { type: String, enum: ['unverified', 'verified', 'failed'], default: 'unverified' },
    locationAccuracyMeters: { type: Number },
    locationVerifiedAt: { type: Date },
    geocodingProvider: { type: String },
    providerName: { type: String, enum: ['mock', 'shiprocket', 'porter', 'shiprocket_quick'], default: 'mock' },
    externalPickupId: { type: String },
    registrationStatus: {
      type: String,
      enum: ['local_only', 'registered', 'failed'],
      default: 'local_only',
    },
    verificationStatus: {
      type: String,
      enum: ['unverified', 'verified', 'rejected'],
      default: 'unverified',
    },
    registrationError: { type: String },
    providerMetadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

export const PickupAddress = mongoose.model<IPickupAddress>('PickupAddress', pickupAddressSchema);

