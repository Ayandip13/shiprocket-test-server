import { env } from '../../../../config/env.js';
import { OperatingMode } from '../../../../types/logistics.js';
import { AppError } from '../../../../utils/errors.js';
import { LIVE_PORTER_UNVERIFIED_CAPABILITIES } from '../../core/logistics.capabilities.js';
import {
  HyperlocalProvider,
  PorterBookingInput,
  PorterBookingResult,
  PorterQuoteInput,
  PorterQuoteResult,
  PorterTrackResult,
} from './porter.types.js';

/**
 * Typed live Porter Enterprise integration boundary.
 *
 * Official Porter Enterprise API endpoint schemas are supplied privately upon account onboarding
 * (https://porter.in/api-integrations). Per strict integration safety rules, this provider NEVER
 * guesses endpoints, headers, or payload formats and explicitly blocks unverified live calls.
 */
export class PorterProvider implements HyperlocalProvider {
  public readonly providerId = 'porter' as const;
  public readonly mode: OperatingMode;

  constructor(mode: OperatingMode) {
    this.mode = mode;
  }

  isConfigured(): boolean {
    return Boolean(env.PORTER_API_BASE_URL && env.PORTER_API_KEY);
  }

  getCapabilities() {
    return LIVE_PORTER_UNVERIFIED_CAPABILITIES;
  }

  private throwUnverified(operation: string): never {
    if (!this.isConfigured()) {
      throw new AppError(
        'UNSUPPORTED_OPERATION',
        `Live Porter API is not configured (missing PORTER_API_BASE_URL or PORTER_API_KEY) for "${operation}".`,
        501
      );
    }
    throw new AppError(
      'UNSUPPORTED_OPERATION',
      `Live Porter "${operation}" requires verified official Porter Enterprise endpoint contract.`,
      501
    );
  }

  async getQuote(_input: PorterQuoteInput): Promise<PorterQuoteResult> {
    this.throwUnverified('getQuote');
  }

  async createBooking(_input: PorterBookingInput): Promise<PorterBookingResult> {
    if (this.mode !== 'live_write' || !env.ENABLE_LIVE_PORTER_WRITES) {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        'Live Porter booking writes are disabled on the server.',
        403
      );
    }
    this.throwUnverified('createBooking');
  }

  async getBookingDetails(_providerBookingId: string): Promise<PorterTrackResult | null> {
    this.throwUnverified('getBookingDetails');
  }

  async cancelBooking(): Promise<{
    cancelled: boolean;
    cancellationChargePaise: number;
    message: string;
  }> {
    if (this.mode !== 'live_write' || !env.ENABLE_LIVE_PORTER_WRITES) {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        'Live Porter cancellation writes are disabled on the server.',
        403
      );
    }
    this.throwUnverified('cancelBooking');
  }
}

