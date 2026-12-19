// DataHarmonizer web app.
//   yarn dev        dev server on localhost:8080 (schemas loaded straight from
//                   web/templates); Schema Builder is at /schema_builder.html
//   yarn build:web  web/dist/index.html and web/dist/schema_builder.html, each
//                   with all app JS and CSS inlined so it opens from disk;
//                   schemas are separate classic scripts in web/dist/dist-schemas,
//                   loaded when picked.
// The second page is built with --mode schema_builder, because a one-file page
// needs a build of its own. --mode form builds the standalone form page
// (web/form.html) into web/form-dist/form.html first: Schema Builder carries
// that page as text, for "Demo selected Form" and "Export as standalone Form".
// DH_TEMPLATES_DIR (used by yarn build:websolo) builds from another folder
// under web/ in place of web/templates.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { htmlAsText, dataHarmonizerStatic, formPageText } from '../tools/vite-plugins.js';

const webDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(webDir);

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';
  const page = mode === 'schema_builder' || mode === 'form' ? mode : 'index';
  const templatesDir = process.env.DH_TEMPLATES_DIR || 'templates';
  const schemasModule = isBuild ? 'schemas.js' : 'schemas.dev.js';
  return {
    root: webDir,
    base: './',
    resolve: {
      alias: [
        { find: '@', replacement: rootDir },
        { find: /^schemas$/, replacement: path.join(webDir, schemasModule) },
        ...(templatesDir !== 'templates'
          ? [{ find: /^\.\/templates\/menu\.json$/, replacement: path.join(webDir, templatesDir, 'menu.json') }]
          : []),
      ],
    },
    plugins: [
      htmlAsText(),
      formPageText({ file: path.join(webDir, 'form-dist', 'form.html'), wanted: isBuild && page === 'schema_builder' }),
      react(),
      ...(isBuild ? [viteSingleFile()] : []),
      // Schemas, images and main.html are written once, with the first page.
      ...(isBuild && page !== 'form' ? [dataHarmonizerStatic({ webDir, templatesDir, writeFiles: page === 'index' })] : []),
    ],
    build: {
      outDir: page === 'form' ? 'form-dist' : 'dist',
      emptyOutDir: page !== 'schema_builder',
      chunkSizeWarningLimit: 8000,
      rollupOptions: { input: path.join(webDir, `${page}.html`) },
    },
    server: { port: 8080, fs: { allow: [rootDir] } },
  };
});
