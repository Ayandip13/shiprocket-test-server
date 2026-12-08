import mongoose, { Schema, Document } from 'mongoose';
import { HyperlocalRoutingMode } from '../types/logistics.js';

export interface IProviderConfiguration extends Document {
  key: string;
  porterEnabled: boolean;
  shiprocketEnabled: boolean;
  hyperlocalMaxDistanceKm: number;
  hyperlocalRoutingMode: HyperlocalRoutingMode;
  supportedVehiclePreferences: string[];
  shiprocketQuoteTtlSeconds: number;
  porterQuoteTtlSeconds: number;
  fareAdjustmentTolerancePaise: number;
  priceWeightInRanking: number;
  speedWeightInRanking: number;
  updatedBy?: mongoose.Types.ObjectId;
  history: Array<{
    changedAt: Date;
    changedBy?: string;
    summary: string;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const providerConfigurationSchema = new Schema<IProviderConfiguration>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    porterEnabled: { type: Boolean, default: true },
    shiprocketEnabled: { type: Boolean, default: true },
    hyperlocalMaxDistanceKm: { type: Number, default: 15, min: 1, max: 100 },
    hyperlocalRoutingMode: {
      type: String,
      enum: ['offer_both', 'prefer_porter', 'porter_only_local'],
      default: 'offer_both',
    },
    supportedVehiclePreferences: { type: [String], default: ['TWO_WHEELER'] },
    shiprocketQuoteTtlSeconds: { type: Number, default: 300, min: 30, max: 3600 },
    porterQuoteTtlSeconds: { type: Number, default: 120, min: 30, max: 1800 },
    fareAdjustmentTolerancePaise: { type: Number, default: 0, min: 0 },
    priceWeightInRanking: { type: Number, default: 0.5, min: 0, max: 1 },
    speedWeightInRanking: { type: Number, default: 0.5, min: 0, max: 1 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    history: [
      {
        changedAt: { type: Date, default: Date.now },
        changedBy: String,
        summary: String,
      },
    ],
  },
  { timestamps: true }
);

export const ProviderConfiguration = mongoose.model<IProviderConfiguration>(
  'ProviderConfiguration',
  providerConfigurationSchema
);

