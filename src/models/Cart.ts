import mongoose, { Schema, Document } from 'mongoose';

export interface ICartItem {
  _id: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  quantity: number;
}

export interface ICart extends Document {
  buyerId: mongoose.Types.ObjectId;
  items: ICartItem[];
  updatedAt: Date;
  createdAt: Date;
}

const cartItemSchema = new Schema<ICartItem>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true },
    quantity: { type: Number, required: true, min: 1, max: 50 },
  },
  { _id: true }
);

const cartSchema = new Schema<ICart>(
  {
    buyerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    items: { type: [cartItemSchema], default: [] },
  },
  { timestamps: true }
);

export const Cart = mongoose.model<ICart>('Cart', cartSchema);

