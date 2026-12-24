// Small Vite plugins shared by web/vite.config.js and lib/vite.config.js.
import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';

/** `import template from './toolbar.html'` gives the file's text, as webpack did. */
export function htmlAsText() {
  const PREFIX = '\0dh-html-text:';
  return {
    name: 'dh-html-as-text',
    enforce: 'pre',
    resolveId(source, importer) {
      // Only HTML imported from JavaScript (not the app's index.html entry).
      if (!importer || !source.endsWith('.html') || /\.html$/.test(importer)) return null;
      // The id must not end in .html, or Vite's own HTML plugin parses it.
      return PREFIX + path.resolve(path.dirname(importer), source) + '.js';
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const file = id.slice(PREFIX.length, -'.js'.length);
      this.addWatchFile(file);
      return `export default ${JSON.stringify(fs.readFileSync(file, 'utf8'))};`;
    },
  };
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/**
 * After the app bundle is written:
 *  - each templates/<folder>[/locales/<lang>]/schema.json, schema.yaml (as
 *    text) and export.js becomes dist-schemas/<key with / as _>.js, a classic
 *    script that sets window.DH_SCHEMAS[key] (read by web/schemas.js);
 *  - schema.json, schema.yaml, PDFs and exampleInput files are copied to
 *    dist/templates (used when the app is served over http);
 *  - images/ and main.html are copied as before.
 */
export function dataHarmonizerStatic({ webDir, templatesDir = 'templates', writeFiles = true }) {
  let outDir;
  const KEYS = 'virtual:dh-schema-keys';
  return {
    name: 'dh-static',
    apply: 'build',
    // The list of schema files, so web/schemas.js asks only for scripts that exist.
    resolveId(id) {
      return id === KEYS ? '\0' + KEYS : null;
    },
    load(id) {
      if (id !== '\0' + KEYS) return null;
      const templates = path.join(webDir, templatesDir);
      const keys = walk(templates)
        .map((f) => path.relative(templates, f).split(path.sep).join('/'))
        .filter((rel) => /(^|\/)(schema\.json|schema\.yaml|export\.js)$/.test(rel));
      return `export default ${JSON.stringify(keys)};`;
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      if (!writeFiles) return;
      const templates = path.join(webDir, templatesDir);
      const files = walk(templates);
      const schemaOut = path.join(outDir, 'dist-schemas');
      fs.mkdirSync(schemaOut, { recursive: true });
      let built = 0;
      const scriptOf = new Map(); // script file name -> template key
      for (const file of files) {
        const rel = path.relative(templates, file).split(path.sep).join('/');
        const name = path.basename(file);
        const inExamples = rel.split('/').includes('exampleInput');
        if (name === 'schema.json' || name.endsWith('.pdf') || name === 'schema.yaml' || inExamples) {
          copy(file, path.join(outDir, 'templates', rel));
        }
        if (name === 'schema.json' || name === 'schema.yaml' || name === 'export.js') {
          const key = rel;
          // bail_options/schema.yaml -> bail_options_schema.yaml.js
          const scriptName = key.replace(/\//g, '_') + '.js';
          if (scriptOf.has(scriptName)) {
            throw new Error(`dist-schemas: ${key} and ${scriptOf.get(scriptName)} would both be ${scriptName}; rename a template folder.`);
          }
          scriptOf.set(scriptName, key);
          await esbuild({
            stdin: {
              contents: `import data from ${JSON.stringify(file)};\n(window.DH_SCHEMAS = window.DH_SCHEMAS || {})[${JSON.stringify(key)}] = data;\n`,
              resolveDir: path.dirname(file),
              loader: 'js',
            },
            bundle: true,
            loader: { '.yaml': 'text' },
            format: 'iife',
            minify: true,
            legalComments: 'none',
            logLevel: 'error',
            outfile: path.join(schemaOut, scriptName),
          });
          built++;
        }
      }
      for (const file of walk(path.join(webDir, 'images'))) {
        copy(file, path.join(outDir, 'images', path.relative(path.join(webDir, 'images'), file)));
      }
      // Small pages copied as they are: main.html, and schema_builder.html,
      // which sends the browser to index.html?template=schema_editor/Schema.
      for (const page of ['main.html', 'schema_builder.html']) {
        if (fs.existsSync(path.join(webDir, page))) copy(path.join(webDir, page), path.join(outDir, page));
      }
      this.info?.(`dist-schemas: ${built} schema scripts`);
      console.log(`dist-schemas: ${built} schema scripts written`);
    },
  };
}
