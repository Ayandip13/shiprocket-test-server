import mongoose, { Schema, Document } from 'mongoose';
import { IAddressSnapshot, IOrderItemSnapshot } from './Order.js';
import { NormalizedShipmentStatus, SHIPMENT_STATUSES } from '../types/logistics.js';

export type SellerConfirmationStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PREPARING'
  | 'REJECTED'
  | 'WEIGHT_ADJUSTED';

export interface IPackageDetailsSnapshot {
  weightGrams: number;
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  declaredValue: number;
  packingStrategy: string;
  verifiedBySeller: boolean;
}

export interface ISelectedCourierSnapshot {
  quoteId: mongoose.Types.ObjectId;
  courierId: number;
  courierName: string;
  shippingCharge: number;
  codCharge: number;
  estimatedDeliveryDate: string;
  estimatedDays: number;
  transportMode?: string;
}

export interface IFulfillmentOrder extends Document {
  fulfillmentNumber: string;
  parentOrderId: mongoose.Types.ObjectId;
  buyerId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  items: IOrderItemSnapshot[];
  pickupAddressSnapshot: IAddressSnapshot & { pickupLocationName: string };
  deliveryAddressSnapshot: IAddressSnapshot;
  packageDetails: IPackageDetailsSnapshot;
  selectedCourier: ISelectedCourierSnapshot;
  selectedLogisticsProvider?: 'shiprocket' | 'porter' | 'shiprocket_quick';
  bookingChannel?: 'SHIPROCKET_STANDARD' | 'SHIPROCKET_NATIVE_HYPERLOCAL' | 'SHIPROCKET_QUICK' | 'PORTER_DIRECT';
  deliveryServiceType?: string;
  selectedQuoteId?: mongoose.Types.ObjectId;
  quotedShippingChargePaise?: number;
  sellerPreparationMinutes?: number;
  deliveryPreference?: string;
  estimatedArrivalAt?: Date;
  providerEligibilitySnapshot?: Record<string, unknown>;
  providerExecutionMode?: 'mock' | 'live_readonly' | 'live_write';
  sellerRejectionReason?: string;
  subtotal: number;
  paymentMethod: 'PREPAID' | 'COD';
  sellerConfirmationStatus: SellerConfirmationStatus;
  fulfillmentStatus: NormalizedShipmentStatus;
  packageReadyConfirmed: boolean;
  packageReadyAt?: Date;
  shipmentId?: mongoose.Types.ObjectId;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const fulfillmentOrderSchema = new Schema<IFulfillmentOrder>(
  {
    fulfillmentNumber: { type: String, required: true, unique: true, index: true },
    parentOrderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true },
    items: { type: [Schema.Types.Mixed] as unknown as IOrderItemSnapshot[], required: true },
    pickupAddressSnapshot: { type: Schema.Types.Mixed, required: true },
    deliveryAddressSnapshot: { type: Schema.Types.Mixed, required: true },
    packageDetails: {
      weightGrams: { type: Number, required: true },
      weightKg: { type: Number, required: true },
      lengthCm: { type: Number, required: true },
      breadthCm: { type: Number, required: true },
      heightCm: { type: Number, required: true },
      declaredValue: { type: Number, required: true },
      packingStrategy: { type: String, required: true },
      verifiedBySeller: { type: Boolean, default: false },
    },
    selectedCourier: {
      quoteId: { type: Schema.Types.ObjectId, ref: 'ShippingQuote', required: false },
      courierId: { type: Number, required: false },
      courierName: { type: String, required: true },
      shippingCharge: { type: Number, required: true },
      codCharge: { type: Number, default: 0 },
      estimatedDeliveryDate: { type: String, required: false },
      estimatedDays: { type: Number, required: false },
      transportMode: { type: String },
    },
    selectedLogisticsProvider: {
      type: String,
      enum: ['shiprocket', 'porter', 'shiprocket_quick'],
      default: 'shiprocket',
      index: true,
    },
    bookingChannel: {
      type: String,
      enum: ['SHIPROCKET_STANDARD', 'SHIPROCKET_NATIVE_HYPERLOCAL', 'SHIPROCKET_QUICK', 'PORTER_DIRECT'],
      default: 'SHIPROCKET_STANDARD',
    },
    deliveryServiceType: { type: String, default: 'STANDARD_COURIER' },
    selectedQuoteId: { type: Schema.Types.ObjectId, ref: 'DeliveryQuotation' },
    quotedShippingChargePaise: { type: Number },
    sellerPreparationMinutes: { type: Number, default: 30 },
    deliveryPreference: { type: String },
    estimatedArrivalAt: { type: Date },
    providerEligibilitySnapshot: { type: Schema.Types.Mixed },
    providerExecutionMode: { type: String, enum: ['mock', 'live_readonly', 'live_write'] },
    sellerRejectionReason: { type: String },
    subtotal: { type: Number, required: true },
    paymentMethod: { type: String, enum: ['PREPAID', 'COD'], required: true },
    sellerConfirmationStatus: {
      type: String,
      enum: ['PENDING', 'CONFIRMED', 'PREPARING', 'REJECTED', 'WEIGHT_ADJUSTED'],
      default: 'PENDING',
    },
    fulfillmentStatus: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'ORDER_PLACED',
      index: true,
    },
    packageReadyConfirmed: { type: Boolean, default: false },
    packageReadyAt: { type: Date },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment' },
    notes: { type: String },
  },
  { timestamps: true }
);

export const FulfillmentOrder = mongoose.model<IFulfillmentOrder>(
  'FulfillmentOrder',
  fulfillmentOrderSchema
);

