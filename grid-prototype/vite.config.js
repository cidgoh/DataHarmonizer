import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// One config for the dev server, the demo builds and the tests.
// `vite build` writes dist/ (needs a web server: Chrome won't load module
// scripts from file://). `vite build --mode single` inlines all JS and CSS
// into dist-single/index.html, which opens straight from disk.
export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    root: 'demo',
    base: './',
    plugins: single ? [react(), viteSingleFile()] : [react()],
    build: { outDir: single ? '../dist-single' : '../dist', emptyOutDir: true },
    test: { root: '.', include: ['tests/**/*.test.{js,jsx}'], environment: 'jsdom' },
  };
});
