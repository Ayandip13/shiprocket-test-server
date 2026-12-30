import axios, { AxiosError, AxiosInstance } from 'axios';
import crypto from 'crypto';
import { env } from '../../../config/env.js';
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
  UnsupportedOperationResult,
} from '../logistics.interface.js';
import { OperatingMode, ProviderName } from '../../../types/logistics.js';
import { APIRequestLog } from '../../../models/APIRequestLog.js';
import { AppError } from '../../../utils/errors.js';
import { redactSensitiveData } from '../../../utils/redact.js';
import { mapShiprocketStatus } from '../statusMapper.js';
import { logger } from '../../../utils/logger.js';

interface TokenCache {
  token: string;
  expiresAt: number;
  authenticatedAt: Date;
}

export class ShiprocketProvider implements LogisticsProvider {
  public readonly providerName: ProviderName = 'shiprocket';
  public readonly mode: OperatingMode;
  private client: AxiosInstance;
  private tokenCache: TokenCache | null = null;
  private authPromise: Promise<AuthResult> | null = null;

  constructor(mode: OperatingMode) {
    this.mode = mode;
    this.client = axios.create({
      baseURL: env.SHIPROCKET_BASE_URL,
      timeout: 15000,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  private assertWriteAllowed(operation: string, writeAuthorized?: boolean): void {
    if (this.mode !== 'live_write') {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        `Operation "${operation}" is blocked in ${this.mode} mode. Live writes are disabled.`,
        403
      );
    }
    if (!env.ENABLE_LIVE_SHIPROCKET_WRITES) {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        'ENABLE_LIVE_SHIPROCKET_WRITES is false on the server.',
        403
      );
    }
    if (!writeAuthorized) {
      throw new AppError(
        'LIVE_WRITES_DISABLED',
        `Explicit write authorization confirmation is required for live operation "${operation}".`,
        403
      );
    }
  }

  private async logCall(
    endpoint: string,
    httpMethod: string,
    requestData: unknown,
    responseData: unknown,
    httpStatus: number | undefined,
    durationMs: number,
    correlationId?: string,
    errorCategory?: string,
    errorMessage?: string
  ): Promise<void> {
    try {
      await APIRequestLog.create({
        provider: 'shiprocket',
        endpoint,
        httpMethod,
        redactedRequestData: redactSensitiveData(requestData),
        redactedResponseData: redactSensitiveData(responseData),
        httpStatus,
        responseDurationMs: durationMs,
        correlationId: correlationId || crypto.randomUUID(),
        errorCategory,
        errorMessage,
        timestamp: new Date(),
      });
    } catch {
      // Never fail primary operation due to log persistence error
    }
  }

  async authenticate(correlationId?: string): Promise<AuthResult> {
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAt - 60_000) {
      return {
        authenticated: true,
        provider: 'shiprocket',
        mode: this.mode,
        authenticatedAt: this.tokenCache.authenticatedAt,
        durationMs: 0,
        message: 'Using cached Shiprocket token',
      };
    }

    // Deduplicate concurrent authentication calls
    if (this.authPromise) {
      return this.authPromise;
    }

    this.authPromise = (async () => {
      const start = Date.now();
      try {
        if (!env.SHIPROCKET_EMAIL || !env.SHIPROCKET_PASSWORD) {
          throw new AppError(
            'PROVIDER_AUTH_FAILED',
            'Shiprocket API user credentials are not configured',
            401
          );
        }

        const resp = await this.client.post<{ token?: string }>('/auth/login', {
          email: env.SHIPROCKET_EMAIL,
          password: env.SHIPROCKET_PASSWORD,
        });

        const durationMs = Date.now() - start;
        const token = resp.data?.token;
        if (!token) {
          throw new AppError(
            'PROVIDER_AUTH_FAILED',
            'Shiprocket auth response did not include a token',
            502
          );
        }

        const authenticatedAt = new Date();
        // Shiprocket tokens are valid for 240 hours (10 days); cache for 230 hours safely
        this.tokenCache = {
          token,
          expiresAt: Date.now() + 230 * 3600 * 1000,
          authenticatedAt,
        };

        await this.logCall(
          '/auth/login',
          'POST',
          { email: env.SHIPROCKET_EMAIL, password: '[REDACTED]' },
          { authenticated: true, token: '[REDACTED]' },
          resp.status,
          durationMs,
          correlationId
        );

        return {
          authenticated: true,
          provider: 'shiprocket',
          mode: this.mode,
          authenticatedAt,
          durationMs,
          message: 'Authenticated with Shiprocket External API',
        };
      } catch (err) {
        const durationMs = Date.now() - start;
        const axErr = err as AxiosError<{ message?: string }>;
        const status = axErr.response?.status;
        const msg = axErr.response?.data?.message || (err as Error).message;

        await this.logCall(
          '/auth/login',
          'POST',
          { email: env.SHIPROCKET_EMAIL, password: '[REDACTED]' },
          axErr.response?.data || { message: msg },
          status,
          durationMs,
          correlationId,
          'PROVIDER_AUTH_FAILED',
          msg
        );

        if (err instanceof AppError) throw err;
        throw new AppError(
          'PROVIDER_AUTH_FAILED',
          `Shiprocket authentication failed: ${msg}`,
          status === 401 || status === 403 ? 401 : 502
        );
      } finally {
        this.authPromise = null;
      }
    })();

    return this.authPromise;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    options: {
      params?: Record<string, unknown>;
      data?: unknown;
      correlationId?: string;
      idempotent?: boolean;
    } = {},
    attempt = 0
  ): Promise<T> {
    await this.authenticate(options.correlationId);
    const start = Date.now();
    const correlationId = options.correlationId || crypto.randomUUID();

    try {
      const resp = await this.client.request<T>({
        method,
        url: endpoint,
        params: options.params,
        data: options.data,
        headers: {
          Authorization: `Bearer ${this.tokenCache!.token}`,
        },
      });

      const durationMs = Date.now() - start;
      await this.logCall(
        endpoint,
        method,
        options.params || options.data || {},
        resp.data,
        resp.status,
        durationMs,
        correlationId
      );

      return resp.data;
    } catch (err) {
      const durationMs = Date.now() - start;
      const axErr = err as AxiosError<{ message?: string; errors?: unknown }>;
      const status = axErr.response?.status;
      const isTimeout = axErr.code === 'ECONNABORTED' || axErr.code === 'ETIMEDOUT';

      await this.logCall(
        endpoint,
        method,
        options.params || options.data || {},
        axErr.response?.data || { message: axErr.message },
        status,
        durationMs,
        correlationId,
        isTimeout ? 'PROVIDER_TIMEOUT' : status === 429 ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_ERROR',
        axErr.response?.data?.message || axErr.message
      );

      // Single controlled retry on 401 token expiry
      if (status === 401 && attempt === 0) {
        this.tokenCache = null;
        return this.request<T>(method, endpoint, options, 1);
      }

      // Exponential backoff with jitter ONLY for idempotent GETs or explicit 429 rate-limits
      const canRetry =
        attempt < 2 &&
        (status === 429 || (options.idempotent !== false && method === 'GET' && (!status || status >= 500)));

      if (canRetry) {
        const delayMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        logger.warn({ endpoint, status, attempt, delayMs }, 'Retrying Shiprocket API request');
        await new Promise((r) => setTimeout(r, delayMs));
        return this.request<T>(method, endpoint, options, attempt + 1);
      }

      if (isTimeout) {
        throw new AppError(
          'PROVIDER_TIMEOUT',
          `Shiprocket request to ${endpoint} timed out`,
          504
        );
      }
      if (status === 429) {
        throw new AppError(
          'PROVIDER_RATE_LIMITED',
          'Shiprocket API rate limit exceeded. Please retry shortly.',
          429
        );
      }

      const msg = axErr.response?.data?.message || axErr.message || 'Shiprocket API error';
      throw new AppError('PROVIDER_ERROR', msg, status && status >= 400 && status < 500 ? status : 502, axErr.response?.data);
    }
  }

  async getCourierOptions(input: ServiceabilityInput): Promise<ShippingQuoteResult> {
    const resp = await this.request<{
      status?: number;
      data?: {
        available_courier_companies?: Array<{
          courier_company_id: number;
          courier_name: string;
          freight_charge: number;
          cod_charges?: number;
          rate?: number;
          etd?: string;
          estimated_delivery_days?: string | number;
          etd_hours?: number;
          cod?: number;
          is_surface?: boolean;
          is_hyperlocal?: boolean;
          rating?: number;
        }>;
      };
    }>('GET', '/courier/serviceability/', {
      params: {
        pickup_postcode: input.pickupPincode,
        delivery_postcode: input.deliveryPincode,
        weight: input.parcel.weightKg,
        cod: input.cod ? 1 : 0,
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        declared_value: input.parcel.declaredValue,
      },
      correlationId: input.correlationId,
      idempotent: true,
    });

    const rawCouriers = resp?.data?.available_courier_companies || [];
    let couriers: CourierOption[] = rawCouriers.map((c) => {
      const freightCharge = Number(c.freight_charge ?? c.rate ?? 0);
      const codCharge = input.cod ? Number(c.cod_charges ?? 0) : 0;
      const totalCharge = Number(c.rate ?? freightCharge + codCharge);
      const estimatedDeliveryDays = Number(c.estimated_delivery_days ?? 0) || 5;
      const transportMode: CourierOption['transportMode'] = c.is_hyperlocal
        ? 'Hyperlocal'
        : c.is_surface
          ? 'Surface'
          : 'Air';

      return {
        courierId: Number(c.courier_company_id),
        courierName: c.courier_name,
        freightCharge,
        codCharge,
        totalCharge,
        estimatedDeliveryDays,
        estimatedDeliveryDate: c.etd || '',
        etdHours: c.etd_hours,
        codAvailable: Number(c.cod) === 1,
        transportMode,
        rating: c.rating,
        isSimulated: false,
      };
    });

    if (couriers.length > 0) {
      const byCost = [...couriers].sort((a, b) => a.totalCharge - b.totalCharge);
      const bySpeed = [...couriers].sort(
        (a, b) => a.estimatedDeliveryDays - b.estimatedDeliveryDays || a.totalCharge - b.totalCharge
      );
      const cheapestId = byCost[0].courierId;
      const fastestId = bySpeed[0].courierId;
      const recommended =
        couriers.find((c) => c.courierId !== cheapestId && c.courierId !== fastestId) || bySpeed[0];

      couriers = couriers.map((c) => {
        if (c.courierId === recommended.courierId) return { ...c, recommendationTag: 'RECOMMENDED' };
        if (c.courierId === cheapestId) return { ...c, recommendationTag: 'CHEAPEST' };
        if (c.courierId === fastestId) return { ...c, recommendationTag: 'FASTEST' };
        return c;
      });
    }

    return {
      provider: 'shiprocket',
      mode: this.mode,
      pickupPincode: input.pickupPincode,
      deliveryPincode: input.deliveryPincode,
      serviceable: couriers.length > 0,
      couriers,
      providerRef: `SR-SVC-${Date.now()}`,
    };
  }

  async getPickupAddresses(correlationId?: string): Promise<PickupLocation[]> {
    const resp = await this.request<{
      data?: {
        shipping_address?: Array<{
          id: number;
          pickup_location: string;
          name: string;
          email: string;
          phone: string;
          address: string;
          address_2?: string;
          city: string;
          state: string;
          pin_code: string;
          country: string;
          status?: number;
        }>;
      };
    }>('GET', '/settings/company/pickup', { correlationId, idempotent: true });

    const list = resp?.data?.shipping_address || [];
    return list.map((p) => ({
      externalPickupId: String(p.id),
      pickupLocationName: p.pickup_location,
      contactName: p.name,
      email: p.email,
      phone: p.phone,
      addressLine1: p.address,
      addressLine2: p.address_2 || '',
      city: p.city,
      state: p.state,
      pincode: String(p.pin_code),
      country: p.country || 'India',
      verified: p.status === 1 || p.status === undefined,
    }));
  }

  async createPickupAddress(
    location: PickupLocation,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<PickupLocation | UnsupportedOperationResult> {
    this.assertWriteAllowed('createPickupAddress', options?.writeAuthorized);

    const resp = await this.request<{
      success?: boolean;
      address?: { id?: number; pickup_location?: string };
    }>('POST', '/settings/company/addpickup', {
      data: {
        pickup_location: location.pickupLocationName,
        name: location.contactName,
        email: location.email,
        phone: location.phone,
        address: location.addressLine1,
        address_2: location.addressLine2 || '',
        city: location.city,
        state: location.state,
        country: location.country || 'India',
        pin_code: location.pincode,
      },
      correlationId: options?.correlationId,
      idempotent: false,
    });

    return {
      ...location,
      externalPickupId: resp?.address?.id ? String(resp.address.id) : undefined,
      verified: true,
    };
  }

  async createShipmentOrder(input: CreateShipmentOrderInput): Promise<ShipmentResult> {
    this.assertWriteAllowed('createShipmentOrder', input.writeAuthorized);

    const resp = await this.request<{
      order_id?: number;
      shipment_id?: number;
      status?: string;
      status_code?: number;
    }>('POST', '/orders/create/adhoc', {
      data: {
        order_id: input.externalOrderReference,
        order_date: input.orderDate,
        pickup_location: input.pickupLocationName,
        billing_customer_name: input.billingCustomerName,
        billing_last_name: input.billingLastName || '',
        billing_address: input.billingAddress,
        billing_address_2: input.billingAddress2 || '',
        billing_city: input.billingCity,
        billing_pincode: input.billingPincode,
        billing_state: input.billingState,
        billing_country: input.billingCountry || 'India',
        billing_email: input.billingEmail,
        billing_phone: input.billingPhone,
        shipping_is_billing: input.shippingIsBilling,
        order_items: input.orderItems.map((i) => ({
          name: i.name,
          sku: i.sku,
          units: i.units,
          selling_price: i.sellingPrice,
        })),
        payment_method: input.paymentMethod,
        shipping_charges: input.shippingCharges,
        sub_total: input.subTotal,
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        weight: input.parcel.weightKg,
      },
      correlationId: input.correlationId,
      idempotent: false,
    });

    if (!resp.order_id || !resp.shipment_id) {
      throw new AppError(
        'PROVIDER_ERROR',
        'Shiprocket order creation response missing order_id or shipment_id',
        502,
        resp
      );
    }

    return {
      provider: 'shiprocket',
      isSimulated: false,
      externalOrderId: String(resp.order_id),
      externalShipmentId: String(resp.shipment_id),
      status: mapShiprocketStatus(resp.status, resp.status_code),
      originalStatus: resp.status || 'NEW',
      raw: resp,
    };
  }

  async assignCourier(input: AssignCourierInput): Promise<AssignCourierResult> {
    this.assertWriteAllowed('assignCourier', input.writeAuthorized);

    const resp = await this.request<{
      awb_assign_status?: number;
      response?: {
        data?: {
          awb_code?: string;
          courier_company_id?: number;
          courier_name?: string;
        };
      };
    }>('POST', '/courier/assign/awb', {
      data: {
        shipment_id: Number(input.externalShipmentId),
        courier_id: Number(input.courierId),
      },
      correlationId: input.correlationId,
      idempotent: false,
    });

    const data = resp?.response?.data;
    if (!data?.awb_code) {
      throw new AppError('PROVIDER_ERROR', 'AWB assignment failed: no awb_code returned', 400, resp);
    }

    return {
      provider: 'shiprocket',
      isSimulated: false,
      externalShipmentId: input.externalShipmentId,
      awbNumber: data.awb_code,
      courierId: Number(data.courier_company_id ?? input.courierId),
      courierName: data.courier_name || `Courier ${input.courierId}`,
      assignedAt: new Date(),
      raw: resp,
    };
  }

  async generateShippingLabel(
    externalShipmentId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument> {
    this.assertWriteAllowed('generateShippingLabel', options?.writeAuthorized);

    const resp = await this.request<{ label_url?: string }>('POST', '/courier/generate/label', {
      data: { shipment_id: [Number(externalShipmentId)] },
      correlationId: options?.correlationId,
      idempotent: true,
    });

    if (!resp.label_url) {
      throw new AppError('PROVIDER_ERROR', 'Shiprocket label URL was not returned', 502, resp);
    }

    return {
      provider: 'shiprocket',
      isSimulated: false,
      documentType: 'LABEL',
      url: resp.label_url,
      raw: resp,
    };
  }

  async schedulePickup(input: SchedulePickupInput): Promise<SchedulePickupResult> {
    this.assertWriteAllowed('schedulePickup', input.writeAuthorized);

    const resp = await this.request<{
      pickup_status?: number;
      response?: {
        pickup_scheduled_date?: string;
        pickup_token_number?: string;
      };
    }>('POST', '/courier/generate/pickup', {
      data: { shipment_id: [Number(input.externalShipmentId)] },
      correlationId: input.correlationId,
      idempotent: false,
    });

    return {
      provider: 'shiprocket',
      isSimulated: false,
      pickupStatus: 'SCHEDULED',
      pickupReference: resp?.response?.pickup_token_number,
      pickupScheduledDate: resp?.response?.pickup_scheduled_date,
      raw: resp,
    };
  }

  async generateManifest(
    externalShipmentId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument> {
    this.assertWriteAllowed('generateManifest', options?.writeAuthorized);

    const resp = await this.request<{ manifest_url?: string }>('POST', '/manifests/generate', {
      data: { shipment_id: [Number(externalShipmentId)] },
      correlationId: options?.correlationId,
      idempotent: true,
    });

    if (!resp.manifest_url) {
      throw new AppError('PROVIDER_ERROR', 'Manifest URL was not returned', 502, resp);
    }

    return {
      provider: 'shiprocket',
      isSimulated: false,
      documentType: 'MANIFEST',
      url: resp.manifest_url,
      raw: resp,
    };
  }

  async generateInvoice(
    externalOrderId: string,
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<ShipmentDocument> {
    this.assertWriteAllowed('generateInvoice', options?.writeAuthorized);

    const resp = await this.request<{ invoice_url?: string }>('POST', '/orders/print/invoice', {
      data: { ids: [Number(externalOrderId)] },
      correlationId: options?.correlationId,
      idempotent: true,
    });

    if (!resp.invoice_url) {
      throw new AppError('PROVIDER_ERROR', 'Invoice URL was not returned', 502, resp);
    }

    return {
      provider: 'shiprocket',
      isSimulated: false,
      documentType: 'INVOICE',
      url: resp.invoice_url,
      raw: resp,
    };
  }

  async trackShipment(awbNumber: string, correlationId?: string): Promise<TrackShipmentResult> {
    const resp = await this.request<{
      tracking_data?: {
        track_status?: number;
        shipment_status?: number;
        etd?: string;
        track_url?: string;
        shipment_track?: Array<{ current_status?: string; edd?: string }>;
        shipment_track_activities?: Array<{
          date?: string;
          status?: string;
          activity?: string;
          location?: string;
        }>;
      };
    }>('GET', `/courier/track/awb/${encodeURIComponent(awbNumber)}`, {
      correlationId,
      idempotent: true,
    });

    const td = resp?.tracking_data;
    const currentText = td?.shipment_track?.[0]?.current_status || 'UNKNOWN';
    const currentStatus = mapShiprocketStatus(currentText, td?.shipment_status);

    const events = (td?.shipment_track_activities || []).map((a) => ({
      status: mapShiprocketStatus(a.status),
      originalStatus: a.status || '',
      description: a.activity || a.status || 'Tracking update',
      location: a.location || '',
      timestamp: a.date ? new Date(a.date) : new Date(),
    }));

    return {
      provider: 'shiprocket',
      isSimulated: false,
      awbNumber,
      currentStatus,
      originalStatus: currentText,
      estimatedDeliveryDate: td?.etd || td?.shipment_track?.[0]?.edd,
      trackingUrl: td?.track_url,
      events,
      raw: resp,
    };
  }

  async cancelShipment(input: CancelShipmentInput): Promise<{ cancelled: boolean; message: string }> {
    this.assertWriteAllowed('cancelShipment', input.writeAuthorized);

    if (input.externalOrderId) {
      await this.request('POST', '/orders/cancel', {
        data: { ids: [Number(input.externalOrderId)] },
        correlationId: input.correlationId,
        idempotent: false,
      });
      return { cancelled: true, message: 'Shiprocket order cancelled' };
    }

    if (input.awbNumbers && input.awbNumbers.length > 0) {
      await this.request('POST', '/orders/cancel/shipment/awbs', {
        data: { awbs: input.awbNumbers },
        correlationId: input.correlationId,
        idempotent: false,
      });
      return { cancelled: true, message: 'Shiprocket AWB shipment cancelled' };
    }

    throw new AppError('VALIDATION_ERROR', 'externalOrderId or awbNumbers required for cancellation', 400);
  }

  async createReturn(input: CreateReturnInput): Promise<ShipmentResult | UnsupportedOperationResult> {
    this.assertWriteAllowed('createReturn', input.writeAuthorized);

    const resp = await this.request<{
      order_id?: number;
      shipment_id?: number;
      status?: string;
    }>('POST', '/orders/create/return', {
      data: {
        order_id: input.originalOrderReference,
        order_date: input.orderDate,
        pickup_customer_name: input.pickupCustomerName,
        pickup_address: input.pickupAddress,
        pickup_city: input.pickupCity,
        pickup_state: input.pickupState,
        pickup_country: 'India',
        pickup_pincode: input.pickupPincode,
        pickup_email: input.pickupEmail,
        pickup_phone: input.pickupPhone,
        shipping_customer_name: input.returnLocationName,
        shipping_address: input.returnAddress,
        shipping_city: input.returnCity,
        shipping_state: input.returnState,
        shipping_country: 'India',
        shipping_pincode: input.returnPincode,
        shipping_email: input.returnEmail,
        shipping_phone: input.returnPhone,
        order_items: input.orderItems.map((i) => ({
          name: i.name,
          sku: i.sku,
          units: i.units,
          selling_price: i.sellingPrice,
        })),
        payment_method: 'Prepaid',
        sub_total: input.subTotal,
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        weight: input.parcel.weightKg,
      },
      correlationId: input.correlationId,
      idempotent: false,
    });

    return {
      provider: 'shiprocket',
      isSimulated: false,
      externalOrderId: String(resp.order_id || ''),
      externalShipmentId: String(resp.shipment_id || ''),
      status: 'RETURN_REQUESTED',
      originalStatus: resp.status || 'RETURN_REQUESTED',
      raw: resp,
    };
  }

  async getShipmentDetails(
    externalOrderId: string,
    correlationId?: string
  ): Promise<ShipmentResult | null> {
    const resp = await this.request<{
      data?: {
        id?: number;
        status?: string;
        status_code?: number;
        shipments?: { id?: number; awb?: string; courier?: string };
      };
    }>('GET', `/orders/show/${encodeURIComponent(externalOrderId)}`, {
      correlationId,
      idempotent: true,
    });

    const d = resp?.data;
    if (!d?.id) return null;

    return {
      provider: 'shiprocket',
      isSimulated: false,
      externalOrderId: String(d.id),
      externalShipmentId: String(d.shipments?.id || ''),
      awbNumber: d.shipments?.awb,
      courierName: d.shipments?.courier,
      status: mapShiprocketStatus(d.status, d.status_code),
      originalStatus: d.status,
      raw: resp,
    };
  }

  /**
   * Native Shiprocket Hyperlocal Serviceability:
   * - strategy 'only_local': GET /courier/serviceability/?only_local=1
   * - strategy 'coordinate_hyperlocal': GET /courier/serviceability/?is_new_hyperlocal=1&lat_from=...&long_from=...&lat_to=...&long_to=...
   */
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
    const params: Record<string, unknown> = {
      pickup_postcode: input.pickupPincode,
      delivery_postcode: input.deliveryPincode,
      weight: input.parcel.weightKg,
      cod: input.cod ? 1 : 0,
      length: input.parcel.lengthCm,
      breadth: input.parcel.breadthCm,
      height: input.parcel.heightCm,
      declared_value: input.parcel.declaredValue,
    };

    if (input.strategy === 'only_local') {
      params.only_local = 1;
    } else {
      if (
        !input.pickupCoords ||
        !input.dropCoords ||
        !Number.isFinite(input.pickupCoords.latitude) ||
        !Number.isFinite(input.pickupCoords.longitude) ||
        !Number.isFinite(input.dropCoords.latitude) ||
        !Number.isFinite(input.dropCoords.longitude)
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Coordinate-based Shiprocket hyperlocal check (is_new_hyperlocal=1) requires valid lat_from, long_from, lat_to, long_to',
          400
        );
      }
      params.is_new_hyperlocal = 1;
      params.lat_from = input.pickupCoords.latitude;
      params.long_from = input.pickupCoords.longitude;
      params.lat_to = input.dropCoords.latitude;
      params.long_to = input.dropCoords.longitude;
    }

    const resp = await this.request<{
      status?: number;
      data?: {
        available_courier_companies?: Array<{
          courier_company_id: number;
          courier_name: string;
          freight_charge: number;
          cod_charges?: number;
          rate?: number;
          etd?: string;
          estimated_delivery_days?: string | number;
          etd_hours?: number;
          cod?: number;
          is_surface?: boolean;
          is_hyperlocal?: boolean;
          rating?: number;
        }>;
      };
    }>('GET', '/courier/serviceability/', {
      params,
      correlationId: input.correlationId,
      idempotent: true,
    });

    const rawCouriers = resp?.data?.available_courier_companies || [];
    const couriers: CourierOption[] = rawCouriers.map((c) => {
      const freightCharge = Number(c.freight_charge ?? c.rate ?? 0);
      const codCharge = input.cod ? Number(c.cod_charges ?? 0) : 0;
      const totalCharge = Number(c.rate ?? freightCharge + codCharge);
      const estimatedDeliveryDays = Number(c.estimated_delivery_days ?? 0) || 0;
      return {
        courierId: Number(c.courier_company_id),
        courierName: c.courier_name,
        freightCharge,
        codCharge,
        totalCharge,
        estimatedDeliveryDays,
        estimatedDeliveryDate: c.etd || '',
        etdHours: c.etd_hours,
        codAvailable: Number(c.cod) === 1,
        transportMode: c.is_hyperlocal ? 'Hyperlocal' : c.is_surface ? 'Surface' : 'Air',
        rating: c.rating,
        isSimulated: false,
      };
    });

    return {
      provider: 'shiprocket',
      mode: this.mode,
      pickupPincode: input.pickupPincode,
      deliveryPincode: input.deliveryPincode,
      serviceable: couriers.length > 0,
      couriers,
      rawCouriersCount: rawCouriers.length,
      providerRef: `SR-HL-${Date.now()}`,
      ...(couriers.length === 0
        ? {
            diagnosticNote:
              'Shiprocket returned 200 OK with 0 hyperlocal couriers for this route/account. This indicates either hyperlocal/Quick is not activated on the Shiprocket account or no hyperlocal partner covers this pickup-drop pair.',
          }
        : {}),
    };
  }

  /**
   * Reverse / QC-enabled Serviceability: GET /courier/serviceability/?is_return=1&qc_check=1
   */
  async getReverseServiceability(input: {
    pickupPincode: string;
    deliveryPincode: string;
    parcel: ServiceabilityInput['parcel'];
    qcCheck?: boolean;
    correlationId?: string;
  }): Promise<ShippingQuoteResult> {
    const resp = await this.request<{
      data?: {
        available_courier_companies?: Array<{
          courier_company_id: number;
          courier_name: string;
          freight_charge: number;
          rate?: number;
          etd?: string;
          estimated_delivery_days?: string | number;
          etd_hours?: number;
          is_surface?: boolean;
          rating?: number;
        }>;
      };
    }>('GET', '/courier/serviceability/', {
      params: {
        pickup_postcode: input.pickupPincode,
        delivery_postcode: input.deliveryPincode,
        weight: input.parcel.weightKg,
        cod: 0,
        is_return: 1,
        ...(input.qcCheck ? { qc_check: 1 } : {}),
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        declared_value: input.parcel.declaredValue,
      },
      correlationId: input.correlationId,
      idempotent: true,
    });

    const rawCouriers = resp?.data?.available_courier_companies || [];
    const couriers: CourierOption[] = rawCouriers.map((c) => ({
      courierId: Number(c.courier_company_id),
      courierName: c.courier_name,
      freightCharge: Number(c.freight_charge ?? c.rate ?? 0),
      codCharge: 0,
      totalCharge: Number(c.rate ?? c.freight_charge ?? 0),
      estimatedDeliveryDays: Number(c.estimated_delivery_days ?? 0) || 4,
      estimatedDeliveryDate: c.etd || '',
      etdHours: c.etd_hours,
      codAvailable: false,
      transportMode: c.is_surface ? 'Surface' : 'Air',
      rating: c.rating,
      isSimulated: false,
    }));

    return {
      provider: 'shiprocket',
      mode: this.mode,
      pickupPincode: input.pickupPincode,
      deliveryPincode: input.deliveryPincode,
      serviceable: couriers.length > 0,
      couriers,
      providerRef: `SR-REV-${Date.now()}`,
    };
  }

  /**
   * Forward Shipment Wrapper API: POST /shipments/create/forward-shipment
   * Strictly guarded by live_write + ENABLE_LIVE_SHIPROCKET_WRITES + writeAuthorized.
   */
  async createForwardShipmentWrapper(
    input: CreateShipmentOrderInput & {
      mode?: 'Surface' | 'Air';
      courierId?: number;
      requestPickup?: boolean;
      printLabel?: boolean;
      generateManifest?: boolean;
    }
  ) {
    this.assertWriteAllowed('createForwardShipmentWrapper', input.writeAuthorized);

    const resp = await this.request<{
      status?: number;
      payload?: {
        order_id?: number;
        shipment_id?: number;
        awb_code?: string;
        courier_company_id?: number;
        courier_name?: string;
        label_url?: string;
        manifest_url?: string;
      };
    }>('POST', '/shipments/create/forward-shipment', {
      data: {
        mode: input.mode || 'Surface',
        request_pickup: input.requestPickup ?? false,
        print_label: input.printLabel ?? false,
        generate_manifest: input.generateManifest ?? false,
        ...(input.courierId ? { courier_id: input.courierId } : {}),
        order_id: input.externalOrderReference,
        order_date: input.orderDate,
        pickup_location: input.pickupLocationName,
        billing_customer_name: input.billingCustomerName,
        billing_last_name: input.billingLastName || '',
        billing_address: input.billingAddress,
        billing_city: input.billingCity,
        billing_pincode: input.billingPincode,
        billing_state: input.billingState,
        billing_country: input.billingCountry || 'India',
        billing_email: input.billingEmail,
        billing_phone: input.billingPhone,
        shipping_is_billing: input.shippingIsBilling,
        order_items: input.orderItems.map((i) => ({
          name: i.name,
          sku: i.sku,
          units: i.units,
          selling_price: i.sellingPrice,
        })),
        payment_method: input.paymentMethod,
        sub_total: input.subTotal,
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        weight: input.parcel.weightKg,
      },
      correlationId: input.correlationId,
      idempotent: false,
    });

    return resp;
  }

  /**
   * Read-only Wallet Balance: GET /account/details/wallet-balance
   */
  async getWalletBalance(correlationId?: string): Promise<unknown> {
    return this.request('GET', '/account/details/wallet-balance', {
      correlationId,
      idempotent: true,
    });
  }

  /**
   * Read-only Account Statement: GET /account/details/statement
   */
  async getBillingStatement(
    params: { page?: number; perPage?: number; from?: string; to?: string } = {},
    correlationId?: string
  ): Promise<unknown> {
    return this.request('GET', '/account/details/statement', {
      params: {
        page: params.page ?? 1,
        ...(params.perPage ? { per_page: params.perPage } : {}),
        ...(params.from ? { from: params.from } : {}),
        ...(params.to ? { to: params.to } : {}),
      },
      correlationId,
      idempotent: true,
    });
  }

  /**
   * Exchange Order Creation: POST /orders/create/exchange (write-guarded)
   */
  async createExchangeOrder(
    input: {
      exchangeOrderId: string;
      returnOrderId: string;
      orderDate: string;
      sellerPickupLocationId: string;
      sellerShippingLocationId: string;
      paymentMethod: 'Prepaid' | 'COD';
      buyerShippingFirstName: string;
      buyerShippingEmail: string;
      buyerShippingAddress: string;
      buyerShippingCity: string;
      buyerShippingState: string;
      buyerShippingCountry?: string;
      buyerShippingPincode: string;
      buyerShippingPhone: string;
      orderItems: Array<{ name: string; sku: string; units: number; sellingPrice: number }>;
      subTotal: number;
      parcel: ServiceabilityInput['parcel'];
      correlationId?: string;
      writeAuthorized?: boolean;
    }
  ) {
    this.assertWriteAllowed('createExchangeOrder', input.writeAuthorized);
    return this.request('POST', '/orders/create/exchange', {
      data: {
        exchange_order_id: input.exchangeOrderId,
        return_order_id: input.returnOrderId,
        order_date: input.orderDate,
        seller_pickup_location_id: input.sellerPickupLocationId,
        seller_shipping_location_id: input.sellerShippingLocationId,
        payment_method: input.paymentMethod.toLowerCase(),
        buyer_shipping_first_name: input.buyerShippingFirstName,
        buyer_shipping_email: input.buyerShippingEmail,
        buyer_shipping_address: input.buyerShippingAddress,
        buyer_shipping_city: input.buyerShippingCity,
        buyer_shipping_state: input.buyerShippingState,
        buyer_shipping_country: input.buyerShippingCountry || 'India',
        buyer_shipping_pincode: input.buyerShippingPincode,
        buyer_shipping_phone: input.buyerShippingPhone,
        order_items: input.orderItems.map((i) => ({
          name: i.name,
          sku: i.sku,
          units: i.units,
          selling_price: i.sellingPrice,
        })),
        sub_total: input.subTotal,
        length: input.parcel.lengthCm,
        breadth: input.parcel.breadthCm,
        height: input.parcel.heightCm,
        weight: input.parcel.weightKg,
      },
      correlationId: input.correlationId,
      idempotent: false,
    });
  }

  /**
   * Read-only NDR List: GET /ndr/all
   */
  async getNdrShipments(correlationId?: string): Promise<unknown> {
    return this.request('GET', '/ndr/all', {
      correlationId,
      idempotent: true,
    });
  }

  /**
   * NDR Action: POST /ndr/:awb/action (write-guarded)
   */
  async submitNdrAction(
    awb: string,
    payload: { action: 're-attempt' | 'return'; comments?: string },
    options?: { correlationId?: string; writeAuthorized?: boolean }
  ): Promise<unknown> {
    this.assertWriteAllowed('submitNdrAction', options?.writeAuthorized);
    return this.request('POST', `/ndr/${encodeURIComponent(awb)}/action`, {
      data: payload,
      correlationId: options?.correlationId,
      idempotent: false,
    });
  }
}

