import { DistanceSource } from '../../../types/logistics.js';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface DistanceResult {
  distanceKm: number | null;
  straightLineKm: number | null;
  estimatedTravelMinutes: number | null;
  routeAvailable: boolean;
  distanceSource: DistanceSource;
  calculatedAt: Date;
  notes?: string;
}

// In-memory mock distance override store (strictly for mock mode testing)
const mockDistanceOverrides = new Map<string, { distanceKm: number | null; routeAvailable: boolean }>();

export function setMockDistanceOverride(
  pickupPincode: string,
  deliveryPincode: string,
  distanceKm: number | null,
  routeAvailable = true
): void {
  const key = `${pickupPincode}:${deliveryPincode}`;
  mockDistanceOverrides.set(key, { distanceKm, routeAvailable });
}

export function clearMockDistanceOverride(pickupPincode?: string, deliveryPincode?: string): void {
  if (pickupPincode && deliveryPincode) {
    mockDistanceOverrides.delete(`${pickupPincode}:${deliveryPincode}`);
  } else {
    mockDistanceOverrides.clear();
  }
}

export function getMockDistanceOverride(pickupPincode: string, deliveryPincode: string) {
  return mockDistanceOverrides.get(`${pickupPincode}:${deliveryPincode}`);
}

/**
 * Haversine straight-line distance in kilometers.
 * Used for coarse filtering, diagnostics, and fallback estimates — never treated as actual driving distance.
 */
export function calculateHaversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLng = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return Number((R * c).toFixed(2));
}

export function calculateRouteDistance(options: {
  pickupCoords?: GeoPoint | null;
  dropCoords?: GeoPoint | null;
  pickupPincode?: string;
  deliveryPincode?: string;
  allowMockOverride?: boolean;
}): DistanceResult {
  const now = new Date();
  const { pickupCoords, dropCoords, pickupPincode, deliveryPincode, allowMockOverride = false } = options;

  // 1. Check mock override only when explicitly allowed (mock mode)
  if (allowMockOverride && pickupPincode && deliveryPincode) {
    const override = getMockDistanceOverride(pickupPincode, deliveryPincode);
    if (override) {
      if (!override.routeAvailable || override.distanceKm === null) {
        return {
          distanceKm: null,
          straightLineKm: null,
          estimatedTravelMinutes: null,
          routeAvailable: false,
          distanceSource: 'UNAVAILABLE',
          calculatedAt: now,
          notes: 'Route marked unavailable by mock distance override',
        };
      }
      return {
        distanceKm: override.distanceKm,
        straightLineKm: override.distanceKm,
        estimatedTravelMinutes: Math.max(10, Math.round(override.distanceKm * 3.5 + 8)),
        routeAvailable: true,
        distanceSource: 'MOCK',
        calculatedAt: now,
        notes: 'Admin mock distance override',
      };
    }
  }

  // 2. Require valid coordinates for distance calculation (never use PIN centroid)
  if (
    !pickupCoords ||
    !dropCoords ||
    !Number.isFinite(pickupCoords.latitude) ||
    !Number.isFinite(pickupCoords.longitude) ||
    !Number.isFinite(dropCoords.latitude) ||
    !Number.isFinite(dropCoords.longitude)
  ) {
    return {
      distanceKm: null,
      straightLineKm: null,
      estimatedTravelMinutes: null,
      routeAvailable: false,
      distanceSource: 'UNAVAILABLE',
      calculatedAt: now,
      notes: 'Exact pickup and drop coordinates are required',
    };
  }

  const straightLineKm = calculateHaversineKm(pickupCoords, dropCoords);

  // Deterministic road-route factor (approx 1.28x urban winding factor in mock/road-estimate mode)
  const roadDistanceKm = Number(Math.max(0.5, straightLineKm * 1.28).toFixed(2));
  const estimatedTravelMinutes = Math.max(12, Math.round(roadDistanceKm * 3.2 + 8));

  return {
    distanceKm: roadDistanceKm,
    straightLineKm,
    estimatedTravelMinutes,
    routeAvailable: true,
    distanceSource: allowMockOverride ? 'MOCK' : 'ROAD_ROUTE',
    calculatedAt: now,
  };
}

