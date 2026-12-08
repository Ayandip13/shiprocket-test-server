import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Cart } from '../models/Cart.js';
import { Product } from '../models/Product.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';
import { calculateParcelDetails } from '../services/packing.service.js';

export const addCartItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
});

export const updateCartItemSchema = z.object({
  quantity: z.number().int().min(1).max(20),
});

async function formatCartResponse(buyerId: string) {
  const cart = await Cart.findOne({ buyerId })
    .populate({
      path: 'items.productId',
      select:
        'title author price stock coverImage sku isbn condition productWeightGrams packedWeightGrams packageLengthCm packageBreadthCm packageHeightCm isActive',
    })
    .populate('items.sellerId', 'shopName')
    .populate('items.pickupAddressId', 'pickupLocationName city state pincode')
    .lean();

  if (!cart) {
    return {
      items: [],
      sellerGroups: [],
      subtotal: 0,
      totalItems: 0,
    };
  }

  const validItems = cart.items.filter((item) => item.productId !== null);

  // Group by sellerId + pickupAddressId so shipments are split per seller and per pickup location
  const groupMap = new Map<
    string,
    {
      groupKey: string;
      sellerId: string;
      sellerName: string;
      pickupAddressId: string;
      pickupLocationName: string;
      pickupCity: string;
      pickupState: string;
      pickupPincode: string;
      items: typeof validItems;
      groupSubtotal: number;
      parcelDetails: ReturnType<typeof calculateParcelDetails>;
    }
  >();

  let subtotal = 0;
  let totalItems = 0;

  for (const item of validItems) {
    const prod = item.productId as unknown as {
      _id: string;
      price: number;
      packedWeightGrams: number;
      packageLengthCm: number;
      packageBreadthCm: number;
      packageHeightCm: number;
    };
    const seller = item.sellerId as unknown as { _id: string; shopName: string };
    const pickup = item.pickupAddressId as unknown as {
      _id: string;
      pickupLocationName: string;
      city: string;
      state: string;
      pincode: string;
    };

    const groupKey = `${String(seller._id)}:${String(pickup._id)}`;
    const lineTotal = prod.price * item.quantity;
    subtotal += lineTotal;
    totalItems += item.quantity;

    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, {
        groupKey,
        sellerId: String(seller._id),
        sellerName: seller.shopName,
        pickupAddressId: String(pickup._id),
        pickupLocationName: pickup.pickupLocationName,
        pickupCity: pickup.city,
        pickupState: pickup.state,
        pickupPincode: pickup.pincode,
        items: [],
        groupSubtotal: 0,
        parcelDetails: {
          weightGrams: 0,
          weightKg: 0,
          lengthCm: 0,
          breadthCm: 0,
          heightCm: 0,
          declaredValue: 0,
          packingStrategy: 'stack_with_buffer',
        },
      });
    }

    const group = groupMap.get(groupKey)!;
    group.items.push(item);
    group.groupSubtotal += lineTotal;
  }

  for (const group of groupMap.values()) {
    group.parcelDetails = calculateParcelDetails(
      group.items.map((item) => {
        const prod = item.productId as unknown as {
          price: number;
          packedWeightGrams: number;
          packageLengthCm: number;
          packageBreadthCm: number;
          packageHeightCm: number;
        };
        return {
          quantity: item.quantity,
          unitPrice: prod.price,
          packedWeightGrams: prod.packedWeightGrams,
          lengthCm: prod.packageLengthCm,
          breadthCm: prod.packageBreadthCm,
          heightCm: prod.packageHeightCm,
        };
      })
    );
  }

  return {
    items: validItems,
    sellerGroups: Array.from(groupMap.values()),
    subtotal,
    totalItems,
  };
}

export async function getCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await formatCartResponse(req.user!.userId);
    sendSuccess(res, data, 'Cart fetched');
  } catch (err) {
    next(err);
  }
}

export async function addCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { productId, quantity } = req.body;
    const product = await Product.findById(productId);
    if (!product || !product.isActive) {
      throw new AppError('NOT_FOUND', 'Book is not available', 404);
    }
    if (product.stock < quantity) {
      throw new AppError('OUT_OF_STOCK', `Only ${product.stock} copies available in stock`, 400);
    }

    let cart = await Cart.findOne({ buyerId: req.user!.userId });
    if (!cart) {
      cart = new Cart({ buyerId: req.user!.userId, items: [] });
    }

    const existing = cart.items.find((i) => String(i.productId) === String(product._id));
    if (existing) {
      const newQty = existing.quantity + quantity;
      if (newQty > product.stock) {
        throw new AppError('OUT_OF_STOCK', `Only ${product.stock} copies available in stock`, 400);
      }
      existing.quantity = newQty;
    } else {
      cart.items.push({
        productId: product._id,
        sellerId: product.sellerId,
        pickupAddressId: product.pickupAddressId,
        quantity,
      } as never);
    }

    await cart.save();
    const data = await formatCartResponse(req.user!.userId);
    sendSuccess(res, data, 'Added to cart', 201);
  } catch (err) {
    next(err);
  }
}

export async function updateCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { quantity } = req.body;
    const cart = await Cart.findOne({ buyerId: req.user!.userId });
    if (!cart) throw new AppError('NOT_FOUND', 'Cart not found', 404);

    const item = cart.items.find(
      (i) => String(i._id) === req.params.id || String(i.productId) === req.params.id
    );
    if (!item) throw new AppError('NOT_FOUND', 'Cart item not found', 404);

    const product = await Product.findById(item.productId);
    if (!product || !product.isActive) {
      throw new AppError('NOT_FOUND', 'Book is no longer available', 404);
    }
    if (quantity > product.stock) {
      throw new AppError('OUT_OF_STOCK', `Only ${product.stock} copies available in stock`, 400);
    }

    item.quantity = quantity;
    await cart.save();
    const data = await formatCartResponse(req.user!.userId);
    sendSuccess(res, data, 'Cart item updated');
  } catch (err) {
    next(err);
  }
}

export async function removeCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cart = await Cart.findOne({ buyerId: req.user!.userId });
    if (!cart) throw new AppError('NOT_FOUND', 'Cart not found', 404);

    const idx = cart.items.findIndex(
      (i) => String(i._id) === req.params.id || String(i.productId) === req.params.id
    );
    if (idx === -1) throw new AppError('NOT_FOUND', 'Cart item not found', 404);

    cart.items.splice(idx, 1);
    await cart.save();
    const data = await formatCartResponse(req.user!.userId);
    sendSuccess(res, data, 'Cart item removed');
  } catch (err) {
    next(err);
  }
}

export async function clearCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await Cart.findOneAndUpdate({ buyerId: req.user!.userId }, { $set: { items: [] } });
    sendSuccess(res, { items: [], sellerGroups: [], subtotal: 0, totalItems: 0 }, 'Cart cleared');
  } catch (err) {
    next(err);
  }
}

