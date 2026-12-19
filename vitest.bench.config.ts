import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.ts';

export default defineConfig((env) =>
  mergeConfig(
    base(env),
    defineConfig({
      test: {
        benchmark: { include: ['bench/**/*.bench.ts'] },
        reporters: ['verbose'],
        // Modules load through Node's own import, not Vite's module runner,
        // so library calls carry no extra indirection.
        experimental: { viteModuleRunner: false },
      },
    })
  )
);
