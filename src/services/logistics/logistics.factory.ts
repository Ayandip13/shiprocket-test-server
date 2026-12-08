import { env } from '../../config/env.js';
import { LogisticsProvider } from './logistics.interface.js';
import { MockLogisticsProvider } from './mock/mockLogistics.provider.js';
import { ShiprocketProvider } from './shiprocket/shiprocket.provider.js';
import { OperatingMode, ProviderName } from '../../types/logistics.js';

let cachedProvider: LogisticsProvider | null = null;

export function getLogisticsProvider(override?: {
  provider?: ProviderName;
  mode?: OperatingMode;
}): LogisticsProvider {
  if (override?.provider) {
    if (override.provider === 'shiprocket') {
      return new ShiprocketProvider(override.mode || env.LOGISTICS_MODE);
    }
    return new MockLogisticsProvider();
  }

  if (!cachedProvider) {
    if (env.LOGISTICS_PROVIDER === 'shiprocket' && env.LOGISTICS_MODE !== 'mock') {
      cachedProvider = new ShiprocketProvider(env.LOGISTICS_MODE);
    } else {
      cachedProvider = new MockLogisticsProvider();
    }
  }

  return cachedProvider;
}

export function resetLogisticsProviderCache(): void {
  cachedProvider = null;
}

export function getRuntimeLogisticsConfig() {
  return {
    provider: env.LOGISTICS_PROVIDER,
    mode: env.LOGISTICS_MODE,
    liveWritesEnabled: env.ENABLE_LIVE_SHIPROCKET_WRITES && env.LOGISTICS_MODE === 'live_write',
    quoteTtlSeconds: env.SHIPPING_QUOTE_TTL_SECONDS,
    shiprocketConfigured: Boolean(env.SHIPROCKET_EMAIL && env.SHIPROCKET_PASSWORD),
  };
}

