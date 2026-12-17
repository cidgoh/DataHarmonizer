import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// One config for the dev server, the demo build and the tests.
export default defineConfig({
  root: 'demo',
  base: './',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  test: { root: '.', include: ['tests/**/*.test.{js,jsx}'], environment: 'jsdom' },
});
