import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@shared': path.resolve(import.meta.dirname, 'shared'),
      '@main': path.resolve(import.meta.dirname, 'electron/main'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 60000,
    hookTimeout: 30000,
  },
});
