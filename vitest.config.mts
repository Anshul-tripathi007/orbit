import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const alias = { '@shared': resolve(import.meta.dirname, 'src/shared') };
const common = { environment: 'node' as const, testTimeout: 60_000, hookTimeout: 60_000 };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      { resolve: { alias }, test: { ...common, name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { resolve: { alias }, test: { ...common, name: 'integration', include: ['tests/integration/**/*.test.ts'] } },
      { resolve: { alias }, test: { ...common, name: 'security', include: ['tests/security/**/*.test.ts'] } },
      { resolve: { alias }, test: { ...common, name: 'edge', include: ['tests/edge/**/*.test.ts'] } }
    ]
  }
});
