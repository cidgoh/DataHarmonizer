import fs from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { schemaFromText } from '@/lib/form/load.js';
import { buildFormModel } from '@/lib/form/model.js';
import { variationToTables, tablesToVariation } from '@/lib/form/formTables.js';
import FormPage from '@/lib/form/FormApp.jsx';

// Rows and columns: the size of a typed answer's box.
beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }; });

const CLS = 'CanCOGeNCovid19';
const schema = (slots = {}) => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: CLS, slots } } } };
  return s;
};
const q = (m, id) => m.questions.find((x) => x.id === id);
const kindOf = (kind) => {
  const m = buildFormModel(schema(), { variation: 'f' });
  return m.questions.find((x) => x.kind === kind && !x.multivalued && !x.extraChoices)?.id ?? m.questions.find((x) => x.kind === kind && !x.multivalued)?.id;
};

test('empty rows is one line; empty columns is 12 for numbers and dates, 18 for a date and time, none for text', () => {
  const m = buildFormModel(schema(), { variation: 'f' });
  const text = m.questions.find((x) => x.kind === 'text' && !x.multivalued);
  expect(text.rows).toBe(1);
  expect(text.cols).toBeNull();
  for (const kind of ['decimal', 'integer', 'date']) {
    const x = m.questions.find((y) => y.kind === kind);
    if (x) expect(x.cols).toBe(12);
  }
});

test('more than one row makes a text area; the form can size any box', () => {
  const text = kindOf('text');
  const date = kindOf('date');
  const m = buildFormModel(schema({ [text]: { rows: 3, cols: 40 }, [date]: { cols: 14 } }), { variation: 'f' });
  expect(q(m, text)).toMatchObject({ kind: 'textarea', rows: 3, cols: 40 });
  expect(q(m, date).cols).toBe(14);
  // Not a positive whole number: the default.
  const bad = buildFormModel(schema({ [text]: { rows: 0, cols: 'wide' } }), { variation: 'f' });
  expect(q(bad, text)).toMatchObject({ kind: 'text', rows: 1, cols: null });
  // Beyond the Form tab's limits: the limit (20 rows, 120 columns).
  const big = buildFormModel(schema({ [text]: { rows: 99, cols: 500 } }), { variation: 'f' });
  expect(q(big, text)).toMatchObject({ rows: 20, cols: 120 });
});

test('rows and columns go through the Questions table and back', () => {
  const s = schema();
  const text = kindOf('text');
  const t = variationToTables({ class: CLS, slots: { [text]: { rows: 2, cols: 30 } } }, s, CLS);
  const row = t.items.find((r) => r.name === text);
  expect(row).toMatchObject({ rows: 2, cols: 30 });
  row.rows = '4';
  row.cols = '';
  const back = tablesToVariation(t, { class: CLS }, s, CLS);
  expect(back.slots[text]).toEqual({ rows: 4 });
});

test('the form draws the box at its size', () => {
  const text = kindOf('text');
  const date = kindOf('date');
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => createRoot(host).render(<FormPage schema={schema({ [text]: { rows: 3, cols: 40 } })} initial={{ variation: 'f' }} />));
  act(() => [...host.querySelectorAll('.nav-list button')].find((b) => b.textContent.includes('All in one')).click());
  const area = host.querySelector(`[data-element="${text}"] textarea.field`);
  expect(area.getAttribute('rows')).toBe('3');
  expect(area.style.width).toBe('calc(40ch + 18px)');
  const picker = host.querySelector(`[data-element="${date}"] .editor-field.kind-date`);
  expect(picker.style.width).toBe('calc(12ch + 36px)');
});
