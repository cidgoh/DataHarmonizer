import fs from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { schemaFromText } from '@/lib/form/load.js';
import FormPage from '@/lib/form/FormApp.jsx';

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }; });

test('Enter in a text box goes on to the next question', () => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19' } } } };
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => createRoot(host).render(<FormPage schema={s} initial={{ variation: 'f' }} />));
  act(() => [...host.querySelectorAll('.nav-list button')].find((b) => b.textContent.includes('All in one')).click());
  const qs = [...host.querySelectorAll('.element.question')];
  const i = qs.findIndex((q) => q.querySelector('input.field'));
  const input = qs[i].querySelector('input.field');
  input.focus();
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const next = qs.slice(i + 1).find((q) => !q.classList.contains('is-disabled') && q.querySelector('input, textarea, .editor-field[tabindex="0"], button.chip'));
  expect(next.contains(document.activeElement)).toBe(true);
});
