import fs from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { buildFormModel, isMissingEnum } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import { emptyResponses, evaluate, toggleChoice, answerValues } from '@/lib/form/engine.js';
import FormPage from '@/lib/form/FormApp.jsx';

// Menus joined from several enumerations: headings per enumeration, and
// missing-value codes shown apart (missing_values_apart).

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
});

const covid = (spec = {}) => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19', ...spec } } } };
  return s;
};

test('missing-value menus are found by name', () => {
  for (const n of ['NullValueMenu', 'null_value_list', 'MissingValues']) expect(isMissingEnum(n)).toBe(true);
  for (const n of ['BodyProductMenu', 'HostAgeUnitMenu']) expect(isMissingEnum(n)).toBe(false);
});

test('without the setting, a joined menu keeps every value in one widget', () => {
  const m = buildFormModel(covid(), { variation: 'f' });
  const q = m.questions.find((x) => x.id === 'body_product');
  expect(q.missingChoices).toBeUndefined();
  expect(new Set(q.choices.map((c) => c.enumName))).toEqual(new Set(['BodyProductMenu', 'NullValueMenu']));
});

test('missing_values_apart: codes apart, a code clears content answers', () => {
  const m = buildFormModel(covid({ missing_values_apart: true }), { variation: 'f' });
  const q = m.questions.find((x) => x.id === 'body_product');
  expect(q.missingChoices.length).toBeGreaterThan(0);
  expect(q.missingChoices.every((c) => c.enumName === 'NullValueMenu')).toBe(true);
  const content = q.choices.find((c) => !c.missing);
  const code = q.missingChoices[0];
  let r = toggleChoice(m, emptyResponses(m), content.id);
  r = toggleChoice(m, r, code.id);
  expect(answerValues(m, evaluate(m, r), r, q.id)).toEqual([code.value]);
});

test('the page shows headings and the codes after "or"', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const schema = covid({ missing_values_apart: true, choices_as: 'list' });
  act(() => createRoot(host).render(<FormPage schema={schema} initial={{ variation: 'f' }} />));
  // All in one, so every question shows.
  const all = [...host.querySelectorAll('.nav-list button')].find((b) => b.textContent.includes('All in one'));
  act(() => all.click());
  const el = host.querySelector('[data-element="body_product"]');
  expect(el).not.toBeNull();
  const apart = el.querySelector('.missing-apart');
  expect(apart).not.toBeNull();
  expect(apart.querySelector('.or-choose').textContent).toMatch(/Missing|Not Applicable/i);
  // A question that joins two content menus would get headings; here the content list has one enumeration.
  expect(apart.querySelector(':scope > .options .option-heading')).toBeNull();
  const joined = buildFormModel(schema, { variation: 'f' }).questions.find((x) => new Set(x.choices.filter((c) => !c.missing).map((c) => c.enumName)).size > 1);
  if (joined) {
    const jel = host.querySelector(`[data-element="${joined.id}"]`);
    expect(jel?.querySelector('.option-heading')).not.toBeNull();
  }
});

test('a menu joined from two enumerations gets a heading for each, in a list and in a pulldown', () => {
  const yaml = `
id: https://example.com/t
name: t
default_range: string
classes:
  Sample:
    name: Sample
    attributes:
      part:
        name: part
        any_of: [{range: OrganMenu}, {range: FluidMenu}, {range: NullValueMenu}]
      part2:
        name: part2
        any_of: [{range: OrganMenu}, {range: FluidMenu}]
enums:
  OrganMenu: {name: OrganMenu, title: Organs, permissible_values: {Lung: {text: Lung}, Liver: {text: Liver}, Heart: {text: Heart}, Kidney: {text: Kidney}, Skin: {text: Skin}, Bone: {text: Bone}, Brain: {text: Brain}}}
  FluidMenu: {name: FluidMenu, title: Fluids, permissible_values: {Blood: {text: Blood}, Urine: {text: Urine}, Saliva: {text: Saliva}, Mucus: {text: Mucus}}}
  NullValueMenu: {name: NullValueMenu, permissible_values: {Missing: {text: Missing}, Not Applicable: {text: Not Applicable}}}
extensions:
  forms:
    tag: forms
    value:
      f: {class: Sample, missing_values_apart: true, choices_as: list}
      m: {class: Sample, choices_as: menu}
`;
  const schema = schemaFromText(yaml, 'schema.yaml');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<FormPage schema={schema} initial={{ variation: 'f' }} />));
  const heads = (id) => [...host.querySelectorAll(`[data-element="${id}"] .option-heading`)].map((h) => h.textContent);
  // Content values headed; the missing-value codes apart, after "or".
  expect(heads('part')).toEqual(['Organs', 'Fluids']);
  expect(host.querySelector('[data-element="part"] .or-choose').textContent).toContain('Missing');
  expect(heads('part2')).toEqual(['Organs', 'Fluids']);
  // As a pulldown: the editor lists the headings as options that can't be picked.
  act(() => root.unmount());
  const root2 = createRoot(host);
  act(() => root2.render(<FormPage schema={schema} initial={{ variation: 'm' }} />));
  const box = host.querySelector('[data-element="part"] .editor-field');
  act(() => box.click());
  const groups = [...document.querySelectorAll('.dhg-optgroup')].map((g) => g.textContent);
  expect(groups).toEqual(['Organs', 'Fluids', 'NullValueMenu']);
});
