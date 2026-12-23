import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage from '@/lib/form/FormApp.jsx';
import { schemaFromText } from '@/lib/form/load.js';
import { tr, setUiLanguage } from '@/lib/utils/structuredPattern.js';

// The words of the form's own controls and of DataHarmonizer's picklists come
// from translations.json, in the form's language (Damion).

afterEach(() => { document.body.innerHTML = ''; setUiLanguage(null); });

test('the picklist words have English and French in translations.json', () => {
  setUiLanguage('fr');
  expect(tr('picklist-or')).toBe('ou');
  expect(tr('picklist-clear')).toBe('(effacer)');
  expect(tr('picklist-type-to-filter')).toBe('tapez pour filtrer');
  expect(tr('picklist-show-selected-only', { count: ': 2' })).toBe('(afficher la sélection seulement: 2)');
  setUiLanguage('default'); // DataHarmonizer's name for English
  expect(tr('picklist-missing-value')).toBe('Missing value…');
  expect(tr('picklist-show-selected-only', { count: '' })).toBe('(show selected only)');
});

test('a form shown in French says "ou", and its pulldowns ask in French', () => {
  const file = 'web/templates/canada_covid19/schema.yaml';
  const schema = schemaFromText(fs.readFileSync(path.join(process.cwd(), file), 'utf8'), file);
  // Menus beside the boxes: the missing-value codes are a pulldown.
  const cls = Object.keys(schema.classes).find((c) => c !== 'Container' && Object.keys(schema.classes[c].attributes ?? {}).length);
  schema.extensions = { ...(schema.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: cls, title: 'F', menu_beside_input: true } } } };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<FormPage schema={schema} initial={{ variation: 'f', locale: 'fr' }} />));
  const ors = [...host.querySelectorAll('.or-choose > .muted')].map((e) => e.textContent);
  expect(ors.length).toBeGreaterThan(0);
  expect(new Set(ors)).toEqual(new Set(['ou']));
  const words = [...host.querySelectorAll('.or-choose .placeholder')].map((e) => e.textContent);
  expect(words.length).toBeGreaterThan(0);
  expect(new Set(words)).toEqual(new Set(['Valeur manquante…']));
  act(() => root.unmount());
});
