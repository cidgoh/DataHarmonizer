import fs from 'node:fs';
import YAML from 'yaml';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import { emptyResponses, evaluate, toggleChoice, setValue, answerValues } from '@/lib/form/engine.js';
import { answersData, answersRecord, responsesFromData, containerAttribute } from '@/lib/form/answers.js';

// Saved answers are data of the form's schema, in DataHarmonizer's JSON data format.

const fixture = () => buildFormModel(schemaFromText(fs.readFileSync('tests/form/fixture.yaml', 'utf8'), 'fixture.yaml'), { variation: 'intake' });

function answered(m) {
  let r = emptyResponses(m);
  r = setValue(r, 'person', 'Ana');
  r = setValue(r, 'age', '42');
  r = setValue(r, 'weight', '61.5');
  r = toggleChoice(m, r, 'symptoms=cough');
  r = toggleChoice(m, r, 'symptoms=fever');
  r = setValue(r, 'tags', ['a', 'b']);
  return r;
}

describe('saving answers', () => {
  test('one record of the class, in DataHarmonizer JSON data format, typed by slot', () => {
    const m = fixture();
    const r = answered(m);
    const data = answersData(m, evaluate(m, r), r);
    expect(Object.keys(data)).toEqual(['schema', 'version', 'in_language', 'saved', 'container', 'form']);
    expect(data.saved).toMatch(/^\d{4}-\d\d-\d\dT/); // as DataHarmonizer stamps its JSON data files
    expect(Object.keys(data.form)).toEqual(['name', 'title', 'version']);
    expect(data.form).toMatchObject({ name: 'intake' });
    const sub = answersData(m, evaluate(m, r), r, { submitted: true });
    expect(sub.form.submitted).toBe(sub.saved);
    expect(data.schema).toBe('https://example.com/form_test');
    const attr = containerAttribute(m.schema, m.className);
    expect(attr).toBe('visits');
    expect(data.container).toEqual({ visits: [expect.any(Object)] });
    const rec = data.container.visits[0];
    expect(rec).toMatchObject({ person: 'Ana', age: 42, weight: 61.5, symptoms: ['cough', 'fever'], tags: ['a', 'b'] });
    // Only slots of the class
    const slots = Object.keys(m.schema.classes[m.className].attributes);
    expect(Object.keys(rec).every((k) => slots.includes(k))).toBe(true);
  });

  test('a menu value of a typed question stays text; an unparsed number stays as typed', () => {
    const m = fixture();
    const q = m.questions.find((x) => x.datatype === 'integer');
    let r = setValue(emptyResponses(m), q.id, 'about 40');
    expect(answersRecord(m, evaluate(m, r), r)[q.id]).toBe('about 40');
  });
});

describe('opening answers', () => {
  test('the form object comes back; answers for another form are refused', () => {
    const m = fixture();
    const r = answered(m);
    const data = answersData(m, evaluate(m, r), r, { seed: 1234, submitted: true });
    expect(data.form).toMatchObject({ seed: 1234, submitted: expect.any(String) });
    expect(data.form.reversed).toBeUndefined();
    expect(responsesFromData(m, JSON.stringify(data)).form.seed).toBe(1234);
    expect(() => responsesFromData(m, JSON.stringify({ ...data, form: { name: 'other' } }))).toThrow(/other/);
  });

  test('saved data opens back to the same answers', () => {
    const m = fixture();
    const r = answered(m);
    const text = JSON.stringify(answersData(m, evaluate(m, r), r));
    const { responses, notes } = responsesFromData(m, text);
    expect(notes).toEqual([]);
    const st = evaluate(m, responses);
    for (const q of m.questions) expect(answerValues(m, st, responses, q.id)).toEqual(answerValues(m, evaluate(m, r), r, q.id));
  });

  test('a bare record or Container object, in YAML too; other fields noted', () => {
    const m = fixture();
    const one = responsesFromData(m, YAML.stringify({ person: 'Bo', age: 7, symptoms: ['cough'], favourite: 'x' }));
    expect(one.responses.values).toMatchObject({ person: 'Bo', age: '7', symptoms: ['cough'] });
    expect(one.notes.join(' ')).toContain('favourite');
    const box = responsesFromData(m, YAML.stringify({ visits: [{ person: 'Cy' }, { person: 'Di' }] }));
    expect(box.responses.values.person).toBe('Cy');
    expect(box.notes.join(' ')).toContain('2 records');
  });

  test('data of another schema is refused', () => {
    const m = fixture();
    expect(() => responsesFromData(m, JSON.stringify({ schema: 'https://example.com/other', container: { visits: [{ person: 'A' }] } })))
      .toThrow(/other/);
  });
});

describe('Bail Options', () => {
  test('values the rules set are worked out again, not opened as picks', () => {
    const s = schemaFromText(fs.readFileSync('web/templates/bail_options/schema.yaml', 'utf8'), 'schema.yaml');
    const m = buildFormModel(s, { variation: 'bail_options' });
    // Find a pick that makes a rule set a value.
    const setTargets = new Set(m.rules.flatMap((ru) => ru.actions.filter((a) => a.action === 'set').flatMap((a) => a.targets)));
    let found = null;
    for (const c of m.choices) {
      const r = toggleChoice(m, emptyResponses(m), c.id);
      const st = evaluate(m, r);
      const typedIn = (t) => [].concat(r.values[t.slice(0, t.indexOf('='))] ?? []).includes(t.slice(t.indexOf('=') + 1));
      const extra = [...setTargets].filter((t) => st.selected.has(t) && !typedIn(t));
      if (extra.length) { found = { r, st, extra }; break; }
    }
    expect(found).not.toBeNull();
    const text = JSON.stringify(answersData(m, found.st, found.r));
    const { responses } = responsesFromData(m, text);
    const st = evaluate(m, responses);
    for (const t of found.extra) {
      expect(st.selected.has(t)).toBe(true);
      const [qid, v] = [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1)];
      expect([].concat(responses.values[qid] ?? [])).not.toContain(v);
    }
    expect(answersData(m, st, responses).container).toEqual(JSON.parse(text).container);
  });
});
