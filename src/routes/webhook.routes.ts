import express, { Router } from 'express';
import { receiveShiprocketWebhook, receivePorterWebhook } from '../controllers/webhook.controller.js';

const router = Router();

// Enforce 100kb payload limit for webhook ingestion
const webhookJson = express.json({ limit: '100kb' });

router.post('/shiprocket', webhookJson, receiveShiprocketWebhook);
// Alias route that avoids Shiprocket panel URL keyword restrictions ('shiprocket', 'sr', 'kr')
router.post('/logistics-events', webhookJson, receiveShiprocketWebhook);
router.post('/porter', webhookJson, receivePorterWebhook);

export default router;

