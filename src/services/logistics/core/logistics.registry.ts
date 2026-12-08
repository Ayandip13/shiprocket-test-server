import { env } from '../../../config/env.js';
import { OperatingMode } from '../../../types/logistics.js';
import { LogisticsProvider } from '../logistics.interface.js';
import { MockLogisticsProvider } from '../mock/mockLogistics.provider.js';
import { ShiprocketProvider } from '../shiprocket/shiprocket.provider.js';
import { MockPorterProvider } from '../providers/porter/mock-porter.provider.js';
import { PorterProvider } from '../providers/porter/porter.provider.js';
import { HyperlocalProvider } from '../providers/porter/porter.types.js';
import {
  LIVE_PORTER_UNVERIFIED_CAPABILITIES,
  MOCK_PORTER_CAPABILITIES,
  ProviderCapabilitiesMap,
  SHIPROCKET_CAPABILITIES,
} from './logistics.capabilities.js';

export function getShiprocketProvider(modeOverride?: OperatingMode): LogisticsProvider {
  const mode = modeOverride || env.SHIPROCKET_MODE;
  if (mode === 'mock') {
    return new MockLogisticsProvider();
  }
  return new ShiprocketProvider(mode);
}

export function getPorterProvider(modeOverride?: OperatingMode): HyperlocalProvider {
  const mode = modeOverride || env.PORTER_MODE;
  if (mode === 'mock') {
    return new MockPorterProvider();
  }
  return new PorterProvider(mode);
}

export function getAllProviderCapabilities(): ProviderCapabilitiesMap[] {
  const srConfigured =
    env.SHIPROCKET_MODE === 'mock' || Boolean(env.SHIPROCKET_EMAIL && env.SHIPROCKET_PASSWORD);
  const porterConfigured =
    env.PORTER_MODE === 'mock' || Boolean(env.PORTER_API_BASE_URL && env.PORTER_API_KEY);

  return [
    {
      provider: 'shiprocket',
      mode: env.SHIPROCKET_MODE,
      enabled: env.SHIPROCKET_ENABLED,
      configured: srConfigured,
      capabilities: SHIPROCKET_CAPABILITIES,
      notes:
        env.SHIPROCKET_MODE === 'mock'
          ? 'Deterministic mock Shiprocket simulation active.'
          : 'Connected to Shiprocket External API v1.',
    },
    {
      provider: 'porter',
      mode: env.PORTER_MODE,
      enabled: env.PORTER_ENABLED,
      configured: porterConfigured,
      capabilities:
        env.PORTER_MODE === 'mock' ? MOCK_PORTER_CAPABILITIES : LIVE_PORTER_UNVERIFIED_CAPABILITIES,
      notes:
        env.PORTER_MODE === 'mock'
          ? 'Deterministic mock Porter Two-Wheeler hyperlocal simulation active.'
          : 'Live Porter requires official private Porter Enterprise API onboarding & credentials.',
    },
  ];
}

