import { Router } from 'express';
import {
  getSellerDashboard,
  updateSellerProfile,
  listPickupAddresses,
  createPickupAddress,
  registerPickupAddressWithProvider,
  listSellerFulfillments,
  confirmSellerFulfillment,
  acceptSellerFulfillment,
  rejectSellerFulfillment,
  startPreparingFulfillment,
  markFulfillmentReady,
  dispatchFulfillment,
  requestFulfillmentPickup,
  resumeFulfillmentStep,
  getFulfillmentDocuments,
  createPickupSchema,
  confirmFulfillmentSchema,
} from '../controllers/seller.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate, requireRole('seller'));

router.get('/dashboard', getSellerDashboard);
router.patch('/profile', updateSellerProfile);
router.get('/pickup-addresses', listPickupAddresses);
router.post('/pickup-addresses', validateBody(createPickupSchema), createPickupAddress);
router.post('/pickup-addresses/:id/register', registerPickupAddressWithProvider);

router.get('/fulfillments', listSellerFulfillments);
router.post(
  '/fulfillments/:id/confirm',
  validateBody(confirmFulfillmentSchema),
  confirmSellerFulfillment
);
router.post('/fulfillments/:id/accept', acceptSellerFulfillment);
router.post('/fulfillments/:id/reject', rejectSellerFulfillment);
router.post('/fulfillments/:id/preparing', startPreparingFulfillment);
router.post('/fulfillments/:id/ready', markFulfillmentReady);
router.post('/fulfillments/:id/dispatch', dispatchFulfillment);
router.post('/fulfillments/:id/pickup', requestFulfillmentPickup);
router.post('/fulfillments/:id/resume', resumeFulfillmentStep);
router.get('/fulfillments/:id/documents', getFulfillmentDocuments);

export default router;

