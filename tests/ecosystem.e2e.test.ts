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
});

