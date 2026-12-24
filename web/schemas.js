// Schema loader for the built app (yarn build:web).
//
// Each schema.json, schema.yaml and export.js under templates/ is built into
// its own small classic script in dist-schemas/ (see tools/vite-plugins.js).
// Classic scripts load from file:// as well as from a web server, so the
// one-file index.html still opens straight from disk, and only the schema a
// user picks is loaded. The dev server and tests use schemas.dev.js instead.
import menu_ from './templates/menu.json';
import schemaKeys from 'virtual:dh-schema-keys';

export const menu = menu_;

const pending = {};

/** Key such as 'canada_covid19/locales/fr/schema.json' -> canada_covid19_locales_fr_schema.json.js. */
export const schemaScriptName = (key) => key.replace(/\//g, '_') + '.js';

const available = new Set(schemaKeys);

function loadSchemaScript(key) {
  if (!available.has(key)) return Promise.reject(new Error(`No ${key}`));
  const registry = (window.DH_SCHEMAS = window.DH_SCHEMAS || {});
  if (key in registry) return Promise.resolve(registry[key]);
  if (!pending[key]) {
    pending[key] = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `dist-schemas/${schemaScriptName(key)}`;
      script.onload = () => resolve(registry[key]);
      script.onerror = () => {
        delete pending[key];
        script.remove();
        reject(new Error(`Could not load dist-schemas/${schemaScriptName(key)}`));
      };
      document.head.appendChild(script);
    });
  }
  return pending[key];
}

// Returns null when a template has no schema.json, as before.
export const getSchema = (folder) =>
  loadSchemaScript(`${folder}/schema.json`).catch(() => null);

// schema.yaml as text, used when a template has no schema.json.
export const getSchemaYaml = (folder) =>
  loadSchemaScript(`${folder}/schema.yaml`).catch(() => null);

// A template folder without export.js has no export formats.
export const getExportFormats = (folder) =>
  loadSchemaScript(`${folder}/export.js`).catch(() => ({}));
