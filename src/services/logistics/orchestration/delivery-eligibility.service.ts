import { env } from '../../../config/env.js';
import { ProviderConfiguration, IProviderConfiguration } from '../../../models/ProviderConfiguration.js';
import { EligibilityReasonCode, HyperlocalRoutingMode } from '../../../types/logistics.js';
import { calculateRouteDistance, DistanceResult, GeoPoint } from '../geo/distance.service.js';

export interface EligibilityInput {
  pickup: {
    pincode: string;
    city?: string;
    latitude?: number | null;
    longitude?: number | null;
  };
  drop: {
    pincode: string;
    city?: string;
    latitude?: number | null;
    longitude?: number | null;
  };
  parcel: {
    weightKg: number;
    lengthCm: number;
    breadthCm: number;
    heightCm: number;
    declaredValue: number;
  };
  paymentMethod: 'PREPAID' | 'COD';
}

export interface ProviderEligibilityResult {
  provider: 'porter' | 'shiprocket';
  eligible: boolean;
  reasonCode: EligibilityReasonCode;
  explanation: string;
  mode: 'mock' | 'live_readonly' | 'live_write';
}

export interface EffectiveRoutingPolicy {
  porterEnabled: boolean;
  shiprocketEnabled: boolean;
  hyperlocalMaxDistanceKm: number;
  hyperlocalRoutingMode: HyperlocalRoutingMode;
  shiprocketQuoteTtlSeconds: number;
  porterQuoteTtlSeconds: number;
  fareAdjustmentTolerancePaise: number;
  priceWeightInRanking: number;
  speedWeightInRanking: number;
}

export async function getEffectiveRoutingPolicy(): Promise<EffectiveRoutingPolicy> {
  let doc: IProviderConfiguration | null = null;
  try {
    doc = await ProviderConfiguration.findOne({ key: 'default' });
    if (!doc) {
      doc = await ProviderConfiguration.create({
        key: 'default',
        porterEnabled: env.PORTER_ENABLED,
        shiprocketEnabled: env.SHIPROCKET_ENABLED,
        hyperlocalMaxDistanceKm: env.HYPERLOCAL_MAX_DISTANCE_KM,
        hyperlocalRoutingMode: env.HYPERLOCAL_ROUTING_MODE,
        shiprocketQuoteTtlSeconds: env.SHIPPING_QUOTE_TTL_SECONDS,
        porterQuoteTtlSeconds: env.PORTER_QUOTE_TTL_SECONDS,
        fareAdjustmentTolerancePaise: env.MAX_AUTO_FARE_INCREASE_PAISE,
      });
    }
  } catch {
    // Fallback to env if DB not ready
  }

  return {
    porterEnabled: doc ? doc.porterEnabled : env.PORTER_ENABLED,
    shiprocketEnabled: doc ? doc.shiprocketEnabled : env.SHIPROCKET_ENABLED,
    hyperlocalMaxDistanceKm: doc ? doc.hyperlocalMaxDistanceKm : env.HYPERLOCAL_MAX_DISTANCE_KM,
    hyperlocalRoutingMode: doc ? doc.hyperlocalRoutingMode : env.HYPERLOCAL_ROUTING_MODE,
    shiprocketQuoteTtlSeconds: doc ? doc.shiprocketQuoteTtlSeconds : env.SHIPPING_QUOTE_TTL_SECONDS,
    porterQuoteTtlSeconds: doc ? doc.porterQuoteTtlSeconds : env.PORTER_QUOTE_TTL_SECONDS,
    fareAdjustmentTolerancePaise: doc
      ? doc.fareAdjustmentTolerancePaise
      : env.MAX_AUTO_FARE_INCREASE_PAISE,
    priceWeightInRanking: doc ? doc.priceWeightInRanking : 0.5,
    speedWeightInRanking: doc ? doc.speedWeightInRanking : 0.5,
  };
}

export async function evaluateDeliveryEligibility(input: EligibilityInput): Promise<{
  policy: EffectiveRoutingPolicy;
  distance: DistanceResult;
  porter: ProviderEligibilityResult;
  shiprocket: ProviderEligibilityResult;
}> {
  const policy = await getEffectiveRoutingPolicy();

  const pickupCoords: GeoPoint | null =
    typeof input.pickup.latitude === 'number' && typeof input.pickup.longitude === 'number'
      ? { latitude: input.pickup.latitude, longitude: input.pickup.longitude }
      : null;

  const dropCoords: GeoPoint | null =
    typeof input.drop.latitude === 'number' && typeof input.drop.longitude === 'number'
      ? { latitude: input.drop.latitude, longitude: input.drop.longitude }
      : null;

  const distance = calculateRouteDistance({
    pickupCoords,
    dropCoords,
    pickupPincode: input.pickup.pincode,
    deliveryPincode: input.drop.pincode,
    allowMockOverride: env.PORTER_MODE === 'mock',
  });

  // Evaluate Shiprocket
  let shiprocket: ProviderEligibilityResult;
  const pinRegex = /^[1-9][0-9]{5}$/;
  if (!policy.shiprocketEnabled) {
    shiprocket = {
      provider: 'shiprocket',
      eligible: false,
      reasonCode: 'PROVIDER_DISABLED',
      explanation: 'Shiprocket provider is disabled by administrator policy.',
      mode: env.SHIPROCKET_MODE,
    };
  } else if (
    env.SHIPROCKET_MODE !== 'mock' &&
    (!env.SHIPROCKET_EMAIL || !env.SHIPROCKET_PASSWORD)
  ) {
    shiprocket = {
      provider: 'shiprocket',
      eligible: false,
      reasonCode: 'PROVIDER_NOT_CONFIGURED',
      explanation: 'Shiprocket live credentials are not configured.',
      mode: env.SHIPROCKET_MODE,
    };
  } else if (!pinRegex.test(input.pickup.pincode)) {
    shiprocket = {
      provider: 'shiprocket',
      eligible: false,
      reasonCode: 'PICKUP_LOCATION_INVALID',
      explanation: 'Seller pickup PIN code is invalid.',
      mode: env.SHIPROCKET_MODE,
    };
  } else if (!pinRegex.test(input.drop.pincode)) {
    shiprocket = {
      provider: 'shiprocket',
      eligible: false,
      reasonCode: 'DELIVERY_LOCATION_INVALID',
      explanation: 'Buyer delivery PIN code is invalid.',
      mode: env.SHIPROCKET_MODE,
    };
  } else {
    shiprocket = {
      provider: 'shiprocket',
      eligible: true,
      reasonCode: 'ELIGIBLE',
      explanation: 'Eligible for Shiprocket courier serviceability check.',
      mode: env.SHIPROCKET_MODE,
    };
  }

  // Evaluate Porter
  let porter: ProviderEligibilityResult;
  if (!policy.porterEnabled) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'PROVIDER_DISABLED',
      explanation: 'Porter hyperlocal delivery is disabled by administrator policy.',
      mode: env.PORTER_MODE,
    };
  } else if (
    env.PORTER_MODE !== 'mock' &&
    (!env.PORTER_API_BASE_URL || !env.PORTER_API_KEY)
  ) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'PROVIDER_NOT_CONFIGURED',
      explanation: 'Porter live Enterprise API credentials are not configured.',
      mode: env.PORTER_MODE,
    };
  } else if (input.paymentMethod === 'COD') {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'PAYMENT_METHOD_NOT_SUPPORTED',
      explanation: 'Porter hyperlocal delivery is available for prepaid orders only.',
      mode: env.PORTER_MODE,
    };
  } else if (input.parcel.weightKg > 20) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'PARCEL_NOT_SUPPORTED',
      explanation: 'Parcel exceeds 20 kg Two-Wheeler weight limit for Porter.',
      mode: env.PORTER_MODE,
    };
  } else if (distance.distanceSource === 'UNAVAILABLE' && (!pickupCoords || !dropCoords)) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'COORDINATES_REQUIRED',
      explanation: 'Exact pickup and delivery coordinates are required for Porter hyperlocal delivery.',
      mode: env.PORTER_MODE,
    };
  } else if (!distance.routeAvailable || distance.distanceKm === null) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'ROUTE_UNAVAILABLE',
      explanation: distance.notes || 'Road route is unavailable between pickup and drop locations.',
      mode: env.PORTER_MODE,
    };
  } else if (distance.distanceKm > policy.hyperlocalMaxDistanceKm) {
    porter = {
      provider: 'porter',
      eligible: false,
      reasonCode: 'OUTSIDE_HYPERLOCAL_RADIUS',
      explanation: `Distance (${distance.distanceKm} km) exceeds Bookmart hyperlocal radius (${policy.hyperlocalMaxDistanceKm} km).`,
      mode: env.PORTER_MODE,
    };
  } else {
    porter = {
      provider: 'porter',
      eligible: true,
      reasonCode: 'ELIGIBLE',
      explanation: `Eligible for Porter hyperlocal delivery (${distance.distanceKm} km).`,
      mode: env.PORTER_MODE,
    };
  }

  return { policy, distance, porter, shiprocket };
}

