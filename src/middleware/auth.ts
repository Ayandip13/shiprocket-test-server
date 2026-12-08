import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { User, UserRole } from '../models/User.js';

export interface AuthUser {
  userId: string;
  email: string;
  role: UserRole;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('UNAUTHORIZED', 'Authentication token is required', 401);
    }

    const token = authHeader.slice(7).trim();
    const decoded = jwt.verify(token, env.JWT_SECRET) as {
      userId: string;
      email: string;
      role: UserRole;
      name: string;
    };

    const user = await User.findById(decoded.userId).select('accountStatus role email name').lean();
    if (!user) {
      throw new AppError('UNAUTHORIZED', 'User account no longer exists', 401);
    }
    if (user.accountStatus === 'suspended') {
      throw new AppError('FORBIDDEN', 'Account is suspended', 403);
    }

    req.user = {
      userId: decoded.userId,
      email: user.email,
      role: user.role,
      name: user.name,
    };
    next();
  } catch (err) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(new AppError('UNAUTHORIZED', 'Invalid or expired authentication token', 401));
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError('UNAUTHORIZED', 'Authentication required', 401));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(
        new AppError(
          'FORBIDDEN',
          `Access denied. Required role: ${roles.join(' or ')}`,
          403
        )
      );
      return;
    }
    next();
  };
}

