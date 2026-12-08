export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OUT_OF_STOCK'
  | 'COURIER_UNAVAILABLE'
  | 'PINCODE_NOT_SERVICEABLE'
  | 'QUOTE_EXPIRED'
  | 'PRICE_CHANGED'
  | 'DUPLICATE_OPERATION'
  | 'RECONCILIATION_REQUIRED'
  | 'INVALID_STATE_TRANSITION'
  | 'PICKUP_ADDRESS_NOT_ELIGIBLE'
  | 'LIVE_WRITES_DISABLED'
  | 'UNSUPPORTED_OPERATION'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_ERROR'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: unknown;

  constructor(code: ErrorCode, message: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

