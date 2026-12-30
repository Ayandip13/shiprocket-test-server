import { Router } from 'express';
import {
  createOrder,
  listBuyerOrders,
  getOrderById,
  cancelOrder,
  requestReturn,
  createExchange,
  createOrderSchema,
} from '../controllers/order.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate);
router.post('/', requireRole('buyer'), validateBody(createOrderSchema), createOrder);
router.get('/', requireRole('buyer'), listBuyerOrders);
router.get('/:id', getOrderById);
router.post('/:id/cancel', cancelOrder);
router.post('/:id/return', requireRole('buyer'), requestReturn);
router.post('/:id/exchange', requireRole('buyer', 'admin'), createExchange);

export default router;

