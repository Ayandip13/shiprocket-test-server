import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { seedDatabase } from './seedData.js';
import { logger } from '../utils/logger.js';

async function run() {
  try {
    await connectDatabase();
    await seedDatabase({ clearExisting: true });
    logger.info('Seed script completed');
    await disconnectDatabase();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Seed script failed');
    await disconnectDatabase();
    process.exit(1);
  }
}

run();

