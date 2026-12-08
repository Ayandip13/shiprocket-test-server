import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: false,
    globals: true,
    env: {
      NODE_ENV: 'test',
      LOGISTICS_PROVIDER: 'mock',
      LOGISTICS_MODE: 'mock',
      SHIPROCKET_MODE: 'mock',
      PORTER_MODE: 'mock',
      ENABLE_LIVE_SHIPROCKET_WRITES: 'false',
      ENABLE_LIVE_PORTER_WRITES: 'false',
      SHIPROCKET_ENABLED: 'true',
      PORTER_ENABLED: 'true',
    },
  },
});
