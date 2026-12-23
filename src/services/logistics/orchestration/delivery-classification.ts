import { DeliveryServiceCategory } from '../../../types/logistics.js';

export interface ClassificationResult {
  serviceCategory: DeliveryServiceCategory;
  classificationBasis: 'PROVIDER_EXPLICIT' | 'ESTIMATED_ARRIVAL_DERIVED';
  guaranteedCommitment: boolean;
}

/**
 * Classifies a courier/delivery option into normalized Bookmart service categories.
 * - Does NOT classify every air courier as NEXT_DAY.
 * - Does NOT classify every nearby courier as HYPERLOCAL_EXPRESS.
 * - Distinguishes explicit provider classification from ETA-derived classification.
 */
export function classifyDeliveryService(input: {
  provider: string;
  transportMode?: string;
  courierName?: string;
  estimatedDeliveryDays?: number | null;
  etdHours?: number | null;
  isExplicitHyperlocal?: boolean;
}): ClassificationResult {
  const mode = (input.transportMode || '').toLowerCase();
  const name = (input.courierName || '').toLowerCase();

  if (
    input.isExplicitHyperlocal ||
    input.provider === 'porter' ||
    input.provider === 'shiprocket_quick' ||
    mode === 'hyperlocal' ||
    name.includes('hyperlocal') ||
    name.includes('instant')
  ) {
    return {
      serviceCategory: 'HYPERLOCAL_EXPRESS',
      classificationBasis: 'PROVIDER_EXPLICIT',
      guaranteedCommitment: false,
    };
  }

  if (
    (typeof input.etdHours === 'number' && input.etdHours <= 12) ||
    input.estimatedDeliveryDays === 0
  ) {
    return {
      serviceCategory: 'SAME_DAY',
      classificationBasis: 'ESTIMATED_ARRIVAL_DERIVED',
      guaranteedCommitment: false,
    };
  }

  if (input.estimatedDeliveryDays === 1) {
    return {
      serviceCategory: 'NEXT_DAY',
      classificationBasis: 'ESTIMATED_ARRIVAL_DERIVED',
      guaranteedCommitment: false,
    };
  }

  if (mode === 'air') {
    return {
      serviceCategory: 'STANDARD_AIR',
      classificationBasis: 'PROVIDER_EXPLICIT',
      guaranteedCommitment: false,
    };
  }

  if (mode === 'surface') {
    return {
      serviceCategory: 'STANDARD_SURFACE',
      classificationBasis: 'PROVIDER_EXPLICIT',
      guaranteedCommitment: false,
    };
  }

  return {
    serviceCategory: 'STANDARD_OTHER',
    classificationBasis: 'ESTIMATED_ARRIVAL_DERIVED',
    guaranteedCommitment: false,
  };
}

