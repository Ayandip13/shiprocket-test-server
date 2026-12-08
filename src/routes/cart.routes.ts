import { Router } from 'express';
import {
  getCart,
  addCartItem,
  updateCartItem,
  removeCartItem,
  clearCart,
  addCartItemSchema,
  updateCartItemSchema,
} from '../controllers/cart.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate, requireRole('buyer'));
router.get('/', getCart);
router.post('/items', validateBody(addCartItemSchema), addCartItem);
router.patch('/items/:id', validateBody(updateCartItemSchema), updateCartItem);
router.delete('/items/:id', removeCartItem);
router.delete('/', clearCart);

export default router;

