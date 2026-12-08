import { NormalizedShipmentStatus, OperatingMode } from '../../../../types/logistics.js';
import { ProviderCapability } from '../../core/logistics.capabilities.js';

export interface PorterQuoteInput {
  pickup: {
    addressLine1: string;
    city: string;
    pincode: string;
    latitude: number;
    longitude: number;
  };
  drop: {
    addressLine1: string;
    city: string;
    pincode: string;
    latitude: number;
    longitude: number;
  };
  distanceKm: number;
  estimatedTravelMinutes: number;
  weightKg: number;
  declaredValueInr: number;
  cod: boolean;
  correlationId?: string;
}

export interface PorterQuoteResult {
  provider: 'porter';
  mode: OperatingMode;
  isMock: boolean;
  quoteRef: string;
  vehicleType: 'TWO_WHEELER';
  estimatedChargePaise: number;
  estimatedPickupMinutes: number;
  estimatedTransitMinutes: number;
  expiresAt: Date;
  supportsCOD: boolean;
}

export interface PorterBookingInput {
  externalOrderReference: string;
  quoteRef?: string;
  pickup: {
    contactName: string;
    phone: string;
    addressLine1: string;
    city: string;
    pincode: string;
    latitude: number;
    longitude: number;
  };
  drop: {
    contactName: string;
    phone: string;
    addressLine1: string;
    city: string;
    pincode: string;
    latitude: number;
    longitude: number;
  };
  parcelDescription: string;
  weightKg: number;
  declaredValueInr: number;
  quotedChargePaise: number;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface PorterBookingResult {
  provider: 'porter';
  mode: OperatingMode;
  isMock: boolean;
  providerBookingId: string;
  status: NormalizedShipmentStatus;
  originalStatus: string;
  vehicleType: string;
  estimatedChargePaise: number;
  estimatedPickupAt: Date;
  estimatedDeliveryAt: Date;
  trackingUrl: string;
  driver?: {
    name: string;
    phone: string;
    vehicleNumber: string;
  };
}

export interface PorterTrackResult {
  provider: 'porter';
  isMock: boolean;
  providerBookingId: string;
  status: NormalizedShipmentStatus;
  originalStatus: string;
  trackingUrl?: string;
  driver?: {
    name: string;
    phone: string;
    vehicleNumber: string;
  };
}

export interface HyperlocalProvider {
  readonly providerId: 'porter';
  readonly mode: OperatingMode;
  getCapabilities(): Record<ProviderCapability, boolean>;
  getQuote(input: PorterQuoteInput): Promise<PorterQuoteResult>;
  createBooking(input: PorterBookingInput): Promise<PorterBookingResult>;
  getBookingDetails(providerBookingId: string, correlationId?: string): Promise<PorterTrackResult | null>;
  cancelBooking(
    providerBookingId: string,
    reason?: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<{ cancelled: boolean; cancellationChargePaise: number; message: string }>;
}

