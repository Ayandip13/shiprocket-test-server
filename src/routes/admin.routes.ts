import { Router } from 'express';
import {
  getLogisticsHealth,
  testConnection,
  testServiceability,
  getAdminPickupAddresses,
  getApiLogs,
  getAdminShipments,
  getAdminOrders,
  getAdminUsers,
  getAdminOperations,
  retryOperation,
  getAdminWebhooks,
  replayWebhook,
  simulateMockEvent,
  getAdminProviders,
  getAdminRoutingConfig,
  updateAdminRoutingConfig,
  adminTestEligibility,
  adminCompareProviders,
  adminTestPorterQuote,
  getAdminPorterBookings,
  simulateMockPorterEvent,
  adminSetMockDistanceOverride,
  adminTestShiprocketHyperlocal,
  adminTestShiprocketQuickQuote,
  adminTestReverseServiceability,
  adminGetNdrOverview,
  adminGetBillingReconciliation,
  adminRunWestBengalSuite,
  adminTestForwardShipmentWrapper,
  adminTestExchangeOrder,
  adminServiceabilitySchema,
  simulateEventSchema,
} from '../controllers/admin.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate, requireRole('admin'));

router.get('/logistics/health', getLogisticsHealth);
router.post('/logistics/test-connection', testConnection);
router.post(
  '/logistics/test-serviceability',
  validateBody(adminServiceabilitySchema),
  testServiceability
);
router.get('/logistics/pickup-addresses', getAdminPickupAddresses);
router.get('/logistics/logs', getApiLogs);
router.get('/logistics/shipments', getAdminShipments);
router.get('/logistics/orders', getAdminOrders);
router.get('/logistics/users', getAdminUsers);
router.get('/logistics/operations', getAdminOperations);
router.post('/logistics/operations/:id/retry', retryOperation);
router.get('/logistics/webhooks', getAdminWebhooks);
router.post('/logistics/webhooks/:id/replay', replayWebhook);
router.post('/logistics/mock/simulate-event', validateBody(simulateEventSchema), simulateMockEvent);

// Hybrid & Porter Admin Routes
router.get('/logistics/providers', getAdminProviders);
router.get('/logistics/routing-config', getAdminRoutingConfig);
router.patch('/logistics/routing-config', updateAdminRoutingConfig);
router.post('/logistics/test-eligibility', adminTestEligibility);
router.post('/logistics/compare-providers', adminCompareProviders);
router.post('/logistics/porter/test-quote', adminTestPorterQuote);
router.get('/logistics/porter/bookings', getAdminPorterBookings);
router.post('/logistics/mock/porter/simulate-event', simulateMockPorterEvent);
router.post('/logistics/mock/distance-override', adminSetMockDistanceOverride);

// Phase 3 Shiprocket Ecosystem & Advanced Logistics Routes
router.post('/logistics/shiprocket/test-hyperlocal', adminTestShiprocketHyperlocal);
router.post('/logistics/shiprocket-quick/test-quote', adminTestShiprocketQuickQuote);
router.post('/logistics/shiprocket/test-reverse-serviceability', adminTestReverseServiceability);
router.get('/logistics/ndr', adminGetNdrOverview);
router.get('/logistics/billing-reconciliation', adminGetBillingReconciliation);
router.post('/logistics/west-bengal-suite', adminRunWestBengalSuite);
router.post('/logistics/shiprocket/forward-shipment', adminTestForwardShipmentWrapper);
router.post('/logistics/shiprocket/test-exchange', adminTestExchangeOrder);

export default router;

