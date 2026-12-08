import mongoose, { Schema, Document } from 'mongoose';

export type UserRole = 'buyer' | 'seller' | 'admin';
export type AccountStatus = 'active' | 'suspended';

export interface ISavedAddress {
  _id: mongoose.Types.ObjectId;
  label: string;
  contactName: string;
  phone: string;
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
  isDefault: boolean;
}

export interface IUser extends Document {
  name: string;
  email: string;
  passwordHash: string;
  phone: string;
  role: UserRole;
  accountStatus: AccountStatus;
  savedAddresses: ISavedAddress[];
  createdAt: Date;
  updatedAt: Date;
}

const savedAddressSchema = new Schema<ISavedAddress>(
  {
    label: { type: String, required: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    addressLine1: { type: String, required: true, trim: true },
    addressLine2: { type: String, trim: true, default: '' },
    landmark: { type: String, trim: true, default: '' },
    city: { type: String, required: true, trim: true },
    district: { type: String, trim: true, default: '' },
    state: { type: String, required: true, trim: true },
    pincode: { type: String, required: true, match: /^[1-9][0-9]{5}$/ },
    country: { type: String, required: true, default: 'India' },
    latitude: { type: Number },
    longitude: { type: Number },
    geocodingStatus: { type: String, enum: ['unverified', 'verified', 'failed'], default: 'unverified' },
    locationAccuracyMeters: { type: Number },
    locationVerifiedAt: { type: Date },
    geocodingProvider: { type: String },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true }
);

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    phone: { type: String, required: true, trim: true },
    role: { type: String, enum: ['buyer', 'seller', 'admin'], default: 'buyer', index: true },
    accountStatus: { type: String, enum: ['active', 'suspended'], default: 'active' },
    savedAddresses: { type: [savedAddressSchema], default: [] },
  },
  { timestamps: true }
);

export const User = mongoose.model<IUser>('User', userSchema);

