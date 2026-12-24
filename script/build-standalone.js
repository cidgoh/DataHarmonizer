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
 * web/dist/index.html already has all app JavaScript and CSS inlined, so this
 * script only adds the schema: it is embedded via sessionStorage initialization
 * and loaded through the existing ?demo= path in web/index.js, which skips the
 * schema menu.  The resulting HTML opens in any browser with no server.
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

const ROOT      = path.resolve(__dirname, '..');
const indexPath = path.join(ROOT, 'web', 'dist', 'index.html');

// ── Validate dist exists ──────────────────────────────────────────────────────

if (!fs.existsSync(indexPath)) {
  console.error(
    `Error: web/dist/index.html not found.\n` +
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

// ── Build HTML ────────────────────────────────────────────────────────────────

const title = (schema.title || schema.name || 'DataHarmonizer')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Runs before the app's own (module) script, so the schema is in
// sessionStorage and the URL carries ?demo=standalone when web/index.js starts.
const initScript = `<script>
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
</script>`;

let html = fs.readFileSync(indexPath, 'utf8');
// Function replacements, so "$" in the schema or title is kept as written.
html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`);
// After <meta charset>: browsers look for the charset in the first 1024
// bytes, so the (large) schema must not come before it.
html = /<meta charset[^>]*>/i.test(html)
  ? html.replace(/<meta charset[^>]*>/i, (m) => `${m}\n${initScript}`)
  : html.replace(/<head([^>]*)>/i, (m) => `${m}\n<meta charset="UTF-8"/>\n${initScript}`);

fs.writeFileSync(path.resolve(outPath), html, 'utf8');

const bytes = fs.statSync(path.resolve(outPath)).size;
const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`Wrote ${outPath} (${mb} MB)`);
console.log(`Schema: ${schema.name}`);
console.log(`Open the file in any browser — no server required.`);
