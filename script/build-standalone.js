#!/usr/bin/env node
/**
 * build-standalone — bundle DataHarmonizer + a schema into a single HTML file.
 *
 * Usage:
 *   node script/build-standalone.js --schema <schema.yaml|json> [--out <file.html>]
 *
 * Example:
 *   node script/build-standalone.js --schema ../swo/src/ontology/components/swo_software.yaml --out swo_software.html
 *
 * Requires a production build already in web/dist/.  Run `yarn build:web` first
 * if the dist directory is missing or stale.
 *
 * The resulting HTML is fully self-contained: open it in any browser with no
 * server required.  The schema is embedded via sessionStorage initialization
 * and loaded through the existing ?demo= path in web/index.js.
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const args = process.argv.slice(2);
function getArg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}

const schemaPath = getArg('--schema');
const outPath    = getArg('--out') || 'standalone.html';

if (!schemaPath) {
  console.error(
    'Usage: node script/build-standalone.js --schema <schema.yaml|json> [--out file.html]\n' +
    'Example:\n' +
    '  node script/build-standalone.js --schema web/templates/swo/schema.yaml --out swo.html'
  );
  process.exit(1);
}

const ROOT    = path.resolve(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'web', 'dist', 'scripts');

// ── Validate dist exists ──────────────────────────────────────────────────────

const mainJsPath = path.join(SCRIPTS, 'main.js');
if (!fs.existsSync(mainJsPath)) {
  console.error(
    `Error: web/dist/scripts/main.js not found.\n` +
    `Run 'yarn build:web' first to produce the production build.`
  );
  process.exit(1);
}

// ── Parse schema ─────────────────────────────────────────────────────────────

let schema;
const schemaText = fs.readFileSync(path.resolve(schemaPath), 'utf8');
if (/\.ya?ml$/i.test(schemaPath)) {
  let yaml;
  try {
    // Use the project's own yaml package.
    yaml = require(path.join(ROOT, 'node_modules', 'yaml'));
  } catch (e) {
    console.error('Error: could not load the "yaml" package from node_modules.\nRun "yarn install" first.');
    process.exit(1);
  }
  schema = yaml.parse(schemaText);
} else {
  schema = JSON.parse(schemaText);
}

if (!schema?.name) {
  console.error('Error: schema has no "name" field.');
  process.exit(1);
}

// ── Inline chunk scripts ──────────────────────────────────────────────────────
//
// Webpack chunks push themselves onto self.webpackChunk before main.js runs.
// Pre-installing them prevents the webpack runtime from making network requests
// for dynamic imports, making the HTML fully self-contained.
//
// Include all numeric chunks (webpack split chunks, e.g. "21.js", "287.js")
// and the named SQL WASM chunk.  Exclude template_* chunks (schema menu data
// not needed in standalone/demo mode).

const depChunkFiles = fs.readdirSync(SCRIPTS).filter(f => {
  if (f === 'main.js') return false;
  if (f.endsWith('.LICENSE.txt')) return false;
  // Numeric chunk IDs (webpack split chunks)
  if (/^\d+\.js$/.test(f)) return true;
  // Named utility chunks (SQL WASM binary, vendor bundles, etc.)
  if (/^lib_utils_/.test(f)) return true;
  if (/^vendors-/.test(f)) return true;
  return false;
}).sort();

if (depChunkFiles.length === 0) {
  console.warn('Warning: no dependency chunks found in web/dist/scripts/.');
}

// Patch webpack's inlined-script issues:
//   1. Auto-publicPath: when main.js is inlined there is no document.currentScript.src,
//      so webpack's runtime throws.  Fall back to location.href instead.
//   2. Escape </script> inside JS to prevent premature HTML tag termination.
const escJs = (t) => {
  t = t.replace(
    /if\(!e\)throw new Error\("Automatic publicPath is not supported in this browser"\)/g,
    'if(!e)e=location.href'
  );
  t = t.replace(/<\/script>/gi, '<\\/script>');
  return t;
};

const depScripts = depChunkFiles
  .map(name => `<script>${escJs(fs.readFileSync(path.join(SCRIPTS, name), 'utf8'))}</script>`)
  .join('\n');

const mainJs = escJs(fs.readFileSync(mainJsPath, 'utf8'));

// ── Build HTML ────────────────────────────────────────────────────────────────

const title = (schema.title || schema.name || 'DataHarmonizer')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta http-equiv="X-UA-Compatible" content="IE=edge"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${title}</title>
  <script>
// Stub for the webpack 'schemas' external so main.js doesn't throw
// "schemas is not defined".  The demo path in web/index.js bypasses
// the real schema menu and loads the schema directly from sessionStorage,
// so only an empty-but-valid object is required here.
window.schemas = { menu: {}, getSchema: function() { return Promise.resolve(null); },
                   getSchemaYaml: function() { return Promise.resolve(null); },
                   getExportFormats: function() { return Promise.resolve({}); } };
(function () {
  // Schema embedded as a JS object literal (not a quoted string) to halve HTML size.
  // JSON.stringify converts it to the string sessionStorage + web/index.js expect.
  sessionStorage.setItem('dh_demo_standalone', JSON.stringify(${
    JSON.stringify(schema).replace(/<\/script>/gi, '<\\/script>')
  }));
  if (!new URLSearchParams(location.search).get('demo')) {
    var url = location.href.split('?')[0] + '?demo=standalone';
    try {
      history.replaceState(null, '', url); // no reload — works for http:// and file://
    } catch (e) {
      location.replace(url); // fallback: causes one reload, but sessionStorage persists
    }
  }
}());
  </script>
</head>
<body>
  <div class="container-fluid" id="dh-layout">
    <div class="row mt-3" id="dh-layout-toolbar">
      <div class="col"><div id="data-harmonizer-toolbar"></div></div>
    </div>
    <div class="row mt-3" id="dh-layout-grid">
      <div class="col">
        <ul id="data-harmonizer-tabs" class="nav nav-tabs" role="tablist"></ul>
        <div id="data-harmonizer-grid" class="tab-content"></div>
      </div>
    </div>
    <div class="row mt-2" id="dh-layout-footer">
      <div class="col"><div id="data-harmonizer-footer"></div></div>
    </div>
  </div>
${depScripts}
<script>${mainJs}</script>
</body>
</html>`;

fs.writeFileSync(path.resolve(outPath), html, 'utf8');

const bytes = fs.statSync(path.resolve(outPath)).size;
const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`Wrote ${outPath} (${mb} MB)`);
console.log(`Schema: ${schema.name}`);
console.log(`Open the file in any browser — no server required.`);
