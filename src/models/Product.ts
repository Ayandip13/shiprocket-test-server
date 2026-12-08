import mongoose, { Schema, Document } from 'mongoose';

export type BookCondition = 'New' | 'Like New' | 'Good' | 'Acceptable';

export interface IProduct extends Document {
  sellerId: mongoose.Types.ObjectId;
  pickupAddressId: mongoose.Types.ObjectId;
  title: string;
  author: string;
  description: string;
  isbn: string;
  category: string;
  coverImage: string;
  price: number;
  stock: number;
  condition: BookCondition;
  sku: string;
  productWeightGrams: number;
  packedWeightGrams: number;
  packageLengthCm: number;
  packageBreadthCm: number;
  packageHeightCm: number;
  publisher: string;
  publishedYear: number;
  pages: number;
  language: string;
  isFeatured: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const productSchema = new Schema<IProduct>(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', required: true, index: true },
    title: { type: String, required: true, trim: true, index: 'text' },
    author: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    isbn: { type: String, required: true, trim: true, index: true },
    category: { type: String, required: true, trim: true, index: true },
    coverImage: { type: String, required: true },
    price: { type: Number, required: true, min: 1 },
    stock: { type: Number, required: true, min: 0, default: 0 },
    condition: {
      type: String,
      enum: ['New', 'Like New', 'Good', 'Acceptable'],
      default: 'New',
    },
    sku: { type: String, required: true, unique: true, trim: true },
    productWeightGrams: { type: Number, required: true, min: 50 },
    packedWeightGrams: { type: Number, required: true, min: 60 },
    packageLengthCm: { type: Number, required: true, min: 5 },
    packageBreadthCm: { type: Number, required: true, min: 5 },
    packageHeightCm: { type: Number, required: true, min: 1 },
    publisher: { type: String, trim: true, default: 'Independent Press' },
    publishedYear: { type: Number, default: 2024 },
    pages: { type: Number, default: 250 },
    language: { type: String, default: 'English' },
    isFeatured: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const Product = mongoose.model<IProduct>('Product', productSchema);

