import { execSync } from 'node:child_process';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const commitHash = () => {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'local';
  }
};

export default defineConfig({
  base: '/',
  build: { outDir: 'dist', assetsDir: 'admin/assets' },
  define: { __COMMIT_HASH__: JSON.stringify(commitHash()) },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  // Admin API + realtime endpoints live on the worker (pnpm dev at repo root, :8787).
  server: {
    proxy: {
      '/admin': {
        target: 'http://127.0.0.1:8787',
        // Page navigations anywhere under /admin/ get the SPA; API clients
        // (fetch sends Accept: */*, not text/html) keep going to the worker.
        bypass: (req) =>
          req.method === 'GET' &&
          /^\/admin(\/|$)/.test(req.url ?? '') &&
          req.headers.accept?.includes('text/html')
            ? '/index.html'
            : undefined,
      },
      '/app': { target: 'http://127.0.0.1:8787', ws: true },
      '/v1': { target: 'http://127.0.0.1:8787', ws: true },
    },
  },
});
