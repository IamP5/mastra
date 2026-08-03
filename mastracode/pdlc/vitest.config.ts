import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'unit:pdlc-studio',
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 20000,
  },
});
