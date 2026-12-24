// Schema loader for the dev server (yarn dev) and the tests.
// Vite finds every template file at startup and loads each one when asked.
// The built app uses schemas.js instead, which loads small script files so
// the one-file index.html still opens from disk.
import menu_ from './templates/menu.json';

export const menu = menu_;

const jsonFiles = import.meta.glob('./templates/**/schema.json');
const yamlFiles = import.meta.glob('./templates/**/schema.yaml', {
  query: '?raw',
  import: 'default',
});
const exportFiles = import.meta.glob('./templates/**/export.js');

// Returns null when a template has no schema.json, as before.
export const getSchema = async (schema_folder) => {
  const load = jsonFiles[`./templates/${schema_folder}/schema.json`];
  return load ? (await load()).default : null;
};

// schema.yaml as text, used when a template has no schema.json.
export const getSchemaYaml = async (schema_folder) => {
  const load = yamlFiles[`./templates/${schema_folder}/schema.yaml`];
  return load ? await load() : null;
};

export const getExportFormats = async (schema_folder) => {
  const load = exportFiles[`./templates/${schema_folder}/export.js`];
  return load ? (await load()).default : {};
};
