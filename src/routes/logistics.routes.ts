import { Router } from 'express';
import {
  getLogisticsConfig,
  listProviders,
  fetchUnifiedDeliveryOptions,
  checkEligibility,
  revalidateQuote,
  cancelShipmentById,
  checkServiceability,
  createShippingQuotes,
  getQuoteById,
  getShipmentById,
  getShipmentTracking,
  renderMockDocument,
  checkServiceabilitySchema,
  createQuotesSchema,
  deliveryOptionsSchema,
  eligibilityCheckSchema,
} from '../controllers/logistics.controller.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.get('/config', getLogisticsConfig);
router.get('/providers', listProviders);
router.post('/delivery-options', validateBody(deliveryOptionsSchema), fetchUnifiedDeliveryOptions);
router.post('/eligibility', validateBody(eligibilityCheckSchema), checkEligibility);
router.post('/serviceability', validateBody(checkServiceabilitySchema), checkServiceability);
router.post('/quotes', authenticate, validateBody(createQuotesSchema), createShippingQuotes);
router.get('/quotes/:id', authenticate, getQuoteById);
router.post('/quotes/:id/revalidate', authenticate, revalidateQuote);
router.get('/shipments/:id', authenticate, getShipmentById);
router.get('/shipments/:id/tracking', authenticate, getShipmentTracking);
router.post('/shipments/:id/cancel', authenticate, cancelShipmentById);
router.get('/mock-docs/:type/:id', renderMockDocument);

export default router;

