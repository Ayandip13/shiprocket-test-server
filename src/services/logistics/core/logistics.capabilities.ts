export const PROVIDER_CAPABILITIES = [
  'QUOTATION',
  'SERVICEABILITY',
  'BOOKING',
  'TRACKING',
  'CANCELLATION',
  'WEBHOOKS',
  'COURIER_SELECTION',
  'AWB',
  'SHIPPING_LABEL',
  'MANIFEST',
  'SCHEDULED_PICKUP',
  'ON_DEMAND_PICKUP',
  'DRIVER_ASSIGNMENT',
  'LIVE_TRACKING_LINK',
  'COD_COLLECTION',
  'REVERSE_LOGISTICS',
  'PROOF_OF_DELIVERY',
] as const;

export type ProviderCapability = (typeof PROVIDER_CAPABILITIES)[number];

export interface ProviderCapabilitiesMap {
  provider: 'shiprocket' | 'porter';
  mode: 'mock' | 'live_readonly' | 'live_write';
  enabled: boolean;
  configured: boolean;
  capabilities: Record<ProviderCapability, boolean>;
  notes: string;
}

export const SHIPROCKET_CAPABILITIES: Record<ProviderCapability, boolean> = {
  QUOTATION: true,
  SERVICEABILITY: true,
  BOOKING: true,
  TRACKING: true,
  CANCELLATION: true,
  WEBHOOKS: true,
  COURIER_SELECTION: true,
  AWB: true,
  SHIPPING_LABEL: true,
  MANIFEST: true,
  SCHEDULED_PICKUP: true,
  ON_DEMAND_PICKUP: false,
  DRIVER_ASSIGNMENT: false,
  LIVE_TRACKING_LINK: true,
  COD_COLLECTION: true,
  REVERSE_LOGISTICS: true,
  PROOF_OF_DELIVERY: false,
};

export const MOCK_PORTER_CAPABILITIES: Record<ProviderCapability, boolean> = {
  QUOTATION: true,
  SERVICEABILITY: true,
  BOOKING: true,
  TRACKING: true,
  CANCELLATION: true,
  WEBHOOKS: true,
  COURIER_SELECTION: false,
  AWB: false,
  SHIPPING_LABEL: false,
  MANIFEST: false,
  SCHEDULED_PICKUP: false,
  ON_DEMAND_PICKUP: true,
  DRIVER_ASSIGNMENT: true,
  LIVE_TRACKING_LINK: true,
  COD_COLLECTION: false,
  REVERSE_LOGISTICS: false,
  PROOF_OF_DELIVERY: false,
};

export const LIVE_PORTER_UNVERIFIED_CAPABILITIES: Record<ProviderCapability, boolean> = {
  QUOTATION: false,
  SERVICEABILITY: false,
  BOOKING: false,
  TRACKING: false,
  CANCELLATION: false,
  WEBHOOKS: false,
  COURIER_SELECTION: false,
  AWB: false,
  SHIPPING_LABEL: false,
  MANIFEST: false,
  SCHEDULED_PICKUP: false,
  ON_DEMAND_PICKUP: false,
  DRIVER_ASSIGNMENT: false,
  LIVE_TRACKING_LINK: false,
  COD_COLLECTION: false,
  REVERSE_LOGISTICS: false,
  PROOF_OF_DELIVERY: false,
};

