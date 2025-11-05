import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { readFileSync } from 'fs';

// Plugin to load .a0 files as text
function a0Plugin() {
  return {
    name: 'vite-plugin-a0',
    enforce: 'pre' as const,
    load(id: string) {
      if (id.endsWith('.a0')) {
        // Read the actual file content
        const content = readFileSync(id, 'utf-8');
        return {
          code: `export default ${JSON.stringify(content)}`,
          map: null,
        };
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    a0Plugin(),
    cloudflare({
      configPath: './wrangler.jsonc',
    }),
  ],
  resolve: {
    alias: {
      '@': '/client',
    },
  },
  server: {
    port: 5173,
  },
});

