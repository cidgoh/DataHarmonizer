import fs from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { schemaFromText } from '@/lib/form/load.js';
import FormPage from '@/lib/form/FormApp.jsx';

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }; });

const page = (spec) => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19', missing_values_apart: true, ...spec } } } };
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => createRoot(host).render(<FormPage schema={s} initial={{ variation: 'f' }} />));
  act(() => [...host.querySelectorAll('.nav-list button')].find((b) => b.textContent.includes('All in one')).click());
  return host.querySelector('[data-element="sequence_submitted_by"] .missing-apart');
};

test('beside a long pulldown, missing values are a second pulldown on the same line', () => {
  const el = page({ menu_beside_input: true });
  expect(el.classList.contains('inline')).toBe(true);
  expect(el.querySelector('.or-choose .chips')).toBeNull();
  expect(el.querySelectorAll('.editor-field.kind-select').length).toBe(2);
});

test('without menus beside boxes, short missing-value lists stay chips under the pulldown', () => {
  const el = page({});
  expect(el.querySelector('.or-choose .chips')).not.toBeNull();
});

test('a typed answer\'s missing-value menu is prompted "Missing value…"', () => {
  page({ menu_beside_input: true });
  const el = document.querySelector('[data-element="sequenced_by"] .or-choose');
  expect(el.textContent).toMatch(/Missing value…/);
});
