import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { act } from 'react';
import { schemaFromText } from '../../lib/form/load.js';
import { buildFormModel } from '../../lib/form/model.js';

// Schema Builder, loaded with GRDI_1m and saved again.

vi.mock('@/lib/utils/dialog', () => ({ dhAlert: vi.fn(async () => {}), dhConfirm: vi.fn(async () => true), dhChoose: vi.fn(async () => null) }));

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
let saved;

beforeAll(async () => {
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom draws no canvas; the grid only measures text with it.
  HTMLCanvasElement.prototype.getContext = () => ({ font: '', measureText: (s) => ({ width: String(s).length * 7 }) });
  document.body.innerHTML = '<ul id="data-harmonizer-tabs"></ul><div id="data-harmonizer-grid"></div>';
  const { default: AppContext } = await import('../../lib/AppContext.js');
  const ctx = new AppContext();
  await act(async () => { await ctx.reload('schema_editor/Schema', null, YAML.parse(read('web/templates/schema_editor/schema.yaml'))); });
  await act(async () => { ctx.schemaEditor.loadSchemaYAML(read('web/templates/grdi_1m/schema.yaml')); });
  const table = console.table;
  console.table = () => {};
  saved = ctx.schemaEditor._buildSchemaYaml('GRDI').yaml_string;
  console.table = table;
}, 60000);

describe('Schema Builder save of a 1-to-many schema', () => {
  test('a key slot linked to another table keeps its rank', () => {
    const s = YAML.parse(saved);
    expect(s.classes.AMRTest.slot_usage.isolate_id.rank).toBe(1);
    expect(s.classes.GRDIIsolate.slot_usage.sample_collector_sample_id.rank).toBe(1);
  });

  test('a link that only repeats the class range is saved as the range', () => {
    const s = YAML.parse(saved);
    expect(s.classes.AMRTest.slot_usage.isolate_id.range).toBe('GRDIIsolate');
    expect(s.classes.AMRTest.slot_usage.isolate_id.annotations).toBeUndefined();
  });

  test('a form made from the saved schema has its sections in slot group order', () => {
    const m = buildFormModel(schemaFromText(saved, 'schema.yaml'), { className: 'AMRTest' });
    expect(m.topSections.map((s) => s.title)).toEqual(['Key', 'Antimicrobial resistance']);
  });
});
