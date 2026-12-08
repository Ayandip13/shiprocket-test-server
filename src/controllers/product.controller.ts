import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Product } from '../models/Product.js';
import { Seller } from '../models/Seller.js';
import { PickupAddress } from '../models/PickupAddress.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const createProductSchema = z.object({
  title: z.string().min(2).max(200),
  author: z.string().min(2).max(120),
  description: z.string().min(10).max(2000),
  isbn: z.string().min(10).max(20),
  category: z.string().min(2).max(60),
  coverImage: z.string().url().or(z.string().startsWith('/')),
  price: z.number().positive(),
  stock: z.number().int().min(0),
  condition: z.enum(['New', 'Like New', 'Good', 'Acceptable']).default('New'),
  sku: z.string().min(3).max(50),
  productWeightGrams: z.number().min(50).max(20000),
  packedWeightGrams: z.number().min(60).max(25000),
  packageLengthCm: z.number().min(5).max(100),
  packageBreadthCm: z.number().min(5).max(100),
  packageHeightCm: z.number().min(1).max(60),
  pickupAddressId: z.string().min(1),
  publisher: z.string().max(120).optional().default('Independent Press'),
  publishedYear: z.number().int().min(1900).max(2030).optional().default(2024),
  pages: z.number().int().min(10).max(5000).optional().default(250),
  language: z.string().max(40).optional().default('English'),
  isFeatured: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
});

export const updateProductSchema = createProductSchema.partial();

export async function listProducts(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { search, category, sellerId, featured, condition, page = '1', limit = '24' } = req.query;

    const filter: Record<string, unknown> = { isActive: true };
    if (category && category !== 'All') filter.category = category;
    if (sellerId) filter.sellerId = sellerId;
    if (featured === 'true') filter.isFeatured = true;
    if (condition) filter.condition = condition;
    if (search && typeof search === 'string' && search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: regex }, { author: regex }, { isbn: regex }, { category: regex }];
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(50, Math.max(1, Number(limit) || 24));
    const skip = (pageNum - 1) * limitNum;

    const [products, total, categories] = await Promise.all([
      Product.find(filter)
        .populate('sellerId', 'shopName contactPerson sellerStatus logisticsOnboardingStatus')
        .populate('pickupAddressId', 'city state pincode pickupLocationName registrationStatus')
        .sort({ isFeatured: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Product.countDocuments(filter),
      Product.distinct('category', { isActive: true }),
    ]);

    sendSuccess(
      res,
      {
        products,
        categories,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          totalPages: Math.ceil(total / limitNum),
        },
      },
      'Products fetched'
    );
  } catch (err) {
    next(err);
  }
}

export async function getProductById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const product = await Product.findById(req.params.id)
      .populate('sellerId', 'shopName shopDescription contactPerson sellerStatus logisticsOnboardingStatus')
      .populate('pickupAddressId', 'city state pincode pickupLocationName registrationStatus verificationStatus')
      .lean();

    if (!product) {
      throw new AppError('NOT_FOUND', 'Book listing not found', 404);
    }

    sendSuccess(res, { product }, 'Product fetched');
  } catch (err) {
    next(err);
  }
}

export async function listSellerProducts(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const seller = await Seller.findOne({ userId: req.user!.userId });
    if (!seller) throw new AppError('FORBIDDEN', 'Seller profile not found', 403);

    const products = await Product.find({ sellerId: seller._id })
      .populate('pickupAddressId', 'pickupLocationName city state pincode registrationStatus')
      .sort({ createdAt: -1 })
      .lean();

    sendSuccess(res, { products }, 'Seller products fetched');
  } catch (err) {
    next(err);
  }
}

export async function createSellerProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const seller = await Seller.findOne({ userId: req.user!.userId });
    if (!seller) throw new AppError('FORBIDDEN', 'Seller profile not found', 403);

    const pickup = await PickupAddress.findOne({
      _id: req.body.pickupAddressId,
      sellerId: seller._id,
    });
    if (!pickup) {
      throw new AppError(
        'PICKUP_ADDRESS_NOT_ELIGIBLE',
        'Selected pickup address does not belong to this seller',
        400
      );
    }

    if (req.body.packedWeightGrams < req.body.productWeightGrams) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Packed weight must be greater than or equal to product weight',
        400
      );
    }

    const product = await Product.create({
      ...req.body,
      sellerId: seller._id,
    });

    const populated = await Product.findById(product._id)
      .populate('pickupAddressId', 'pickupLocationName city state pincode registrationStatus')
      .lean();

    sendSuccess(res, { product: populated }, 'Book listing created', 201);
  } catch (err) {
    next(err);
  }
}

export async function updateSellerProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const seller = await Seller.findOne({ userId: req.user!.userId });
    if (!seller) throw new AppError('FORBIDDEN', 'Seller profile not found', 403);

    const product = await Product.findOne({ _id: req.params.id, sellerId: seller._id });
    if (!product) {
      throw new AppError('NOT_FOUND', 'Book listing not found for this seller', 404);
    }

    if (req.body.pickupAddressId) {
      const pickup = await PickupAddress.findOne({
        _id: req.body.pickupAddressId,
        sellerId: seller._id,
      });
      if (!pickup) {
        throw new AppError(
          'PICKUP_ADDRESS_NOT_ELIGIBLE',
          'Selected pickup address does not belong to this seller',
          400
        );
      }
    }

    const nextProdWeight = req.body.productWeightGrams ?? product.productWeightGrams;
    const nextPackedWeight = req.body.packedWeightGrams ?? product.packedWeightGrams;
    if (nextPackedWeight < nextProdWeight) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Packed weight must be greater than or equal to product weight',
        400
      );
    }

    Object.assign(product, req.body);
    await product.save();

    const populated = await Product.findById(product._id)
      .populate('pickupAddressId', 'pickupLocationName city state pincode registrationStatus')
      .lean();

    sendSuccess(res, { product: populated }, 'Book listing updated');
  } catch (err) {
    next(err);
  }
}

export async function deleteSellerProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const seller = await Seller.findOne({ userId: req.user!.userId });
    if (!seller) throw new AppError('FORBIDDEN', 'Seller profile not found', 403);

    const product = await Product.findOne({ _id: req.params.id, sellerId: seller._id });
    if (!product) {
      throw new AppError('NOT_FOUND', 'Book listing not found for this seller', 404);
    }

    product.isActive = false;
    await product.save();
    sendSuccess(res, { id: product._id, isActive: false }, 'Book listing disabled');
  } catch (err) {
    next(err);
  }
}

