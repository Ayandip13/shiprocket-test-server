import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { User } from '../models/User.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const addressSchema = z.object({
  label: z.string().min(1).max(50),
  contactName: z.string().min(2).max(100),
  phone: z.string().regex(/^[6-9][0-9]{9}$/, 'Valid 10-digit Indian mobile number required'),
  addressLine1: z.string().min(5).max(200),
  addressLine2: z.string().max(200).optional().default(''),
  landmark: z.string().max(150).optional().default(''),
  city: z.string().min(2).max(80),
  district: z.string().max(80).optional().default(''),
  state: z.string().min(2).max(80),
  pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Valid 6-digit Indian PIN code required'),
  country: z.string().default('India'),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  geocodingStatus: z.enum(['unverified', 'verified', 'failed']).optional(),
  geocodingProvider: z.string().optional(),
  isDefault: z.boolean().optional().default(false),
});

export async function listAddresses(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId).select('savedAddresses').lean();
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    sendSuccess(res, { addresses: user.savedAddresses }, 'Addresses fetched');
  } catch (err) {
    next(err);
  }
}

export async function createAddress(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId);
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);

    if (req.body.isDefault || user.savedAddresses.length === 0) {
      user.savedAddresses.forEach((a) => {
        a.isDefault = false;
      });
      req.body.isDefault = true;
    }

    user.savedAddresses.push(req.body);
    await user.save();
    const created = user.savedAddresses[user.savedAddresses.length - 1];
    sendSuccess(res, { address: created, addresses: user.savedAddresses }, 'Address added', 201);
  } catch (err) {
    next(err);
  }
}

export async function updateAddress(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId);
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);

    const addr = user.savedAddresses.find((a) => String(a._id) === req.params.id);
    if (!addr) throw new AppError('NOT_FOUND', 'Address not found', 404);

    if (req.body.isDefault) {
      user.savedAddresses.forEach((a) => {
        a.isDefault = false;
      });
    }

    Object.assign(addr, req.body);
    await user.save();
    sendSuccess(res, { address: addr, addresses: user.savedAddresses }, 'Address updated');
  } catch (err) {
    next(err);
  }
}

export async function deleteAddress(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId);
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);

    const idx = user.savedAddresses.findIndex((a) => String(a._id) === req.params.id);
    if (idx === -1) throw new AppError('NOT_FOUND', 'Address not found', 404);

    const wasDefault = user.savedAddresses[idx].isDefault;
    user.savedAddresses.splice(idx, 1);
    if (wasDefault && user.savedAddresses.length > 0) {
      user.savedAddresses[0].isDefault = true;
    }

    await user.save();
    sendSuccess(res, { addresses: user.savedAddresses }, 'Address deleted');
  } catch (err) {
    next(err);
  }
}

