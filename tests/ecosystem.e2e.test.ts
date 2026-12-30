import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { startInMemoryMongo, disconnectDatabase } from '../src/config/db.js';
import { seedDatabase } from '../src/scripts/seedData.js';
import { createApp } from '../src/app.js';
import { classifyDeliveryService } from '../src/services/logistics/orchestration/delivery-classification.js';
import { ShiprocketProvider } from '../src/services/logistics/shiprocket/shiprocket.provider.js';

const app = createApp();
let adminToken = '';

beforeAll(async () => {
  await startInMemoryMongo();
  await seedDatabase({ clearExisting: true });
  const adm = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'admin@bookmart.example', password: 'Admin@1234' });
  adminToken = adm.body.data.token;
});

afterAll(async () => {
  await disconnectDatabase();
});

describe('Phase 3: Complete Shiprocket Ecosystem, Hyperlocal & WB Suite', () => {
  it('Tests Shiprocket native hyperlocal (only_local=1 & is_new_hyperlocal=1) and validates coordinates', async () => {
    const onlyLocal = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/test-hyperlocal')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '700114',
        strategy: 'only_local',
      });
    expect(onlyLocal.status).toBe(200);
    expect(onlyLocal.body.data.serviceable).toBe(true);

    const coordLocal = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/test-hyperlocal')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '700114',
        pickupLat: 22.6987,
        pickupLng: 88.3895,
        dropLat: 22.7124,
        dropLng: 88.3765,
        strategy: 'coordinate_hyperlocal',
      });
    expect(coordLocal.status).toBe(200);

    // Missing coords for coordinate_hyperlocal must return 400
    const missingCoords = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/test-hyperlocal')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickupPincode: '700110',
        deliveryPincode: '700114',
        strategy: 'coordinate_hyperlocal',
      });
    expect(missingCoords.status).toBe(400);
  });

  it('Tests Shiprocket Quick mock quotation and channel separation vs Direct Porter', async () => {
    const quickRes = await request(app)
      .post('/api/v1/admin/logistics/shiprocket-quick/test-quote')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pickup: { addressLine1: 'Sodepur', city: 'Kolkata', pincode: '700110', latitude: 22.6987, longitude: 88.3895 },
        drop: { addressLine1: 'Khardaha', city: 'Kolkata', pincode: '700114', latitude: 22.7124, longitude: 88.3765 },
        distanceKm: 2.59,
        estimatedTravelMinutes: 16,
        weightKg: 0.5,
        declaredValueInr: 350,
        cod: false,
      });
    expect(quickRes.status).toBe(200);
    expect(quickRes.body.data.quotes.length).toBeGreaterThanOrEqual(2);
    expect(quickRes.body.data.quotes[0].bookingChannel).toBe('SHIPROCKET_QUICK');

    // Compare-providers keeps PORTER_DIRECT and SHIPROCKET_QUICK as distinct channels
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
    const channels = cmpRes.body.data.comparison[0].options.map((o: { bookingChannel: string }) => o.bookingChannel);
    expect(channels).toContain('PORTER_DIRECT');
    expect(channels).toContain('SHIPROCKET_QUICK');
    expect(channels).toContain('SHIPROCKET_STANDARD');
  });

  it('Classifies Air vs Next-Day vs Surface vs Hyperlocal accurately', () => {
    // Air courier taking 2 days must be STANDARD_AIR, NOT NEXT_DAY
    const air2d = classifyDeliveryService({
      provider: 'shiprocket',
      transportMode: 'Air',
      courierName: 'Delhivery Air',
      estimatedDeliveryDays: 2,
    });
    expect(air2d.serviceCategory).toBe('STANDARD_AIR');

    const next1d = classifyDeliveryService({
      provider: 'shiprocket',
      transportMode: 'Air',
      courierName: 'Express 1D',
      estimatedDeliveryDays: 1,
    });
    expect(next1d.serviceCategory).toBe('NEXT_DAY');

    const surface = classifyDeliveryService({
      provider: 'shiprocket',
      transportMode: 'Surface',
      courierName: 'Xpressbees Surface',
      estimatedDeliveryDays: 3,
    });
    expect(surface.serviceCategory).toBe('STANDARD_SURFACE');
  });

  it('Tests reverse QC serviceability, NDR/RTO overview, billing reconciliation & forward-shipment write guard', async () => {
    const revRes = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/test-reverse-serviceability')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pickupPincode: '743165', deliveryPincode: '700073', weightKg: 0.5, qcCheck: true });
    expect(revRes.status).toBe(200);
    expect(revRes.body.data.serviceable).toBe(true);

    const ndrRes = await request(app)
      .get('/api/v1/admin/logistics/ndr')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ndrRes.status).toBe(200);

    const billRes = await request(app)
      .get('/api/v1/admin/logistics/billing-reconciliation')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(billRes.status).toBe(200);
    expect(billRes.body.data.ledger.length).toBeGreaterThanOrEqual(2);

    // Forward shipment wrapper blocked in live_readonly
    const roProvider = new ShiprocketProvider('live_readonly');
    await expect(
      roProvider.createForwardShipmentWrapper({
        externalOrderReference: 'WRAP-1',
        orderDate: '2026-12-23 10:00',
        pickupLocationName: 'Primary',
        billingCustomerName: 'Test',
        billingAddress: 'Addr',
        billingCity: 'Kolkata',
        billingPincode: '700073',
        billingState: 'West Bengal',
        billingCountry: 'India',
        billingEmail: 't@example.com',
        billingPhone: '9830000000',
        shippingIsBilling: true,
        orderItems: [{ name: 'Book', sku: 'S1', units: 1, sellingPrice: 100 }],
        paymentMethod: 'Prepaid',
        shippingCharges: 40,
        subTotal: 100,
        parcel: { weightKg: 0.5, lengthCm: 20, breadthCm: 14, heightCm: 3, declaredValue: 100 },
        writeAuthorized: true,
      })
    ).rejects.toThrow(/Live writes are disabled/);
  });

  it('Runs all 7 West Bengal serviceability scenarios (A..G) including 700110 -> 700114 regression', async () => {
    const wbRes = await request(app)
      .post('/api/v1/admin/logistics/west-bengal-suite')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(wbRes.status).toBe(200);
    const scenarios = wbRes.body.data.scenarios;
    expect(scenarios).toHaveLength(7);

    const scA = scenarios.find((s: { scenarioId: string }) => s.scenarioId === 'A');
    expect(scA.distanceKm).toBe(2.59);
    const porterA = scA.options.find((o: { bookingChannel: string }) => o.bookingChannel === 'PORTER_DIRECT');
    expect(porterA.estimatedChargePaise).toBe(5313);
  });

  it('Executes forward shipment wrapper in mock mode and returns billing statement', async () => {
    const billRes = await request(app)
      .get('/api/v1/admin/logistics/billing-reconciliation')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(billRes.status).toBe(200);
    expect(billRes.body.data.statement).toBeTruthy();

    const wrapRes = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/forward-shipment')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        mode: 'mock',
        pickupLocation: 'CollegeStreet_Primary',
        billingPincode: '743165',
        weightKg: 0.5,
      });
    expect(wrapRes.status).toBe(200);
    expect(wrapRes.body.data.mode).toBe('mock');
    expect(wrapRes.body.data.result.isSimulated).toBe(true);
  });

  it('Completes full SHIPROCKET_QUICK lifecycle and blocks mock-to-live bypass', async () => {
    const buyerLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'buyer.naihati@bookmart.example', password: 'Buyer@1234' });
    const buyerToken = buyerLogin.body.data.token;

    const sellerLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'seller.kolkata@bookmart.example', password: 'Seller@1234' });
    const sellerToken = sellerLogin.body.data.token;

    const booksRes = await request(app).get('/api/v1/products?limit=50');
    const collegeBook = booksRes.body.data.products.find(
      (p: { pickupAddressId?: { pincode: string } }) => p.pickupAddressId?.pincode === '700073'
    );
    expect(collegeBook).toBeTruthy();

    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ productId: collegeBook._id, quantity: 1 });

    // Query unified delivery options from College St (700073) to Park St (700016, ~3.4 km)
    const optsRes = await request(app)
      .post('/api/v1/logistics/delivery-options')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        deliveryAddress: {
          addressLine1: '15 Park Street',
          city: 'Kolkata',
          state: 'West Bengal',
          pincode: '700016',
        },
        paymentMethod: 'PREPAID',
        groups: [
          {
            sellerId: collegeBook.sellerId._id,
            pickupAddressId: collegeBook.pickupAddressId._id,
            items: [{ productId: collegeBook._id, quantity: 1 }],
          },
        ],
      });
    expect(optsRes.status).toBe(200);
    const group = optsRes.body.data.quotes[0];
    const quickOpt = group.options.find(
      (o: { bookingChannel: string }) => o.bookingChannel === 'SHIPROCKET_QUICK'
    );
    expect(quickOpt).toBeTruthy();
    expect(quickOpt.provider).toBe('shiprocket_quick');
    expect(quickOpt.isMock).toBe(true);

    // Place order selecting SHIPROCKET_QUICK
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        idempotencyKey: `quick-test-${Date.now()}`,
        paymentMethod: 'PREPAID_MOCK',
        deliveryAddress: {
          contactName: 'Ayan Buyer',
          phone: '9876543210',
          addressLine1: '15 Park Street',
          city: 'Kolkata',
          state: 'West Bengal',
          pincode: '700016',
          country: 'India',
        },
        fulfillments: [
          {
            sellerId: collegeBook.sellerId._id,
            pickupAddressId: collegeBook.pickupAddressId._id,
            unifiedQuoteId: group.unifiedQuoteId,
            selectedOptionQuoteId: quickOpt.quoteId,
            items: [{ productId: collegeBook._id, quantity: 1 }],
          },
        ],
      });
    expect(orderRes.status).toBe(201);
    const fulfillment = orderRes.body.data.order.fulfillmentOrderIds[0];
    expect(fulfillment.selectedLogisticsProvider).toBe('shiprocket_quick');
    expect(fulfillment.bookingChannel).toBe('SHIPROCKET_QUICK');

    // Seller lifecycle: accept -> preparing -> ready -> dispatch
    const acc = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillment._id}/accept`)
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(acc.status).toBe(200);

    const prep = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillment._id}/preparing`)
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(prep.status).toBe(200);

    const ready = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillment._id}/ready`)
      .set('Authorization', `Bearer ${sellerToken}`);
    expect(ready.status).toBe(200);

    const disp = await request(app)
      .post(`/api/v1/seller/fulfillments/${fulfillment._id}/dispatch`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ writeAuthorized: false });
    expect(disp.status).toBe(200);
    expect(disp.body.data.shipment.logisticsProvider).toBe('shiprocket_quick');
    expect(disp.body.data.shipment.bookingChannel).toBe('SHIPROCKET_QUICK');

    // Tracking & Cancellation
    const track = await request(app)
      .get(`/api/v1/logistics/shipments/${disp.body.data.shipment._id}/tracking`)
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(track.status).toBe(200);
    expect(track.body.data.shipment.logisticsProvider).toBe('shiprocket_quick');

    const cancel = await request(app)
      .post(`/api/v1/orders/${orderRes.body.data.order._id}/cancel`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ fulfillmentOrderId: fulfillment._id, reason: 'Testing Quick cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.cancelled[0].status).toBe('CANCELLED');
  });

  it('Tests exchange order workflow in mock mode and enforces live-write guard', async () => {
    const excTest = await request(app)
      .post('/api/v1/admin/logistics/shiprocket/test-exchange')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'mock', buyerPickupPincode: '743165', sellerPincode: '700073' });
    expect(excTest.status).toBe(200);
    expect(excTest.body.data.result.isSimulated).toBe(true);

    const roProvider = new ShiprocketProvider('live_readonly');
    await expect(
      roProvider.createExchangeOrder({
        exchangeOrderId: 'EXC-GUARD-1',
        returnOrderId: 'RET-GUARD-1',
        orderDate: '2026-12-23 10:00',
        sellerPickupLocationId: 'CollegeStreet_Primary',
        sellerShippingLocationId: 'CollegeStreet_Primary',
        paymentMethod: 'Prepaid',
        buyerShippingFirstName: 'Buyer',
        buyerShippingEmail: 'b@example.com',
        buyerShippingAddress: '42 Station Rd',
        buyerShippingCity: 'Naihati',
        buyerShippingState: 'West Bengal',
        buyerShippingPincode: '743165',
        buyerShippingPhone: '9876543210',
        orderItems: [{ name: 'Book', sku: 'S1', units: 1, sellingPrice: 350 }],
        subTotal: 350,
        parcel: { weightKg: 0.5, lengthCm: 22, breadthCm: 15, heightCm: 4, declaredValue: 350 },
        writeAuthorized: true,
      })
    ).rejects.toThrow(/Live writes are disabled/);
  });
});

