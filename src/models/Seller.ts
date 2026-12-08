import mongoose, { Schema, Document } from 'mongoose';

export type SellerStatus = 'active' | 'pending' | 'suspended';
export type LogisticsOnboardingStatus = 'not_started' | 'pending' | 'verified' | 'restricted';

export interface ISeller extends Document {
  userId: mongoose.Types.ObjectId;
  shopName: string;
  shopDescription: string;
  contactEmail: string;
  contactPhone: string;
  contactPerson: string;
  defaultPickupAddressId?: mongoose.Types.ObjectId;
  sellerStatus: SellerStatus;
  logisticsOnboardingStatus: LogisticsOnboardingStatus;
  averagePreparationMinutes: number;
  openingHours: string;
  pickupContactAvailable: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const sellerSchema = new Schema<ISeller>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    shopName: { type: String, required: true, trim: true },
    shopDescription: { type: String, trim: true, default: '' },
    contactEmail: { type: String, required: true, lowercase: true, trim: true },
    contactPhone: { type: String, required: true, trim: true },
    contactPerson: { type: String, required: true, trim: true },
    defaultPickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress' },
    sellerStatus: { type: String, enum: ['active', 'pending', 'suspended'], default: 'active' },
    logisticsOnboardingStatus: {
      type: String,
      enum: ['not_started', 'pending', 'verified', 'restricted'],
      default: 'not_started',
    },
    averagePreparationMinutes: { type: Number, default: 30, min: 5, max: 1440 },
    openingHours: { type: String, default: '09:30-20:30' },
    pickupContactAvailable: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Seller = mongoose.model<ISeller>('Seller', sellerSchema);

