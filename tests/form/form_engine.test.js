import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFormModel, formVariations, formClasses, parseCondition } from '@/lib/form/model.js';
import {
  emptyResponses, evaluate, messagesFor, toggleChoice, setValue,
  unanswered, answerValues, toDataRow, needsAttention,
} from '@/lib/form/engine.js';
import { makeChecker } from '@/lib/form/validate.js';
import {
  schemaFromText, embedFormData, readFormData, loadFromAddress, receiveFromOpener, onePageHtml, FORM_READY, FORM_PAYLOAD,
} from '@/lib/form/load.js';
import { presentationOrder, seededRandom } from '@/lib/form/order.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = () => schemaFromText(fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8'), 'fixture.yaml');

describe('form model', () => {
  test('lists variations and classes', () => {
    const s = schema();
    expect(formVariations(s)).toEqual([{ name: 'intake', title: 'Intake form', class: 'Visit' }]);
    expect(formClasses(s).map((c) => c.name)).toEqual(['Visit']);
  });

  test('plain form: one section per slot group, slots typed from the schema', () => {
    const m = buildFormModel(schema(), {});
    expect(m.topSections.map((s) => s.title)).toEqual(['Who you are', 'Measurements', 'Other']);
    const q = (id) => m.row(id);
    expect(q('person').kind).toBe('text');
    expect(q('person').required).toBe(true);
    expect(q('about_you').widget).toBe('chips');
    expect(q('age').kind).toBe('integer');
    expect(q('weight').kind).toBe('decimal');
    expect(q('visit_date').kind).toBe('date');
    expect(q('stay').kind).toBe('daterange');
    expect(q('symptoms').multivalued).toBe(true);
    expect(q('tags').multivalued).toBe(true);
    expect(q('missing_date').kind).toBe('date');
    expect(q('missing_date').choices.map((c) => c.value)).toEqual(['Not applicable', 'Missing']);
    expect(m.problems).toEqual([]);
  });

  test('form variation: sections, items, follow-ups, buttons, unplaced slots', () => {
    const m = buildFormModel(schema(), { variation: 'intake' });
    expect(m.form.title).toBe('Intake form');
    expect(m.topSections.map((s) => s.id)).toEqual(['intro', 'about', 'smoking', 'more_questions_1']);
    expect(m.row('about').items.map((i) => i.id)).toEqual(['person', 'about_you', 'age', 'smoker', 'symptoms']);
    expect(m.row('intro').items.map((i) => i.kind)).toEqual(['text', 'reference']);
    expect(m.followUps('symptoms=other').map((q) => q.id)).toEqual(['other_symptom']);
    expect(m.kindOf('finished:symptoms')).toBe('button');
    expect(m.row('symptoms=none').exclusive).toBe(true);
    // stay is omitted, other_symptom follows a value
    expect(m.row('more_questions_1').items.map((i) => i.id)).toEqual(['weight', 'visit_date', 'notes', 'code', 'tags', 'missing_date', 'satisfaction']);
    expect(m.statusIds).toEqual(['smoker=yes']);
    expect(m.problems).toEqual([]);
  });

  test('reports names that do not resolve', () => {
    const s = schema();
    s.extensions.forms.value.intake.rules.push({ name: 'bad', when: ['nope=1'], then: [{ show: ['ghost'] }, { explode: ['x'] }] });
    const m = buildFormModel(s, { variation: 'intake' });
    const texts = m.problems.map((p) => p.text).join('\n');
    expect(texts).toMatch(/"nope=1"/);
    expect(texts).toMatch(/"ghost"/);
    expect(texts).toMatch(/unknown action "explode"/);
  });

  test('condition shorthand', () => {
    expect(parseCondition('a=b')).toEqual({ subject: 'a=b', operator: 'is_true', value: '' });
    expect(parseCondition('not a=b').operator).toBe('is_false');
    expect(parseCondition('!a').operator).toBe('is_false');
  });
});

describe('form engine', () => {
  const setup = () => {
    const m = buildFormModel(schema(), { variation: 'intake' });
    return { m, r: emptyResponses(m) };
  };

  test('a rule shows a hidden section and gives its advice once', () => {
    const { m, r } = setup();
    const before = evaluate(m, r);
    expect(before.shown('smoking')).toBe(false);
    const r2 = toggleChoice(m, r, 'smoker=yes');
    const after = evaluate(m, r2);
    expect(after.shown('smoking')).toBe(true);
    expect(messagesFor(m, before, after, ['smoker=yes', 'smoker'])).toEqual([{ type: 'advice', messageId: 'm_quit', ruleId: 'r_smoker' }]);
    // already holding: no repeat
    expect(messagesFor(m, after, after, ['smoker=yes'])).toEqual([]);
  });

  test('pick-one toggles; exclusive values clear the others', () => {
    const { m, r } = setup();
    let x = toggleChoice(m, r, 'smoker=yes');
    expect(x.values.smoker).toBe('yes');
    x = toggleChoice(m, x, 'smoker=no');
    expect(x.values.smoker).toBe('no');
    x = toggleChoice(m, x, 'smoker=no');
    expect(x.values.smoker).toBeUndefined();
    x = toggleChoice(m, x, 'symptoms=fever');
    x = toggleChoice(m, x, 'symptoms=cough');
    expect(x.values.symptoms).toEqual(['cough', 'fever']);
    x = toggleChoice(m, x, 'symptoms=none');
    expect(x.values.symptoms).toEqual(['none']);
    x = toggleChoice(m, x, 'symptoms=cough');
    expect(x.values.symptoms).toEqual(['cough']);
  });

  test('follow-up questions show under their value; hidden answers stop counting', () => {
    const { m, r } = setup();
    let x = setValue(r, 'other_symptom', 'rash');
    expect(evaluate(m, x).shown('other_symptom')).toBe(false);
    expect(answerValues(m, evaluate(m, x), x, 'other_symptom')).toEqual([]);
    x = toggleChoice(m, x, 'symptoms=other');
    const st = evaluate(m, x);
    expect(st.shown('other_symptom')).toBe(true);
    expect(answerValues(m, st, x, 'other_symptom')).toEqual(['rash']);
  });

  test('Finished response triggers its rule only when pressed', () => {
    const { m, r } = setup();
    let x = toggleChoice(m, r, 'symptoms=cough');
    x = toggleChoice(m, x, 'symptoms=fever');
    const st = evaluate(m, x);
    expect(messagesFor(m, evaluate(m, r), st, ['symptoms=fever', 'symptoms'])).toEqual([]);
    const pressed = evaluate(m, x, 'finished:symptoms');
    expect(messagesFor(m, st, pressed, ['finished:symptoms'])).toEqual([{ type: 'alert', messageId: 'm_doc', ruleId: 'r_cough_fever' }]);
  });

  test('typed answers in conditions; rules set and disable', () => {
    const { m, r } = setup();
    const x = setValue(r, 'age', '15');
    const st = evaluate(m, x);
    expect(st.selected.has('smoker=no')).toBe(true);
    expect(st.enabled('smoker')).toBe(false);
    expect(st.enabled('smoker=yes')).toBe(false);
    expect(evaluate(m, setValue(r, 'age', '40')).selected.has('smoker=no')).toBe(false);
  });

  test('required questions and a DataHarmonizer data row', () => {
    const { m, r } = setup();
    expect(unanswered(m, evaluate(m, r), r).map((q) => q.id)).toEqual(['person']);
    let x = setValue(r, 'person', 'Ana');
    x = toggleChoice(m, x, 'symptoms=cough');
    x = setValue(x, 'tags', ['a', 'b']);
    const st = evaluate(m, x);
    expect(unanswered(m, st, x)).toEqual([]);
    expect(toDataRow(m, st, x)).toEqual({ person: 'Ana', symptoms: 'cough', tags: 'a|b' });
  });
});

test('needsAttention lists required and wrong answers by section, in form order', () => {
  const m = buildFormModel(schema(), { variation: 'intake' });
  const check = makeChecker(m);
  expect(m.row('smoking').submitButton).toBe('Send my answers');
  let r = setValue(emptyResponses(m), 'age', '200');
  r = setValue(r, 'code', 'x1');
  const att = needsAttention(m, evaluate(m, r), r, check);
  expect([...att.questions.keys()]).toEqual(['person', 'age', 'code']);
  expect(att.questions.get('person')).toBe('This question needs an answer.');
  expect(att.sections.get('about')).toBe(2);
  expect(att.sections.get('more_questions_1')).toBe(1);
  r = setValue(setValue(setValue(r, 'person', 'Ana'), 'age', '40'), 'code', 'AB123');
  expect(needsAttention(m, evaluate(m, r), r, check).questions.size).toBe(0);
});

test('choices_as sets how every menu shows; a question\'s widget overrides it', () => {
  const widgets = (choices_as, extra = {}) => {
    const s = schema();
    const v = s.extensions.forms.value.intake;
    if (choices_as) v.choices_as = choices_as;
    Object.assign(v.slots, extra);
    for (let i = 0; i < 30; i++) s.enums.PronounMenu.permissible_values[`p${i}`] = { text: `p${i}` };
    const m = buildFormModel(s, { variation: 'intake' });
    return [m.row('smoker').widget, m.row('about_you').widget, m.row('missing_date').extraWidget];
  };
  expect(widgets(null)).toEqual(['chips', 'menu', 'chips']);
  expect(widgets('chips_or_list')).toEqual(['chips', 'list', 'chips']);
  expect(widgets('list')).toEqual(['list', 'list', 'list']);
  expect(widgets('menu')).toEqual(['menu', 'menu', 'menu']);
  expect(widgets('list', { smoker: { widget: 'chips' } })[0]).toBe('chips');
});

describe('answer checks use the DataHarmonizer validator', () => {
  const m = buildFormModel(schema(), {});
  const check = makeChecker(m);
  const q = (id) => m.row(id);
  test('numbers', () => {
    expect(check(q('age'), '30')).toBeUndefined();
    expect(check(q('age'), '130')).toBe('The highest allowed value is 120.');
    expect(check(q('age'), '-1')).toBe('The lowest allowed value is 0.');
    expect(check(q('age'), '3.5')).toBe('Enter a whole number.');
    expect(check(q('weight'), 'abc')).toBe('Enter a number.');
    expect(check(q('weight'), '70.5')).toBeUndefined();
  });
  test('dates, date ranges, patterns, menus', () => {
    expect(check(q('visit_date'), '2026-12-19')).toBeUndefined();
    expect(check(q('visit_date'), '19/12/2026')).toBe('Enter a date as yyyy-MM-dd.');
    expect(check(q('missing_date'), 'Missing')).toBeUndefined();
    expect(check(q('stay'), '2026-01-01/2026-02-01')).toBeUndefined();
    expect(check(q('stay'), '2026-03-01/2026-02-01')).toBe('The start date is after the end date.');
    expect(check(q('stay'), '2026-03-01/')).toBe('Give both a start and an end date.');
    expect(check(q('code'), 'AB123')).toBeUndefined();
    expect(check(q('code'), 'ab12')).toBe("This doesn't match the expected form.");
    expect(check(q('symptoms'), ['cough', 'fever'])).toBeUndefined();
    expect(check(q('symptoms'), ['sneeze'])).toBe('This value is not in the picklist.');
    expect(check(q('person'), '')).toBeUndefined();
  });
});

test('menu answers pass when the schema leaves permissible value text to the key (Schema Editor YAML)', () => {
  const text = fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8').replace(/\{text: [^,}]+,?\s*/g, '{');
  expect(text).not.toMatch(/\{text:/);
  const s = schemaFromText(text, 'fixture.yaml');
  expect(s.enums.SymptomMenu.permissible_values.cough.text).toBe('cough');
  const m = buildFormModel(s, {});
  const check = makeChecker(m);
  expect(check(m.row('symptoms'), ['cough', 'none'])).toBeUndefined();
  expect(check(m.row('smoker'), 'yes')).toBeUndefined();
});

describe('embedding a schema in the form page', () => {
  test('round trip through the data element', () => {
    const page = '<html><head><title>Form</title></head><body><script id="dh-form-data" type="application/json"></script></body></html>';
    const yaml = fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8') + '\n# </script> stays inside\n';
    const html = embedFormData(page, { yaml, variation: 'intake', title: 'Intake <form>' });
    expect(html).toContain('<title>Intake &lt;form&gt;</title>');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const got = readFormData(doc);
    expect(got.initial.variation).toBe('intake');
    expect(Object.keys(got.schema.classes)).toContain('Visit');
    expect(got.text).toBe(yaml);
  });

  test('"Save as one page" copies the built page\'s script and styles, with the schema', () => {
    document.head.innerHTML = '<style>.x{color:red}</style><script type="module">console.log("</scr" + "ipt>")</script>';
    const yaml = fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8');
    const html = onePageHtml(document, { yaml, variation: 'intake', title: 'Intake' });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('head style').textContent).toBe('.x{color:red}');
    expect(doc.querySelector('script[type="module"]').textContent).toBe(document.querySelector('script[type="module"]').textContent);
    expect(doc.getElementById('form-root')).not.toBeNull();
    expect(readFormData(doc).initial.variation).toBe('intake');
    // On the dev server the app is not one script: nothing to copy.
    document.head.innerHTML = '<script type="module" src="./form.jsx"></script>';
    expect(onePageHtml(document, { yaml })).toBeNull();
    document.head.innerHTML = '';
  });
});

describe('getting the schema from the address or from Schema Builder', () => {
  const yaml = fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8');

  test('?schema=<template folder> loads its dist-schemas yaml script, even from disk', async () => {
    // Stand in for the <script src="dist-schemas/form_test_schema.yaml.js"> the page adds.
    const doc = {
      head: { appendChild: (el) => { win.DH_SCHEMAS[el.src.includes('form_test_schema.yaml') ? 'form_test/schema.yaml' : 'x'] = yaml; el.onload(); } },
      createElement: () => ({ remove() {} }),
    };
    const win = {};
    const added = [];
    const origAppend = doc.head.appendChild;
    doc.head.appendChild = (el) => { added.push(el.src); origAppend(el); };
    const got = await loadFromAddress({ search: '?schema=form_test&form=intake&lang=fr', protocol: 'file:' }, doc, win);
    expect(added).toEqual(['dist-schemas/form_test_schema.yaml.js']);
    expect(got.initial).toEqual({ variation: 'intake', className: null, locale: 'fr' });
    expect(Object.keys(got.schema.classes)).toContain('Visit');
    expect(await loadFromAddress({ search: '' }, doc, win)).toBeNull();
  });

  test('?schema=<path> reads the file on a served page, and says why not from disk', async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, text: async () => yaml }));
    const got = await loadFromAddress({ search: '?schema=schemas/x.yaml', protocol: 'https:' }, null, {}, fetchFn);
    expect(fetchFn).toHaveBeenCalledWith('schemas/x.yaml');
    expect(got.schema.name).toBe('form_test');
    await expect(loadFromAddress({ search: '?schema=x.yaml', protocol: 'file:' }, null, {}, fetchFn)).rejects.toThrow(/from disk/);
  });

  test('Schema Builder hands the schema over by message, and only its window is heard', async () => {
    const listeners = [];
    const opener = { postMessage: vi.fn() };
    const win = {
      opener,
      addEventListener: (t, f) => listeners.push(f),
      removeEventListener: (t, f) => listeners.splice(listeners.indexOf(f), 1),
    };
    const p = receiveFromOpener(win);
    expect(opener.postMessage).toHaveBeenCalledWith({ type: FORM_READY }, '*');
    listeners[0]({ source: {}, data: { type: FORM_PAYLOAD, payload: { yaml: 'not: a schema' } } }); // someone else: ignored
    listeners[0]({ source: opener, data: { type: FORM_PAYLOAD, payload: { yaml, variation: 'intake' } } });
    const got = await p;
    expect(got.initial.variation).toBe('intake');
    expect(listeners).toHaveLength(0);
  });
});

describe('randomized order', () => {
  const randomized = () => {
    const s = schema();
    Object.assign(s.extensions.forms.value.intake, { randomize_questions: true, randomize_choices: true });
    s.extensions.forms.value.intake.sections[1].items.unshift({ text: '<p>Intro</p>', name: 'about_intro' });
    return buildFormModel(s, { variation: 'intake' });
  };

  test('off unless the form asks for it', () => {
    const m = buildFormModel(schema(), { variation: 'intake' });
    const o = presentationOrder(m, 7);
    expect(o.randomized).toBe(false);
    expect(o.items(m.row('about'))).toBe(m.row('about').items);
    expect(o.choices(m.row('symptoms'))).toBe(m.row('symptoms').choices);
  });

  test('questions move among question places; text stays; same seed, same order', () => {
    const m = randomized();
    const section = m.row('about');
    const seen = new Set();
    for (let seed = 1; seed < 40; seed++) {
      const items = presentationOrder(m, seed).items(section);
      expect(items[0].id).toBe('about_intro');
      expect(items.map((i) => i.id).sort()).toEqual(section.items.map((i) => i.id).sort());
      seen.add(items.map((i) => i.id).join());
      expect(presentationOrder(m, seed).items(section)).toEqual(items);
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  test('embedded (follow-up) questions keep their order under their choice', () => {
    const s = schema();
    const f = s.extensions.forms.value.intake;
    Object.assign(f, { randomize_questions: true });
    // Three follow-ups under the same choice, in this order.
    for (const name of ['notes', 'code', 'tags']) f.slots[name] = { ...(f.slots[name] ?? {}), follows: 'symptoms=other' };
    const m = buildFormModel(s, { variation: 'intake' });
    const order = m.followUps('symptoms=other').map((q) => q.id);
    expect(order).toEqual(['other_symptom', 'notes', 'code', 'tags']);
    for (let seed = 1; seed < 40; seed++) {
      const o = presentationOrder(m, seed);
      // Not among any section's shuffled items, so never moved.
      for (const sec of m.sections) for (const it of o.items(sec)) expect(order).not.toContain(it.id);
      expect(m.followUps('symptoms=other').map((q) => q.id)).toEqual(order);
    }
  });

  test('exclusive choices keep their place; ordered scales only flip', () => {
    const m = randomized();
    const sym = m.row('symptoms');
    const sat = m.row('satisfaction');
    expect(sat.ordered).toBe(true);
    const forward = sat.choices.map((c) => c.value);
    let flips = 0;
    for (let seed = 1; seed < 40; seed++) {
      const o = presentationOrder(m, seed);
      expect(o.choices(sym).at(-1).value).toBe('none');
      const got = o.choices(sat).map((c) => c.value);
      if (o.flipped.has('satisfaction')) {
        flips++;
        expect(got).toEqual([...forward].reverse());
      } else expect(got).toEqual(forward);
    }
    expect(flips).toBeGreaterThan(5);
    expect(flips).toBeLessThan(35);
  });

  test('the seeded generator repeats', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
