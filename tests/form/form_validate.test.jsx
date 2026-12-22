import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import YAML from 'yaml';
import { FormTab } from '@/lib/form/FormTab.js';
import { checkCells, placeModelProblems, mergeProblems } from '@/lib/form/formValidate.js';

vi.mock('@/lib/utils/dialog', () => ({ dhAlert: vi.fn(async () => {}), dhConfirm: vi.fn(async () => true) }));

// Validate on the Form tab: each problem is placed on the cell where it is
// fixed, cells are coloured, the counter lists them and Next Error steps
// through them.

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
});

function makeTab(file, schemaName, className, { show = true, secondTier = true } = {}) {
  const yamlText = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
  document.body.innerHTML = '<ul id="data-harmonizer-tabs"></ul><div id="data-harmonizer-grid"></div>';
  const store = new Map([[schemaName, structuredClone(YAML.parse(yamlText).extensions.forms.value)]]);
  const se = {
    context: {},
    demoForm: vi.fn(),
    getSchemaEditorSelectedSchema: () => schemaName,
    getSchemaEditorSelectedClass: () => className,
    getSchemaForms: (n, create) => store.get(n) ?? (create ? (store.set(n, {}), store.get(n)) : null),
    setSchemaForms: (n, f) => (f ? store.set(n, f) : store.delete(n)),
    _buildSchemaYaml: () => ({ schema_name: schemaName, yaml_string: yamlText }),
  };
  const tab = new FormTab(se, { secondTier });
  act(() => tab.ensure());
  if (show) {
    document.getElementById('form-tab-pane').classList.add('active');
    act(() => tab.refresh());
  }
  return { tab, store };
}

const bail = (opts) => makeTab('web/templates/bail_options/schema.yaml', 'bail_options', null, opts);

describe('Form tab validation', () => {
  test('with the second row of tables off, a problem in Rules opens the Visual view on that rule', () => {
    localStorage.setItem('dh-form-tab-view', 'tables');
    const { tab } = bail({ secondTier: false });
    expect(document.querySelector('.form-tab-tier-detail').hidden).toBe(true);
    expect(tab.view).toBe('tables');
    act(() => tab.goTo(0));
    expect(tab.view).toBe('visual');
    const frame = document.querySelector('#form-tab-visual .form-tab-frame');
    expect(frame).not.toBeNull();
    const sent = [];
    frame.contentWindow.postMessage = (m) => sent.push(m);
    act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'dh-form-editor-state', state: { problems: 16 } } })));
    expect(sent).toEqual([{ type: 'dh-form-editor-command', cmd: 'select', value: 'rule:r_c_103' }]);
    localStorage.removeItem('dh-form-tab-view');
  });

  test('Bail Options: every problem is on the Rules cell that names something missing', () => {
    const { tab } = bail();
    expect(document.getElementById('form-tab-problems').textContent).toBe('16 form problems');
    expect(tab.problems.every((p) => p.table === 'rules' && p.index !== null)).toBe(true);
    const rows = tab.tables.rules;
    for (const p of tab.problems) expect(String(rows[p.index][p.field])).toContain(p.ref);
    expect(tab.problemPlace(tab.problems[0])).toBe('Rules, r_c_103, Show');
    // Nothing is coloured until Validate.
    expect(tab.marking).toBe(false);
    expect(document.getElementById('form-tab-btn').classList.contains('tab-has-errors')).toBe(false);
  });

  test('Validate works with the Form tab closed, and colours the cells', () => {
    const { tab } = bail({ show: false });
    expect(tab.tables).toBeNull();
    let n;
    act(() => { n = tab.validate(); });
    expect(n).toBe(16);
    expect(document.getElementById('form-tab-btn').classList.contains('tab-has-errors')).toBe(true);
    // Shown later, its cells carry the marks.
    document.getElementById('form-tab-pane').classList.add('active');
    act(() => tab.refresh());
    const p = tab.problems[0];
    tab.showAll = true;
    act(() => { tab.detail = 'rules'; tab.showDetail(); });
    const row = tab.views.rules.indexOf(tab.tables.rules[p.index]);
    expect(tab.cellMark('rules', row, 'show')).toBe('invalid-cell');
    expect(tab.cellMark('rules', row, 'name')).toBeNull();
  });

  test('the counter lists the problems; a click, or Next Error, goes to the cell', () => {
    const { tab } = bail();
    act(() => document.getElementById('form-tab-problems').click());
    const items = [...document.querySelectorAll('.form-tab-problem-list li')];
    expect(items.length).toBe(16);
    expect(items[0].textContent).toContain('Rules, r_c_103, Show');
    expect(tab.marking).toBe(true);
    act(() => items[6].click());
    expect(document.querySelector('.form-tab-problem-list')).toBeNull();
    expect(tab.detail).toBe('rules');
    const p = tab.problems[6];
    const row = tab.views.rules.indexOf(tab.tables.rules[p.index]);
    expect(row).toBeGreaterThanOrEqual(0);
    const [sel] = tab.hots.rules.getSelected();
    expect(sel[0]).toBe(row);
    expect(tab.hots.rules.colToProp(sel[1])).toBe('show');
    expect(document.getElementById('form-tab-message').textContent).toContain('Problem 7 of 16');
    act(() => tab.nextProblem());
    expect(tab.ptr).toBe(7);
  });

  test('a fixed problem goes away as soon as the cell is edited', () => {
    const { tab } = bail();
    act(() => tab.validate());
    const p = tab.problems[0];
    tab.showAll = true;
    act(() => { tab.detail = 'rules'; tab.showDetail(); });
    const row = tab.views.rules.indexOf(tab.tables.rules[p.index]);
    const col = tab.hots.rules.propToCol('show');
    const fixed = String(tab.tables.rules[p.index].show).split('|').filter((x) => x !== p.ref).join('|');
    act(() => tab.hots.rules.setDataAtCell(row, col, fixed));
    expect(tab.problems.length).toBe(15);
  });
});

describe('names and questions', () => {
  const fixture = () => makeTab('tests/form/fixture.yaml', 'form_test', 'Visit');

  test('an edit that repeats a name anywhere in the form is refused', () => {
    const { tab, store } = fixture();
    const question = tab.tables.items.find((r) => r.kind === 'question').name;
    tab.showAll = true;
    act(() => { tab.detail = 'sections'; tab.showDetail(); });
    const col = tab.hots.sections.propToCol('name');
    const before = tab.tables.sections[0].name;
    act(() => tab.hots.sections.setDataAtCell(0, col, question));
    expect(tab.tables.sections[0].name).toBe(before);
    expect(document.getElementById('form-tab-message').textContent).toContain(`"${question}" is already the name of a question`);
    act(() => tab.hots.sections.setDataAtCell(0, col, 'brand_new_name'));
    expect(tab.tables.sections[0].name).toBe('brand_new_name');
    expect(JSON.stringify(store.get('form_test'))).toContain('brand_new_name');
  });

  test('questions are the table\'s fields: name and kind locked, rows not removable', () => {
    const { tab } = fixture();
    const hot = tab.hots.items;
    const q = tab.views.items.findIndex((r) => r.kind === 'question');
    expect(hot.getCellMeta(q, hot.propToCol('name')).readOnly).toBe(true);
    expect(hot.getCellMeta(q, hot.propToCol('kind')).readOnly).toBe(true);
    const t = tab.views.items.findIndex((r) => r.kind === 'text');
    expect(hot.getCellMeta(t, hot.propToCol('name')).readOnly).toBeFalsy();
    expect(hot.getCellMeta(t, hot.propToCol('kind')).source.map((o) => o._id)).not.toContain('question');
    // Question-only tick boxes aren't drawn on text rows.
    expect(hot.getCellMeta(t, hot.propToCol('omit')).className).toContain('form-tab-no-check');
    expect(hot.getCellMeta(q, hot.propToCol('omit')).className ?? '').not.toContain('form-tab-no-check');
    const n = tab.tables.items.length;
    act(() => hot.alter('remove_row', q, 1));
    expect(tab.tables.items.length).toBe(n);
    expect(document.getElementById('form-tab-message').textContent).toContain('tick Omit');
    act(() => hot.alter('remove_row', t, 1));
    expect(tab.tables.items.length).toBe(n - 1);
  });
});

describe('message menus', () => {
  test('help and Show menus give each message\'s id and title', () => {
    const { tab } = bail();
    const m = tab.tables.messages.find((x) => x.id && x.title);
    const label = tab.dynamicMenus().messages.find((o) => o._id === m.id).label;
    expect(label.startsWith(`${m.id}: `)).toBe(true);
    expect(label).toContain(m.title.slice(0, 20));
    expect(tab.dynamicMenus().rule_show.find((o) => o._id === m.id).label).toBe(label);
  });
});

describe('sections', () => {
  test('a section that holds questions can\'t be removed or left unnamed; a rename carries to its rows', () => {
    const { tab, store } = makeTab('tests/form/fixture.yaml', 'form_test', 'Visit');
    tab.showAll = true;
    act(() => { tab.detail = 'sections'; tab.showDetail(); });
    const hot = tab.hots.sections;
    const i = tab.views.sections.findIndex((r) => tab.sectionHolds(r.name));
    const name = tab.views.sections[i].name;
    const n = tab.tables.sections.length;
    act(() => hot.alter('remove_row', i, 1));
    expect(tab.tables.sections.length).toBe(n);
    expect(document.getElementById('form-tab-message').textContent).toContain('Initially to hidden');
    act(() => hot.setDataAtCell(i, hot.propToCol('name'), ''));
    expect(tab.tables.sections[i].name).toBe(name);
    act(() => hot.setDataAtCell(i, hot.propToCol('name'), 'renamed_section'));
    expect(tab.tables.items.some((r) => r.section === name)).toBe(false);
    expect(tab.tables.items.some((r) => r.section === 'renamed_section')).toBe(true);
    expect(JSON.stringify(store.get('form_test').intake.sections)).toContain('renamed_section');
    // An empty section can go.
    act(() => hot.alter('insert_row_below', tab.views.sections.length - 1, 1));
    const last = tab.views.sections.length - 1;
    act(() => hot.setDataAtCell(last, hot.propToCol('name'), 'spare'));
    const m = tab.tables.sections.length;
    act(() => hot.alter('remove_row', tab.views.sections.findIndex((r) => r.name === 'spare'), 1));
    expect(tab.tables.sections.length).toBe(m - 1);
  });
});

test('a section whose questions are all omitted is left off the form; the questions keep their section', async () => {
  const { buildFormModel } = await import('@/lib/form/model.js');
  const { schemaFromText } = await import('@/lib/form/load.js');
  const { tab, store } = makeTab('tests/form/fixture.yaml', 'form_test', 'Visit');
  const sec = tab.tables.sections.find((x) => tab.tables.items.some((r) => r.section === x.name && r.kind === 'question')
    && !tab.tables.items.some((r) => r.section === x.name && r.kind !== 'question')
    && !tab.tables.sections.some((c) => c.parent === x.name));
  const hot = tab.hots.items;
  const col = hot.propToCol('omit');
  tab.views.items.forEach((r, i) => {
    if (r.section === sec.name && r.kind === 'question') act(() => hot.setDataAtCell(i, col, true));
  });
  // Reload: the omitted questions are still in their section.
  act(() => tab.load());
  expect(tab.tables.items.filter((r) => r.section === sec.name).every((r) => r.omit)).toBe(true);
  const schemaText = fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8');
  const sch = schemaFromText(schemaText, 'fixture.yaml');
  sch.extensions.forms.value = store.get('form_test');
  const m = buildFormModel(sch, { variation: 'intake' });
  const s = m.sections.find((x) => x.id === sec.name);
  expect(s.allOmitted).toBe(true);
  expect(s.initially).toBe('hidden');
  // What refers to an omitted question is pointed out (Damion: such links are invalid while it is omitted).
  expect(m.problems.length).toBeGreaterThan(0);
  expect(m.problems.every((p) => /is omitted from the form/.test(p.text))).toBe(true);
});

describe('follow-up questions', () => {
  test('Embedded in question and Embedded after choice: the choice menu follows the question', () => {
    const { tab, store } = makeTab('tests/form/fixture.yaml', 'form_test', 'Visit');
    const hot = tab.hots.items;
    const i = tab.views.items.findIndex((r) => r.name === 'other_symptom');
    expect(tab.views.items[i]).toMatchObject({ follows: 'symptoms', follows_value: 'other' });
    const answers = hot.getCellMeta(i, hot.propToCol('follows_value')).source.map((o) => o._id);
    expect(answers).toContain('other');
    // Only questions with answers to pick are offered to follow.
    const questions = tab.dynamicMenus().choice_questions.filter((o) => !o.isGroupHeader).map((o) => o._id);
    expect(questions).toContain('symptoms');
    expect(questions.every((q) => !q || tab.valuesOf.has(q))).toBe(true);
    // Picking another answer is saved as question=value.
    const other = answers.find((v) => v && v !== 'other');
    act(() => hot.setDataAtCell(i, hot.propToCol('follows_value'), other));
    expect(store.get('form_test').intake.slots.other_symptom.follows).toBe(`symptoms=${other}`);
    // A new question to follow clears the answer.
    const q2 = questions.find((q) => q && q !== 'symptoms');
    act(() => hot.setDataAtCell(i, hot.propToCol('follows'), q2));
    expect(tab.views.items[i].follows_value).toBe('');
  });
});

describe('cell checks from the Form tab schema', () => {
  test('unique keys: a repeated name or enumeration value is flagged where it repeats', () => {
    const tables = {
      sections: [{ name: 'a' }, { name: 'b' }, { name: 'a' }],
      values: [{ enum: 'E', value: 'x' }, { enum: 'F', value: 'x' }, { enum: 'E', value: 'x' }],
      rules: [{ name: 'r1' }, { name: 'or' }, { name: 'or' }, { name: 'r1' }],
    };
    const out = checkCells(tables, null, () => null).filter((p) => p.text.includes('unique'));
    expect(out.map((p) => `${p.table}:${p.index}:${p.field}`)).toEqual(['sections:2:name', 'values:2:value', 'rules:3:name']);
  });

  test('required, pattern and menu', () => {
    const tables = {
      sections: [{ name: 'Database Identifiers' }, { title: 'No name' }, { name: ' padded  name ' }],
      items: [{ name: 'q1', kind: 'question', widget: 'wheel' }],
      values: [],
      rules: [{ name: 'r1', question: 'q1', test: 'equals', values: 'x' }],
      messages: [{ id: 'm1', type: 'help', style: 'shout' }],
    };
    const out = checkCells(tables, { name: 'form 1', choices_as: 'list' }, (table, row, f) => (table === 'rules' && f.name === 'question' ? ['q2'] : null));
    const where = out.map((p) => `${p.table}:${p.index ?? ''}:${p.field}`);
    expect(where).toEqual([
      'details::name', 'items:0:widget', 'sections:1:name', 'sections:2:name', 'rules:0:question', 'messages:0:style',
    ]);
    expect(out.find((p) => p.table === 'sections' && p.index === 1).empty).toBe(true);
  });

  test('the engine\'s wording wins over a cell check of the same value', () => {
    const tables = { rules: [{ name: 'r1', show: 'gone' }] };
    const placed = placeModelProblems([{ level: 'warning', text: 'Rule "r1" show refers to "gone", which is not in the form.', where: { table: 'rules', name: 'r1', field: 'show', ref: 'gone' } }], tables);
    const cells = [{ table: 'rules', index: 0, field: 'show', ref: 'gone', text: '"gone" is not on the Show menu.' }];
    const all = mergeProblems(cells, placed);
    expect(all.map((p) => p.text)).toEqual(['Rule "r1" show refers to "gone", which is not in the form.']);
  });
});
