import fs from 'node:fs';
import path from 'node:path';
import { formTextEntries, applyFormLocale, setFormTranslation, getAtPath, renameInLocales, pivotColumnsFor, formPivotColumn } from '@/lib/form/formLocale.js';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import { renameId, tablesToForm, formToTables } from '@/lib/form/formEdit.js';

const form = () => ({
  class: 'T',
  title: 'Intake',
  description: '<p>Welcome</p>',
  sections: [
    { name: 'intro', title: 'Introduction', description: '<p>Read me</p>', submit_button: 'Send it',
      items: [{ text: '<p>Hello</p>', name: 'hello', title: 'Hi' }, { reference: { name: 'Code s. 1', description: '<p>Law</p>' }, name: 'ref1' }, 'colour'],
      sections: [{ name: 'inner', title: 'Inner part', items: [] }] },
  ],
  slots: { colour: { prompt: '<p>Which colour?</p>', placeholder: 'e.g. red', finish_button: 'Done', values: { red: { label: '<p>Red!</p>' } } } },
  enums: { ColourMenu: { permissible_values: { blue: { description: '<p>Like the sky</p>' } } } },
  messages: { m1: { type: 'help', title: 'About colours', description: '<p>Pick one</p>' } },
});

test('every text a form adds is listed, with where its translation goes', () => {
  const e = formTextEntries(form());
  const at = (kind, key, field) => e.find((x) => x.kind === kind && x.key === key && x.field === field);
  expect(at('form', '', 'title').path).toEqual(['title']);
  expect(at('section', 'intro', 'title').path).toEqual(['parts', 'intro', 'title']);
  expect(at('section', 'intro', 'submit_button').base).toBe('Send it');
  expect(at('section', 'inner', 'title').base).toBe('Inner part');
  expect(at('text block', 'hello', 'text')).toMatchObject({ html: true, path: ['parts', 'hello', 'text'] });
  expect(at('reference', 'ref1', 'name').base).toBe('Code s. 1');
  expect(at('question', 'colour', 'prompt').html).toBe(true);
  expect(at('question', 'colour', 'placeholder').html).toBe(false);
  expect(at('question', 'colour', 'finish_button').base).toBe('Done');
  expect(at('menu value', 'colour=red', 'label').path).toEqual(['slots', 'colour', 'values', 'red', 'label']);
  expect(at('menu value', 'ColourMenu.blue', 'description').path).toEqual(['enums', 'ColourMenu', 'permissible_values', 'blue', 'description']);
  expect(at('message', 'm1', 'description').path).toEqual(['messages', 'm1', 'description']);
});

test('a translation is written into the form\'s locales part, and an empty one takes it out again', () => {
  const f = form();
  setFormTranslation(f, 'fr', ['parts', 'intro', 'title'], 'Présentation');
  setFormTranslation(f, 'fr', ['slots', 'colour', 'prompt'], '<p>Quelle couleur?</p>');
  expect(f.locales.fr.parts.intro.title).toBe('Présentation');
  expect(getAtPath(f.locales.fr, ['slots', 'colour', 'prompt'])).toBe('<p>Quelle couleur?</p>');
  setFormTranslation(f, 'fr', ['slots', 'colour', 'prompt'], '');
  expect(f.locales.fr.slots).toBeUndefined();
  setFormTranslation(f, 'fr', ['parts', 'intro', 'title'], ' ');
  expect(f.locales).toBeUndefined();
});

test('the locale part is laid over the form, sections by name', () => {
  const f = form();
  f.locales = { fr: {
    title: 'Accueil',
    parts: { intro: { title: 'Présentation' }, inner: { title: 'Partie' }, hello: { text: '<p>Bonjour</p>' }, ref1: { description: '<p>Loi</p>' } },
    slots: { colour: { prompt: '<p>Quelle couleur?</p>' } },
  } };
  const out = applyFormLocale(f, f.locales.fr);
  expect(out.title).toBe('Accueil');
  expect(out.sections[0].title).toBe('Présentation');
  expect(out.sections[0].description).toBe('<p>Read me</p>'); // untranslated: kept
  expect(out.sections[0].sections[0].title).toBe('Partie');
  expect(out.sections[0].items[0].text).toBe('<p>Bonjour</p>');
  expect(out.sections[0].items[0].title).toBe('Hi');
  expect(out.sections[0].items[1].reference.description).toBe('<p>Loi</p>');
  expect(out.sections[0].items[2]).toBe('colour');
  expect(out.slots.colour.prompt).toBe('<p>Quelle couleur?</p>');
  expect(out.slots.colour.placeholder).toBe('e.g. red');
});

test('a form in French shows its own translated text', () => {
  const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
  const f = fx.extensions.forms.value.intake;
  const sec = f.sections[0];
  fx.extensions.locales = fx.extensions.locales ?? { tag: 'locales', value: { fr: {} } };
  const loc = fx.extensions.locales.value ?? fx.extensions.locales;
  loc.fr = loc.fr ?? {};
  f.locales = { fr: { parts: { [sec.name]: { title: 'Titre traduit' } } } };
  const m = buildFormModel(fx, { variation: 'intake', locale: 'fr' });
  expect(m.sections.find((s) => s.id === sec.name).title).toBe('Titre traduit');
});

test('renaming a section or message carries its translations', () => {
  const l = { fr: { parts: { intro: { title: 'X' } }, messages: { m1: { title: 'Y' } } } };
  const r = renameInLocales(renameInLocales(l, 'intro', 'start'), 'm1', 'm2');
  expect(r.fr.parts.start.title).toBe('X');
  expect(r.fr.messages.m2.title).toBe('Y');
  expect(renameInLocales(l, 'nothing', 'x')).toBe(l);
});

test('the visual editor\'s renames carry translations into the saved form', () => {
  const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
  const f = structuredClone(fx.extensions.forms.value.intake);
  const sec = f.sections[0].name;
  f.locales = { fr: { parts: { [sec]: { title: 'Titre' } } } };
  const t = renameId(formToTables(f, fx, f.class), sec, 'renamed_section');
  const out = tablesToForm(t, f, fx, f.class);
  expect(out.locales.fr.parts.renamed_section.title).toBe('Titre');
  expect(out.sections.some((s) => s.name === 'renamed_section')).toBe(true);
});

test('the Translations tab lists a form\'s text under Forms, and writes into the form', async () => {
  const { default: SchemaEditor } = await import('@/lib/SchemaEditor.js');
  const P = SchemaEditor.prototype;
  const forms = { intake: form() };
  const se = { getSchemaForms: () => forms };
  forms.intake.locales = { fr: { parts: { intro: { title: 'Présentation' } } } };
  const rows = P._buildFormTranslationRows.call(se, 'my_schema', [['fr', {}], ['de', {}]]);
  const intro = rows.find((r) => r.sub_key === 'intro' && r.field === 'title');
  expect(intro).toMatchObject({ type: 'section', key: 'intake', base: 'Introduction', fr: 'Présentation', de: '', _category: 'forms' });
  // A question's finish button is one of its own texts, under the question.
  expect(rows.find((r) => r.sub_key === 'colour' && r.field === 'finish_button').base).toBe('Done');
  expect(rows.some((r) => / \(button\)$/.test(r.sub_key))).toBe(false);
  P._writeFormTranslation.call(se, 'my_schema', 'intake', 'de', intro._formPath, 'Einleitung');
  expect(forms.intake.locales.de.parts.intro.title).toBe('Einleitung');
});

test('Pivot by language: a form\'s text shows in Title, Wording, Description, Placeholder and Button', async () => {
  const { default: SchemaEditor } = await import('@/lib/SchemaEditor.js');
  const P = SchemaEditor.prototype;
  const forms = { intake: form() };
  forms.intake.locales = { fr: { slots: { colour: { prompt: '<p>Quelle couleur?</p>', placeholder: 'ex. rouge', finish_button: 'Fini' } } } };
  const se = { getSchemaForms: () => forms };
  const rows = P._buildFormTranslationRows.call(se, 'my_schema', [['fr', {}]]);
  const fields = pivotColumnsFor(rows, 'forms');
  expect(fields).toEqual(['title', 'wording', 'description', 'placeholder', 'button']);
  const pivot = P._buildTranslationDataPivot.call(se, rows, [['fr', {}]], {}, 'English', fields);
  const fr = (key) => pivot.find((r) => r.sub_key === key && r._locale === 'fr');
  const base = (key) => pivot.find((r) => r.sub_key === key && r._isBase);

  // A question: its wording, its placeholder and its finish button, in one row per language.
  const q = fr('colour');
  expect(q).toMatchObject({ wording: '<p>Quelle couleur?</p>', placeholder: 'ex. rouge', button: 'Fini', title: '' });
  expect(q._formPath_wording).toEqual(['slots', 'colour', 'prompt']);
  expect(q._formHtml_wording).toBe(true);
  expect(q._formPath_placeholder).toEqual(['slots', 'colour', 'placeholder']);
  expect(q._formHtml_placeholder).toBe(false);
  expect(q._formPath_button).toEqual(['slots', 'colour', 'finish_button']);
  expect(q._pathTpl_title).toBeNull(); // a question has no title of its own here: the column is dimmed
  // A text block: its title and its text (as wording).
  expect(base('hello')).toMatchObject({ title: 'Hi', wording: '<p>Hello</p>', description: '' });
  // A section: title, description and submit button.
  expect(base('intro')).toMatchObject({ title: 'Introduction', description: '<p>Read me</p>', button: 'Send it' });
  // A reference: its name as title.
  expect(base('ref1')).toMatchObject({ title: 'Code s. 1', description: '<p>Law</p>' });
  // A menu choice: its label as wording; a message: title and description.
  expect(base('colour=red')).toMatchObject({ wording: '<p>Red!</p>' });
  expect(base('ColourMenu.blue')).toMatchObject({ description: '<p>Like the sky</p>' });
  expect(base('m1')).toMatchObject({ title: 'About colours', description: '<p>Pick one</p>' });
  // No slot columns in the Forms view.
  expect('comments' in q || 'examples' in q).toBe(false);

  const { colHeaders } = P._buildPivotColDefs.call(se, 'my_schema', se, fields);
  expect(colHeaders.slice(5)).toEqual(['Title', 'Wording', 'Description', 'Placeholder', 'Button']);
});

test('Pivot by language: the schema keeps its four columns, and All shows both sets', () => {
  const slotRow = { schema_part: 'slots', type: 'schema slot' };
  const formRow = { schema_part: 'forms', type: 'question' };
  expect(pivotColumnsFor([slotRow], 'schema_slots')).toEqual(['title', 'description', 'comments', 'examples']);
  expect(pivotColumnsFor([], 'classes')).toEqual(['title', 'description', 'comments', 'examples']);
  expect(pivotColumnsFor([], 'forms')).toEqual(['title', 'wording', 'description', 'placeholder', 'button']);
  expect(pivotColumnsFor([slotRow, formRow], 'all'))
    .toEqual(['title', 'wording', 'description', 'comments', 'examples', 'placeholder', 'button']);
  expect(pivotColumnsFor([slotRow], 'all')).toEqual(['title', 'description', 'comments', 'examples']);
  expect(formPivotColumn('prompt')).toBe('wording');
  expect(formPivotColumn('label')).toBe('wording');
  expect(formPivotColumn('text')).toBe('wording');
  expect(formPivotColumn('name')).toBe('title');
  expect(formPivotColumn('submit_button')).toBe('button');
});

test('each form text names the section it sits in (shown in the slot group column)', () => {
  const e = formTextEntries(form());
  const at = (kind, key, field) => e.find((x) => x.kind === kind && x.key === key && x.field === field);
  const intro = form().sections.find((s) => s.name === 'intro');
  const introTitle = intro.title || 'intro';
  expect(at('text block', 'hello', 'text').group).toBe(introTitle);
  expect(at('section', 'intro', 'title').group).toBe('');
  expect(at('section', 'inner', 'title').group).toBe('Introduction');
  expect(at('question', 'colour', 'prompt').group).toBe('Introduction');
  expect(at('menu value', 'colour=red', 'label').group).toBe('Introduction');
  expect(at('form', '', 'title').group).toBe('');
  expect(at('message', 'm1', 'description').group).toBe('');
});
