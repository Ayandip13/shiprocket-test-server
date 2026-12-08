import { createApp } from './app.js';
import { connectDatabase, isUsingInMemoryDb } from './config/db.js';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { seedDatabase } from './scripts/seedData.js';

async function bootstrap() {
  await connectDatabase();

  if (isUsingInMemoryDb()) {
    await seedDatabase({ clearExisting: false });
  }

  const app = createApp();
  app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        mode: env.LOGISTICS_MODE,
        provider: env.LOGISTICS_PROVIDER,
        inMemoryDb: isUsingInMemoryDb(),
      },
      `Bookmart Logistics Lab server listening on http://localhost:${env.PORT}`
    );
  });
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Failed to start server');
  process.exit(1);
});

