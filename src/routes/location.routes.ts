import { Router } from 'express';
import {
  geocodeLocation,
  calculateDistanceEndpoint,
  validateLocation,
  geocodeSchema,
  distanceSchema,
} from '../controllers/location.controller.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.post('/geocode', validateBody(geocodeSchema), geocodeLocation);
router.post('/distance', validateBody(distanceSchema), calculateDistanceEndpoint);
router.post('/validate', validateLocation);

export default router;

