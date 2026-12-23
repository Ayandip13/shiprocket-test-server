import dotenv from 'dotenv';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return val.toLowerCase() === 'true';
  });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/bookmart_logistics_lab'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default('bookmart_test_jwt_secret_1234567890'),
  CLIENT_URL: z.string().url().default('http://localhost:5173'),

  // Legacy & Shiprocket configuration (preserved)
  LOGISTICS_PROVIDER: z.enum(['mock', 'shiprocket']).default('mock'),
  LOGISTICS_MODE: z.enum(['mock', 'live_readonly', 'live_write']).default('mock'),
  SHIPROCKET_BASE_URL: z.string().url().default('https://apiv2.shiprocket.in/v1/external'),
  SHIPROCKET_EMAIL: z.string().optional().default(''),
  SHIPROCKET_PASSWORD: z.string().optional().default(''),
  SHIPROCKET_WEBHOOK_SECRET: z.string().optional().default(''),
  ENABLE_LIVE_SHIPROCKET_WRITES: booleanString.default(false),

  // Hybrid Multi-Provider Logistics configuration
  SHIPROCKET_ENABLED: booleanString.default(true),
  SHIPROCKET_STANDARD_ENABLED: booleanString.default(true),
  SHIPROCKET_HYPERLOCAL_ENABLED: booleanString.default(true),
  SHIPROCKET_QUICK_ENABLED: booleanString.default(true),
  PORTER_ENABLED: booleanString.default(true),
  SHIPROCKET_MODE: z.enum(['mock', 'live_readonly', 'live_write']).optional(),
  SHIPROCKET_HYPERLOCAL_MODE: z.enum(['mock', 'live_readonly', 'live_write']).optional(),
  SHIPROCKET_QUICK_MODE: z.enum(['mock', 'live_readonly', 'live_write']).default('mock'),
  PORTER_MODE: z.enum(['mock', 'live_readonly', 'live_write']).default('mock'),
  ENABLE_LIVE_SHIPROCKET_QUICK_WRITES: booleanString.default(false),
  HYPERLOCAL_MAX_DISTANCE_KM: z.coerce.number().min(1).max(100).default(15),
  HYPERLOCAL_ROUTING_MODE: z
    .enum([
      'offer_both',
      'prefer_porter',
      'porter_only_local',
      'OFFER_ALL_ELIGIBLE',
      'PREFER_HYPERLOCAL',
      'PREFER_LOWEST_COST',
      'PREFER_EARLIEST_ARRIVAL',
      'STANDARD_ONLY',
    ])
    .default('offer_both'),

  // Porter live integration configuration
  PORTER_API_BASE_URL: z.string().optional().default(''),
  PORTER_API_KEY: z.string().optional().default(''),
  PORTER_WEBHOOK_SECRET: z.string().optional().default(''),
  ENABLE_LIVE_PORTER_WRITES: booleanString.default(false),

  // Distance & Geocoding
  GEOCODING_PROVIDER: z.enum(['mock', 'nominatim', 'google']).default('mock'),
  GEOCODING_API_KEY: z.string().optional().default(''),
  ROUTING_PROVIDER: z.enum(['mock', 'osrm', 'google']).default('mock'),
  ROUTING_API_KEY: z.string().optional().default(''),

  // Quotation & Mock Porter settings
  SHIPPING_QUOTE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  PORTER_QUOTE_TTL_SECONDS: z.coerce.number().int().min(30).max(1800).default(120),
  MAX_AUTO_FARE_INCREASE_PAISE: z.coerce.number().int().min(0).default(0),
  MOCK_PORTER_BASE_FARE_PAISE: z.coerce.number().int().min(0).default(3500),
  MOCK_PORTER_PER_KM_PAISE: z.coerce.number().int().min(0).default(700),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  USE_IN_MEMORY_DB: booleanString.default(false),
});

export type AppEnv = Omit<z.infer<typeof envSchema>, 'SHIPROCKET_MODE' | 'SHIPROCKET_HYPERLOCAL_MODE'> & {
  SHIPROCKET_MODE: 'mock' | 'live_readonly' | 'live_write';
  SHIPROCKET_HYPERLOCAL_MODE: 'mock' | 'live_readonly' | 'live_write';
};

export function loadEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.safeParse(merged);

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const raw = parsed.data;
  const shiprocketMode = raw.SHIPROCKET_MODE || raw.LOGISTICS_MODE;
  const shiprocketHyperlocalMode = raw.SHIPROCKET_HYPERLOCAL_MODE || shiprocketMode;

  if (raw.LOGISTICS_MODE === 'live_write' || shiprocketMode === 'live_write') {
    if (!raw.ENABLE_LIVE_SHIPROCKET_WRITES) {
      throw new Error(
        'Unsafe configuration: LOGISTICS_MODE=live_write requires ENABLE_LIVE_SHIPROCKET_WRITES=true'
      );
    }
    if (raw.LOGISTICS_PROVIDER !== 'shiprocket' && !raw.SHIPROCKET_MODE) {
      throw new Error(
        'Contradictory configuration: LOGISTICS_MODE=live_write requires LOGISTICS_PROVIDER=shiprocket'
      );
    }
  }

  if (shiprocketMode !== 'mock' && raw.SHIPROCKET_ENABLED) {
    if (!raw.SHIPROCKET_EMAIL || !raw.SHIPROCKET_PASSWORD) {
      throw new Error(
        'Incomplete configuration: live Shiprocket modes require SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD'
      );
    }
  }

  if (raw.PORTER_MODE === 'live_write' && !raw.ENABLE_LIVE_PORTER_WRITES) {
    throw new Error(
      'Unsafe configuration: PORTER_MODE=live_write requires ENABLE_LIVE_PORTER_WRITES=true'
    );
  }

  if (raw.SHIPROCKET_QUICK_MODE === 'live_write' && !raw.ENABLE_LIVE_SHIPROCKET_QUICK_WRITES) {
    throw new Error(
      'Unsafe configuration: SHIPROCKET_QUICK_MODE=live_write requires ENABLE_LIVE_SHIPROCKET_QUICK_WRITES=true'
    );
  }

  if (
    raw.NODE_ENV === 'test' &&
    (raw.LOGISTICS_MODE === 'live_write' ||
      raw.PORTER_MODE === 'live_write' ||
      raw.SHIPROCKET_QUICK_MODE === 'live_write')
  ) {
    throw new Error(
      'Unsafe configuration: live_write mode is forbidden in test environment'
    );
  }

  return {
    ...raw,
    SHIPROCKET_MODE: shiprocketMode,
    SHIPROCKET_HYPERLOCAL_MODE: shiprocketHyperlocalMode,
  };
}

export const env: AppEnv = loadEnv();
