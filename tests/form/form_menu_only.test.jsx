import fs from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { schemaFromText } from '@/lib/form/load.js';
import FormPage from '@/lib/form/FormApp.jsx';

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }; });

test('a menu question offers its values and refuses typed text that is not on the menu', () => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19', choices_as: 'menu' } } } };
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => createRoot(host).render(<FormPage schema={s} initial={{ variation: 'f' }} />));
  act(() => [...host.querySelectorAll('.nav-list button')].find((b) => b.textContent.includes('All in one')).click());
  const el = host.querySelector('[data-element="umbrella_bioproject_accession"]');
  act(() => el.querySelector('.editor-field').click());
  expect([...document.querySelectorAll('.dhg-option')].map((o) => o.textContent)).toEqual(['PRJNA623807']);
  const input = el.querySelector('.dhg-input');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  act(() => { setValue.call(input, 'ftsdfsdf'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(document.querySelector('.dhg-empty').textContent).toMatch(/No menu value matches/);
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(el.querySelector('.dhg-input')).not.toBeNull(); // still choosing
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(el.textContent).not.toMatch(/ftsdfsdf/);
  expect(el.textContent).not.toMatch(/not in the picklist/);
});
