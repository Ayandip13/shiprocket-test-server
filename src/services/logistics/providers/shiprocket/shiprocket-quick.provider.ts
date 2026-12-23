import crypto from 'crypto';
import { env } from '../../../../config/env.js';
import { APIRequestLog } from '../../../../models/APIRequestLog.js';
import { AppError } from '../../../../utils/errors.js';
import { redactSensitiveData } from '../../../../utils/redact.js';
import { OperatingMode } from '../../../../types/logistics.js';

export interface ShiprocketQuickQuoteInput {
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

export interface ShiprocketQuickQuoteOption {
  provider: 'shiprocket_quick';
  bookingChannel: 'SHIPROCKET_QUICK';
  courierName: string;
  vehicleType: 'TWO_WHEELER' | 'THREE_WHEELER';
  estimatedChargePaise: number;
  estimatedPickupMinutes: number;
  estimatedTransitMinutes: number;
  expiresAt: Date;
  supportsCOD: boolean;
  isMock: boolean;
  quoteRef: string;
}

export interface ShiprocketQuickBookingInput {
  externalOrderReference: string;
  quoteRef: string;
  courierName: string;
  vehicleType: string;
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
  weightKg: number;
  declaredValueInr: number;
  quotedChargePaise: number;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export class ShiprocketQuickProvider {
  public readonly mode: OperatingMode;

  constructor(mode: OperatingMode = env.SHIPROCKET_QUICK_MODE) {
    this.mode = mode;
  }

  private async logCall(
    endpoint: string,
    method: string,
    reqData: unknown,
    resData: unknown,
    httpStatus: number,
    correlationId?: string,
    errorCategory?: string,
    errorMessage?: string
  ) {
    try {
      await APIRequestLog.create({
        provider: 'shiprocket',
        endpoint,
        httpMethod: method,
        redactedRequestData: redactSensitiveData(reqData),
        redactedResponseData: redactSensitiveData(resData),
        httpStatus,
        responseDurationMs: 25,
        correlationId: correlationId || crypto.randomUUID(),
        errorCategory,
        errorMessage,
        timestamp: new Date(),
      });
    } catch {
      // ignore
    }
  }

  async getQuotes(input: ShiprocketQuickQuoteInput): Promise<ShiprocketQuickQuoteOption[]> {
    if (this.mode !== 'mock') {
      // Live Shiprocket Quick requires explicit account activation & verified Quick module permissions
      throw new AppError(
        'UNSUPPORTED_OPERATION',
        'Live Shiprocket Quick requires account-level Quick API activation. Use SHIPROCKET_QUICK_MODE=mock or verify Quick permissions.',
        501
      );
    }

    if (input.cod) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Mock Shiprocket Quick is prepaid-only (COD excluded)',
        400
      );
    }
    if (input.weightKg > 20) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Parcel exceeds 20 kg Two-Wheeler limit for Shiprocket Quick',
        400
      );
    }
    if (input.drop.pincode.startsWith('999') || input.drop.pincode.startsWith('998')) {
      throw new AppError(
        'PINCODE_NOT_SERVICEABLE',
        `PIN ${input.drop.pincode} is not serviceable by Mock Shiprocket Quick`,
        400
      );
    }

    const base2W = 3900 + Math.round(input.distanceKm * 750);
    const quotes: ShiprocketQuickQuoteOption[] = [
      {
        provider: 'shiprocket_quick',
        bookingChannel: 'SHIPROCKET_QUICK',
        courierName: 'Porter (via Shiprocket Quick Mock)',
        vehicleType: 'TWO_WHEELER',
        estimatedChargePaise: base2W,
        estimatedPickupMinutes: 15,
        estimatedTransitMinutes: input.estimatedTravelMinutes,
        expiresAt: new Date(Date.now() + 120_000),
        supportsCOD: false,
        isMock: true,
        quoteRef: `MOCK-SRQ-PTR-${Date.now().toString().slice(-6)}`,
      },
      {
        provider: 'shiprocket_quick',
        bookingChannel: 'SHIPROCKET_QUICK',
        courierName: 'Borzo (via Shiprocket Quick Mock)',
        vehicleType: 'TWO_WHEELER',
        estimatedChargePaise: base2W + 400,
        estimatedPickupMinutes: 18,
        estimatedTransitMinutes: input.estimatedTravelMinutes + 5,
        expiresAt: new Date(Date.now() + 120_000),
        supportsCOD: false,
        isMock: true,
        quoteRef: `MOCK-SRQ-BRZ-${Date.now().toString().slice(-6)}`,
      },
    ];

    await this.logCall(
      '/mock/shiprocket-quick/quotes',
      'POST',
      input,
      quotes,
      200,
      input.correlationId
    );
    return quotes;
  }

  async createBooking(input: ShiprocketQuickBookingInput) {
    if (this.mode !== 'mock') {
      if (this.mode !== 'live_write' || !env.ENABLE_LIVE_SHIPROCKET_QUICK_WRITES || !input.writeAuthorized) {
        throw new AppError(
          'LIVE_WRITES_DISABLED',
          'Live Shiprocket Quick booking writes are disabled on the server.',
          403
        );
      }
      throw new AppError(
        'UNSUPPORTED_OPERATION',
        'Live Shiprocket Quick booking requires verified account Quick permissions.',
        501
      );
    }

    const bookingId = `MOCK-SRQ-BK-${Date.now().toString().slice(-6)}`;
    const result = {
      provider: 'shiprocket_quick' as const,
      bookingChannel: 'SHIPROCKET_QUICK' as const,
      isMock: true,
      providerBookingId: bookingId,
      courierName: input.courierName,
      vehicleType: input.vehicleType,
      status: 'BOOKING_CREATED' as const,
      originalStatus: 'RIDER_SEARCHING (SIMULATED)',
      estimatedPickupAt: new Date(Date.now() + 15 * 60_000),
      estimatedDeliveryAt: new Date(Date.now() + 50 * 60_000),
      trackingUrl: `/api/v1/logistics/mock-docs/quick-track/${bookingId}`,
    };

    await this.logCall(
      '/mock/shiprocket-quick/bookings',
      'POST',
      input,
      result,
      201,
      input.correlationId
    );
    return result;
  }

  async cancelBooking(providerBookingId: string, reason = 'Cancelled', correlationId?: string) {
    if (this.mode !== 'mock') {
      throw new AppError('LIVE_WRITES_DISABLED', 'Live Shiprocket Quick cancellation is disabled.', 403);
    }
    const result = {
      cancelled: true,
      providerBookingId,
      message: `Simulated Shiprocket Quick booking ${providerBookingId} cancelled (${reason})`,
    };
    await this.logCall(
      `/mock/shiprocket-quick/bookings/${providerBookingId}/cancel`,
      'POST',
      { providerBookingId, reason },
      result,
      200,
      correlationId
    );
    return result;
  }
}

