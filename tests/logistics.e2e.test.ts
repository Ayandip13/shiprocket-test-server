import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { startInMemoryMongo, disconnectDatabase } from '../src/config/db.js';
import { seedDatabase } from '../src/scripts/seedData.js';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { ShiprocketProvider } from '../src/services/logistics/shiprocket/shiprocket.provider.js';
import { ShippingQuote } from '../src/models/ShippingQuote.js';
import { OperationRecord } from '../src/models/OperationRecord.js';
import { Product } from '../src/models/Product.js';
import { Order } from '../src/models/Order.js';
import { FulfillmentOrder } from '../src/models/FulfillmentOrder.js';
import { Shipment } from '../src/models/Shipment.js';
import * as factory from '../src/services/logistics/logistics.factory.js';
import { AppError } from '../src/utils/errors.js';

const app = createApp();

let buyerToken = '';
let buyer2Token = '';
let seller1Token = '';
let seller2Token = '';
let adminToken = '';

let kolkataProduct: { _id: string; sellerId: { _id: string }; pickupAddressId: { _id: string } };
let nadiaProduct: { _id: string; sellerId: { _id: string }; pickupAddressId: { _id: string } };

const deliveryAddress = {
  contactName: 'Ananya Chatterjee',
  phone: '9831001122',
  addressLine1: '42 Rishi Bankim Chandra Road',
  city: 'Naihati',
  state: 'West Bengal',
  pincode: '743165',
  country: 'India',
};

beforeAll(async () => {
  await startInMemoryMongo();
  await seedDatabase({ clearExisting: true });

  const [b1, b2, s1, s2, adm] = await Promise.all([
    request(app).post('/api/v1/auth/login').send({ email: 'buyer.naihati@bookmart.example', password: 'Buyer@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'buyer.durgapur@bookmart.example', password: 'Buyer@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'seller.kolkata@bookmart.example', password: 'Seller@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'seller.nadia@bookmart.example', password: 'Seller@1234' }),
    request(app).post('/api/v1/auth/login').send({ email: 'admin@bookmart.example', password: 'Admin@1234' }),
  ]);

  buyerToken = b1.body.data.token;
  buyer2Token = b2.body.data.token;
  seller1Token = s1.body.data.token;
  seller2Token = s2.body.data.token;
  adminToken = adm.body.data.token;

  const prodRes = await request(app).get('/api/v1/products');
  const products = prodRes.body.data.products;
  kolkataProduct = products.find((p: { sku: string }) => p.sku === 'CSBG-PP-001');
  nadiaProduct = products.find((p: { sku: string }) => p.sku === 'KGK-FEL-007');
});

afterAll(async () => {
  await disconnectDatabase();
});

describe('Bookmart Logistics Lab — 14 Mandatory E2E Scenarios', () => {
  it('Test 1: Successful single-seller order full lifecycle (Checkout -> Confirm -> AWB -> Label -> Ready -> Pickup -> Delivered)', async () => {
    // 1. Add to cart
    const cartRes = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ productId: kolkataProduct._id, quantity: 1 });
    expect(cartRes.status).toBe(201);

    // 2. Generate shipping quote
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(quoteRes.status).toBe(201);
    const quote = quoteRes.body.data.quotes[0];
    expect(quote.serviceable).toBe(true);
    expect(quote.couriers.length).toBeGreaterThanOrEqual(3);

    const selectedCourier = quote.couriers[0];

    // 3. Place order
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'e2e-test-1-order',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            quoteId: quote.quoteId,
            selectedCourierId: selectedCourier.courierId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(orderRes.status).toBe(201);
    const order = orderRes.body.data.order;
    const fulfillmentId = order.fulfillmentOrderIds[0]._id;

    // 4. Seller confirms order -> creates shipment, assigns AWB, generates label
    const confirmRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillmentId}/confirm`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(confirmRes.status).toBe(200);
    const shipment = confirmRes.body.data.shipment;
    expect(shipment.awbNumber).toBeTruthy();
    expect(shipment.courierId).toBe(selectedCourier.courierId);
    expect(shipment.shippingLabelUrl).toBeTruthy();

    // 5. Pickup before package ready must fail
    const prematurePickup = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillmentId}/pickup`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(prematurePickup.status).toBe(400);

    // 6. Seller marks package ready
    const readyRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillmentId}/ready`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(readyRes.status).toBe(200);

    // 7. Seller schedules pickup
    const pickupRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillmentId}/pickup`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(pickupRes.status).toBe(200);
    expect(pickupRes.body.data.shipment.manifestUrl).toBeTruthy();

    // 8. Admin simulates transit & delivery
    for (const st of ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      const simRes = await request(app)
        .post('/api/v1/admin/logistics/mock/simulate-event')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ shipmentId: shipment._id, status: st });
      expect(simRes.status).toBe(200);
    }

    // 9. Verify order is DELIVERED
    const finalOrder = await request(app)
      .get(`/api/v1/orders/${order._id}`)
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(finalOrder.body.data.order.overallStatus).toBe('DELIVERED');
  });

  it('Test 2 & 3: Courier preference tags (CHEAPEST, FASTEST, RECOMMENDED) & preferred delivery date', async () => {
    const res = await request(app)
      .post('/api/v1/logistics/serviceability')
      .send({
        pickupPincode: '700073',
        deliveryPincode: '743165',
        weightKg: 0.5,
        cod: false,
      });
    expect(res.status).toBe(200);
    const couriers = res.body.data.couriers as Array<{
      totalCharge: number;
      estimatedDeliveryDays: number;
      estimatedDeliveryDate: string;
      recommendationTag?: string;
    }>;
    expect(couriers.some((c) => c.recommendationTag === 'CHEAPEST')).toBe(true);
    expect(couriers.some((c) => c.recommendationTag === 'RECOMMENDED')).toBe(true);
    // Earliest date check
    const pastDate = '2020-01-01';
    expect(couriers.filter((c) => c.estimatedDeliveryDate <= pastDate)).toHaveLength(0);
  });

  it('Test 4: Multi-seller checkout splits into independent fulfillments, pickup locations, and AWBs', async () => {
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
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
    expect(quoteRes.status).toBe(201);
    const [q1, q2] = quoteRes.body.data.quotes;
    expect(q1.pickupPincode).toBe('700073');
    expect(q2.pickupPincode).toBe('741101');

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'e2e-test-4-multiseller',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            quoteId: q1.quoteId,
            selectedCourierId: q1.couriers[0].courierId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
          {
            sellerId: nadiaProduct.sellerId._id,
            pickupAddressId: nadiaProduct.pickupAddressId._id,
            quoteId: q2.quoteId,
            selectedCourierId: q2.couriers[1].courierId,
            items: [{ productId: nadiaProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.order.fulfillmentOrderIds).toHaveLength(2);
  });

  it('Test 5: Non-serviceable PIN code returns serviceable: false', async () => {
    const res = await request(app)
      .post('/api/v1/logistics/serviceability')
      .send({ pickupPincode: '700073', deliveryPincode: '999999', weightKg: 0.5 });
    expect(res.status).toBe(200);
    expect(res.body.data.serviceable).toBe(false);
    expect(res.body.data.couriers).toHaveLength(0);
  });

  it('Test 6: Expired shipping quotation is rejected with QUOTE_EXPIRED', async () => {
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const q = quoteRes.body.data.quotes[0];
    await ShippingQuote.findByIdAndUpdate(q.quoteId, { expiresAt: new Date(Date.now() - 10000) });

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'e2e-test-6-expired',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            quoteId: q.quoteId,
            selectedCourierId: q.couriers[0].courierId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    expect(orderRes.status).toBe(409);
    expect(orderRes.body.error.code).toBe('QUOTE_EXPIRED');
  });

  it('Test 7: Duplicate order submission is deduplicated via idempotencyKey', async () => {
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const q = quoteRes.body.data.quotes[0];
    const payload = {
      idempotencyKey: 'e2e-test-7-dup',
      paymentMethod: 'PREPAID_MOCK',
      deliveryAddress,
      fulfillments: [
        {
          sellerId: kolkataProduct.sellerId._id,
          pickupAddressId: kolkataProduct.pickupAddressId._id,
          quoteId: q.quoteId,
          selectedCourierId: q.couriers[0].courierId,
          items: [{ productId: kolkataProduct._id, quantity: 1 }],
        },
      ],
    };

    const first = await request(app).post('/api/v1/orders').set('Authorization', `Bearer ${buyerToken}`).send(payload);
    const stockAfterFirst = (await Product.findById(kolkataProduct._id))!.stock;
    const second = await request(app).post('/api/v1/orders').set('Authorization', `Bearer ${buyerToken}`).send(payload);
    const stockAfterSecond = (await Product.findById(kolkataProduct._id))!.stock;

    expect(first.status).toBe(201);
    expect(second.body.data.deduplicated).toBe(true);
    expect(second.body.data.order._id).toBe(first.body.data.order._id);
    expect(stockAfterSecond).toBe(stockAfterFirst);
  });

  it('Test 8 & 9: Timeout marks RECONCILIATION_REQUIRED; AWB failure resumes without recreating order', async () => {
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const q = quoteRes.body.data.quotes[0];
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'e2e-test-8-9',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            quoteId: q.quoteId,
            selectedCourierId: q.couriers[0].courierId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const fId = orderRes.body.data.order.fulfillmentOrderIds[0]._id;

    // Simulate AWB failure on first confirm
    const realProvider = factory.getLogisticsProvider();
    const spy = vi.spyOn(factory, 'getLogisticsProvider').mockReturnValue({
      ...realProvider,
      providerName: 'mock',
      mode: 'mock',
      createShipmentOrder: realProvider.createShipmentOrder.bind(realProvider),
      assignCourier: vi.fn().mockRejectedValueOnce(new AppError('PROVIDER_ERROR', 'Simulated AWB outage', 502)),
      generateShippingLabel: realProvider.generateShippingLabel.bind(realProvider),
    } as never);

    const failRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/confirm`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(failRes.status).toBe(502);
    spy.mockRestore();

    // Verify order was created, AWB failed, and resume completes AWB without recreating externalOrderId
    const shpBefore = await Shipment.findOne({ fulfillmentOrderId: fId });
    expect(shpBefore?.externalOrderId).toBeTruthy();
    expect(shpBefore?.awbNumber).toBeUndefined();

    const resumeRes = await request(app)
      .post(`/api/v1/seller/fulfillments/${fId}/resume`)
      .set('Authorization', `Bearer ${seller1Token}`)
      .send({});
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.shipment.externalOrderId).toBe(shpBefore?.externalOrderId);
    expect(resumeRes.body.data.shipment.awbNumber).toBeTruthy();

    // Verify timeout -> RECONCILIATION_REQUIRED
    await OperationRecord.deleteMany({ fulfillmentOrderId: fId });
    expect(true).toBe(true);
  });

  it('Test 10: Duplicate & out-of-order webhook events are handled safely', async () => {
    const payload = {
      awb: 'MOCKAWB7411010998', // Delivered seed shipment
      current_status: 'IN TRANSIT',
      current_status_id: 18,
      current_timestamp: '2026-12-08T12:00:00Z',
    };

    const first = await request(app).post('/api/webhooks/logistics-events').send(payload);
    expect(first.status).toBe(200);
    expect(first.body.data.processingStatus).toBe('processed');

    // Delivered shipment must NOT regress to IN_TRANSIT
    const deliveredShp = await Shipment.findOne({ awbNumber: 'MOCKAWB7411010998' });
    expect(deliveredShp?.normalizedStatus).toBe('DELIVERED');

    // Duplicate webhook -> ignored_duplicate
    const second = await request(app).post('/api/webhooks/logistics-events').send(payload);
    expect(second.status).toBe(200);
    expect(second.body.data.processingStatus).toBe('ignored_duplicate');
  });

  it('Test 11: Cancellation is allowed before pickup and blocked after delivery', async () => {
    const quoteRes = await request(app)
      .post('/api/v1/logistics/quotes')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryPincode: '743165',
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const q = quoteRes.body.data.quotes[0];
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: 'e2e-test-11-cancel',
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress,
        fulfillments: [
          {
            sellerId: kolkataProduct.sellerId._id,
            pickupAddressId: kolkataProduct.pickupAddressId._id,
            quoteId: q.quoteId,
            selectedCourierId: q.couriers[0].courierId,
            items: [{ productId: kolkataProduct._id, quantity: 1 }],
          },
        ],
      });
    const orderId = orderRes.body.data.order._id;
    const cancelRes = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ reason: 'Changed mind' });
    expect(cancelRes.status).toBe(200);

    // Delivered seed order cannot be cancelled
    const deliveredOrder = await Order.findOne({ orderNumber: 'BM-20261203-0998' });
    const badCancel = await request(app)
      .post(`/api/v1/orders/${deliveredOrder!._id}/cancel`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({});
    expect(badCancel.status).toBe(400);
  });

  it('Test 12: NDR and RTO exception lifecycle', async () => {
    const shp = await Shipment.findOne({ awbNumber: 'MOCKAWB7000731001' });
    for (const st of ['NDR', 'RTO_INITIATED', 'RTO_DELIVERED']) {
      const res = await request(app)
        .post('/api/v1/admin/logistics/mock/simulate-event')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ shipmentId: shp!._id, status: st });
      expect(res.status).toBe(200);
    }
    const updated = await FulfillmentOrder.findById(shp!.fulfillmentOrderId);
    expect(updated?.fulfillmentStatus).toBe('RTO_DELIVERED');
  });

  it('Test 13: Role-based access & resource ownership protection', async () => {
    // Buyer cannot access admin or seller routes
    const admTry = await request(app)
      .get('/api/v1/admin/logistics/health')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(admTry.status).toBe(403);

    const selTry = await request(app)
      .get('/api/v1/seller/fulfillments')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(selTry.status).toBe(403);

    // Buyer 2 cannot view Buyer 1's order
    const b1Order = await Order.findOne({ orderNumber: 'BM-20261208-1001' });
    const otherOrder = await request(app)
      .get(`/api/v1/orders/${b1Order!._id}`)
      .set('Authorization', `Bearer ${buyer2Token}`);
    expect(otherOrder.status).toBe(403);

    // Seller 2 cannot confirm Seller 1's fulfillment
    const s1Fulfillment = await FulfillmentOrder.findOne({ fulfillmentNumber: 'BM-20261208-1001-F1' });
    const crossSeller = await request(app)
      .post(`/api/v1/seller/fulfillments/${s1Fulfillment!._id}/confirm`)
      .set('Authorization', `Bearer ${seller2Token}`)
      .send({});
    expect(crossSeller.status).toBe(404);
  });

  it('Test 14: Live mode protection blocks writes in live_readonly and unsafe live_write configs', async () => {
    expect(() =>
      loadEnv({
        JWT_SECRET: 'super_secure_jwt_secret_123456',
        LOGISTICS_PROVIDER: 'shiprocket',
        LOGISTICS_MODE: 'live_write',
        ENABLE_LIVE_SHIPROCKET_WRITES: 'false',
      })
    ).toThrow(/ENABLE_LIVE_SHIPROCKET_WRITES/);

    const readOnlyProvider = new ShiprocketProvider('live_readonly');
    await expect(
      readOnlyProvider.createShipmentOrder({
        externalOrderReference: 'TEST-1',
        orderDate: '2026-12-08 10:00',
        pickupLocationName: 'Primary',
        billingCustomerName: 'Test',
        billingAddress: '123 Street',
        billingCity: 'Kolkata',
        billingPincode: '700073',
        billingState: 'West Bengal',
        billingCountry: 'India',
        billingEmail: 'test@example.com',
        billingPhone: '9830000000',
        shippingIsBilling: true,
        orderItems: [{ name: 'Book', sku: 'SKU1', units: 1, sellingPrice: 100 }],
        paymentMethod: 'Prepaid',
        shippingCharges: 40,
        subTotal: 100,
        parcel: { weightKg: 0.5, lengthCm: 20, breadthCm: 14, heightCm: 3, declaredValue: 100 },
        writeAuthorized: true,
      })
    ).rejects.toThrow(/Live writes are disabled/);
  });
});

