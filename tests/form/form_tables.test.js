import fs from 'node:fs';
import path from 'node:path';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import { emptyResponses, evaluate, toggleChoice, setValue, messagesFor } from '@/lib/form/engine.js';
import {
  variationToTables, tablesToVariation, choiceNames, related,
} from '@/lib/form/formTables.js';
import {
  preconditionsToAlternatives, alternativesToPreconditions, legacyToAlternatives, negateAlternatives,
} from '@/lib/form/conditions.js';

// Schema Editor's Form tab edits a form variation as tables; going to tables
// and back must give the same form.

const load = (p) => schemaFromText(fs.readFileSync(path.join(process.cwd(), p), 'utf8'), p);
const summary = (m) => ({
  sections: m.sections.map((s) => [s.id, s.parentId, s.title, s.type, s.initially, s.partsAsPages, s.submitButton, s.items.map((i) => i.id)]),
  questions: m.questions.map((q) => [q.id, q.prompt, q.follows, q.finishButton, q.help, q.initially, q.widget, q.sectionId]),
  choices: m.choices.map((c) => [c.id, c.exclusive, c.label, c.initially, c.help]),
  messages: m.messages.map(({ style: _style, ...rest }) => rest),
  rules: m.rules.map((r) => r.id),
  problems: m.problems.length,
});

/** The same answers, picked at random, give the same form state and messages. */
function sameBehaviour(m1, m2, trials = 40) {
  const diffs = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const ids = [...m1.questions.map((q) => q.id), ...m1.choices.map((c) => c.id), ...m1.sections.map((s) => s.id)];
  for (let t = 0; t < trials; t++) {
    let r1 = emptyResponses(m1);
    let r2 = emptyResponses(m2);
    let a1 = evaluate(m1, r1);
    let a2 = evaluate(m2, r2);
    for (let k = 0; k < 20; k++) {
      const qs = m1.questions.filter((q) => a1.shown(q.id) && a1.enabled(q.id));
      if (!qs.length) break;
      const q = qs[Math.floor(rnd() * qs.length)];
      if (q.choices.length) {
        const c = q.choices[Math.floor(rnd() * q.choices.length)].id;
        r1 = toggleChoice(m1, r1, c);
        r2 = toggleChoice(m2, r2, c);
      } else {
        const val = String(Math.floor(rnd() * 40));
        r1 = setValue(r1, q.id, val);
        r2 = setValue(r2, q.id, val);
      }
      const b1 = evaluate(m1, r1);
      const b2 = evaluate(m2, r2);
      for (const id of ids) {
        if (b2.shown(id) !== b1.shown(id) || b2.enabled(id) !== b1.enabled(id)) diffs.push(id);
      }
      if ([...b2.selected].sort().join() !== [...b1.selected].sort().join()) diffs.push('selected');
      const msgs = (m, x, y) => messagesFor(m, x, y, [q.id]).map((f) => f.messageId).sort().join();
      if (msgs(m2, a2, b2) !== msgs(m1, a1, b1)) diffs.push(`messages after ${q.id}`);
      a1 = b1;
      a2 = b2;
    }
  }
  expect(diffs).toEqual([]);
}

describe('form tables', () => {
  for (const [file, variation] of [['tests/form/fixture.yaml', 'intake'], ['web/templates/bail_options/schema.yaml', 'bail_options']]) {
    test(`${variation}: variation -> tables -> variation gives the same form`, () => {
      const schema = load(file);
      const v = schema.extensions.forms.value[variation];
      const before = buildFormModel(schema, { variation });
      const tables = variationToTables(v, schema, v.class);
      const v2 = tablesToVariation(JSON.parse(JSON.stringify(tables)), v, schema, v.class);
      const s2 = structuredClone(schema);
      s2.extensions.forms.value[variation] = v2;
      const after = buildFormModel(s2, { variation });
      expect(summary(after)).toEqual(summary(before));
      // Rules are rewritten as preconditions; they must still behave the same.
      expect(v2.rules.every((r) => !r.when && !r.match && !r.else)).toBe(true);
      sameBehaviour(before, after);
      // And going round again changes nothing.
      const v3 = tablesToVariation(JSON.parse(JSON.stringify(variationToTables(v2, schema, v.class))), v2, schema, v.class);
      expect(v3).toEqual(v2);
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
    expect(t.items.find((r) => r.name === 'other_symptom')).toMatchObject({ section: 'about', follows: 'symptoms', follows_value: 'other' });
    expect(t.items.find((r) => r.name === 'symptoms').finish_button).toBe('Finished response');
    expect(t.values.find((r) => r.enum === 'SymptomMenu' && r.value === 'none').exclusive).toBe(true);
    expect(t.messages.map((m) => m.id)).toEqual(['m_smoke', 'm_quit', 'm_doc']);
    // One row per condition: r_cough_fever has two.
    expect(t.rules.map((r) => [r.name, r.question, r.test, r.values])).toEqual([
      ['r_smoker', 'smoker', 'equals', 'yes'],
      ['r_cough_fever', 'symptoms', 'equals', 'cough'],
      ['', 'symptoms', 'equals', 'fever'],
      ['r_minor', 'age', 'less than', '18'],
    ]);
    expect(t.rules[3]).toMatchObject({ set: 'smoker=no', disable: 'smoker' });
    // Message actions became Show, with the message's style.
    expect(t.rules[0].show).toBe('smoking|m_quit');
    expect(t.messages.map((m) => [m.id, m.style])).toEqual([['m_smoke', 'info'], ['m_quit', 'advice'], ['m_doc', 'alert']]);
    expect(choiceNames(schema, 'Visit')).toContain('symptoms=none');
  });

  test('editing a row changes the variation', () => {
    const schema = load('tests/form/fixture.yaml');
    const v = schema.extensions.forms.value.intake;
    const t = variationToTables(v, schema, 'Visit');
    t.items.find((r) => r.name === 'notes').section = 'about';
    t.items.find((r) => r.name === 'notes').widget = 'textarea';
    t.messages.push({ id: 'm_new', type: 'document', title: 'New', content: '<p>x</p>' });
    t.rules.push(
      { name: 'r_new', question: 'smoker', test: 'equals', values: 'yes', show: 'm_new|smoking' },
      { name: '', question: 'symptoms', test: 'not equals', values: 'cough|fever' },
      { name: 'or', question: 'age', test: 'at least', values: '65' },
      { name: '', question: 'r_minor', test: 'does not hold' },
    );
    t.values.find((r) => r.enum === 'PronounMenu' && r.value === 'they').ordered = true;
    const v2 = tablesToVariation(t, v, schema, 'Visit');
    expect(v2.enums.PronounMenu).toEqual({ ordered: true });
    expect(v2.sections[1].items).toContain('notes');
    expect(v2.slots.notes).toEqual({ widget: 'textarea' });
    expect(v2.messages.m_new).toEqual({ type: 'document', title: 'New', description: '<p>x</p>' });
    expect(v2.rules.at(-1)).toEqual({
      name: 'r_new',
      preconditions: {
        any_of: [
          { slot_conditions: { smoker: { equals_string: 'yes' }, symptoms: { none_of: [{ has_member: { equals_string_in: ['cough', 'fever'] } }] } } },
          { slot_conditions: { age: { minimum_value: 65 } }, form_conditions: { r_minor: false } },
        ],
      },
      then: [{ show: ['m_new', 'smoking'] }],
    });
  });

  test('related values, rules and messages of a question', () => {
    const schema = load('tests/form/fixture.yaml');
    const t = variationToTables(schema.extensions.forms.value.intake, schema, 'Visit');
    const q = t.items.find((r) => r.name === 'smoker');
    const rel = related(t, schema, 'Visit', q);
    expect([...rel.values].map((i) => t.values[i].value)).toEqual(['yes', 'no']);
    expect([...rel.rules].map((i) => t.rules[i].name)).toEqual(['r_smoker', 'r_minor']);
    // A rule's condition rows come with it.
    expect([...rel.messages].map((i) => t.messages[i].id)).toEqual(['m_smoke', 'm_quit']);
    const sym = related(t, schema, 'Visit', t.items.find((r) => r.name === 'symptoms'));
    expect([...sym.rules].map((i) => t.rules[i].name)).toEqual(['r_cough_fever', '']);
    expect([...sym.messages].map((i) => t.messages[i].id)).toEqual(['m_doc']);
    const sec = related(t, schema, 'Visit', t.sections.find((r) => r.name === 'smoking'));
    expect([...sec.rules].map((i) => t.rules[i].name)).toEqual(['r_smoker']);
  });

  test('preconditions, rows and older when lists', () => {
    const kinds = (n) => ({ r_x: 'rule', 'finished:q': 'button', q: 'question', n: 'question', sec: 'section' })[n] ?? null;
    const pre = {
      slot_conditions: {
        q: { equals_string_in: ['a', 'b'] },
        n: { all_of: [{ minimum_value: 2 }, { none_of: [{ minimum_value: 9 }] }] },
      },
      form_conditions: { r_x: false, 'finished:q': true },
    };
    const alts = preconditionsToAlternatives(pre, kinds);
    expect(alts).toEqual([[
      { q: 'q', test: 'equals', values: ['a', 'b'] },
      { q: 'n', test: 'at least', values: ['2'] },
      { q: 'n', test: 'less than', values: ['9'] },
      { q: 'r_x', test: 'does not hold', values: [] },
      { q: 'finished:q', test: 'pressed', values: [] },
    ]]);
    expect(alternativesToPreconditions(alts, (n) => n === 'q' || n === 'n')).toEqual(pre);
    // Older lists: "any" of one question's values is one row with both values.
    expect(legacyToAlternatives(['q=a', 'q=b', 'not sec'], 'any', kinds)).toEqual([
      [{ q: 'q', test: 'equals', values: ['a', 'b'] }], [{ q: 'sec', test: 'not shown', values: [] }],
    ]);
    // Else: the opposite of (A and B) is (not A) or (not B).
    expect(negateAlternatives([[{ q: 'q', test: 'equals', values: ['a'] }, { q: 'r_x', test: 'holds', values: [] }]])).toEqual([
      [{ q: 'q', test: 'not equals', values: ['a'] }], [{ q: 'r_x', test: 'does not hold', values: [] }],
    ]);
  });
});
