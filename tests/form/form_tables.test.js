import fs from 'node:fs';
import path from 'node:path';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import {
  variationToTables, tablesToVariation, conditionText, parseConditionText, actionsText, parseActionsText, choiceNames, related,
} from '@/lib/form/formTables.js';

// Schema Editor's Form tab edits a form variation as tables; going to tables
// and back must give the same form.

const load = (p) => schemaFromText(fs.readFileSync(path.join(process.cwd(), p), 'utf8'), p);
const summary = (m) => ({
  sections: m.sections.map((s) => [s.id, s.parentId, s.title, s.type, s.initially, s.partsAsPages, s.submitButton, s.items.map((i) => i.id)]),
  questions: m.questions.map((q) => [q.id, q.prompt, q.follows, q.finishButton, q.help, q.initially, q.widget, q.sectionId]),
  choices: m.choices.map((c) => [c.id, c.exclusive, c.label, c.initially, c.help]),
  messages: m.messages,
  rules: m.rules,
  problems: m.problems.length,
});

describe('form tables', () => {
  for (const [file, variation] of [['tests/form/fixture.yaml', 'intake'], ['web/templates/bail_options/schema.yaml', 'bail_options']]) {
    test(`${variation}: variation -> tables -> variation gives the same form`, () => {
      const schema = load(file);
      const v = schema.extensions.forms.value[variation];
      const before = buildFormModel(schema, { variation });
      const tables = variationToTables(v, schema, v.class);
      const v2 = tablesToVariation(JSON.parse(JSON.stringify(tables)), v);
      const s2 = structuredClone(schema);
      s2.extensions.forms.value[variation] = v2;
      const after = buildFormModel(s2, { variation });
      expect(summary(after)).toEqual(summary(before));
    });
  }

  test('tables list every class slot, menu value, message and rule', () => {
    const schema = load('tests/form/fixture.yaml');
    const v = schema.extensions.forms.value.intake;
    const t = variationToTables(v, schema, 'Visit');
    expect(t.sections.map((s) => s.name)).toEqual(['intro', 'about', 'smoking']);
    expect(t.items.filter((r) => r.kind === 'question').map((r) => r.name)).toEqual([
      'person', 'about_you', 'age', 'smoker', 'symptoms', 'other_symptom', 'weight', 'visit_date', 'stay', 'notes', 'code', 'tags', 'missing_date', 'satisfaction',
    ]);
    expect(t.items.find((r) => r.name === 'other_symptom')).toMatchObject({ section: 'about', follows: 'symptoms=other' });
    expect(t.items.find((r) => r.name === 'symptoms').finish_button).toBe('Finished response');
    expect(t.values.find((r) => r.enum === 'SymptomMenu' && r.value === 'none').exclusive).toBe(true);
    expect(t.messages.map((m) => m.id)).toEqual(['m_smoke', 'm_quit', 'm_doc']);
    expect(t.rules[2]).toMatchObject({ name: 'r_minor', when: 'age less_than 18', then: 'set: smoker=no|disable: smoker' });
    expect(choiceNames(schema, 'Visit')).toContain('symptoms=none');
  });

  test('editing a row changes the variation', () => {
    const schema = load('tests/form/fixture.yaml');
    const v = schema.extensions.forms.value.intake;
    const t = variationToTables(v, schema, 'Visit');
    t.items.find((r) => r.name === 'notes').section = 'about';
    t.items.find((r) => r.name === 'notes').widget = 'textarea';
    t.messages.push({ id: 'm_new', type: 'document', title: 'New', content: '<p>x</p>' });
    t.rules.push({ name: 'r_new', match: 'any', when: 'smoker=yes|age at_least 65', then: 'alert: m_new', else: '', triggers: '' });
    t.values.find((r) => r.enum === 'PronounMenu' && r.value === 'they').ordered = true;
    const v2 = tablesToVariation(t, v);
    expect(v2.enums.PronounMenu).toEqual({ ordered: true });
    expect(v2.sections[1].items).toContain('notes');
    expect(v2.slots.notes).toEqual({ widget: 'textarea' });
    expect(v2.messages.m_new).toEqual({ type: 'document', title: 'New', description: '<p>x</p>' });
    expect(v2.rules.at(-1)).toEqual({ name: 'r_new', match: 'any', when: ['smoker=yes', { subject: 'age', operator: 'at_least', value: '65' }], then: [{ alert: ['m_new'] }] });
  });

  test('related values, rules and messages of a question', () => {
    const schema = load('tests/form/fixture.yaml');
    const t = variationToTables(schema.extensions.forms.value.intake, schema, 'Visit');
    const q = t.items.find((r) => r.name === 'smoker');
    const rel = related(t, schema, 'Visit', q);
    expect([...rel.values].map((i) => t.values[i].value)).toEqual(['yes', 'no']);
    expect([...rel.rules].map((i) => t.rules[i].name)).toEqual(['r_smoker', 'r_minor']);
    expect([...rel.messages].map((i) => t.messages[i].id)).toEqual(['m_smoke', 'm_quit']);
    const sym = related(t, schema, 'Visit', t.items.find((r) => r.name === 'symptoms'));
    expect([...sym.rules].map((i) => t.rules[i].name)).toEqual(['r_cough_fever']);
    expect([...sym.messages].map((i) => t.messages[i].id)).toEqual(['m_doc']);
    const sec = related(t, schema, 'Visit', t.sections.find((r) => r.name === 'smoking'));
    expect([...sec.rules].map((i) => t.rules[i].name)).toEqual(['r_smoker']);
  });

  test('condition and action text', () => {
    expect(conditionText({ subject: 'a', operator: 'is_false' })).toBe('not a');
    expect(parseConditionText('age less_than 18')).toEqual({ subject: 'age', operator: 'less_than', value: '18' });
    expect(parseConditionText('not s=y')).toBe('not s=y');
    expect(actionsText([{ show: ['a', 'b'] }, { action: 'hide', targets: ['c'] }])).toEqual(['show: a, b', 'hide: c']);
    expect(parseActionsText('show: a, b|hide: c')).toEqual([{ show: ['a', 'b'] }, { hide: ['c'] }]);
  });
});
