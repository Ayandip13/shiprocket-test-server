import { NormalizedShipmentStatus } from '../../types/logistics.js';

const FORWARD_ORDER: Record<NormalizedShipmentStatus, number> = {
  ORDER_PLACED: 1,
  SELLER_CONFIRMATION_PENDING: 1,
  SELLER_CONFIRMED: 2,
  PACKAGE_PREPARING: 3,
  PACKAGE_READY: 4,
  QUOTE_REVALIDATION_REQUIRED: 4,
  BOOKING_PENDING: 5,
  BOOKING_CREATED: 5,
  DRIVER_ASSIGNMENT_PENDING: 6,
  DRIVER_ASSIGNED: 6,
  DRIVER_EN_ROUTE_TO_PICKUP: 7,
  DRIVER_ARRIVED_AT_PICKUP: 8,
  SHIPMENT_CREATED: 3,
  AWB_ASSIGNED: 4,
  LABEL_GENERATED: 5,
  PACKED: 6,
  PICKUP_REQUESTED: 7,
  PICKUP_SCHEDULED: 8,
  PICKED_UP: 9,
  IN_TRANSIT: 10,
  ARRIVED_AT_DESTINATION: 11,
  OUT_FOR_DELIVERY: 11,
  DELIVERED: 12,
  QUOTE_EXPIRED: 0,
  BOOKING_FAILED: 0,
  DRIVER_UNAVAILABLE: 6,
  PICKUP_FAILED: 8,
  DELIVERY_FAILED: 11,
  NDR: 11,
  RTO_INITIATED: 13,
  RTO_DELIVERED: 14,
  CANCELLATION_REQUESTED: 98,
  CANCELLED: 99,
  RETURN_REQUESTED: 15,
  RETURN_IN_TRANSIT: 16,
  RETURN_COMPLETED: 17,
  RECONCILIATION_REQUIRED: 0,
  ACTION_REQUIRED: 0,
  UNKNOWN_PROVIDER_STATUS: 0,
};

export const TERMINAL_STATUSES = new Set<NormalizedShipmentStatus>([
  'DELIVERED',
  'RTO_DELIVERED',
  'CANCELLED',
  'RETURN_COMPLETED',
]);

/**
 * Prevents delayed or out-of-order tracking events from regressing a shipment
 * to an earlier stage (e.g., an IN_TRANSIT webhook arriving after DELIVERED).
 */
export function shouldAcceptStatusTransition(
  current: NormalizedShipmentStatus,
  incoming: NormalizedShipmentStatus
): boolean {
  if (current === incoming) return false;

  // Never move out of CANCELLED or RTO_DELIVERED or RETURN_COMPLETED
  if (current === 'CANCELLED' || current === 'RTO_DELIVERED' || current === 'RETURN_COMPLETED') {
    return false;
  }

  // From DELIVERED, only allow return flows
  if (current === 'DELIVERED') {
    return (
      incoming === 'RETURN_REQUESTED' ||
      incoming === 'RETURN_IN_TRANSIT' ||
      incoming === 'RETURN_COMPLETED'
    );
  }

  // Exception / action flows can happen from transit/pickup states
  if (
    incoming === 'NDR' ||
    incoming === 'DELIVERY_FAILED' ||
    incoming === 'RTO_INITIATED' ||
    incoming === 'CANCELLED' ||
    incoming === 'ACTION_REQUIRED'
  ) {
    return true;
  }

  if (incoming === 'UNKNOWN_PROVIDER_STATUS') {
    return false;
  }

  const currentRank = FORWARD_ORDER[current] ?? 0;
  const incomingRank = FORWARD_ORDER[incoming] ?? 0;
  return incomingRank >= currentRank;
}

/**
 * Maps official Shiprocket status strings & numeric status codes
 * to Bookmart's normalized internal shipment statuses.
 */
export function mapShiprocketStatus(
  statusText?: string,
  statusCode?: number | string
): NormalizedShipmentStatus {
  const normalizedText = (statusText || '').trim().toUpperCase();
  const code = statusCode !== undefined ? Number(statusCode) : NaN;

  // Numeric code mappings documented by Shiprocket
  if (!Number.isNaN(code)) {
    switch (code) {
      case 1:
        return 'AWB_ASSIGNED';
      case 2:
        return 'LABEL_GENERATED';
      case 3:
      case 4:
        return 'PICKUP_SCHEDULED';
      case 5:
        return 'CANCELLED';
      case 6:
      case 18:
      case 42:
        return 'IN_TRANSIT';
      case 7:
        return 'DELIVERED';
      case 8:
        return 'CANCELLED';
      case 9:
      case 13:
      case 14:
        return 'RTO_INITIATED';
      case 10:
      case 15:
        return 'RTO_DELIVERED';
      case 17:
        return 'OUT_FOR_DELIVERY';
      case 19:
        return 'PICKUP_REQUESTED';
      case 20:
        return 'ACTION_REQUIRED';
      case 21:
      case 22:
        return 'NDR';
      case 38:
        return 'PICKED_UP';
      default:
        break;
    }
  }

  if (!normalizedText) return 'UNKNOWN_PROVIDER_STATUS';

  if (normalizedText.includes('DELIVERED') && normalizedText.includes('RTO')) return 'RTO_DELIVERED';
  if (normalizedText.includes('RTO')) return 'RTO_INITIATED';
  if (normalizedText.includes('RETURN') && normalizedText.includes('COMPLETE')) return 'RETURN_COMPLETED';
  if (normalizedText.includes('RETURN') && normalizedText.includes('TRANSIT')) return 'RETURN_IN_TRANSIT';
  if (normalizedText.includes('RETURN')) return 'RETURN_REQUESTED';
  if (normalizedText.includes('OUT FOR DELIVERY')) return 'OUT_FOR_DELIVERY';
  if (normalizedText === 'DELIVERED') return 'DELIVERED';
  if (normalizedText.includes('UNDELIVERED') || normalizedText.includes('NDR')) return 'NDR';
  if (normalizedText.includes('FAILED')) return 'DELIVERY_FAILED';
  if (normalizedText.includes('CANCEL')) return 'CANCELLED';
  if (normalizedText.includes('IN TRANSIT') || normalizedText === 'SHIPPED') return 'IN_TRANSIT';
  if (normalizedText.includes('PICKED UP') || normalizedText.includes('PICKUP DONE')) return 'PICKED_UP';
  if (normalizedText.includes('PICKUP SCHEDULED')) return 'PICKUP_SCHEDULED';
  if (normalizedText.includes('OUT FOR PICKUP') || normalizedText.includes('PICKUP')) return 'PICKUP_REQUESTED';
  if (normalizedText.includes('LABEL')) return 'LABEL_GENERATED';
  if (normalizedText.includes('AWB')) return 'AWB_ASSIGNED';
  if (normalizedText === 'NEW') return 'SHIPMENT_CREATED';

  return 'UNKNOWN_PROVIDER_STATUS';
}

