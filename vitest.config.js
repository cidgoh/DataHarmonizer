// Tests for the app (tests/*.test.js) and the grid (tests/grid/*).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { htmlAsText, formPageText } from './tools/vite-plugins.js';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [htmlAsText(), formPageText({ wanted: false }), react()],
  resolve: {
    alias: {
      '@': rootDir,
      schemas: path.join(rootDir, 'web', 'schemas.dev.js'),
    },
  },
  test: {
    include: ['tests/**/*.test.{js,jsx}'],
    environment: 'jsdom',
    globals: true,
  },
});
