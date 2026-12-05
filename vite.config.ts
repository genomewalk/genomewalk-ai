import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readdir, readFile } from 'node:fs/promises';

export default defineConfig({
  base: process.env.BASE_PATH || '/',
  appType: 'mpa',
  plugins: [
    react(),
    {
      // LiteRT feature-detects a matching JS/WASM pair at runtime.
      name: 'litert-browser-assets',
      apply: 'build',
      async generateBundle() {
        const directory = new URL('./node_modules/@litert-lm/core/wasm/', import.meta.url);
        for (const name of await readdir(directory)) {
          if (/^litertlm_wasm_.*\.(js|wasm)$/.test(name)) {
            this.emitFile({
              type: 'asset',
              fileName: 'assets/' + name,
              source: await readFile(new URL(name, directory)),
            });
          }
        }
      },
    },
    {
      name: 'raw-compressed-data',
      configureServer(server) {
        // Same rule as Genomewalk: gzip/BGZF is the file format, not HTTP encoding.
        server.middlewares.use((req, res, next) => {
          if (/\/(?:samples|ref)\/[^?]*\.gz(?:\?|$)/.test(req.url || '')) {
            res.setHeader('Content-Encoding', 'identity');
            res.setHeader('Content-Type', 'application/gzip');
          }
          next();
        });
      },
    },
  ],
  worker: { format: 'es' },
  // These libraries load lazily in workers. Discover them before the first
  // question so dependency optimization cannot reload an active conversation.
  optimizeDeps: { include: ['@huggingface/transformers', '@mlc-ai/web-llm', '@litert-lm/core'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: {
      strict: true,
      deny: [
        '.env',
        '.env.*',
        '**/.git/**',
        '**/.local/**',
        '**/scripts/**',
        '**/tests/**',
        '**/evals/**',
        '**/docs/**',
        '**/output/**',
        '**/VALIDATION.md',
        '**/*.sqlite*',
      ],
    },
  },
});
