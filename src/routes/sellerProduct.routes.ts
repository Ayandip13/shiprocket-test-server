import { Router } from 'express';
import {
  listSellerProducts,
  createSellerProduct,
  updateSellerProduct,
  deleteSellerProduct,
  createProductSchema,
  updateProductSchema,
} from '../controllers/product.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate, requireRole('seller'));
router.get('/', listSellerProducts);
router.post('/', validateBody(createProductSchema), createSellerProduct);
router.patch('/:id', validateBody(updateProductSchema), updateSellerProduct);
router.delete('/:id', deleteSellerProduct);

export default router;

