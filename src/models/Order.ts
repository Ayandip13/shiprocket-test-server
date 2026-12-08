import mongoose, { Schema, Document } from 'mongoose';

export type PaymentMethod = 'PREPAID_MOCK' | 'COD_MOCK' | 'LIVE_TEST_PREPAID' | 'LIVE_TEST_COD';
export type PaymentStatus = 'PENDING' | 'SIMULATED_PAID' | 'COD_PENDING' | 'CANCELLED';
export type OverallOrderStatus =
  | 'PLACED'
  | 'CONFIRMED'
  | 'PARTIALLY_SHIPPED'
  | 'SHIPPED'
  | 'PARTIALLY_DELIVERED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'RETURNED';

export interface IOrderItemSnapshot {
  productId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  title: string;
  author: string;
  sku: string;
  isbn: string;
  coverImage: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  packedWeightGrams: number;
}

export interface IAddressSnapshot {
  contactName: string;
  phone: string;
  email?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
}

export interface IOrder extends Document {
  orderNumber: string;
  buyerId: mongoose.Types.ObjectId;
  items: IOrderItemSnapshot[];
  deliveryAddress: IAddressSnapshot;
  subtotal: number;
  shippingCharges: number;
  discounts: number;
  grandTotal: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  overallStatus: OverallOrderStatus;
  fulfillmentOrderIds: mongoose.Types.ObjectId[];
  operatingMode: 'mock' | 'live_readonly' | 'live_write';
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

const addressSnapshotSchema = new Schema<IAddressSnapshot>(
  {
    contactName: { type: String, required: true },
    phone: { type: String, required: true },
    email: { type: String },
    addressLine1: { type: String, required: true },
    addressLine2: { type: String, default: '' },
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
    country: { type: String, default: 'India' },
  },
  { _id: false }
);

const orderItemSnapshotSchema = new Schema<IOrderItemSnapshot>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true },
    title: { type: String, required: true },
    author: { type: String, required: true },
    sku: { type: String, required: true },
    isbn: { type: String, required: true },
    coverImage: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true },
    lineTotal: { type: Number, required: true },
    packedWeightGrams: { type: Number, required: true },
  },
  { _id: false }
);

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: { type: [orderItemSnapshotSchema], required: true },
    deliveryAddress: { type: addressSnapshotSchema, required: true },
    subtotal: { type: Number, required: true, min: 0 },
    shippingCharges: { type: Number, required: true, min: 0 },
    discounts: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    paymentMethod: {
      type: String,
      enum: ['PREPAID_MOCK', 'COD_MOCK', 'LIVE_TEST_PREPAID', 'LIVE_TEST_COD'],
      required: true,
    },
    paymentStatus: {
      type: String,
      enum: ['PENDING', 'SIMULATED_PAID', 'COD_PENDING', 'CANCELLED'],
      required: true,
    },
    overallStatus: {
      type: String,
      enum: [
        'PLACED',
        'CONFIRMED',
        'PARTIALLY_SHIPPED',
        'SHIPPED',
        'PARTIALLY_DELIVERED',
        'DELIVERED',
        'CANCELLED',
        'RETURNED',
      ],
      default: 'PLACED',
      index: true,
    },
    fulfillmentOrderIds: [{ type: Schema.Types.ObjectId, ref: 'FulfillmentOrder' }],
    operatingMode: { type: String, enum: ['mock', 'live_readonly', 'live_write'], default: 'mock' },
    idempotencyKey: { type: String, unique: true, sparse: true },
  },
  { timestamps: true }
);

export const Order = mongoose.model<IOrder>('Order', orderSchema);

