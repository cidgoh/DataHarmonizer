// The grid's stand-alone demo page (grid-prototype/demo), built from the grid
// code in lib/grid. Run from the repository root:
//   yarn dev:grid-demo      dev server
//   yarn build:grid-demo    grid-prototype/dist-single/index.html, one file
//                           with all JS and CSS inlined; opens from disk.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(here, 'demo'),
  base: './',
  plugins: [react(), viteSingleFile()],
  build: { outDir: path.join(here, 'dist-single'), emptyOutDir: true },
  server: { fs: { allow: [path.dirname(here)] } },
});
