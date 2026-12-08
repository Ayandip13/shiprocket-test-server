import { NormalizedShipmentStatus, OperatingMode, ProviderName } from '../../types/logistics.js';

export interface ParcelDetails {
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  declaredValue: number;
}

export interface PickupLocation {
  id?: string;
  pickupLocationName: string;
  contactName: string;
  phone: string;
  email: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  externalPickupId?: string;
  verified?: boolean;
}

export interface CourierOption {
  courierId: number;
  courierName: string;
  freightCharge: number;
  codCharge: number;
  totalCharge: number;
  estimatedDeliveryDays: number;
  estimatedDeliveryDate: string;
  etdHours?: number;
  codAvailable: boolean;
  transportMode: 'Air' | 'Surface' | 'Hyperlocal' | 'Unknown';
  rating?: number;
  recommendationTag?: 'CHEAPEST' | 'FASTEST' | 'RECOMMENDED';
  isSimulated: boolean;
}

export interface ShippingQuoteResult {
  provider: ProviderName;
  mode: OperatingMode;
  pickupPincode: string;
  deliveryPincode: string;
  serviceable: boolean;
  couriers: CourierOption[];
  providerRef?: string;
}

export interface ServiceabilityInput {
  pickupPincode: string;
  deliveryPincode: string;
  parcel: ParcelDetails;
  cod: boolean;
  correlationId?: string;
}

export interface CreateShipmentOrderInput {
  externalOrderReference: string;
  orderDate: string;
  pickupLocationName: string;
  billingCustomerName: string;
  billingLastName?: string;
  billingAddress: string;
  billingAddress2?: string;
  billingCity: string;
  billingPincode: string;
  billingState: string;
  billingCountry: string;
  billingEmail: string;
  billingPhone: string;
  shippingIsBilling: boolean;
  orderItems: Array<{
    name: string;
    sku: string;
    units: number;
    sellingPrice: number;
  }>;
  paymentMethod: 'Prepaid' | 'COD';
  shippingCharges: number;
  subTotal: number;
  parcel: ParcelDetails;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface ShipmentResult {
  provider: ProviderName;
  isSimulated: boolean;
  externalOrderId: string;
  externalShipmentId: string;
  status: NormalizedShipmentStatus;
  originalStatus?: string;
  awbNumber?: string;
  courierId?: number;
  courierName?: string;
  raw?: unknown;
}

export interface AssignCourierInput {
  externalShipmentId: string;
  courierId: number;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface AssignCourierResult {
  provider: ProviderName;
  isSimulated: boolean;
  externalShipmentId: string;
  awbNumber: string;
  courierId: number;
  courierName: string;
  assignedAt: Date;
  raw?: unknown;
}

export interface ShipmentDocument {
  provider: ProviderName;
  isSimulated: boolean;
  documentType: 'LABEL' | 'MANIFEST' | 'INVOICE';
  url: string;
  expiresAt?: Date;
  raw?: unknown;
}

export interface SchedulePickupInput {
  externalShipmentId: string;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface SchedulePickupResult {
  provider: ProviderName;
  isSimulated: boolean;
  pickupStatus: 'REQUESTED' | 'SCHEDULED';
  pickupReference?: string;
  pickupScheduledDate?: string;
  raw?: unknown;
}

export interface TrackingEventDTO {
  providerEventId?: string;
  status: NormalizedShipmentStatus;
  originalStatus: string;
  description: string;
  location: string;
  timestamp: Date;
}

export interface TrackShipmentResult {
  provider: ProviderName;
  isSimulated: boolean;
  awbNumber: string;
  currentStatus: NormalizedShipmentStatus;
  originalStatus: string;
  estimatedDeliveryDate?: string;
  trackingUrl?: string;
  events: TrackingEventDTO[];
  raw?: unknown;
}

export interface CancelShipmentInput {
  externalOrderId?: string;
  awbNumbers?: string[];
  reason?: string;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface CreateReturnInput {
  originalOrderReference: string;
  orderDate: string;
  pickupCustomerName: string;
  pickupAddress: string;
  pickupCity: string;
  pickupState: string;
  pickupPincode: string;
  pickupEmail: string;
  pickupPhone: string;
  returnLocationName: string;
  returnAddress: string;
  returnCity: string;
  returnState: string;
  returnPincode: string;
  returnEmail: string;
  returnPhone: string;
  orderItems: Array<{
    name: string;
    sku: string;
    units: number;
    sellingPrice: number;
  }>;
  subTotal: number;
  parcel: ParcelDetails;
  correlationId?: string;
  writeAuthorized?: boolean;
}

export interface ProviderError {
  provider: ProviderName;
  code: string;
  message: string;
  httpStatus?: number;
  retryable: boolean;
}

export interface UnsupportedOperationResult {
  supported: false;
  provider: ProviderName;
  operation: string;
  reason: string;
}

export interface AuthResult {
  authenticated: boolean;
  provider: ProviderName;
  mode: OperatingMode;
  authenticatedAt: Date;
  durationMs: number;
  message: string;
}

export interface LogisticsProvider {
  readonly providerName: ProviderName;
  readonly mode: OperatingMode;

  authenticate(correlationId?: string): Promise<AuthResult>;
  getCourierOptions(input: ServiceabilityInput): Promise<ShippingQuoteResult>;
  createPickupAddress(
    location: PickupLocation,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<PickupLocation | UnsupportedOperationResult>;
  getPickupAddresses(correlationId?: string): Promise<PickupLocation[]>;
  createShipmentOrder(input: CreateShipmentOrderInput): Promise<ShipmentResult>;
  assignCourier(input: AssignCourierInput): Promise<AssignCourierResult>;
  generateShippingLabel(
    externalShipmentId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument>;
  schedulePickup(input: SchedulePickupInput): Promise<SchedulePickupResult>;
  generateManifest(
    externalShipmentId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument>;
  generateInvoice(
    externalOrderId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument>;
  trackShipment(awbNumber: string, correlationId?: string): Promise<TrackShipmentResult>;
  cancelShipment(input: CancelShipmentInput): Promise<{ cancelled: boolean; message: string }>;
  createReturn(input: CreateReturnInput): Promise<ShipmentResult | UnsupportedOperationResult>;
  getShipmentDetails(
    externalOrderId: string,
    correlationId?: string
  ): Promise<ShipmentResult | null>;
}

