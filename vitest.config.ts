import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/domain/__tests__/**/*.test.ts'],
    environment: 'node'
  }
});
