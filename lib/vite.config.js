// DataHarmonizer as a library (yarn build:lib), replacing rollup:
//   lib/dist/es/index.js   ES module      (package.json "import")
//   lib/dist/umd/index.js  UMD, global DataHarmonizer (package.json "require")
//   lib/dist/index.css     all styles
// jquery and the `schemas` module are supplied by the host page, as before.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { htmlAsText, formPageText } from '../tools/vite-plugins.js';

const libDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(libDir);

export default defineConfig({
  root: rootDir,
  plugins: [htmlAsText(), formPageText({ wanted: false }), react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: path.join(libDir, 'dist'),
    emptyOutDir: true,
    copyPublicDir: false,
    lib: {
      entry: path.join(libDir, 'index.js'),
      name: 'DataHarmonizer',
      formats: ['es', 'umd'],
      fileName: (format) => `${format}/index.js`,
      cssFileName: 'index',
    },
    rollupOptions: {
      external: ['jquery', 'schemas'],
      output: { globals: { jquery: '$', schemas: 'schemas' }, exports: 'named' },
    },
    chunkSizeWarningLimit: 8000,
  },
});
