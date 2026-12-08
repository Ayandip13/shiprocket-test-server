import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

let memoryServer: { getUri(): string; stop(): Promise<unknown> } | null = null;
let usingInMemoryDb = false;

export function isUsingInMemoryDb(): boolean {
  return usingInMemoryDb;
}

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;

  if (env.USE_IN_MEMORY_DB && env.NODE_ENV !== 'production') {
    await startInMemoryMongo();
    return;
  }

  try {
    const isRemote = env.MONGODB_URI.startsWith('mongodb+srv://');
    await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: isRemote ? 12000 : 3500,
    });
    usingInMemoryDb = false;
    logger.info({ uri: env.MONGODB_URI.replace(/\/\/.*@/, '//***@') }, 'Connected to MongoDB');
  } catch (err) {
    if (env.NODE_ENV === 'production' || env.MONGODB_URI.startsWith('mongodb+srv://')) {
      logger.error({ err }, 'Failed to connect to MongoDB');
      throw err;
    }
    logger.warn(
      { err: (err as Error).message },
      'Local MongoDB unreachable; falling back to mongodb-memory-server for development'
    );
    await startInMemoryMongo();
  }
}

export async function startInMemoryMongo(): Promise<string> {
  if (!memoryServer) {
    const pkg = 'mongodb-memory-server';
    const { MongoMemoryServer } = (await import(pkg)) as {
      MongoMemoryServer: {
        create(opts: unknown): Promise<{ getUri(): string; stop(): Promise<unknown> }>;
      };
    };
    memoryServer = await MongoMemoryServer.create({
      instance: {
        dbName: 'bookmart_logistics_lab',
      },
    });
  }
  const uri = memoryServer.getUri();
  await mongoose.connect(uri);
  usingInMemoryDb = true;
  logger.info('Connected to mongodb-memory-server');
  return uri;
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
    usingInMemoryDb = false;
  }
}

