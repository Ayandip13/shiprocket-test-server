import crypto from 'crypto';
import {
  AuthResult,
  AssignCourierInput,
  AssignCourierResult,
  CancelShipmentInput,
  CourierOption,
  CreateReturnInput,
  CreateShipmentOrderInput,
  LogisticsProvider,
  PickupLocation,
  SchedulePickupInput,
  SchedulePickupResult,
  ServiceabilityInput,
  ShipmentDocument,
  ShipmentResult,
  ShippingQuoteResult,
  TrackShipmentResult,
} from '../logistics.interface.js';
import { OperatingMode, ProviderName } from '../../../types/logistics.js';
import { APIRequestLog } from '../../../models/APIRequestLog.js';
import { AppError } from '../../../utils/errors.js';
import { redactSensitiveData } from '../../../utils/redact.js';

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const MOCK_COURIERS_BASE = [
  {
    courierId: 901,
    courierName: 'Bengal Express Surface (Simulated)',
    baseRate: 34,
    perHalfKg: 14,
    codFee: 20,
    baseDays: 4,
    codAvailable: true,
    transportMode: 'Surface' as const,
    rating: 4.3,
  },
  {
    courierId: 902,
    courierName: 'Hooghly Priority Air (Simulated)',
    baseRate: 48,
    perHalfKg: 22,
    codFee: 25,
    baseDays: 2,
    codAvailable: true,
    transportMode: 'Air' as const,
    rating: 4.7,
  },
  {
    courierId: 903,
    courierName: 'Metro Same-Zone Flash (Simulated)',
    baseRate: 72,
    perHalfKg: 28,
    codFee: 30,
    baseDays: 1,
    codAvailable: true,
    transportMode: 'Air' as const,
    rating: 4.9,
  },
  {
    courierId: 904,
    courierName: 'National Book Post (Simulated)',
    baseRate: 29,
    perHalfKg: 10,
    codFee: 0,
    baseDays: 6,
    codAvailable: false,
    transportMode: 'Surface' as const,
    rating: 3.9,
  },
];

export class MockLogisticsProvider implements LogisticsProvider {
  public readonly providerName: ProviderName = 'mock';
  public readonly mode: OperatingMode = 'mock';

  private async logMockCall(
    endpoint: string,
    httpMethod: string,
    requestData: unknown,
    responseData: unknown,
    httpStatus: number,
    correlationId?: string,
    errorCategory?: string,
    errorMessage?: string
  ): Promise<void> {
    try {
      await APIRequestLog.create({
        provider: 'mock',
        endpoint,
        httpMethod,
        redactedRequestData: redactSensitiveData(requestData),
        redactedResponseData: redactSensitiveData(responseData),
        httpStatus,
        responseDurationMs: 18,
        correlationId: correlationId || crypto.randomUUID(),
        errorCategory,
        errorMessage,
        timestamp: new Date(),
      });
    } catch {
      // Logging should never crash primary business flow
    }
  }

  async authenticate(correlationId?: string): Promise<AuthResult> {
    const result: AuthResult = {
      authenticated: true,
      provider: 'mock',
      mode: 'mock',
      authenticatedAt: new Date(),
      durationMs: 12,
      message: 'Mock logistics provider authenticated (no external credentials required)',
    };
    await this.logMockCall('/mock/auth/login', 'POST', { mode: 'mock' }, result, 200, correlationId);
    return result;
  }

  async getCourierOptions(input: ServiceabilityInput): Promise<ShippingQuoteResult> {
    const { pickupPincode, deliveryPincode, parcel, cod, correlationId } = input;

    // Simulate non-serviceable PIN codes deterministically
    if (
      deliveryPincode.startsWith('999') ||
      deliveryPincode.startsWith('000') ||
      pickupPincode.startsWith('999')
    ) {
      const emptyResult: ShippingQuoteResult = {
        provider: 'mock',
        mode: 'mock',
        pickupPincode,
        deliveryPincode,
        serviceable: false,
        couriers: [],
        providerRef: `MOCK-NS-${Date.now()}`,
      };
      await this.logMockCall(
        '/mock/courier/serviceability',
        'GET',
        input,
        emptyResult,
        200,
        correlationId,
        'PINCODE_NOT_SERVICEABLE',
        `PIN code ${deliveryPincode} is not serviceable`
      );
      return emptyResult;
    }

    // Distance factor based on PIN code prefix difference
    const pickupPrefix = Number(pickupPincode.slice(0, 3));
    const deliveryPrefix = Number(deliveryPincode.slice(0, 3));
    const sameState = pickupPincode[0] === deliveryPincode[0];
    const zoneDistance = Math.abs(pickupPrefix - deliveryPrefix);
    const zoneSurcharge = sameState ? (zoneDistance < 15 ? 0 : 12) : 28;
    const extraDays = sameState ? (zoneDistance < 15 ? 0 : 1) : 2;
    const weightSlabs = Math.max(1, Math.ceil(parcel.weightKg / 0.5));

    let couriers: CourierOption[] = MOCK_COURIERS_BASE.filter((c) => !cod || c.codAvailable).map(
      (c) => {
        const freightCharge = Math.round(c.baseRate + (weightSlabs - 1) * c.perHalfKg + zoneSurcharge);
        const codCharge = cod ? c.codFee : 0;
        const totalCharge = freightCharge + codCharge;
        const estimatedDeliveryDays = c.baseDays + extraDays;
        return {
          courierId: c.courierId,
          courierName: c.courierName,
          freightCharge,
          codCharge,
          totalCharge,
          estimatedDeliveryDays,
          estimatedDeliveryDate: addDaysIso(estimatedDeliveryDays),
          etdHours: estimatedDeliveryDays * 24,
          codAvailable: c.codAvailable,
          transportMode: c.transportMode,
          rating: c.rating,
          isSimulated: true,
        };
      }
    );

    // Tag cheapest, fastest, recommended
    if (couriers.length > 0) {
      const byCost = [...couriers].sort((a, b) => a.totalCharge - b.totalCharge);
      const bySpeed = [...couriers].sort(
        (a, b) => a.estimatedDeliveryDays - b.estimatedDeliveryDays || a.totalCharge - b.totalCharge
      );
      const cheapestId = byCost[0].courierId;
      const fastestId = bySpeed[0].courierId;

      // Recommended: best balance (or courier 902 if present)
      const recommended =
        couriers.find((c) => c.courierId !== cheapestId && c.courierId !== fastestId) ||
        bySpeed[0];

      couriers = couriers.map((c) => {
        if (c.courierId === recommended.courierId) return { ...c, recommendationTag: 'RECOMMENDED' };
        if (c.courierId === cheapestId) return { ...c, recommendationTag: 'CHEAPEST' };
        if (c.courierId === fastestId) return { ...c, recommendationTag: 'FASTEST' };
        return c;
      });
    }

    const result: ShippingQuoteResult = {
      provider: 'mock',
      mode: 'mock',
      pickupPincode,
      deliveryPincode,
      serviceable: couriers.length > 0,
      couriers,
      providerRef: `MOCK-QUOTE-${Date.now()}`,
    };

    await this.logMockCall('/mock/courier/serviceability', 'GET', input, result, 200, correlationId);
    return result;
  }

  async createPickupAddress(
    location: PickupLocation,
    options?: { correlationId?: string }
  ): Promise<PickupLocation> {
    const registered: PickupLocation = {
      ...location,
      externalPickupId: `MOCK-PKP-${location.pincode}-${Date.now().toString().slice(-4)}`,
      verified: true,
    };
    await this.logMockCall(
      '/mock/settings/company/addpickup',
      'POST',
      location,
      registered,
      200,
      options?.correlationId
    );
    return registered;
  }

  async getPickupAddresses(correlationId?: string): Promise<PickupLocation[]> {
    await this.logMockCall('/mock/settings/company/pickup', 'GET', {}, { count: 0 }, 200, correlationId);
    return [];
  }

  async createShipmentOrder(input: CreateShipmentOrderInput): Promise<ShipmentResult> {
    const suffix = Date.now().toString().slice(-6);
    const result: ShipmentResult = {
      provider: 'mock',
      isSimulated: true,
      externalOrderId: `MOCK-ORD-${suffix}`,
      externalShipmentId: `MOCK-SHP-${suffix}`,
      status: 'SHIPMENT_CREATED',
      originalStatus: 'NEW (SIMULATED)',
    };
    await this.logMockCall(
      '/mock/orders/create/adhoc',
      'POST',
      input,
      result,
      200,
      input.correlationId
    );
    return result;
  }

  async assignCourier(input: AssignCourierInput): Promise<AssignCourierResult> {
    const courier = MOCK_COURIERS_BASE.find((c) => c.courierId === input.courierId);
    if (!courier) {
      throw new AppError(
        'COURIER_UNAVAILABLE',
        `Simulated courier ID ${input.courierId} is not available`,
        400
      );
    }

    const awbNumber = `MOCKAWB${Date.now().toString().slice(-8)}`;
    const result: AssignCourierResult = {
      provider: 'mock',
      isSimulated: true,
      externalShipmentId: input.externalShipmentId,
      awbNumber,
      courierId: courier.courierId,
      courierName: courier.courierName,
      assignedAt: new Date(),
    };

    await this.logMockCall('/mock/courier/assign/awb', 'POST', input, result, 200, input.correlationId);
    return result;
  }

  async generateShippingLabel(
    externalShipmentId: string,
    options?: { correlationId?: string }
  ): Promise<ShipmentDocument> {
    const doc: ShipmentDocument = {
      provider: 'mock',
      isSimulated: true,
      documentType: 'LABEL',
      url: `/api/v1/logistics/mock-docs/label/${externalShipmentId}`,
    };
    await this.logMockCall(
      '/mock/courier/generate/label',
      'POST',
      { shipment_id: [externalShipmentId] },
      doc,
      200,
      options?.correlationId
    );
    return doc;
  }

  async schedulePickup(input: SchedulePickupInput): Promise<SchedulePickupResult> {
    const result: SchedulePickupResult = {
      provider: 'mock',
      isSimulated: true,
      pickupStatus: 'SCHEDULED',
      pickupReference: `MOCK-PKP-TOKEN-${Date.now().toString().slice(-6)}`,
      pickupScheduledDate: addDaysIso(1),
    };
    await this.logMockCall(
      '/mock/courier/generate/pickup',
      'POST',
      input,
      result,
      200,
      input.correlationId
    );
    return result;
  }

  async generateManifest(
    externalShipmentId: string,
    options?: { correlationId?: string }
  ): Promise<ShipmentDocument> {
    const doc: ShipmentDocument = {
      provider: 'mock',
      isSimulated: true,
      documentType: 'MANIFEST',
      url: `/api/v1/logistics/mock-docs/manifest/${externalShipmentId}`,
    };
    await this.logMockCall(
      '/mock/manifests/generate',
      'POST',
      { shipment_id: [externalShipmentId] },
      doc,
      200,
      options?.correlationId
    );
    return doc;
  }

  async generateInvoice(
    externalOrderId: string,
    options?: { correlationId?: string }
  ): Promise<ShipmentDocument> {
    const doc: ShipmentDocument = {
      provider: 'mock',
      isSimulated: true,
      documentType: 'INVOICE',
      url: `/api/v1/logistics/mock-docs/invoice/${externalOrderId}`,
    };
    await this.logMockCall(
      '/mock/orders/print/invoice',
      'POST',
      { ids: [externalOrderId] },
      doc,
      200,
      options?.correlationId
    );
    return doc;
  }

  async trackShipment(awbNumber: string, correlationId?: string): Promise<TrackShipmentResult> {
    const result: TrackShipmentResult = {
      provider: 'mock',
      isSimulated: true,
      awbNumber,
      currentStatus: 'IN_TRANSIT',
      originalStatus: 'IN TRANSIT (SIMULATED)',
      estimatedDeliveryDate: addDaysIso(2),
      trackingUrl: `/api/v1/logistics/mock-docs/tracking/${awbNumber}`,
      events: [],
    };
    await this.logMockCall(
      `/mock/courier/track/awb/${awbNumber}`,
      'GET',
      { awbNumber },
      result,
      200,
      correlationId
    );
    return result;
  }

  async cancelShipment(input: CancelShipmentInput): Promise<{ cancelled: boolean; message: string }> {
    const result = {
      cancelled: true,
      message: `Simulated cancellation completed for ${input.externalOrderId || input.awbNumbers?.join(', ')}`,
    };
    await this.logMockCall('/mock/orders/cancel', 'POST', input, result, 200, input.correlationId);
    return result;
  }

  async createReturn(input: CreateReturnInput): Promise<ShipmentResult> {
    const suffix = Date.now().toString().slice(-6);
    const result: ShipmentResult = {
      provider: 'mock',
      isSimulated: true,
      externalOrderId: `MOCK-RET-ORD-${suffix}`,
      externalShipmentId: `MOCK-RET-SHP-${suffix}`,
      status: 'RETURN_REQUESTED',
      originalStatus: 'RETURN REQUESTED (SIMULATED)',
    };
    await this.logMockCall('/mock/orders/create/return', 'POST', input, result, 200, input.correlationId);
    return result;
  }

  async getShipmentDetails(
    externalOrderId: string,
    correlationId?: string
  ): Promise<ShipmentResult | null> {
    const result: ShipmentResult = {
      provider: 'mock',
      isSimulated: true,
      externalOrderId,
      externalShipmentId: externalOrderId.replace('ORD', 'SHP'),
      status: 'SHIPMENT_CREATED',
      originalStatus: 'SIMULATED',
    };
    await this.logMockCall(
      `/mock/orders/show/${externalOrderId}`,
      'GET',
      { externalOrderId },
      result,
      200,
      correlationId
    );
    return result;
  }

  async getHyperlocalCourierOptions(input: {
    pickupPincode: string;
    deliveryPincode: string;
    pickupCoords?: { latitude: number; longitude: number } | null;
    dropCoords?: { latitude: number; longitude: number } | null;
    parcel: ServiceabilityInput['parcel'];
    cod: boolean;
    strategy: 'only_local' | 'coordinate_hyperlocal';
    correlationId?: string;
  }): Promise<ShippingQuoteResult & { rawCouriersCount: number }> {
    const endpoint =
      input.strategy === 'only_local'
        ? '/mock/courier/serviceability/?only_local=1'
        : '/mock/courier/serviceability/?is_new_hyperlocal=1';

    if (
      input.strategy === 'coordinate_hyperlocal' &&
      (!input.pickupCoords ||
        !input.dropCoords ||
        !Number.isFinite(input.pickupCoords.latitude) ||
        !Number.isFinite(input.pickupCoords.longitude) ||
        !Number.isFinite(input.dropCoords.latitude) ||
        !Number.isFinite(input.dropCoords.longitude))
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Coordinate-based Shiprocket hyperlocal check (is_new_hyperlocal=1) requires valid lat_from, long_from, lat_to, long_to',
        400
      );
    }

    if (
      input.deliveryPincode.startsWith('999') ||
      input.deliveryPincode.startsWith('998') ||
      input.pickupPincode.startsWith('999')
    ) {
      const empty = {
        provider: 'mock' as const,
        mode: 'mock' as const,
        pickupPincode: input.pickupPincode,
        deliveryPincode: input.deliveryPincode,
        serviceable: false,
        couriers: [],
        rawCouriersCount: 0,
        providerRef: `MOCK-SR-HL-EMPTY-${Date.now()}`,
      };
      await this.logMockCall(endpoint, 'GET', input, empty, 200, input.correlationId);
      return empty;
    }

    // In mock mode, simulate Shiprocket native hyperlocal couriers only when intra-city prefix matches (e.g. 700xxx -> 700xxx)
    const sameMetro = input.pickupPincode.slice(0, 3) === input.deliveryPincode.slice(0, 3);
    const couriers: CourierOption[] = sameMetro
      ? [
          {
            courierId: 951,
            courierName: 'Shadowfax Local (Simulated SR Hyperlocal)',
            freightCharge: 49,
            codCharge: input.cod ? 20 : 0,
            totalCharge: input.cod ? 69 : 49,
            estimatedDeliveryDays: 0,
            estimatedDeliveryDate: addDaysIso(0),
            etdHours: 3,
            codAvailable: true,
            transportMode: 'Hyperlocal',
            rating: 4.4,
            recommendationTag: 'FASTEST',
            isSimulated: true,
          },
        ]
      : [];

    const res = {
      provider: 'mock' as const,
      mode: 'mock' as const,
      pickupPincode: input.pickupPincode,
      deliveryPincode: input.deliveryPincode,
      serviceable: couriers.length > 0,
      couriers,
      rawCouriersCount: couriers.length,
      providerRef: `MOCK-SR-HL-${Date.now()}`,
    };
    await this.logMockCall(endpoint, 'GET', input, res, 200, input.correlationId);
    return res;
  }

  async getReverseServiceability(input: {
    pickupPincode: string;
    deliveryPincode: string;
    parcel: ServiceabilityInput['parcel'];
    qcCheck?: boolean;
    correlationId?: string;
  }): Promise<ShippingQuoteResult> {
    const couriers: CourierOption[] = [
      {
        courierId: 961,
        courierName: input.qcCheck
          ? 'Delhivery Reverse QC (Simulated)'
          : 'Delhivery Reverse Surface (Simulated)',
        freightCharge: 65,
        codCharge: 0,
        totalCharge: 65,
        estimatedDeliveryDays: 4,
        estimatedDeliveryDate: addDaysIso(4),
        codAvailable: false,
        transportMode: 'Surface',
        rating: 4.5,
        isSimulated: true,
      },
    ];
    const res: ShippingQuoteResult = {
      provider: 'mock',
      mode: 'mock',
      pickupPincode: input.pickupPincode,
      deliveryPincode: input.deliveryPincode,
      serviceable: true,
      couriers,
      providerRef: `MOCK-SR-REV-${Date.now()}`,
    };
    await this.logMockCall('/mock/courier/serviceability/?is_return=1', 'GET', input, res, 200, input.correlationId);
    return res;
  }

  async getWalletBalance(correlationId?: string) {
    const res = { data: { balance_amount: '1500.00', currency: 'INR', isSimulated: true } };
    await this.logMockCall('/mock/account/details/wallet-balance', 'GET', {}, res, 200, correlationId);
    return res;
  }

  async getBillingStatement(
    _params: { page?: number; perPage?: number; from?: string; to?: string } = {},
    correlationId?: string
  ) {
    const res = {
      data: [{ id: 'MOCK-STMT-1', amount: '55.00', type: 'debit', description: 'Simulated freight' }],
      isSimulated: true,
    };
    await this.logMockCall('/mock/account/details/statement', 'GET', {}, res, 200, correlationId);
    return res;
  }

  async createForwardShipmentWrapper(input: CreateShipmentOrderInput & {
    mode?: 'Surface' | 'Air';
    courierId?: number;
    requestPickup?: boolean;
    printLabel?: boolean;
    generateManifest?: boolean;
  }) {
    const suffix = Date.now().toString().slice(-6);
    const res = {
      status: 1,
      isSimulated: true,
      payload: {
        order_id: `MOCK-WRAP-ORD-${suffix}`,
        shipment_id: `MOCK-WRAP-SHP-${suffix}`,
        awb_code: input.courierId ? `MOCKWRAPAWB${suffix}` : `MOCKWRAPAUTO${suffix}`,
        courier_company_id: input.courierId || 901,
        courier_name: 'Bengal Express Surface (Simulated Wrapper)',
        label_url: input.printLabel ? `/api/v1/logistics/mock-docs/label/MOCK-WRAP-SHP-${suffix}` : undefined,
        manifest_url: input.generateManifest ? `/api/v1/logistics/mock-docs/manifest/MOCK-WRAP-SHP-${suffix}` : undefined,
      },
    };
    await this.logMockCall('/mock/shipments/create/forward-shipment', 'POST', input, res, 200, input.correlationId);
    return res;
  }

  async createExchangeOrder(input: {
    exchangeOrderId: string;
    returnOrderId: string;
    correlationId?: string;
  }) {
    const suffix = Date.now().toString().slice(-6);
    const res = {
      isSimulated: true,
      exchange_order_id: input.exchangeOrderId,
      return_order_id: input.returnOrderId,
      external_order_id: `MOCK-EXC-ORD-${suffix}`,
      external_shipment_id: `MOCK-EXC-SHP-${suffix}`,
      status: 'EXCHANGE_REQUESTED',
    };
    await this.logMockCall('/mock/orders/create/exchange', 'POST', input, res, 200, input.correlationId);
    return res;
  }

  async getNdrShipments(correlationId?: string) {
    const res = { data: [], isSimulated: true };
    await this.logMockCall('/mock/ndr/all', 'GET', {}, res, 200, correlationId);
    return res;
  }
}

