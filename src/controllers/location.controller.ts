import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { geocodeAddress } from '../services/logistics/geo/geocoding.service.js';
import { calculateRouteDistance } from '../services/logistics/geo/distance.service.js';
import { env } from '../config/env.js';
import { sendSuccess } from '../utils/response.js';

export const geocodeSchema = z.object({
  addressLine1: z.string().min(2),
  city: z.string().min(2),
  state: z.string().default('West Bengal'),
  pincode: z.string().regex(/^[1-9][0-9]{5}$/),
  landmark: z.string().optional(),
});

export const distanceSchema = z.object({
  pickup: z.object({
    latitude: z.number().optional().nullable(),
    longitude: z.number().optional().nullable(),
    pincode: z.string().optional(),
  }),
  drop: z.object({
    latitude: z.number().optional().nullable(),
    longitude: z.number().optional().nullable(),
    pincode: z.string().optional(),
  }),
});

export async function geocodeLocation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await geocodeAddress(req.body);
    sendSuccess(res, result, 'Geocode completed');
  } catch (err) {
    next(err);
  }
}

export async function calculateDistanceEndpoint(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { pickup, drop } = req.body;
    const pickupCoords =
      typeof pickup.latitude === 'number' && typeof pickup.longitude === 'number'
        ? { latitude: pickup.latitude, longitude: pickup.longitude }
        : null;
    const dropCoords =
      typeof drop.latitude === 'number' && typeof drop.longitude === 'number'
        ? { latitude: drop.latitude, longitude: drop.longitude }
        : null;

    const result = calculateRouteDistance({
      pickupCoords,
      dropCoords,
      pickupPincode: pickup.pincode,
      deliveryPincode: drop.pincode,
      allowMockOverride: env.PORTER_MODE === 'mock',
    });
    sendSuccess(res, result, 'Distance calculated');
  } catch (err) {
    next(err);
  }
}

export async function validateLocation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { addressLine1, city, state, pincode, latitude, longitude } = req.body;
    const validPin = /^[1-9][0-9]{5}$/.test(String(pincode || ''));
    const hasCoords = typeof latitude === 'number' && typeof longitude === 'number';
    sendSuccess(
      res,
      {
        validAddress: Boolean(addressLine1 && city && state && validPin),
        hasExactCoordinates: hasCoords,
        shiprocketEligible: validPin,
        porterCoordinateReady: validPin && hasCoords,
      },
      'Location validated'
    );
  } catch (err) {
    next(err);
  }
}

