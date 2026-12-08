import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { errorHandler } from './middleware/errorHandler.js';
import { getRuntimeLogisticsConfig } from './services/logistics/logistics.factory.js';

import authRoutes from './routes/auth.routes.js';
import addressRoutes from './routes/address.routes.js';
import productRoutes from './routes/product.routes.js';
import sellerProductRoutes from './routes/sellerProduct.routes.js';
import cartRoutes from './routes/cart.routes.js';
import logisticsRoutes from './routes/logistics.routes.js';
import locationRoutes from './routes/location.routes.js';
import orderRoutes from './routes/order.routes.js';
import sellerRoutes from './routes/seller.routes.js';
import adminRoutes from './routes/admin.routes.js';
import webhookRoutes from './routes/webhook.routes.js';

export function createApp() {
  const app = express();

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: env.CLIENT_URL,
      credentials: true,
    })
  );
  app.use(requestIdMiddleware);

  // Webhook routes use their own size-limited JSON parser
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api/v1/webhooks', webhookRoutes);

  app.use(express.json({ limit: '1mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: env.NODE_ENV === 'production' ? 120 : 1000,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api/v1', apiLimiter);

  app.get('/api/v1/health', (_req, res) => {
    res.json({
      success: true,
      data: {
        status: 'ok',
        logistics: getRuntimeLogisticsConfig(),
        timestamp: new Date().toISOString(),
      },
      message: 'Bookmart Logistics Lab API is healthy',
    });
  });

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/addresses', addressRoutes);
  app.use('/api/v1/products', productRoutes);
  app.use('/api/v1/seller/products', sellerProductRoutes);
  app.use('/api/v1/cart', cartRoutes);
  app.use('/api/v1/logistics', logisticsRoutes);
  app.use('/api/v1/locations', locationRoutes);
  app.use('/api/v1/orders', orderRoutes);
  app.use('/api/v1/seller', sellerRoutes);
  app.use('/api/v1/admin', adminRoutes);

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.originalUrl} not found`,
        requestId: req.requestId,
      },
    });
  });

  app.use(errorHandler);
  return app;
}

