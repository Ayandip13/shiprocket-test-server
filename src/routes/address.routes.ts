import { Router } from 'express';
import {
  listAddresses,
  createAddress,
  updateAddress,
  deleteAddress,
  addressSchema,
} from '../controllers/address.controller.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.use(authenticate);
router.get('/', listAddresses);
router.post('/', validateBody(addressSchema), createAddress);
router.patch('/:id', validateBody(addressSchema.partial()), updateAddress);
router.delete('/:id', deleteAddress);

export default router;

