import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { startInMemoryMongo, disconnectDatabase } from '../src/config/db.js';
import { seedDatabase } from '../src/scripts/seedData.js';
import { createApp } from '../src/app.js';
import {
  clearMockDistanceOverride,
  setMockDistanceOverride,
} from '../src/services/logistics/geo/distance.service.js';
import {
  resetMockPorterSimulationHook,
  setMockPorterSimulationHook,
} from '../src/services/logistics/providers/porter/mock-porter.provider.js';
import { PorterProvider } from '../src/services/logistics/providers/porter/porter.provider.js';
import { DeliveryQuotation } from '../src/models/DeliveryQuotation.js';
import { Order } from '../src/models/Order.js';
import { Shipment } from '../src/models/Shipment.js';

const app = createApp();

let buyerToken = '';
let seller1Token = '';
let adminToken = '';

let kolkataProduct: { _id: string; sellerId: { _id: string }; pickupAddressId: { _id: string } };
let nadiaProduct: { _id: string; sellerId: { _id: string }; pickupAddressId: { _id: string } };

const parkStreetDrop = {
  contactName: 'Ananya Chatterjee',
  phone: '9831001122',
  addressLine1: '21 Park Street, Near Apeejay House',
  city: 'Kolkata',
  state: 'West Bengal',
  pincode: '700016',
  country: 'India',
  latitude: 22.5535,
  longitude: 88.3526,
};

const naihatiDrop = {
  contactName: 'Ananya Chatterjee',
  phone: '9831001122',
  addressLine1: '42 Rishi Bankim Chandra Road',
  city: 'Naihati',
  state: 'West Bengal',
  pincode: '743165',
  country: 'India',
  latitude: 22.8895,
  longitude: 88.4220,
};

beforeAll(async () => {
  await startInMemoryMongo();
  await seedDatabase({ clearExisting: true });

  const [b1, s1, adm] = await Promise.all([
    request(app).post('/api/v1/auth/login').send({ email: 'buyer.naihati@bookmart.example', password: 'Buyer@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'seller.kolkata@bookmart.example', password: 'Seller@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'admin@bookmart.example', password: 'Admin@1234' }),
  ]);

  buyerToken = b1.body.data.token;
  seller1Token = s1.body.data.token;
  adminToken = adm.body.data.token;

  const prodRes = await request(app).get('/api/v1/products');
  const products = prodRes.body.data.products;
  kolkataProduct = products.find((p: { sku: string }) => p.sku === 'CSBG-PP-001');
  nadiaProduct = products.find((p: { sku: string }) => p.sku === 'KGK-FEL-007');
});

beforeEach(() => {
  clearMockDistanceOverride();
  resetMockPorterSimulationHook();
});

afterAll(async () => {
  await disconnectDatabase();
});

describe('Bookmart Phase 2 — Hybrid Logistics & Porter Integration Suite', () => {
  it('Test 1: Nearby 3km delivery offers both Porter and Shiprocket', async () => {
    setMockDistanceOverride('700073', '700016', 3.0, true);
    const res = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });

    expect(res.status).toBe(200);
    const quote = res.body.data.quotes[0];
    expect(quote.eligibility.porter.eligible).toBe(true);
    expect(quote.options.some((o: { provider: string }) => o.provider === 'porter')).toBe(true);
    expect(quote.options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);
  });

  it('Test 2: Long-distance 35km delivery excludes Porter and keeps Shiprocket', async () => {
    setMockDistanceOverride('700073', '743165', 35.0, true);
    const res = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: naihatiDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });

    const quote = res.body.data.quotes[0];
    expect(quote.eligibility.porter.eligible).toBe(false);
    expect(quote.eligibility.porter.reasonCode).toBe('OUTSIDE_HYPERLOCAL_RADIUS');
    expect(quote.options.every((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);
  });

  it('Test 3: Distance boundary (14.9km eligible, 15.0km eligible, 15.1km excluded)', async () => {
    for (const [km, expected] of [
      [14.9, true],
      [15.0, true],
      [15.1, false],
    ] as const) {
      setMockDistanceOverride('700073', '700016', km, true);
      const res = await request(app)
        .post('/api/v1/logistics/eligibility')
        .send({
          pickup: { pincode: '700073', latitude: 22.5762, longitude: 88.3639 },
          drop: { pincode: '700016', latitude: 22.5535, longitude: 88.3526 },
          parcel: { weightKg: 0.5, lengthCm: 22, breadthCm: 15, heightCm: 4, declaredValue: 300 },
          paymentMethod: 'PREPAID',
        });
      expect(res.body.data.porter.eligible).toBe(expected);
    }
  });

  it('Test 4: Nearby but unserviceable area (998001) falls back to Shiprocket', async () => {
    setMockDistanceOverride('700073', '998001', 5.0, true);
    const res = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: { ...parkStreetDrop, pincode: '998001' },
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const quote = res.body.data.quotes[0];
    expect(quote.options.some((o: { provider: string }) => o.provider === 'porter')).toBe(false);
    expect(quote.options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);
  });

  it('Test 5: Porter API outage still preserves Shiprocket options', async () => {
    setMockDistanceOverride('700073', '700016', 3.0, true);
    setMockPorterSimulationHook({ failNextQuote: true });
    const res = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const quote = res.body.data.quotes[0];
    expect(quote.serviceable).toBe(true);
    expect(quote.options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);
    expect(quote.providerErrors.some((e: { provider: string }) => e.provider === 'porter')).toBe(true);
  });

  it('Test 6 & 7: Both providers unavailable prevents checkout; COD excludes Porter', async () => {
    // Both unavailable (999999)
    const unavail = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: { ...parkStreetDrop, pincode: '999999' },
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(unavail.body.data.quotes[0].serviceable).toBe(false);

    // COD excludes Porter
    setMockDistanceOverride('700073', '700016', 3.0, true);
    const codRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'COD',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(codRes.body.data.quotes[0].eligibility.porter.reasonCode).toBe(
      'PAYMENT_METHOD_NOT_SUPPORTED'
    );
  });

  it('Test 8, 15 & 17: Complete Porter lifecycle enforces seller readiness and prevents duplicate bookings', async () => {
    setMockDistanceOverride('700073', '700016', 3.2, true);
    const quoteRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const uq = quoteRes.body.data.quotes[0];
    const porterOpt = uq.options.find((o: { provider: string }) => o.provider === 'porter');

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'hybrid-porter-full-1',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress: parkStreetDrop,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            unifiedQuoteId: uq.unifiedQuoteId,
            selectedOptionQuoteId: porterOpt.quoteId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(orderRes.status).toBe(201);
    const fId = orderRes.body.data.order.fulfillmentOrderIds[0]._id;

    // Test 15: Dispatch BEFORE seller marks package ready must fail
    const premature = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/dispatch`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(premature.status).toBe(400);

    // Seller accepts -> preparing -> ready -> dispatch
    expect(
      (await request(app).post(`/api/v1/seller/fulfillments/${fId}/accept`).set('Authorization', `Bearer ${seller1Token}`)).status
    ).toBe(200);
    expect(
      (await request(app).post(`/api/v1/seller/fulfillments/${fId}/preparing`).set('Authorization', `Bearer ${seller1Token}`)).status
    ).toBe(200);
    expect(
      (await request(app).post(`/api/v1/seller/fulfillments/${fId}/ready`).set('Authorization', `Bearer ${seller1Token}`)).status
    ).toBe(200);

    const dispatchRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/dispatch`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(dispatchRes.status).toBe(200);
    const shipment = dispatchRes.body.data.shipment;
    expect(shipment.providerBookingId).toMatch(/^MOCK-PTR-BK-/);

    // Test 17: Duplicate dispatch prevented
    const dupDispatch = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/dispatch`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(dupDispatch.status).toBe(409);

    // Simulate Porter tracking to DELIVERED + Test 19 duplicate webhook
    const whRes1 = await request(app).post('/api/v1/webhooks/porter').send({
      order_id: shipment.providerBookingId,
      status: 'DELIVERED',
      timestamp: '2026-12-09T01:00:00Z',
    });
    expect(whRes1.body.data.processingStatus).toBe('processed');

    const whRes2 = await request(app).post('/api/v1/webhooks/porter').send({
      order_id: shipment.providerBookingId,
      status: 'DELIVERED',
      timestamp: '2026-12-09T01:00:00Z',
    });
    expect(whRes2.body.data.processingStatus).toBe('ignored_duplicate');

    // Out-of-order webhook must not regress DELIVERED
    await request(app).post('/api/v1/webhooks/porter').send({
      order_id: shipment.providerBookingId,
      status: 'IN_TRANSIT',
      timestamp: '2026-12-09T01:05:00Z',
    });
    const finalShp = await Shipment.findById(shipment._id);
    expect(finalShp?.normalizedStatus).toBe('DELIVERED');
  });

  it('Test 10 & 11: Mixed-provider order (Porter + Shiprocket in one checkout)', async () => {
    setMockDistanceOverride('700073', '700016', 3.0, true);
    setMockDistanceOverride('741101', '700016', 95.0, true);

    const quoteRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
          {
            sellerId: nadiaProduct.sellerId._id,
            pickupAddressId: nadiaProduct.pickupAddressId._id,
            items: [{ productId: nadiaProduct._id, quantity: 1 }],
          },
        ],
      });

    const [qKol, qNadia] = quoteRes.body.data.quotes;
    const porterOpt = qKol.options.find((o: { provider: string }) => o.provider === 'porter');
    const srOpt = qNadia.options.find((o: { provider: string }) => o.provider === 'shiprocket');

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'hybrid-mixed-order-1',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress: parkStreetDrop,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            unifiedQuoteId: qKol.unifiedQuoteId,
            selectedOptionQuoteId: porterOpt.quoteId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
          {
            sellerId: nadiaProduct.sellerId._id,
            pickupAddressId: nadiaProduct.pickupAddressId._id,
            unifiedQuoteId: qNadia.unifiedQuoteId,
            selectedOptionQuoteId: srOpt.quoteId,
            items: [{ productId: nadiaProduct._id, quantity: 1 }],
          },
        ],
      });

    expect(orderRes.status).toBe(201);
    const fulfillments = orderRes.body.data.order.fulfillmentOrderIds;
    expect(fulfillments).toHaveLength(2);
    expect(fulfillments[0].selectedLogisticsProvider).toBe('porter');
    expect(fulfillments[1].selectedLogisticsProvider).toBe('shiprocket');
  });

  it('Test 13 & 14: Missing coordinates blocks Porter only; expired quote is rejected', async () => {
    const eligRes = await request(app)
      .post('/api/v1/logistics/eligibility')
      .send({
        pickup: { pincode: '700073', latitude: 22.5762, longitude: 88.3639 },
        drop: { pincode: '700016', latitude: null, longitude: null },
        parcel: { weightKg: 0.5, lengthCm: 22, breadthCm: 15, heightCm: 4, declaredValue: 300 },
        paymentMethod: 'PREPAID',
      });
    expect(eligRes.body.data.porter.eligible).toBe(false);
    expect(eligRes.body.data.porter.reasonCode).toBe('COORDINATES_REQUIRED');
    expect(eligRes.body.data.shiprocket.eligible).toBe(true);

    // Expired unified quote
    setMockDistanceOverride('700073', '700016', 3.0, true);
    const qRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const uq = qRes.body.data.quotes[0];
    const porterOpt = uq.options.find((o: { provider: string }) => o.provider === 'porter');
    await DeliveryQuotation.findByIdAndUpdate(uq.unifiedQuoteId, {
      options: [{ ...porterOpt, expiresAt: new Date(Date.now() - 10000).toISOString() }],
    });

    const expOrder = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'hybrid-expired-1',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress: parkStreetDrop,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            unifiedQuoteId: uq.unifiedQuoteId,
            selectedOptionQuoteId: porterOpt.quoteId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(expOrder.status).toBe(409);
    expect(expOrder.body.error.code).toBe('QUOTE_EXPIRED');
  });

  it('Test 20, 21 & 22: Live Porter writes blocked; fare increase requires approval; legacy Shiprocket orders still load', async () => {
    const livePorter = new PorterProvider('live_readonly');
    await expect(
      livePorter.createBooking({
        externalOrderReference: 'TEST',
        pickup: { contactName: 'A', phone: '9830000000', addressLine1: 'X', city: 'Kolkata', pincode: '700073', latitude: 22.5, longitude: 88.3 },
        drop: { contactName: 'B', phone: '9830000001', addressLine1: 'Y', city: 'Kolkata', pincode: '700016', latitude: 22.55, longitude: 88.35 },
        parcelDescription: 'Book',
        weightKg: 0.5,
        declaredValueInr: 300,
        quotedChargePaise: 5000,
        writeAuthorized: true,
      })
    ).rejects.toThrow(/Live Porter booking writes are disabled/);

    // Fare increase test
    setMockDistanceOverride('700073', '700016', 3.0, true);
    const qRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: parkStreetDrop,
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const uq = qRes.body.data.quotes[0];
    const porterOpt = uq.options.find((o: { provider: string }) => o.provider === 'porter');
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'hybrid-fare-change-1',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress: parkStreetDrop,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            unifiedQuoteId: uq.unifiedQuoteId,
            selectedOptionQuoteId: porterOpt.quoteId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const fId = orderRes.body.data.order.fulfillmentOrderIds[0]._id;
    await request(app).post(`/api/v1/seller/fulfillments/${fId}/accept`).set('Authorization', `Bearer ${seller1Token}`);
    await request(app).post(`/api/v1/seller/fulfillments/${fId}/ready`).set('Authorization', `Bearer ${seller1Token}`);

    setMockPorterSimulationHook({ fareDeltaPaise: 2500 });
    const fareFail = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/dispatch`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(fareFail.status).toBe(409);
    expect(fareFail.body.error.code).toBe('PRICE_CHANGED');

    // Legacy Shiprocket seeded order still loads & tracks
    const legacyOrder = await Order.findOne({ orderNumber: 'BM-20261208-1001' });
    const getLegacy = await request(app)
      .get(`/api/v1/orders/${legacyOrder!._id}`)
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(getLegacy.status).toBe(200);
    expect(getLegacy.body.data.order.orderNumber).toBe('BM-20261208-1001');

    // Admin routing config update works
    const cfgRes = await request(app)
      .patch('/api/v1/admin/logistics/routing-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hyperlocalMaxDistanceKm: 12 });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.data.policy.hyperlocalMaxDistanceKm).toBe(12);
    // Restore default 15 km threshold
    await request(app)
      .patch('/api/v1/admin/logistics/routing-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hyperlocalMaxDistanceKm: 15 });
  });

  it('Regression: Admin compare-providers 700110 -> 700114 auto-geocodes in mock mode (2.59 km, ₹53.13) & handles edge cases', async () => {
    // 1. 700110 -> 700114 without manual coordinates
    const cmpRes = await request(app)
      .post('/api/v1/admin/logistics/compare-providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '700114',
        weightKg: 0.5,
        lengthCm: 22,
        breadthCm: 15,
        heightCm: 4,
        declaredValue: 350,
        paymentMethod: 'PREPAID',
      });

    expect(cmpRes.status).toBe(200);
    const cmp = cmpRes.body.data.comparison[0];
    expect(cmp.distanceKm).toBe(2.59);
    expect(cmp.distanceSource).toBe('MOCK');
    expect(cmp.eligibility.porter.eligible).toBe(true);
    expect(cmp.eligibility.porter.reasonCode).toBe('ELIGIBLE');
    const porterOpt = cmp.options.find((o: { provider: string }) => o.provider === 'porter');
    expect(porterOpt).toBeTruthy();
    expect(porterOpt.estimatedChargePaise).toBe(5313);
    expect(cmp.options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);

    // 2. COD excludes Porter on 700110 -> 700114
    const codCmp = await request(app)
      .post('/api/v1/admin/logistics/compare-providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '700114',
        weightKg: 0.5,
        lengthCm: 22,
        breadthCm: 15,
        heightCm: 4,
        declaredValue: 350,
        paymentMethod: 'COD',
      });
    expect(codCmp.body.data.comparison[0].eligibility.porter.reasonCode).toBe('PAYMENT_METHOD_NOT_SUPPORTED');
    expect(codCmp.body.data.comparison[0].options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);

    // 3. Unknown PIN (800001) without coordinates returns COORDINATES_REQUIRED (never fabricates centroid)
    const unknownCmp = await request(app)
      .post('/api/v1/admin/logistics/compare-providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '800001',
        weightKg: 0.5,
        lengthCm: 22,
        breadthCm: 15,
        heightCm: 4,
        declaredValue: 350,
        paymentMethod: 'PREPAID',
      });
    expect(unknownCmp.body.data.comparison[0].eligibility.porter.reasonCode).toBe('COORDINATES_REQUIRED');
    expect(unknownCmp.body.data.comparison[0].options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);

    // 4. Distance > 15 km (700073 -> 743165) excludes Porter with OUTSIDE_HYPERLOCAL_RADIUS
    const farCmp = await request(app)
      .post('/api/v1/admin/logistics/compare-providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700073',
        deliveryPincode: '743165',
        weightKg: 0.5,
        lengthCm: 22,
        breadthCm: 15,
        heightCm: 4,
        declaredValue: 350,
        paymentMethod: 'PREPAID',
      });
    expect(farCmp.body.data.comparison[0].eligibility.porter.reasonCode).toBe('OUTSIDE_HYPERLOCAL_RADIUS');
    expect(farCmp.body.data.comparison[0].options.some((o: { provider: string }) => o.provider === 'shiprocket')).toBe(true);

    // 5. Buyer delivery-options without manual coordinates for 700016 auto-geocodes in mock mode
    const buyerAutoGeo = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: {
          addressLine1: '21 Park Street',
          city: 'Kolkata',
          pincode: '700016',
        },
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(buyerAutoGeo.status).toBe(200);
    expect(buyerAutoGeo.body.data.quotes[0].eligibility.porter.eligible).toBe(true);
    expect(buyerAutoGeo.body.data.quotes[0].options.some((o: { provider: string }) => o.provider === 'porter')).toBe(true);
  });
});

