import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import DataHarmonizer from '../../lib/DataHarmonizer.js';
import { SchemaEditor } from '../../lib/SchemaEditor.js';
import Toolbar from '../../lib/Toolbar.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// Columns: name, in_language, locales
function grid(rows, columns = [{ data: 0 }, { data: 1 }, { data: 2 }]) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => (hot = new HotShim(root, { rowIndexing: 'visual', columns, data: rows })));
  return hot;
}

function setup(rows) {
  const schemaDh = {
    hot: grid(rows),
    template_name: 'Schema',
    schema: { name: 'DH_LinkML' },
    slot_name_to_column: { name: 0, in_language: 1, locales: 2 },
    current_selection: [0],
  };
  const se = Object.create(SchemaEditor.prototype);
  se.schemaLocales = new Map();
  se.context = { dhs: { Schema: schemaDh } };
  schemaDh.context = { schemaEditor: se };
  schemaDh.hot.addHook('afterChange', (changes, source) => se._schemaLocalesFollowName(schemaDh, changes, source));
  return { se, schemaDh };
}

describe('Schema Builder translation locales, kept by schema name', () => {
  it('stores a first locale added to a schema with none (getLocales)', () => {
    const { se, schemaDh } = setup([['mpox', 'en', ''], ['other', 'en', '']]);
    DataHarmonizer.prototype.getLocales.call(schemaDh).fr = {};
    expect(se.getSchemaLocales('mpox')).toEqual({ fr: {} });
    expect(se.getSchemaLocales('other')).toBeNull();
  });

  it('finds a schema\'s locales by row after sorting and hiding rows', () => {
    const { se, schemaDh } = setup([['b', 'en', 'fr'], ['a', 'en', ''], ['c', 'en', '']]);
    se.setSchemaLocales('b', { fr: { title: 'B' } });
    act(() => schemaDh.hot.getPlugin('multiColumnSorting').sort({ column: 0, sortOrder: 'asc' }));
    expect(se.getSchemaLocalesAtRow(1)).toEqual({ fr: { title: 'B' } });
    expect(se.getSchemaLocalesAtRow(0)).toBeNull();
    act(() => schemaDh.hot.getPlugin('hiddenRows').hideRows([0]));
    expect(se.getSchemaLocalesAtRow(1)).toEqual({ fr: { title: 'B' } });
  });

  it('moves locales with a renamed schema, and back on undo', () => {
    const { se, schemaDh } = setup([['mpox', 'en', 'fr']]);
    se.setSchemaLocales('mpox', { fr: {} });
    act(() => schemaDh.hot.setDataAtCell(0, 0, 'mpox_2'));
    expect(se.getSchemaLocales('mpox')).toBeNull();
    expect(se.getSchemaLocales('mpox_2')).toEqual({ fr: {} });
    act(() => schemaDh.hot.undo());
    expect(se.getSchemaLocales('mpox')).toEqual({ fr: {} });
    expect(se.getSchemaLocales('mpox_2')).toBeNull();
  });

  it('gives a newly named row the locales its locales column lists', () => {
    const { se, schemaDh } = setup([['', 'en', 'fr|de']]);
    act(() => schemaDh.hot.setDataAtCell(0, 0, 'new_schema'));
    expect(se.getSchemaLocales('new_schema')).toEqual({ fr: {}, de: {} });
  });

  it('drops a deleted schema\'s locales, so a later schema of that name starts clean', () => {
    const { se, schemaDh } = setup([['mpox', 'en', 'fr'], ['other', 'en', 'de']]);
    se.setSchemaLocales('mpox', { fr: {} });
    se.setSchemaLocales('other', { de: {} });
    // As DataHarmonizer's Schema Builder row delete does: loadData without the row.
    act(() => schemaDh.hot.loadData(schemaDh.hot.getSourceData().filter((r) => r[0] !== 'mpox')));
    se.pruneSchemaLocales();
    expect(se.getSchemaLocales('mpox')).toBeNull();
    expect(se.getSchemaLocales('other')).toEqual({ de: {} });
    // A schema loaded with no extensions.locales under the same name clears any entry.
    se.setSchemaLocales('other', undefined);
    expect(se.getSchemaLocales('other')).toBeNull();
  });

  it('rebuilds locales from the Extension tab after a workspace load', () => {
    const { se, schemaDh } = setup([['mpox', 'en', 'fr'], ['other', 'en', '']]);
    se.setSchemaLocales('other', { es: {} }); // left over from before the load
    const extHot = grid([
      ['mpox', 'locales', { tag: 'locales', value: { fr: { title: 'Mpox FR' } } }],
      ['mpox', 'something', 'x'],
    ]);
    const ctx = {
      schemaEditor: se,
      dhs: { Schema: schemaDh, Extension: { hot: extHot, slot_name_to_column: { schema_id: 0, name: 1, value: 2 } } },
    };
    Toolbar.prototype._reconstructLocalesMetadata.call({ context: ctx }, true);
    expect(se.getSchemaLocales('mpox')).toEqual({ fr: { title: 'Mpox FR' } });
    expect(se.getSchemaLocales('other')).toBeNull();
  });
});
