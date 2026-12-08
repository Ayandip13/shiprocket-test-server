import crypto from 'crypto';
import { env } from '../../../../config/env.js';
import { APIRequestLog } from '../../../../models/APIRequestLog.js';
import { AppError } from '../../../../utils/errors.js';
import { redactSensitiveData } from '../../../../utils/redact.js';
import { MOCK_PORTER_CAPABILITIES } from '../../core/logistics.capabilities.js';
import {
  HyperlocalProvider,
  PorterBookingInput,
  PorterBookingResult,
  PorterQuoteInput,
  PorterQuoteResult,
  PorterTrackResult,
} from './porter.types.js';

// Optional test simulation hooks for mock Porter edge cases
let mockPorterFailureHook: { failNextQuote?: boolean; failNextBooking?: boolean; fareDeltaPaise?: number } = {};

export function setMockPorterSimulationHook(hook: typeof mockPorterFailureHook): void {
  mockPorterFailureHook = hook;
}

export function resetMockPorterSimulationHook(): void {
  mockPorterFailureHook = {};
}

export class MockPorterProvider implements HyperlocalProvider {
  public readonly providerId = 'porter' as const;
  public readonly mode = 'mock' as const;

  getCapabilities() {
    return MOCK_PORTER_CAPABILITIES;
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
        provider: 'porter',
        endpoint,
        httpMethod: method,
        redactedRequestData: redactSensitiveData(reqData),
        redactedResponseData: redactSensitiveData(resData),
        httpStatus,
        responseDurationMs: 22,
        correlationId: correlationId || crypto.randomUUID(),
        errorCategory,
        errorMessage,
        timestamp: new Date(),
      });
    } catch {
      // Ignore logging failure
    }
  }

  async getQuote(input: PorterQuoteInput): Promise<PorterQuoteResult> {
    if (mockPorterFailureHook.failNextQuote) {
      mockPorterFailureHook.failNextQuote = false;
      await this.logCall(
        '/mock/porter/v1/get_quote',
        'POST',
        input,
        { error: 'Simulated Porter outage' },
        503,
        input.correlationId,
        'PROVIDER_ERROR',
        'Simulated Porter quote outage'
      );
      throw new AppError('PROVIDER_ERROR', 'Simulated Porter service temporarily unavailable', 503);
    }

    if (input.cod) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Mock Porter does not support marketplace product COD collection',
        400
      );
    }

    if (input.weightKg > 20) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Parcel exceeds 20 kg Two-Wheeler weight limit',
        400
      );
    }

    if (
      input.pickup.pincode.startsWith('998') ||
      input.drop.pincode.startsWith('998') ||
      input.pickup.pincode.startsWith('999') ||
      input.drop.pincode.startsWith('999')
    ) {
      throw new AppError(
        'PINCODE_NOT_SERVICEABLE',
        `Locality ${input.drop.pincode} is outside Porter mock hyperlocal service area`,
        400
      );
    }

    const baseFarePaise = env.MOCK_PORTER_BASE_FARE_PAISE;
    const perKmPaise = env.MOCK_PORTER_PER_KM_PAISE;
    const delta = mockPorterFailureHook.fareDeltaPaise || 0;
    const estimatedChargePaise = baseFarePaise + Math.round(input.distanceKm * perKmPaise) + delta;

    const result: PorterQuoteResult = {
      provider: 'porter',
      mode: 'mock',
      isMock: true,
      quoteRef: `MOCK-PTR-QT-${Date.now().toString().slice(-6)}`,
      vehicleType: 'TWO_WHEELER',
      estimatedChargePaise,
      estimatedPickupMinutes: 15,
      estimatedTransitMinutes: input.estimatedTravelMinutes,
      expiresAt: new Date(Date.now() + env.PORTER_QUOTE_TTL_SECONDS * 1000),
      supportsCOD: false,
    };

    await this.logCall('/mock/porter/v1/get_quote', 'POST', input, result, 200, input.correlationId);
    return result;
  }

  async createBooking(input: PorterBookingInput): Promise<PorterBookingResult> {
    if (mockPorterFailureHook.failNextBooking) {
      mockPorterFailureHook.failNextBooking = false;
      await this.logCall(
        '/mock/porter/v1/orders/create',
        'POST',
        input,
        { error: 'Simulated booking failure' },
        502,
        input.correlationId,
        'PROVIDER_ERROR',
        'Simulated Porter booking failure'
      );
      throw new AppError('PROVIDER_ERROR', 'Simulated Porter booking creation failed', 502);
    }

    const suffix = Date.now().toString().slice(-6);
    const providerBookingId = `MOCK-PTR-BK-${suffix}`;
    const now = Date.now();

    const result: PorterBookingResult = {
      provider: 'porter',
      mode: 'mock',
      isMock: true,
      providerBookingId,
      status: 'BOOKING_CREATED',
      originalStatus: 'OPEN (SIMULATED)',
      vehicleType: 'TWO_WHEELER',
      estimatedChargePaise: input.quotedChargePaise,
      estimatedPickupAt: new Date(now + 15 * 60_000),
      estimatedDeliveryAt: new Date(now + 55 * 60_000),
      trackingUrl: `/api/v1/logistics/mock-docs/porter-track/${providerBookingId}`,
    };

    await this.logCall('/mock/porter/v1/orders/create', 'POST', input, result, 201, input.correlationId);
    return result;
  }

  async getBookingDetails(
    providerBookingId: string,
    correlationId?: string
  ): Promise<PorterTrackResult | null> {
    const result: PorterTrackResult = {
      provider: 'porter',
      isMock: true,
      providerBookingId,
      status: 'DRIVER_ASSIGNED',
      originalStatus: 'ACCEPTED (SIMULATED)',
      trackingUrl: `/api/v1/logistics/mock-docs/porter-track/${providerBookingId}`,
      driver: {
        name: 'Simulated Rider (Arjun Das)',
        phone: '9000000000',
        vehicleNumber: 'WB-02-SIM-1234',
      },
    };
    await this.logCall(
      `/mock/porter/v1/orders/${providerBookingId}`,
      'GET',
      { providerBookingId },
      result,
      200,
      correlationId
    );
    return result;
  }

  async cancelBooking(
    providerBookingId: string,
    reason?: string,
    options?: { correlationId?: string }
  ): Promise<{ cancelled: boolean; cancellationChargePaise: number; message: string }> {
    const result = {
      cancelled: true,
      cancellationChargePaise: 0,
      message: `Simulated Porter booking ${providerBookingId} cancelled (${reason || 'Cancelled'})`,
    };
    await this.logCall(
      `/mock/porter/v1/orders/${providerBookingId}/cancel`,
      'POST',
      { providerBookingId, reason },
      result,
      200,
      options?.correlationId
    );
    return result;
  }
}

