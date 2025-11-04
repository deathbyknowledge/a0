import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";
import { defineConfig } from 'vitest/config';

export default (defineWorkersConfig({
      test: {
        include: ['tests/**/*.test.ts'],
        deps: {
          optimizer: {
            ssr: {
              include: [
                // see comment in @cloudflare/agents; ensures ajv JSON requires work in SSR optimizer
                'ajv'
              ]
            }
          }
        },
        poolOptions: {
          workers: {
            isolatedStorage: false,
            singleWorker: true,
            wrangler: { configPath: './wrangler.test.jsonc' },
            main: './tests/test-worker.ts'
          }
        }
      },
      build: {
        rollupOptions: {
          external: ['cloudflare:email'],
        },
      }
    })) ;
