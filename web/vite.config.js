// DataHarmonizer web app.
//   yarn dev        dev server on localhost:8080 (schemas loaded straight from
//                   web/templates); Schema Builder is at /schema_builder.html
//   yarn build:web  web/dist/index.html with all app JS and CSS inlined so it
//                   opens from disk; schema_builder.html (a two-line redirect
//                   to index.html?template=schema_editor/Schema) beside it;
//                   schemas are separate classic scripts in web/dist/dist-schemas,
//                   loaded when picked.
// --mode form builds the form page (web/form.html) into web/dist/form.html,
// a one-file page with a build of its own. form.html?schema=<template folder>
// runs that template's form; Schema Builder's "Demo form" opens it.
// --mode form_editor builds the visual form editor (web/form_editor.html) into
// web/dist/form_editor.html the same way; the Form tab's "Edit visually" opens it.
// DH_TEMPLATES_DIR (used by yarn build:websolo) builds from another folder
// under web/ in place of web/templates.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { htmlAsText, dataHarmonizerStatic } from '../tools/vite-plugins.js';

const webDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(webDir);

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';
  const page = mode === 'form' || mode === 'form_editor' ? mode : 'index';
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
      react(),
      ...(isBuild ? [viteSingleFile()] : []),
      // Schemas, images, main.html and schema_builder.html go with index.html.
      ...(isBuild && page === 'index' ? [dataHarmonizerStatic({ webDir, templatesDir })] : []),
    ],
    build: {
      outDir: 'dist',
      // index is built first and starts web/dist afresh; form.html and form_editor.html join it.
      emptyOutDir: page === 'index',
      chunkSizeWarningLimit: 8000,
      rollupOptions: { input: path.join(webDir, `${page}.html`) },
    },
    server: { port: 8080, fs: { allow: [rootDir] } },
  };
});
