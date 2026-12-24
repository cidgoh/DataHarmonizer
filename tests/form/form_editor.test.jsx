import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import YAML from 'yaml';
import FormEditor from '@/lib/form/FormEditorApp.jsx';
import { schemaFromText } from '@/lib/form/load.js';
import { variationToTables } from '@/lib/form/formTables.js';
import {
  locate, rulesFor, addMessage, linkId, tablesToForm, yamlWithForm, moveItem, addRule, addText,
  removeMessage, elementIdFrom, pickerMenus, setCell, ruleGroups, renameId, removeItem, messageOptions, canEmbed, embed, toggleDefault,
  formToTables, moveSection, removeSection, addSection, formProblems, FORM_ID, ruleId, canPlace, placeItem,
} from '@/lib/form/formEdit.js';

// The visual form editor (form_editor.html): its editing helpers, and the
// page itself in jsdom with the Bail Options form.

// The page tests render the whole form many times over: slow under a full run.
vi.setConfig({ testTimeout: 20000 });

const file = 'web/templates/bail_options/schema.yaml';
const text = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const schema = schemaFromText(text, file);
const form = schema.extensions.forms.value.bail_options;
const cls = form.class;
const fresh = () => variationToTables(form, schema, cls);

describe('formEdit helpers', () => {
  test('locate finds each kind of element in the tables', () => {
    const t = fresh();
    expect(locate(t, schema, cls, 'IDAQ14HD')).toMatchObject({ table: 'items', kind: 'question' });
    expect(locate(t, schema, cls, 'section_1')).toMatchObject({ table: 'sections', kind: 'section' });
    expect(locate(t, schema, cls, 'help_0')).toMatchObject({ table: 'messages', kind: 'message' });
    const yes = t.values.find((r) => r.value === 'yes');
    const q = Object.keys(schema.classes[cls].attributes).find((n) => locate(t, schema, cls, `${n}=yes`)?.table === 'values');
    expect(q).toBeTruthy();
    expect(yes).toBeTruthy();
    expect(locate(t, schema, cls, 'nothing_here')).toBeNull();
  });

  test('rulesFor finds the rules that test a question and the ones acting on an element', () => {
    const t = fresh();
    const { tests } = rulesFor(t, 'IDAQ14HD_2', { question: true });
    expect(tests.map((g) => g.rows[0].name)).toContain('r_s1_youth');
    const { acts } = rulesFor(t, 'help_1');
    expect(acts.map((g) => g.rows[0].name)).toContain('r_s1_youth');
  });

  test('a new message linked to a question ends up in the form', () => {
    let t = fresh();
    const i = locate(t, schema, cls, 'IDAQ14HD').index;
    const r = addMessage(t, { style: 'alert', content: '<p>Careful</p>' });
    t = linkId(r.tables, 'items', i, 'help', r.id);
    const out = tablesToForm(t, form, schema, cls);
    expect(out.messages[r.id]).toMatchObject({ style: 'alert', description: '<p>Careful</p>' });
    expect(out.slots.IDAQ14HD.help).toContain(r.id);
    // Deleting it takes the link away too.
    const gone = tablesToForm(removeMessage(t, locate(t, schema, cls, r.id).index), form, schema, cls);
    expect(gone.messages[r.id]).toBeUndefined();
    expect(gone.slots.IDAQ14HD.help ?? []).not.toContain(r.id);
  });

  test('moving an item stays within its section', () => {
    const t = fresh();
    const i = t.items.findIndex((r) => r.section === 'section_1');
    const moved = moveItem(t, i, 1);
    expect(moved.items[i + 1].name).toBe(t.items[i].name);
    expect(moveItem(t, i, -1)).toBe(t); // already first in its section
  });

  test('a new rule and a new text block are written as the Form tab writes them', () => {
    let t = fresh();
    const r = addRule(t, { question: 'IDAQ14HD', test: 'equals', values: 'yes', stem: 'r_test' });
    t = setCell(r.tables, 'rules', r.start, 'show', 'help_2');
    const tb = addText(t, { section: 'section_2' });
    t = setCell(tb.tables, 'items', tb.index, 'content', '<p>Hello</p>');
    const out = tablesToForm(t, form, schema, cls);
    const rule = out.rules.find((x) => x.name === r.name);
    expect(rule.preconditions.slot_conditions.IDAQ14HD).toBeTruthy();
    expect(JSON.stringify(rule.then)).toContain('help_2');
    const sec = (function find(list) {
      for (const s of list ?? []) {
        if (s.name === 'section_2') return s;
        const k = find(s.sections);
        if (k) return k;
      }
      return null;
    }(out.sections));
    expect(sec.items.some((it) => it?.text === '<p>Hello</p>')).toBe(true);
  });

  test('renaming a message or section carries the new name to links and rules', () => {
    const t = renameId(fresh(), 'help_1', 'youth_help');
    const out = tablesToForm(t, form, schema, cls);
    expect(out.messages.youth_help).toBeTruthy();
    expect(out.messages.help_1).toBeUndefined();
    expect(JSON.stringify(out.rules.find((r) => r.name === 'r_s1_youth').then)).toContain('youth_help');
    const s2 = renameId(fresh(), 'section_1', 'preliminary');
    expect(s2.items.some((r) => r.section === 'preliminary')).toBe(true);
    // Not a valid id, or taken: nothing changes.
    expect(renameId(fresh(), 'help_1', 'help_2').messages.some((m) => m.id === 'help_1')).toBe(true);
    expect(renameId(fresh(), 'help_1', '9 bad').messages.some((m) => m.id === 'help_1')).toBe(true);
  });

  test('a question is never removed, only a text block or reference', () => {
    const t = fresh();
    const q = locate(t, schema, cls, 'IDAQ14HD').index;
    expect(removeItem(t, q)).toBe(t);
    const tb = addText(t, { section: 'section_1' });
    expect(removeItem(tb.tables, tb.index).items.length).toBe(t.items.length);
  });

  test('canEmbed refuses itself, menu-less questions and loops', () => {
    let t = fresh();
    const m = pickerMenus(t, schema, cls);
    expect(canEmbed(t, 'IDAU1OII', 'IDANSKAI', m)).toBe(true);
    expect(canEmbed(t, 'IDAU1OII', 'IDAU1OII', m)).toBe(false);
    t = embed(t, 'IDAU1OII', 'IDANSKAI', 'yes');
    expect(canEmbed(t, 'IDANSKAI', 'IDAU1OII', m)).toBe(false);
    expect(t.items.find((r) => r.name === 'IDAU1OII')).toMatchObject({ follows: 'IDANSKAI', follows_value: 'yes' });
    expect(embed(t, 'IDAU1OII').items.find((r) => r.name === 'IDAU1OII')).toMatchObject({ follows: '', follows_value: '' });
  });

  test('a menu shared by two questions starts differently in each', () => {
    const sh = schemaFromText(`id: https://example.org/s
name: s
prefixes: {linkml: https://w3id.org/linkml/}
imports: [linkml:types]
default_range: string
classes:
  Person:
    name: Person
    slots: [birth_country, home_country]
slots:
  birth_country: {name: birth_country, range: CountryMenu}
  home_country: {name: home_country, range: CountryMenu}
enums:
  CountryMenu:
    name: CountryMenu
    permissible_values: {Canada: {text: Canada}, France: {text: France}}
`, 's.yaml');
    const old = { class: 'Person', enums: { CountryMenu: { permissible_values: { Canada: { label: 'Canada!' } } } } };
    let t = variationToTables(old, sh, 'Person');
    expect(t.items.find((r) => r.name === 'birth_country').selected).toBe('');
    t = toggleDefault(t, sh, 'Person', 'birth_country=Canada');
    t = toggleDefault(t, sh, 'Person', 'home_country=France');
    const out = tablesToForm(t, old, sh, 'Person');
    expect(out.slots.birth_country.values.Canada.selected).toBe(true);
    expect(out.slots.home_country.values.France.selected).toBe(true);
    expect(out.slots.home_country.values.Canada).toBeUndefined();
    expect(out.enums.CountryMenu.permissible_values.Canada).toEqual({ label: 'Canada!' }); // label stays menu-wide
    const back = variationToTables(out, sh, 'Person');
    expect(back.items.find((r) => r.name === 'birth_country').selected).toBe('Canada');
    expect(back.items.find((r) => r.name === 'home_country').selected).toBe('France');
  });

  test('yamlWithForm replaces one form and keeps the rest of the text', () => {
    const small = 'id: x\nname: x\n# a comment\nclasses:\n  A:\n    name: A\nextensions:\n  forms:\n    tag: forms\n    value:\n      f1:\n        title: One\n      f2:\n        title: Two\n';
    const out = yamlWithForm(small, 'f1', { title: 'Changed', class: 'A' });
    expect(out).toContain('# a comment');
    const doc = YAML.parse(out);
    expect(doc.extensions.forms.value.f1).toEqual({ title: 'Changed', class: 'A' });
    expect(doc.extensions.forms.value.f2).toEqual({ title: 'Two' });
    const none = YAML.parse(yamlWithForm('id: y\nname: y\n', 'g', { title: 'G' }));
    expect(none.extensions.forms).toEqual({ tag: 'forms', value: { g: { title: 'G' } } });
  });

  test('pickerMenus lists messages, choices and things a rule can show', () => {
    const m = pickerMenus(fresh(), schema, cls);
    expect(m.messages.some((o) => o.id === 'help_0')).toBe(true);
    expect(m.choices.some((o) => o.id.startsWith('IDAQ14HD='))).toBe(true);
    expect(m.show.some((o) => o.id === 'section_1')).toBe(true);
    expect(m.rule_questions.some((o) => o.id === 'IDAQ14HD')).toBe(true);
  });

  test('the message menu goes info, advice, alert, document, alphabetical by title within each', () => {
    const msgs = [
      { id: 'd1', type: 'document', style: 'document', title: 'Zebra', content: '' },
      { id: 'a2', type: 'help', style: 'alert', title: '', content: '<p>Beware</p>' },
      { id: 'h9', type: 'help', style: '', title: 'beta', content: '' },
      { id: 'h1', type: 'help', style: 'info', title: 'Alpha', content: '' },
      { id: 'v1', type: 'help', style: 'advice', title: 'Consider', content: '' },
      { id: 'd0', type: 'document', style: '', title: 'Apple', content: '' },
    ];
    const opts = messageOptions(msgs);
    expect(opts.map((o) => o.id)).toEqual(['h1', 'h9', 'v1', 'a2', 'd0', 'd1']);
    expect(opts.map((o) => o.group)).toEqual(['Info', 'Info', 'Advice', 'Alert', 'Document', 'Document']);
    expect(opts[0].label).toBe('h1: Alpha');
  });

  test('elementIdFrom reads the ids the form page tags its elements with', () => {
    document.body.innerHTML = `
      <section id="section-s1"><h1 id="t">Title</h1>
        <div data-element="q1"><span id="p">Prompt</span>
          <button class="choice" id="c-q1=yes"><span id="cy">Yes</span></button>
          <button data-edit-id="help_3" id="h">i</button>
        </div>
      </section>`;
    const $ = (id) => document.getElementById(id);
    expect(elementIdFrom($('t'))).toBe('s1');
    expect(elementIdFrom($('p'))).toBe('q1');
    expect(elementIdFrom($('cy'))).toBe('q1=yes');
    expect(elementIdFrom($('h'))).toBe('help_3');
    document.body.innerHTML = '';
  });
});

describe('form details, sections and problems in the editor', () => {
  test('the form\'s own settings are edited with the tables and written to the form', () => {
    let t = formToTables(form, schema, cls);
    expect(t.details.title).toBe(form.title);
    expect(locate(t, schema, cls, FORM_ID)).toMatchObject({ kind: 'form', table: 'details' });
    t = setCell(t, 'details', 0, 'version', '2.1');
    t = setCell(t, 'details', 0, 'randomize_questions', true);
    let out = tablesToForm(t, form, schema, cls);
    expect(out).toMatchObject({ version: '2.1', randomize_questions: true, title: form.title });
    // Cleared or switched off: left out of the form.
    t = setCell(setCell(t, 'details', 0, 'version', ''), 'details', 0, 'randomize_questions', false);
    out = tablesToForm(t, form, schema, cls);
    expect('version' in out).toBe(false);
    expect('randomize_questions' in out).toBe(false);
  });

  test('a rule is selected as rule:<name>', () => {
    const t = fresh();
    const name = ruleGroups(t.rules)[0].rows[0].name;
    expect(locate(t, schema, cls, ruleId(name))).toMatchObject({ kind: 'rule', table: 'rules', index: 0 });
    expect(locate(t, schema, cls, ruleId('no_such_rule'))).toBeNull();
  });

  test('sections move among their siblings, and only an empty one can be removed', () => {
    let t = fresh();
    const top = t.sections.filter((s) => !s.parent).map((s) => s.name);
    const i = t.sections.findIndex((s) => s.name === top[1]);
    const moved = moveSection(t, i, -1);
    expect(moved.sections.filter((s) => !s.parent).map((s) => s.name).slice(0, 2)).toEqual([top[1], top[0]]);
    // bail_form holds sections, section_1 questions: neither can go.
    expect(removeSection(t, t.sections.findIndex((s) => s.name === 'bail_form'))).toBe(t);
    expect(removeSection(t, t.sections.findIndex((s) => s.name === 'section_1'))).toBe(t);
    const r = addSection(t, {});
    t = r.tables;
    const j = t.sections.findIndex((s) => s.name === r.name);
    expect(removeSection(t, j).sections.some((s) => s.name === r.name)).toBe(false);
  });

  test('a new section goes after the selected section, at its level, past its parts; after the form, first', () => {
    const t = fresh();
    const top = t.sections.filter((x) => !x.parent).map((x) => x.name);
    const order = (tb) => tb.sections.filter((x) => !x.parent).map((x) => x.name);
    // bail_form holds parts: the new one goes after them, as bail_form's sibling.
    const r1 = addSection(t, { after: 'bail_form' });
    const row1 = r1.tables.sections[r1.index];
    expect(row1.parent ?? '').toBe(t.sections.find((x) => x.name === 'bail_form').parent ?? '');
    const kids = t.sections.filter((x) => x.parent === 'bail_form').map((x) => r1.tables.sections.findIndex((y) => y.name === x.name));
    expect(Math.max(-1, ...kids)).toBeLessThan(r1.index);
    if (!row1.parent) expect(order(r1.tables).indexOf(r1.name)).toBe(top.indexOf('bail_form') + 1);
    // A part: next to it, in the same parent.
    const part = t.sections.find((x) => x.parent);
    const r2 = addSection(t, { after: part.name });
    expect(r2.tables.sections[r2.index].parent).toBe(part.parent);
    expect(r2.index).toBeGreaterThan(r2.tables.sections.findIndex((x) => x.name === part.name));
    // After the form: the first top-level section.
    const r3 = addSection(t, { after: FORM_ID });
    expect(order(r3.tables)[0]).toBe(r3.name);
    // Nothing selected: at the end.
    const r4 = addSection(t, {});
    expect(order(r4.tables).at(-1)).toBe(r4.name);
  });

  test('a question can be placed before or after another in its own section', () => {
    const t = fresh();
    const inSec = t.items.filter((r) => r.section === 'section_1' && r.kind === 'question' && !r.follows).map((r) => r.name);
    const [a, b2, c] = inSec;
    expect(canPlace(t, c, a)).toBe(true);
    const order = (x) => x.items.filter((r) => r.section === 'section_1' && r.kind === 'question' && !r.follows).map((r) => r.name);
    expect(order(placeItem(t, c, a, 'before')).slice(0, 3)).toEqual([c, a, b2]);
    expect(order(placeItem(t, a, b2, 'after')).slice(0, 2)).toEqual([b2, a]);
    // Not into another section: a question's section is its field's slot group.
    const other = t.items.find((r) => r.section === 'section_2' && r.kind === 'question').name;
    expect(canPlace(t, a, other)).toBe(false);
    expect(placeItem(t, a, other, 'before')).toBe(t);
  });

  test('problems include the Form tab\'s cell checks, each pointing at what to select', () => {
    let t = fresh();
    const i = locate(t, schema, cls, 'IDAQ14HD').index;
    t = linkId(t, 'items', i, 'help', 'no_such_message');
    const ps = formProblems(t, [], schema, cls, 'bail_options');
    const p = ps.find((x) => x.text.includes('no_such_message'));
    expect(p).toMatchObject({ table: 'items', field: 'help', id: 'IDAQ14HD' });
    const r = addRule(fresh(), { stem: 'r_empty' });
    const rp = formProblems(setCell(r.tables, 'rules', r.start, 'show', 'nowhere'), [], schema, cls, 'bail_options');
    expect(rp.find((x) => x.text.includes('nowhere'))?.id).toBe(ruleId(r.name));
  });
});

describe('the form editor page', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    Element.prototype.scrollIntoView ??= function () {};
    window.scrollTo = () => {};
  });

  let root;
  let host;
  const mount = (props = {}) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<FormEditor schema={schema} text={text} initial={{ variation: 'bail_options' }} {...props} />));
    return host;
  };
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
  });
  const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  const button = (label, within = host) => [...within.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  const inspector = () => host.querySelector('.fe-inspector');
  const change = (sel, value) => act(() => {
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // The id in the side panel's header: shown as code, or in a box where it can be renamed.
  const shownId = () => {
    const c = inspector().querySelector('.fe-head-id code');
    return c ? c.textContent : inspector().querySelector('.fe-head-id .fe-id-input')?.value ?? null;
  };

  test('leaves the respondent\'s menu parts out of the form: Answers, Form and its help, the close X', () => {
    mount();
    const canvas = host.querySelector('.fe-canvas');
    expect(canvas.textContent).toContain('Preliminary Logic');
    for (const label of ['Save answers', 'Print', 'Start over']) expect(button(label, canvas)).toBeUndefined();
    expect(canvas.textContent).not.toContain('Open answers');
    expect(canvas.textContent).not.toContain('Move to the next question');
    // Nor the Form block with its Form Engine Help, the top bar's help, or the drawer's close X.
    expect(button('Form Engine Help', canvas)).toBeUndefined();
    expect(canvas.querySelector('[aria-label="Form Engine Help"], [aria-label="Close menu"]')).toBeNull();
    expect([...canvas.querySelectorAll('.nav-heading')].map((h) => h.textContent)).toEqual(['Sections']);
    const tryIt = button('Try it');
    if (tryIt) {
      click(tryIt);
      expect(button('Save answers', host.querySelector('.fe-canvas'))).toBeUndefined();
    }
  });

  test('the outline\'s buttons start with + Section', () => {
    mount();
    const labels = [...host.querySelectorAll('.fe-outline-tools button')].map((b) => b.textContent.trim());
    expect(labels.slice(0, 3)).toEqual(['+ Section', '+ Text', '+ Reference']);
  });

  test('shows the outline, the form and, on a click, what was clicked', () => {
    mount();
    expect(host.querySelector('.fe-outline').textContent).toContain('Preliminary Logic');
    const q = host.querySelector('.fe-canvas [data-element="IDAQ14HD"]');
    expect(q).toBeTruthy();
    click(q.querySelector('.prompt') ?? q);
    expect(shownId()).toBe('IDAQ14HD');
    expect(inspector().textContent).toContain('Question');
    expect(inspector().textContent).toContain('r_IDAGKICF'); // the rule that tests it
    // Its wording is edited on the form, not repeated in the side panel.
    expect(inspector().querySelector('.fe-html')).toBeNull();
    // It is on the form, where a second click edits it, so no Edit wording button.
    expect(button('Edit wording…')).toBeUndefined();
  });

  test('in edit mode a click on a menu value only selects it; Selected at start is ticked in the side panel', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const choice = (v) => host.querySelector(`.fe-canvas [id="c-IDAQ14HD=${v}"]`);
    const tick = () => [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector('.fe-label')?.textContent === 'Selected at start').querySelector('input');
    click(choice('yes'));
    expect(shownId()).toBe('IDAQ14HD=yes');
    expect(choice('yes').getAttribute('aria-checked')).not.toBe('true');
    act(() => tick().click());
    expect(choice('yes').getAttribute('aria-checked')).toBe('true');
    // One answer only: picking "no" unpicks "yes".
    click(choice('no'));
    expect(choice('yes').getAttribute('aria-checked')).toBe('true');
    act(() => tick().click());
    expect(choice('no').getAttribute('aria-checked')).toBe('true');
    expect(choice('yes').getAttribute('aria-checked')).not.toBe('true');
    // Kept with the question, not the menu.
    expect(sent.at(-1).bail_options.slots.IDAQ14HD.values.no.selected).toBe(true);
    expect(sent.at(-1).bail_options.slots.IDAQ14HD.values.yes?.selected).toBeFalsy();
    const en = schema.classes[cls].attributes.IDAQ14HD.range;
    expect(sent.at(-1).bail_options.enums?.[en]?.permissible_values?.no?.selected).toBeUndefined();
    act(() => tick().click());
    expect(choice('no').getAttribute('aria-checked')).not.toBe('true');
  });

  test('picking a value at start keeps the form where it was scrolled to', () => {
    mount();
    const canvas = host.querySelector('.fe-canvas');
    act(() => { canvas.scrollTop = 640; canvas.dispatchEvent(new Event('scroll')); });
    click(host.querySelector('.fe-canvas [id="c-IDAQ14HD=yes"]'));
    expect(canvas.scrollTop).toBe(640);
  });

  test('Show all draws follow-up questions the rules hide at the start', () => {
    mount();
    expect(host.querySelector('.fe-canvas [data-element="s1_yp_release"]')).toBeTruthy();
    click(button('Try it'));
    expect(host.querySelector('.fe-canvas [data-element="s1_yp_release"]')).toBeNull();
  });

  test('a new message linked from the inspector shows on the form and goes back to Schema Builder', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    click(host.querySelector('.fe-canvas [data-element="IDAMNPAI"]'));
    const link = inspector().querySelector('.fe-link-message');
    act(() => {
      const sel = link.querySelectorAll('select')[1];
      sel.value = 'alert';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    click(button('+ New', link));
    const id = [...inspector().querySelectorAll('.fe-message .link')].map((b) => b.textContent).find((t) => t.startsWith('help'));
    expect(id).toBeTruthy();
    expect(host.querySelector(`.fe-canvas [data-element="IDAMNPAI"] [data-edit-id="${id}"]`)).toBeTruthy();
    expect(sent.at(-1).bail_options.messages[id]).toMatchObject({ style: 'alert' });
    expect(sent.at(-1).bail_options.slots.IDAMNPAI.help).toContain(id);
  });

  test('a second click on a part of the form edits its wording there, in one editor', () => {
    mount();
    const text = host.querySelector('.fe-canvas section[id^="section-"] > .section-text');
    expect(text).toBeTruthy();
    const id = text.parentElement.id.slice('section-'.length);
    click(text);
    expect(shownId()).toBe(id);
    expect(host.querySelector('.fe-inline-editor')).toBeNull();
    click(text); // second click
    const ed = host.querySelector('.fe-canvas .fe-inline-editor .dh-html-editor');
    expect(ed).toBeTruthy();
    expect(ed.querySelector('.dh-html-editor-tools').textContent).toContain('Edit HTML');
    // Another click with the editor open brings no second one, and no dialog.
    click(text);
    expect(host.querySelectorAll('.dh-html-editor').length).toBe(1);
    expect(document.querySelector('.dh-html-editor-overlay')).toBeNull();
    act(() => { ed.querySelector('.dh-html-editor-body').innerHTML = '<p>New words here</p>'; });
    click(ed.querySelector('[data-act="save"]'));
    expect(host.querySelector('.fe-inline-editor')).toBeNull();
    expect(host.querySelector(`.fe-canvas [id="section-${id}"]`).textContent).toContain('New words here');
  });

  test('a second click on a question\'s hint edits its description, kept only where it differs from the slot\'s', () => {
    const cv = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'web/templates/canada_covid19/schema.yaml'), 'utf8'), 'schema.yaml');
    cv.extensions = { ...(cv.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19' } } } };
    const sent = [];
    mount({ schema: cv, text: null, initial: { variation: 'f' }, onChange: (name, f) => sent.push(f) });
    const id = 'specimen_collector_sample_id';
    const slotText = 'The user-defined name for the sample.';
    expect(host.querySelector(`.fe-canvas [data-element="${id}"] > .hint`).textContent).toContain(slotText);
    const theHint = () => host.querySelector(`.fe-canvas [data-element="${id}"] > .hint`);
    click(theHint());
    expect(shownId()).toBe(id);
    // Not in the side panel: it is edited on the form.
    expect([...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent)).not.toContain('Description');
    click(theHint());
    const ed = () => host.querySelector('.fe-canvas .fe-inline-editor .dh-html-editor');
    expect(ed().querySelector('.dh-html-editor-body').textContent).toContain(slotText); // starts with the slot's
    // Saved unchanged: nothing stored.
    click(ed().querySelector('[data-act="save"]'));
    expect(sent.at(-1)?.slots?.[id]?.description).toBeUndefined();
    click(theHint());
    act(() => { ed().querySelector('.dh-html-editor-body').innerHTML = '<p>Our own words</p>'; });
    click(ed().querySelector('[data-act="save"]'));
    expect(sent.at(-1).slots[id].description).toBe('<p>Our own words</p>');
    expect(theHint().textContent).toContain('Our own words');
    // Emptied: back to the slot's.
    click(theHint());
    act(() => { ed().querySelector('.dh-html-editor-body').innerHTML = ''; });
    click(ed().querySelector('[data-act="save"]'));
    expect(sent.at(-1).slots?.[id]?.description).toBeUndefined();
    expect(theHint().textContent).toContain(slotText);
  });

  test('a second click on a section\'s title edits just the title, as plain text', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const title = () => host.querySelector('.fe-canvas [id="section-section_1"] > .section-title');
    click(title());
    expect(host.querySelector('.fe-title-editor')).toBeNull();
    click(title()); // second click
    const box = host.querySelector('.fe-canvas .fe-title-editor');
    expect(box).toBeTruthy();
    expect(box.value).toBe('Preliminary Logic');
    expect(host.querySelector('.fe-inline-editor')).toBeNull(); // no html editor
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'Before you start');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(host.querySelector('.fe-title-editor')).toBeNull();
    expect(title().textContent).toBe('Before you start');
    const find = (list) => {
      for (const x of list ?? []) {
        if (x.name === 'section_1') return x;
        const k = find(x.sections);
        if (k) return k;
      }
      return null;
    };
    expect(find(sent.at(-1).bail_options.sections).title).toBe('Before you start');
    // Escape leaves it as it was.
    click(title());
    act(() => host.querySelector('.fe-title-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('.fe-title-editor')).toBeNull();
    expect(title().textContent).toBe('Before you start');
  });

  test('a section picked in the outline shows from its top; a question is centred', () => {
    mount();
    const calls = [];
    const was = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (o) { calls.push({ el: this, o }); };
    try {
      click([...host.querySelectorAll('.fe-outline .kind-section')].find((b) => b.title === 'section_2'));
      expect(calls.at(-1).el.id).toBe('section-section_2');
      expect(calls.at(-1).o.block).toBe('start');
      click([...host.querySelectorAll('.fe-outline .kind-question')][0]);
      expect(calls.at(-1).o.block).toBe('center');
    } finally {
      Element.prototype.scrollIntoView = was;
    }
  });

  test('a section\'s part cards open that part in Edit mode, and select it', () => {
    mount();
    const title = fresh().sections.find((x) => x.name === 'bail_form').title;
    const navButton = [...host.querySelectorAll('.fe-canvas .sidenav .nav-list button')].find((x) => x.textContent.includes(title));
    click(navButton);
    const card = host.querySelector('.fe-canvas .part-card[data-edit-nav="section_1"]');
    expect(card).toBeTruthy();
    click(card);
    expect(host.querySelector('.fe-inline-editor')).toBeNull();
    expect(host.querySelector('.fe-canvas [id="section-section_1"]')).toBeTruthy();
    expect(host.querySelector('.fe-canvas .part-card')).toBeNull();
    expect(shownId()).toBe('section_1');
  });

  test('the Required toggle on a question sets the form\'s own required, and only shows in Edit mode', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const q = () => host.querySelector('.fe-canvas [data-element="IDAU1OII"]');
    const toggle = () => q().querySelector('.prompt [data-edit-tool="required"]');
    expect(toggle().classList.contains('on')).toBe(false);
    click(toggle());
    expect(toggle().classList.contains('on')).toBe(true);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    // In Edit mode the red * is the schema's, so the form's setting doesn't add one.
    expect(q().querySelector('.prompt .required')).toBeNull();
    // The click toggles; it doesn't select the question, and the side panel has no Required box.
    expect(shownId()).toBeNull();
    click(q().querySelector('.prompt'));
    expect([...inspector().querySelectorAll('.fe-label')].some((l) => l.textContent === 'Required')).toBe(false);
    expect(sent.at(-1).bail_options.slots.IDAU1OII.required).toBe(true);
    click(toggle());
    expect(toggle().classList.contains('on')).toBe(false);
    click(button('Try it'));
    expect(host.querySelector('.fe-canvas [data-edit-tool]')).toBeNull();
  });

  test('R and the omit sign sit at the far right of a question\'s line; an omitted question stays editable, greyed', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const q = () => host.querySelector('.fe-canvas [data-element="IDAU1OII"]');
    const prompt = () => q().querySelector(':scope > .prompt');
    // R, then the omit sign, last on the line (after any help icons).
    const tools = prompt().lastElementChild;
    expect(tools.classList.contains('fe-q-tools')).toBe(true);
    expect([...tools.querySelectorAll('button')].map((b) => b.dataset.editTool)).toEqual(['required', 'omit']);
    expect(tools.querySelector('[data-edit-tool="required"]').textContent).toBe('R');
    click(tools.querySelector('[data-edit-tool="omit"]'));
    expect(sent.at(-1).bail_options.slots.IDAU1OII.omit).toBe(true);
    // Still drawn in Edit mode, greyed, and its wording can still be selected and edited.
    expect(q()).toBeTruthy();
    expect(prompt().querySelector('[data-edit-tool="omit"]').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.fe-canvas style').textContent).toContain('[data-element="IDAU1OII"]');
    click(prompt());
    expect(shownId()).toBe('IDAU1OII');
    expect([...inspector().querySelectorAll('.fe-label')].some((l) => l.textContent === 'Omit')).toBe(false);
    // Try it: the form leaves it out.
    click(button('Try it'));
    expect(q()).toBeNull();
    click(button('Edit'));
    click(q().querySelector(':scope > .prompt [data-edit-tool="omit"]'));
    expect(sent.at(-1).bail_options.slots.IDAU1OII?.omit).toBeFalsy();
  });

  test('a rule that refers to an omitted question is a form problem', () => {
    const t = fresh();
    const name = ruleGroups(t.rules)[0].rows[0].question;
    const broken = structuredClone(schema);
    const f = broken.extensions.forms.value.bail_options;
    f.slots[name] = { ...(f.slots[name] ?? {}), omit: true };
    mount({ schema: broken, text: null });
    click(host.querySelector('.fe-problems'));
    expect(host.querySelector('.fe-problem-list').textContent).toContain(`question "${name}" is omitted from the form`);
  });

  test('the form can leave a field the schema requires unanswered, and the grip sits before the question', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    const req = 'person';
    expect(fx.classes.Visit.attributes.person.required).toBe(true);
    const sent = [];
    mount({ schema: fx, text: null, initial: { variation: 'intake' }, onChange: (name, f) => sent.push({ [name]: f }) });
    const q = () => host.querySelector(`.fe-canvas [data-element="${req}"]`);
    const prompt = () => q().querySelector('.prompt');
    expect(prompt().firstElementChild.getAttribute('data-edit-tool')).toBe('drag');
    const toggle = () => prompt().querySelector('[data-edit-tool="required"]');
    expect(toggle().classList.contains('on')).toBe(true); // starts as the schema has it
    expect(prompt().querySelector('.required')).toBeTruthy();
    click(toggle());
    expect(toggle().classList.contains('on')).toBe(false);
    expect(prompt().querySelector('.required')).toBeTruthy(); // the schema's * stays
    expect(sent.at(-1).intake.slots[req].required).toBe(false);
    // Try it: the form no longer marks or requires it.
    click(button('Try it'));
    expect(host.querySelector(`.fe-canvas [data-element="${req}"] .prompt .required`)).toBeNull();
    click(button('Edit'));
    click(toggle());
    expect(sent.at(-1).intake.slots?.[req]?.required).toBeUndefined(); // same as the schema: not stored
  });

  test('dragging a question onto another question\'s choice embeds it there; onto its section takes it out', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const fire = (el, type) => act(() => { el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })); });
    const grip = host.querySelector('.fe-canvas [data-element="IDAU1OII"] [data-edit-tool="drag"]');
    expect(grip.getAttribute('draggable')).toBe('true');
    fire(grip, 'dragstart');
    const choice = host.querySelector('.fe-canvas [id="c-IDANSKAI=yes"]');
    expect(choice).toBeTruthy();
    fire(choice, 'dragover');
    fire(choice, 'drop');
    expect(sent.at(-1).bail_options.slots.IDAU1OII.follows).toBe('IDANSKAI=yes');
    // It now shows under that choice.
    expect(host.querySelector('.fe-canvas [data-element="IDANSKAI"] .followups [data-element="IDAU1OII"]')).toBeTruthy();
    // Into its own follow-up would loop: refused.
    fire(host.querySelector('.fe-canvas [data-element="IDANSKAI"] > .prompt [data-edit-tool="drag"]'), 'dragstart');
    fire(host.querySelector('.fe-canvas [id="c-IDAU1OII=yes"]'), 'drop');
    expect(sent.at(-1).bail_options.slots.IDANSKAI?.follows ?? '').toBe('');
    // Dragged onto its section, it is no longer embedded.
    fire(host.querySelector('.fe-canvas [data-element="IDAU1OII"] [data-edit-tool="drag"]'), 'dragstart');
    fire(host.querySelector('.fe-canvas [id="section-section_1"] .section-title'), 'drop');
    expect(sent.at(-1).bail_options.slots.IDAU1OII?.follows ?? '').toBe('');
  });

  test('the side panel header shows the title or wording, then the id; fields have ? help', () => {
    mount();
    click(host.querySelector('.fe-canvas [id="section-section_1"] .section-title'));
    expect(inspector().querySelector('input.fe-head-title').value).toBe('Preliminary Logic');
    expect(shownId()).toBe('section_1');
    // Title and name aren't repeated as fields; the type pulldown is on one line with its name.
    const labels = [...inspector().querySelectorAll('.fe-panel .fe-label')].map((l) => l.firstChild.textContent);
    expect(labels).not.toContain('Title');
    expect(labels).not.toContain('Name');
    const type = [...inspector().querySelectorAll('.fe-field.fe-inline')].find((f) => f.textContent.startsWith('Type'));
    expect(type.querySelector('select')).toBeTruthy();
    // Every field has its "?" from the Form tab's schema.
    const fields = [...inspector().querySelectorAll('.fe-panel:first-of-type .fe-field')];
    expect(fields.length).toBeGreaterThan(2);
    for (const f of fields) expect(f.querySelector('.fe-q')).toBeTruthy();
    // The "?" is the last thing on its line, at the far right.
    expect(type.lastElementChild.classList.contains('fe-help-q')).toBe(true);
    click(type.querySelector('.fe-q'));
    expect(type.querySelector('.fe-help-pop').textContent.length).toBeGreaterThan(10);
    // A question shows its (shortened) wording, its id below.
    click(host.querySelector('.fe-canvas [data-element="IDAQ14HD"] .prompt'));
    expect(inspector().querySelector('.fe-head-title').textContent).toMatch(/^Are you seeking a publication ban/);
    // The kind comes first, in bold, then the wording; the id in brackets below.
    expect(inspector().querySelector('.fe-head-line').textContent).toMatch(/^Question:Are you seeking/);
    expect(inspector().querySelector('.fe-head-id').textContent).toBe('(IDAQ14HD)');
    expect(shownId()).toBe('IDAQ14HD');
  });

  test('the side panel shows only the settings that apply to the question\'s kind of answer', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const labels = (id) => {
      click(host.querySelector(`.fe-canvas [data-element="${id}"] > .prompt`));
      expect(shownId()).toBe(id);
      return [...inspector().querySelectorAll('.fe-panel .fe-label')].map((l) => l.textContent);
    };
    // A typed answer: a placeholder, no UX input, Finish button or start pick.
    const notes = labels('notes');
    expect(notes).toContain('Placeholder');
    for (const x of ['Rows', 'Columns']) expect(notes).toContain(x); // the box's size
    // Whole numbers, 1 to 20 rows and 1 to 120 columns; one beyond is brought to the limit.
    const sizeBox = (label) => [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector('.fe-label')?.textContent === label).querySelector('input.fe-number');
    expect([sizeBox('Rows').min, sizeBox('Rows').max, sizeBox('Columns').min, sizeBox('Columns').max]).toEqual(['1', '20', '1', '120']);
    act(() => {
      const box = sizeBox('Columns');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, '400');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { sizeBox('Columns').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(sizeBox('Columns').value).toBe('120');
    for (const x of ['UX input', 'Finish button', 'Selected at start']) expect(notes).not.toContain(x);
    // One answer from a menu: UX input, no placeholder or Finish button.
    const smoker = labels('smoker');
    expect(smoker).toContain('UX input');
    for (const x of ['Placeholder', 'Finish button', 'Rows', 'Columns']) expect(smoker).not.toContain(x);
    // Several answers from a menu: Finish button too.
    expect(labels('symptoms')).toContain('Finish button');
    // A date with a menu of missing-value codes: UX input for the menu, no placeholder.
    const date = labels('missing_date');
    expect(date).toContain('UX input');
    expect(date).not.toContain('Placeholder');
    // A date's box has a width, not lines.
    expect(date).toContain('Columns');
    expect(date).not.toContain('Rows');
  });

  test('with Guidance icons on, a question with comments has a "?" that shows them, in Edit mode too', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    const cl = fx.extensions.forms.value.intake.class;
    fx.classes[cl].attributes.person.comments = ['Give the name as on an ID card.', 'Leave out titles.'];
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const q = () => host.querySelector('.fe-canvas [data-element="person"]');
    expect(q().querySelector('.guidance-btn')).toBeNull();
    // Form details: the form's own settings, by a click on its title in the outline.
    click(host.querySelector('.fe-outline .fe-node.kind-form'));
    const tick = [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector('.fe-label')?.textContent === 'Guidance icons').querySelector('input');
    act(() => tick.click());
    const btn = q().querySelector(':scope > .prompt > .guidance-btn');
    expect(btn).toBeTruthy();
    // Only where there is guidance.
    expect(host.querySelectorAll('.fe-canvas .guidance-btn')).toHaveLength(1);
    const before = shownId();
    click(btn);
    const dlg = [...document.querySelectorAll("dialog.doc-dialog")].find((d) => d.textContent.includes("Guidance:"));
    expect(dlg.textContent).toContain('Give the name as on an ID card.');
    expect(dlg.textContent).toContain('Leave out titles.');
    expect(shownId()).toBe(before);
  });

  test('Edit mode leaves out the "required questions are not answered yet" line; Try it shows it', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const said = () => host.querySelector('.fe-canvas').textContent.includes('not answered yet');
    expect(said()).toBe(false);
    click(button('Try it'));
    expect(said()).toBe(true);
  });

  test('only a question with a menu shows Omitted choices in its panel', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const labels = () => [...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent);
    const qs = [...host.querySelectorAll('.fe-canvas .element.question[data-element]')];
    const withMenu = qs.find((q) => q.querySelector(':scope > .answer [id^="c-"]')).getAttribute('data-element');
    const typed = qs.find((q) => !q.className.includes('kind-enum')).getAttribute('data-element');
    click(host.querySelector(`.fe-canvas [data-element="${withMenu}"] > .prompt`));
    expect(labels()).toContain('Omitted choices');
    click(host.querySelector(`.fe-canvas [data-element="${typed}"] > .prompt`));
    expect(labels()).not.toContain('Omitted choices');
  });

  test('a menu value\'s panel has Omit (for its question alone) and no Ordered scale', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const id = 'IDANSKAI=yes';
    click(host.querySelector(`.fe-canvas [id="c-${id}"]`));
    expect(shownId()).toBe(id);
    const labels = () => [...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent);
    expect(labels()).not.toContain('Ordered scale');
    expect(labels()).toContain('Omit');
    expect(labels().indexOf('Hint')).toBe(labels().findIndex((l) => l.startsWith('Initially')) + 1);
    // The Hint box sits on its name's line.
    const hint = [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector(':scope > .fe-label')?.textContent === 'Hint');
    expect(hint.classList.contains('fe-inline')).toBe(true);
    expect(hint.querySelector(':scope > .fe-control > .fe-html')).toBeTruthy();
    // Selected at start shows (and switches) the question's own start-up pick of this value.
    const field = (name) => [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector('.fe-label')?.textContent === name);
    expect(field('Selected at start').textContent).toContain('No');
    act(() => field('Selected at start').querySelector('input').click());
    expect(field('Selected at start').querySelector('input').checked).toBe(true);
    expect(field('Selected at start').textContent).toContain('Yes');
    act(() => field('Selected at start').querySelector('input').click());
    expect(field('Selected at start').textContent).toContain('No');
    const tick = () => [...inspector().querySelectorAll('.fe-field')].find((f) => f.querySelector('.fe-label')?.textContent === 'Omit').querySelector('input');
    act(() => tick().click());
    expect(sent.at(-1).bail_options.slots.IDANSKAI.values.yes.omit).toBe(true);
    // Still on the form in Edit mode, struck through.
    expect(host.querySelector(`.fe-canvas [id="c-${id}"]`)).toBeTruthy();
    expect(host.querySelector('.fe-canvas style').textContent).toContain(`[id="c-${id}"]`);
    act(() => tick().click());
    expect(sent.at(-1).bail_options.slots.IDANSKAI?.values?.yes?.omit).toBeUndefined();
  });

  test('a drag on the form leaves the other questions as they are, and scrolls the form near its top or bottom edge', () => {
    mount();
    const canvas = host.querySelector('.fe-canvas');
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    canvas.getBoundingClientRect = () => ({ top: 100, bottom: 600, height: 500, left: 0, right: 800, width: 800 });
    fire(canvas.querySelector('[data-element="IDAMNPAI"] > .prompt [data-edit-tool="drag"]'), 'dragstart');
    expect(canvas.hasAttribute('data-dragging')).toBe(false);
    act(() => { canvas.scrollTop = 300; });
    // Near the bottom edge: down; the nearer the edge, the faster.
    fire(canvas, 'dragover', { clientY: 540 });
    const down1 = canvas.scrollTop - 300;
    expect(down1).toBeGreaterThan(0);
    const before = canvas.scrollTop;
    fire(canvas, 'dragover', { clientY: 598 });
    expect(canvas.scrollTop - before).toBeGreaterThan(down1);
    // Slowly: a few pixels a step at most.
    expect(canvas.scrollTop - before).toBeLessThanOrEqual(5);
    // Near the top edge: up. In the middle: still.
    const mid = canvas.scrollTop;
    fire(canvas, 'dragover', { clientY: 350 });
    expect(canvas.scrollTop).toBe(mid);
    fire(canvas, 'dragover', { clientY: 105 });
    expect(canvas.scrollTop).toBeLessThan(mid);
  });

  test('an embedded question\'s panel says where it sits in one read-only line; others say nothing', () => {
    mount();
    const qs = () => host.querySelector('.fe-canvas');
    const labels = () => [...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent);
    click(qs().querySelector('[data-element="IDAQ14HD"]'));
    expect(labels()).not.toContain('Embedded after:');
    expect(labels()).not.toContain('Embedded in question');
    // One that follows IDA5J0HE=yes.
    const name = Object.entries(form.slots).find(([, v]) => v.follows === 'IDA5J0HE=yes')[0];
    click(qs().querySelector(`[data-element="${name}"]`));
    expect(labels()).toContain('Embedded after:');
    expect(labels()).not.toContain('Embedded after choice');
    const line = inspector().querySelector('.fe-embedded-in');
    expect(line.textContent).toMatch(/^IDA5J0HE: .*:yes$/);
    expect(line.textContent).not.toMatch(/after the choice/);
    expect(line.closest('.fe-field').querySelector('select, input')).toBeNull();
    // The choice is a link too: it selects that choice.
    click(line.querySelectorAll('button.link')[1]);
    expect(shownId()).toBe('IDA5J0HE=yes');
    click(qs().querySelector(`[data-element="${name}"]`));
    click(inspector().querySelector('.fe-embedded-in button.link'));
    expect(inspector().querySelector('.fe-head-id').textContent).toContain('IDA5J0HE');
  });

  test('a question\'s help messages are linked in one place: the Messages section', () => {
    mount();
    click(host.querySelector('.fe-canvas [data-element="IDAQ14HD"]'));
    const labels = [...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent);
    expect(labels).not.toContain('Link to info/advice/alert/document');
    const link = inspector().querySelector('.fe-link-message select');
    expect(link.options[0].textContent).toBe('Link to info/advice/alert/document…');
    expect(inspector().querySelector('.fe-link-message .fe-row').textContent).toMatch(/or make a new/);
  });

  test('a text block\'s or reference\'s side panel has none of a question\'s answer settings', () => {
    mount();
    const t = fresh();
    for (const kind of ['text', 'reference']) {
      const name = t.items.find((r) => r.kind === kind && r.name)?.name;
      if (!name) continue;
      click(host.querySelector(`.fe-canvas [data-element="${name}"]`));
      expect(shownId()).toBe(name);
      const labels = [...inspector().querySelectorAll('.fe-panel .fe-label')].map((l) => l.textContent);
      for (const x of ['Selected at start', 'Placeholder', 'Rows', 'Columns', 'UX input', 'Finish button']) expect(labels).not.toContain(x);
    }
  });

  test('dragged over a question with a pulldown, only the pulldown box itself asks which answer', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    fx.extensions.forms.value.intake.choices_as = 'menu'; // every menu a pulldown
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const fire = (el, type) => act(() => { el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })); });
    const target = host.querySelector('.fe-canvas [data-element="satisfaction"]');
    const other = [...target.closest('section').querySelectorAll('.element.question[data-element]')]
      .find((q) => q !== target && !q.contains(target) && !target.contains(q) && q.querySelector(':scope > .prompt [data-edit-tool="drag"]'));
    expect(other).toBeTruthy();
    fire(other.querySelector(':scope > .prompt [data-edit-tool="drag"]'), 'dragstart');
    // Over the answer area beside the pulldown: nothing (reordering is the outline's).
    fire(target.querySelector(':scope > .answer'), 'dragover');
    expect(host.querySelector('.fe-canvas .fe-drop-label')).toBeNull();
    // Over the pulldown box: embed, asking which answer.
    fire(target.querySelector(':scope > .answer .editor-field.kind-select'), 'dragover');
    expect(host.querySelector('.fe-canvas .fe-drop-label').textContent).toMatch(/after an answer of satisfaction$/);
    // Nothing opens while dragging.
    expect(host.querySelector('.fe-canvas .editor-field.editing')).toBeNull();
  });

  test('in Edit mode a pick from a pulldown selects that value to edit, and the answer stays empty', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    const f = fx.extensions.forms.value.intake;
    f.choices_as = 'menu'; // every menu a pulldown
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const field = host.querySelector('.fe-canvas [data-element="satisfaction"] [data-edit-menu="satisfaction"]');
    expect(field).toBeTruthy();
    click(field);
    const options = [...document.querySelectorAll('.dhg-option:not(.dhg-optgroup)')];
    expect(options.length).toBeGreaterThan(1);
    const value = options[1].title.includes('[stored as: ') ? options[1].title.split('[stored as: ')[1].slice(0, -1) : options[1].textContent;
    click(options[1]);
    expect(shownId()).toBe(`satisfaction=${value}`);
    expect(inspector().querySelector('.fe-head-kind').textContent).toBe('Menu value:');
    // Not answered: the pulldown still reads as empty.
    expect(host.querySelector('.fe-canvas [data-edit-menu="satisfaction"] .value')).toBeNull();
  });

  test('in Edit mode each pick from a pick-any pulldown shows that value in the side panel at once', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    fx.extensions.forms.value.intake.choices_as = 'menu'; // every menu a pulldown
    mount({ schema: fx, text: null, initial: { variation: 'intake' } });
    const field = host.querySelector('.fe-canvas [data-element="symptoms"] [data-edit-menu="symptoms"]');
    expect(field).toBeTruthy();
    click(field);
    const options = () => [...document.querySelectorAll('.dhg-option:not(.dhg-optgroup)')];
    const key = (o) => (o.title.includes('[stored as: ') ? o.title.split('[stored as: ')[1].slice(0, -1) : (o.title || o.textContent).replace(/^[☐☑]\s*/, ''));
    expect(options().length).toBeGreaterThan(1);
    const [first, second] = options().map(key);
    click(options()[0]);
    expect(shownId()).toBe(`symptoms=${first}`);
    // The menu is still open; the next pick shows its value.
    click(options().find((o) => key(o) === second));
    expect(shownId()).toBe(`symptoms=${second}`);
    expect(inspector().textContent).toMatch(/Omit/);
  });

  test('a second click on the form\'s title edits it as plain text, not in the html editor', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const title = () => host.querySelector('.fe-canvas .form-title[data-edit-id]');
    click(title());
    click(title());
    expect(host.querySelector('.dh-html-editor')).toBeNull();
    const box = host.querySelector('.fe-canvas input.fe-title-editor');
    expect(box.getAttribute('aria-label')).toBe('Form title');
    act(() => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(box, 'Bail <Options>');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(sent.at(-1).bail_options.title).toBe('Bail <Options>');
    expect(title().textContent).toBe('Bail <Options>');
  });

  test('a renamable id in the side panel\'s header is as wide as the id, so it shows in full', () => {
    mount();
    click([...host.querySelectorAll('.fe-outline .fe-node.kind-section')].find((n) => n.title === 'section_1'));
    const box = inspector().querySelector('.fe-head-id .fe-id-input');
    expect(box.value).toBe('section_1');
    expect(box.style.width).toBe(`${'section_1'.length + 2}ch`);
  });

  test('the outline moves text blocks and sections by drag and drop, and has no up and down arrows', () => {
    mount();
    expect(button('↑', host.querySelector('.fe-outline'))).toBeUndefined();
    expect(button('↓', host.querySelector('.fe-outline'))).toBeUndefined();
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    const nodes = (kind) => [...host.querySelectorAll(`.fe-outline .fe-node.kind-${kind}`)];
    const box = (el) => { el.getBoundingClientRect = () => ({ top: 100, height: 20, left: 0, width: 200, bottom: 120, right: 200 }); return el; };
    // A text block, after the next row of its section.
    const t = fresh();
    const text = t.items.find((r) => r.kind === 'text');
    const sameSection = t.items.filter((r) => r.section === text.section && r.name !== text.name && !r.follows);
    const target = sameSection[sameSection.length - 1];
    const node = (name) => [...host.querySelectorAll('.fe-outline .fe-node')].find((n) => n.title.startsWith(`${name}:`) || n.title === name);
    fire(node(text.name), 'dragstart');
    fire(box(node(target.name)), 'drop', { clientY: 115 });
    const order = () => [...host.querySelectorAll('.fe-outline .fe-node')].map((n) => n.title.split(':')[0]);
    expect(order().indexOf(text.name)).toBe(order().indexOf(target.name) + 1);
    // Into another section: onto that section's node, first in it.
    const other = t.sections.find((x) => x.name !== text.section && x.name);
    fire(node(text.name), 'dragstart');
    const secNode = nodes('section').find((n) => n.title === other.name);
    fire(box(secNode), 'dragover', { clientY: 105 });
    expect(secNode.closest('li').className).toBe('drop-into');
    fire(box(secNode), 'drop', { clientY: 105 });
    const firstIn = secNode.closest('li').querySelector(':scope > ul > li > .fe-node');
    expect(firstIn.title.split(':')[0]).toBe(text.name);
    // Remove is in the side panel of a text block (the outline has none).
    expect(button('Remove', host.querySelector('.fe-outline'))).toBeUndefined();
    click(node(text.name));
    click(button('Remove text block', inspector()));
    expect(node(text.name)).toBeUndefined();
    // A section with questions can't be removed: its button is greyed.
    click(nodes('section').find((n) => n.title === 'section_1'));
    expect(button('Remove section', inspector()).disabled).toBe(true);
    // A section, before another with the same parent.
    const tops = nodes('section').filter((n) => n.closest('ul').parentElement.closest('li') === null || !n.closest('ul').closest('li').querySelector(':scope > .fe-node.kind-section'));
    const [s1, s2] = tops.map((n) => n.title);
    if (s1 && s2) {
      fire(node(s2), 'dragstart');
      fire(box(node(s1)), 'drop', { clientY: 102 });
      const secs = nodes('section').map((n) => n.title);
      expect(secs.indexOf(s2)).toBeLessThan(secs.indexOf(s1));
    }
  });

  test('a section\'s Reset question order puts its questions back in the schema\'s order', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const t = fresh();
    const [a, b2] = t.items.filter((r) => r.section === 'section_1' && r.kind === 'question' && !r.follows).map((r) => r.name);
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    const row = (id) => [...host.querySelectorAll('.fe-outline .fe-node')].find((n) => n.textContent.startsWith(`Q${id}`));
    const sec = () => [...host.querySelectorAll('.fe-outline .fe-node.kind-section')].find((n) => n.title === 'section_1');
    click(sec());
    const reset = () => button('Reset question order', inspector());
    fire(row(a), 'dragstart');
    row(b2).getBoundingClientRect = () => ({ top: 100, height: 20, left: 0, width: 200, bottom: 120, right: 200 });
    fire(row(b2), 'drop', { clientY: 115 });
    click(sec());
    expect(reset().disabled).toBe(false);
    click(reset());
    expect(reset().disabled).toBe(true);
    const find = (list) => { for (const x of list ?? []) { if (x.name === 'section_1') return x; const k = find(x.sections); if (k) return k; } return null; };
    const items = find(sent.at(-1).bail_options.sections).items;
    const order = Object.keys(schema.classes[cls].attributes);
    const qs = items.filter((n) => order.includes(n));
    expect(qs).toEqual([...qs].sort((x, y) => order.indexOf(x) - order.indexOf(y)));
  });

  test('the outline reorders questions by drag and drop, and the form follows', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const t = fresh();
    const [a, b2] = t.items.filter((r) => r.section === 'section_1' && r.kind === 'question' && !r.follows).map((r) => r.name);
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    const row = (id) => [...host.querySelectorAll('.fe-outline .fe-node')].find((n) => n.textContent.startsWith(`Q${id}`));
    fire(row(a), 'dragstart');
    const target = row(b2);
    target.getBoundingClientRect = () => ({ top: 100, height: 20, left: 0, width: 200, bottom: 120, right: 200 });
    fire(target, 'dragover', { clientY: 115 });
    expect(target.closest('li').className).toBe('drop-after');
    fire(target, 'drop', { clientY: 115 });
    expect(host.querySelector('.fe-outline li.drop-after')).toBeNull();
    const find = (list) => { for (const x of list ?? []) { if (x.name === 'section_1') return x; const k = find(x.sections); if (k) return k; } return null; };
    const items = find(sent.at(-1).bail_options.sections).items;
    expect(items.indexOf(a)).toBe(items.indexOf(b2) + 1);
    // The form shows the new order.
    const onForm = [...host.querySelectorAll('.fe-canvas .element.question[data-element]')].map((x) => x.getAttribute('data-element'));
    expect(onForm.indexOf(a)).toBeGreaterThan(onForm.indexOf(b2));
    // Not across sections.
    const other = t.items.find((r) => r.kind === 'question' && r.section && r.section !== 'section_1' && !r.follows).name;
    fire(row(a), 'dragstart');
    fire(row(other), 'dragover', { clientY: 0 });
    expect(host.querySelector('.fe-outline li[class^="drop-"]')).toBeNull();
  });

  test('in the outline a question can go before or after a text block of its section', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const t = fresh();
    // (Not the form's status question, whose side panel lists dozens of rules and is slow here.)
    const isQ = (r, sec) => r.section === sec && r.kind === 'question' && !r.follows && r.name !== 'status';
    const text = t.items.find((r) => r.kind === 'text' && t.items.some((q) => isQ(q, r.section)));
    expect(text).toBeTruthy();
    const qs = t.items.filter((r) => isQ(r, text.section)).map((r) => r.name);
    const q = qs[qs.length - 1];
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    const node = (name) => [...host.querySelectorAll('.fe-outline .fe-node')].find((n) => n.title.startsWith(`${name}:`) || n.title === name);
    fire(node(q), 'dragstart');
    const target = node(text.name);
    target.getBoundingClientRect = () => ({ top: 100, height: 20, left: 0, width: 200, bottom: 120, right: 200 });
    fire(target, 'dragover', { clientY: 102 });
    expect(target.closest('li').className).toBe('drop-before');
    fire(target, 'drop', { clientY: 102 });
    const find = (list) => { for (const x of list ?? []) { if (x.name === text.section) return x; const k = find(x.sections); if (k) return k; } return null; };
    const items = find(sent.at(-1).bail_options.sections).items.map((it) => (typeof it === 'string' ? it : it.name ?? it.reference?.name));
    const ti = items.indexOf(text.name);
    expect(ti).toBeGreaterThan(0);
    expect(items.indexOf(q)).toBe(ti - 1);
    // Not beside a text block of another section.
    const otherText = t.items.find((r) => r.kind === 'text' && r.section !== text.section);
    if (otherText) {
      fire(node(q), 'dragstart');
      fire(node(otherText.name), 'dragover', { clientY: 0 });
      expect(host.querySelector('.fe-outline li[class^="drop-"]')).toBeNull();
    }
  });

  test('a section picked in the form\'s own Sections menu also shows in the side panel', () => {
    mount();
    const title = fresh().sections.find((x) => x.name === 'section_1').title;
    const btn = [...host.querySelectorAll('.fe-canvas .sidenav .nav-list button')].find((b) => b.textContent.trim() === title);
    expect(btn).toBeTruthy();
    expect(inspector().textContent).not.toMatch(/section_1/);
    click(btn);
    expect(btn.classList.contains('active')).toBe(true);
    expect(inspector().textContent).toMatch(/section_1/);
  });

  test('in a list of choices, an embedded question shows right under the choice it follows', () => {
    mount();
    const t = fresh();
    const rows = t.items.filter((r) => r.kind === 'question' && r.follows && r.follows_value);
    let checked = 0;
    for (const r of rows) {
      const opt = host.querySelector(`.fe-canvas [id="c-${r.follows}=${r.follows_value}"]`)?.closest('.option');
      const el = host.querySelector(`.fe-canvas [data-element="${r.name}"]`);
      if (!opt || !el || !opt.closest('.options') || opt.closest('.options.inline')) continue;
      // The follow-ups' box comes next after its option, inside the same list.
      let next = opt.nextElementSibling;
      while (next && !next.classList.contains('followups') && !next.classList.contains('option')) next = next.nextElementSibling;
      expect(next?.classList.contains('followups')).toBe(true);
      expect(next.contains(el)).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  test('dropped on another question on the form (not a choice), a question stays where it is: the outline reorders', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const t = fresh();
    const [a, b2] = t.items.filter((r) => r.section === 'section_1' && r.kind === 'question' && !r.follows).map((r) => r.name);
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    fire(host.querySelector(`.fe-canvas [data-element="${a}"] [data-edit-tool="drag"]`), 'dragstart');
    const target = host.querySelector(`.fe-canvas [data-element="${b2}"] > .prompt`);
    fire(target, 'dragover', { clientY: 180 });
    expect(host.querySelector('.fe-canvas .fe-drop-line')).toBeNull();
    fire(target, 'drop', { clientY: 180 });
    expect(sent).toHaveLength(0);
  });

  test('embedded questions under one choice show in the order the outline gives them', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    const fire = (el, type, init = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
    const t = fresh();
    // Two questions embedded under the same choice.
    const byChoice = new Map();
    for (const r of t.items) if (r.kind === 'question' && r.follows) {
      const k = `${r.follows}=${r.follows_value}`;
      byChoice.set(k, [...(byChoice.get(k) ?? []), r.name]);
    }
    const [choice, kids] = [...byChoice].find(([, v]) => v.length >= 2) ?? [];
    expect(kids).toBeTruthy();
    const [x, y] = kids;
    const row = (id) => [...host.querySelectorAll('.fe-outline .fe-node')].find((n) => n.title.startsWith(`${id}:`));
    fire(row(y), 'dragstart');
    row(x).getBoundingClientRect = () => ({ top: 100, height: 20, left: 0, width: 200, bottom: 120, right: 200 });
    fire(row(x), 'drop', { clientY: 102 });
    // Saved in the new order, and the form shows them so (under the choice, Show all draws them).
    const keys = Object.keys(sent.at(-1).bail_options.slots);
    expect(keys.indexOf(y)).toBeLessThan(keys.indexOf(x));
    const shown = [...host.querySelectorAll('.fe-canvas .element.question[data-element]')].map((e) => e.getAttribute('data-element'));
    if (shown.includes(x) && shown.includes(y)) expect(shown.indexOf(y)).toBeLessThan(shown.indexOf(x));
    expect(choice).toBeTruthy();
  });

  test('typing in a text box in Edit mode sets the question\'s placeholder', () => {
    const fx = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8'), 'fixture.yaml');
    const sent = [];
    mount({ schema: fx, text: null, initial: { variation: 'intake' }, onChange: (name, f) => sent.push({ [name]: f }) });
    const box = () => host.querySelector('.fe-canvas [data-edit-placeholder="notes"]');
    expect(box()).toBeTruthy();
    click(box());
    expect(shownId()).toBe('notes');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box(), 'e.g. arrived late');
      box().dispatchEvent(new Event('input', { bubbles: true }));
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(sent.at(-1).intake.slots.notes.placeholder).toBe('e.g. arrived late');
    // Shown greyed in the now empty box, as respondents will see it.
    expect(box().value).toBe('');
    expect(box().getAttribute('placeholder')).toBe('e.g. arrived late');
  });

  test('Help shows the authors\' guide, with why a form can change Required', () => {
    mount();
    click(button('Help'));
    const dlg = host.querySelector('.fe-help');
    expect(dlg.textContent).toContain('Why a form can change Required');
    expect(dlg.textContent).toContain('archaic data');
    click(button('Close', dlg));
    expect(host.querySelector('.fe-help')).toBeNull();
  });

  test('a click on the form\'s title shows the form\'s own settings', () => {
    const sent = [];
    mount({ onChange: (name, f) => sent.push({ [name]: f }) });
    click(host.querySelector('.fe-canvas [data-edit-id="#form"]'));
    expect(inspector().querySelector('.fe-head-kind').textContent).toBe('Form:');
    expect(inspector().querySelector('input.fe-head-title').value).toBe(form.title);
    const labels = [...inspector().querySelectorAll('.fe-label')].map((l) => l.textContent.replace('?', ''));
    expect(labels).toEqual(expect.arrayContaining(['Version', 'Choices as', 'Randomize questions']));
    const version = [...inspector().querySelectorAll('.fe-field')].find((f) => f.textContent.startsWith('Version')).querySelector('input');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(version, '9');
      version.dispatchEvent(new Event('input', { bubbles: true }));
      version.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(sent.at(-1).bail_options.version).toBe('9');
    // The outline lists the form first.
    expect(host.querySelector('.fe-outline .kind-form').textContent).toContain(form.title);
  });

  test('the left panel lists all rules and messages; each opens in the side panel', () => {
    mount();
    click(host.querySelector('.fe-tabs [role="tab"]:nth-child(2)'));
    const rules = [...host.querySelectorAll('.fe-outline .kind-rule')];
    expect(rules.length).toBe(ruleGroups(fresh().rules).filter((g) => g.rows[0].name !== 'or').length);
    click(rules[0]);
    expect(inspector().querySelector('.fe-head-kind').textContent).toBe('Rule:');
    // Already shown on its own: Expand is greyed.
    expect(button('Expand', inspector()).disabled).toBe(true);
    expect(inspector().textContent).toContain('Triggers');
    click(button('+ Rule'));
    expect(host.querySelectorAll('.fe-outline .kind-rule').length).toBe(rules.length + 1);
    expect(inspector().querySelector('.fe-head-kind').textContent).toBe('Rule:');
    click(host.querySelector('.fe-tabs [role="tab"]:nth-child(3)'));
    const groups = [...host.querySelectorAll('.fe-outline .fe-list-group')].map((g) => g.textContent);
    expect(groups[0]).toBe('Info');
    const before = host.querySelectorAll('.fe-outline .kind-message').length;
    click(button('+ Message'));
    expect(host.querySelectorAll('.fe-outline .kind-message').length).toBe(before + 1);
    expect(inspector().querySelector('.fe-head-kind').textContent).toBe('Message:');
  });

  test('the problem list holds the table checks; a click selects what is wrong', () => {
    const broken = structuredClone(schema);
    const f = broken.extensions.forms.value.bail_options;
    f.slots.IDAQ14HD = { ...(f.slots.IDAQ14HD ?? {}), help: ['no_such_message'] };
    mount({ schema: broken, text: null });
    expect(host.querySelector('.fe-problems').textContent).toMatch(/\d+ form problems?/);
    click(host.querySelector('.fe-problems'));
    const link = [...host.querySelectorAll('.fe-problem-list button.link')].find((b) => b.textContent.includes('no_such_message'));
    expect(link).toBeTruthy();
    click(link);
    expect(shownId()).toBe('IDAQ14HD');
  });

  test('translations made in the Translations tab reach the editor, so its next edit keeps them', () => {
    let send = null;
    const sent = [];
    const remote = { onState: () => {}, subscribe: (fn) => { send = fn; return () => { send = null; }; } };
    mount({ embedded: true, remote, onChange: (name, f) => sent.push(f) });
    const locales = { fr: { parts: { section_1: { title: 'Partie un' } } } };
    act(() => send('locales', { name: 'bail_options', locales }));
    // An edit after that sends the form with those translations, not the older ones.
    click(host.querySelector('.fe-canvas [data-element="IDAU1OII"] [data-edit-tool="required"]'));
    expect(sent.at(-1).locales).toEqual(locales);
    // Another form's translations are not taken.
    act(() => send('locales', { name: 'other_form', locales: { de: {} } }));
    click(host.querySelector('.fe-canvas [data-element="IDAU1OII"] [data-edit-tool="required"]'));
    expect(sent.at(-1).locales).toEqual(locales);
  });

  test('in the Form tab, the tab\'s bar holds its controls: no bar of its own', () => {
    const states = [];
    let send = null;
    const remote = { onState: (st) => states.push(st), subscribe: (fn) => { send = fn; return () => { send = null; }; } };
    mount({ embedded: true, remote, onChange: () => {} });
    expect(host.querySelector('.fe-bar')).toBeNull();
    expect(states.at(-1)).toMatchObject({ canUndo: false, canRedo: false });
    // Every part shown, follow-ups too.
    expect(host.querySelector('.fe-canvas [data-element="s1_yp_release"]')).toBeTruthy();
    // An edit can be undone from the bar.
    click(host.querySelector('.fe-canvas [data-element="IDAU1OII"] [data-edit-tool="required"]'));
    expect(states.at(-1).canUndo).toBe(true);
    act(() => send('undo'));
    expect(states.at(-1)).toMatchObject({ canUndo: false, canRedo: true });
    act(() => send('problems'));
    expect(states.at(-1).problemsOpen).toBe(true);
    // The tab can ask for a part to be shown, as for a problem in a table that is switched off.
    act(() => send('select', 'IDAU1OII'));
    expect(shownId()).toBe('IDAU1OII');
  });

  test('embedded in the Form tab, it has no form menu, saving or help of its own', () => {
    mount({ embedded: true, onChange: () => {} });
    expect(host.querySelector('.fe-app.fe-embedded')).toBeTruthy();
    expect(host.querySelector('.fe-bar select')).toBeNull();
    expect(button('Download schema')).toBeUndefined();
    expect(button('Help')).toBeUndefined();
    expect(button('Try it')).toBeTruthy();
  });

  test('Pick sets a field from the next click on the form, and Undo takes it back', () => {
    mount();
    click(host.querySelector('.fe-canvas [data-element="IDAMNPAI"]'));
    const rulesBefore = ruleGroups(fresh().rules).length;
    click(button('+ New rule'));
    // On the heading's line; no "Testing it" sub-heading, each card says how it touches the question.
    expect(button('+ New rule').closest('.fe-panel-head').querySelector('h3').textContent).toBe('Rules about it');
    expect(inspector().querySelector('h4')).toBeNull();
    const card = [...inspector().querySelectorAll('.fe-rule')].pop();
    expect(card.querySelector('.fe-rule-role').textContent).toBe('This rule tests it.');
    expect(button('Expand', card).disabled).toBe(false);
    // A new rule's Then part: one empty line (action, target, Pick, help) and "+ Add action".
    const lines = () => [...[...inspector().querySelectorAll('.fe-rule')].pop().querySelectorAll('.fe-action')];
    expect(lines()).toHaveLength(1);
    expect(lines()[0].querySelector('select').value).toBe('show');
    click(button('Pick', lines()[0]));
    expect(host.querySelector('.fe-picking')).toBeTruthy();
    click(host.querySelector('.fe-canvas [data-element="IDAU1OII"]'));
    expect(host.querySelector('.fe-picking')).toBeNull();
    const targets = () => lines().map((l) => `${l.querySelectorAll('select')[0].value} ${l.querySelectorAll('select')[1].value}`);
    expect(targets()).toEqual(['show IDAU1OII']);
    click(button('Undo'));
    expect(targets()).toEqual(['show ']);
    click(button('Redo'));
    // A second line from "+ Add action", made a Hide of another question.
    click(button('+ Add action', [...inspector().querySelectorAll('.fe-rule')].pop()));
    expect(lines()).toHaveLength(2);
    change(lines()[1].querySelector('select'), 'hide');
    change(lines()[1].querySelectorAll('select')[1], 'IDAMNPAI');
    // Saved lines read from the rule's columns, Show before Hide.
    expect(targets()).toEqual(['show IDAU1OII', 'hide IDAMNPAI']);
    // Changing a saved line's action moves its target to that column; × removes a line.
    change(lines()[0].querySelector('select'), 'disable');
    expect(targets()).toEqual(['hide IDAMNPAI', 'disable IDAU1OII']);
    click(lines()[0].querySelector('.fe-x'));
    expect(targets()).toEqual(['disable IDAU1OII']);
    expect(rulesBefore).toBeGreaterThan(0);
  });
});
