import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { User } from '../models/User.js';
import { Seller } from '../models/Seller.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';

export const registerSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(6).max(100),
  phone: z.string().regex(/^[6-9][0-9]{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  role: z.enum(['buyer', 'seller']).default('buyer'),
  shopName: z.string().min(2).max(120).optional(),
  shopDescription: z.string().max(500).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function signToken(user: { _id: unknown; email: string; role: string; name: string }): string {
  return jwt.sign(
    {
      userId: String(user._id),
      email: user.email,
      role: user.role,
      name: user.name,
    },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

export async function register(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { name, email, password, phone, role, shopName, shopDescription } = req.body;

    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      throw new AppError('CONFLICT', 'An account with this email already exists', 409);
    }

    if (role === 'seller' && !shopName) {
      throw new AppError('VALIDATION_ERROR', 'Shop name is required for seller registration', 400);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash,
      phone,
      role,
      accountStatus: 'active',
    });

    let sellerProfile = null;
    if (role === 'seller') {
      sellerProfile = await Seller.create({
        userId: user._id,
        shopName: shopName!,
        shopDescription: shopDescription || '',
        contactEmail: user.email,
        contactPhone: phone,
        contactPerson: name,
        sellerStatus: 'active',
        logisticsOnboardingStatus: 'not_started',
      });
    }

    const token = signToken(user);
    sendSuccess(
      res,
      {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          savedAddresses: user.savedAddresses,
        },
        seller: sellerProfile,
      },
      'Account registered successfully',
      201
    );
  } catch (err) {
    next(err);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      throw new AppError('UNAUTHORIZED', 'Invalid email or password', 401);
    }
    if (user.accountStatus === 'suspended') {
      throw new AppError('FORBIDDEN', 'Your account is suspended', 403);
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new AppError('UNAUTHORIZED', 'Invalid email or password', 401);
    }

    let sellerProfile = null;
    if (user.role === 'seller') {
      sellerProfile = await Seller.findOne({ userId: user._id }).lean();
    }

    const token = signToken(user);
    sendSuccess(
      res,
      {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          savedAddresses: user.savedAddresses,
        },
        seller: sellerProfile,
      },
      'Logged in successfully'
    );
  } catch (err) {
    next(err);
  }
}

export async function logout(_req: Request, res: Response): Promise<void> {
  sendSuccess(res, { loggedOut: true }, 'Logged out successfully');
}

export async function getMe(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId).select('-passwordHash').lean();
    if (!user) {
      throw new AppError('NOT_FOUND', 'User not found', 404);
    }

    let seller = null;
    if (user.role === 'seller') {
      seller = await Seller.findOne({ userId: user._id }).lean();
    }

    sendSuccess(
      res,
      {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          accountStatus: user.accountStatus,
          savedAddresses: user.savedAddresses,
        },
        seller,
      },
      'Profile fetched'
    );
  } catch (err) {
    next(err);
  }
}

