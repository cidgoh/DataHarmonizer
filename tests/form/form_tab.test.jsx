import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import YAML from 'yaml';
import { FormTab } from '@/lib/form/FormTab.js';

// Schema Editor's Form tab, with a stand-in for SchemaEditor: two tiers of
// tables, the second following the row selected in the first, and edits
// written back to the schema's forms.

const yamlText = fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8');

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
});

function makeTab() {
  document.body.innerHTML = '<ul id="data-harmonizer-tabs"></ul><div id="data-harmonizer-grid"></div>';
  const store = new Map([['form_test', structuredClone(YAML.parse(yamlText).extensions.forms.value)]]);
  const se = {
    context: {},
    demoForm: vi.fn(),
    getSchemaEditorSelectedSchema: () => 'form_test',
    getSchemaEditorSelectedClass: () => 'Visit',
    getSchemaForms: (n, create) => store.get(n) ?? (create ? (store.set(n, {}), store.get(n)) : null),
    setSchemaForms: (n, f) => (f ? store.set(n, f) : store.delete(n)),
    _buildSchemaYaml: () => ({ schema_name: 'form_test', yaml_string: yamlText }),
  };
  const tab = new FormTab(se);
  act(() => tab.ensure());
  document.getElementById('form-tab-pane').classList.add('active');
  act(() => tab.refresh());
  return { tab, se, store };
}

describe('Form tab', () => {
  test('shows the form in two tiers', () => {
    const { tab } = makeTab();
    expect(document.getElementById('form-tab-variation').value).toBe('intake');
    expect(document.getElementById('form-tab-title').value).toBe('Intake form');
    const items = tab.hots.items.getSourceData();
    expect(items.filter((r) => r.kind === 'question').length).toBe(14);
    // Nothing selected: the second tier is empty until a row is picked.
    expect(tab.views.values.length).toBe(0);
    expect(document.getElementById('form-tab-problems').textContent).toBe('No form problems');
  });

  test('Form details holds the form settings, rename and delete', () => {
    const { store } = makeTab();
    const pills = [...document.querySelectorAll('[data-tier="detail"] [data-table]')].map((a) => a.textContent);
    expect(pills).toEqual(['Form details', 'Question choices', 'Rules', 'Messages']);
    const details = document.getElementById('form-tab-table-details');
    for (const id of ['form-tab-class', 'form-tab-title', 'form-tab-version', 'form-tab-choices-as', 'form-tab-rand-questions', 'form-tab-rand-choices', 'form-tab-menu-beside', 'form-tab-rename', 'form-tab-delete']) {
      expect(details.contains(document.getElementById(id))).toBe(true);
    }
    act(() => document.querySelector('[data-tier="detail"] [data-table="details"]').click());
    expect(details.style.display).toBe('');
    expect(document.querySelector('.form-tab-all').style.display).toBe('none');
    const title = document.getElementById('form-tab-title');
    act(() => { title.value = 'Clinic intake'; title.dispatchEvent(new Event('change')); });
    expect(store.get('form_test').intake.title).toBe('Clinic intake');
    act(() => document.querySelector('[data-tier="detail"] [data-table="values"]').click());
    expect(details.style.display).toBe('none');
    expect(document.querySelector('.form-tab-all').style.display).toBe('');
  });

  test('selecting a question shows its choices, rules and messages', () => {
    const { tab } = makeTab();
    const row = tab.views.items.findIndex((r) => r.name === 'smoker');
    act(() => tab.hots.items.selectCell(row, 2));
    expect(tab.views.values.map((r) => r.value)).toEqual(['yes', 'no']);
    act(() => document.querySelector('[data-tier="detail"] [data-table="rules"]').click());
    expect(tab.views.rules.map((r) => r.name)).toEqual(['r_smoker', 'r_minor']);
    act(() => document.querySelector('[data-tier="detail"] [data-table="messages"]').click());
    expect(tab.views.messages.map((r) => r.id)).toEqual(['m_smoke', 'm_quit']);
    const all = document.getElementById('form-tab-show-all');
    act(() => { all.checked = true; all.dispatchEvent(new Event('change')); });
    expect(tab.views.messages.map((r) => r.id)).toEqual(['m_smoke', 'm_quit', 'm_doc']);
  });

  test('edits go back into the schema\'s form', () => {
    const { tab, store } = makeTab();
    const hot = tab.hots.items;
    const row = tab.views.items.findIndex((r) => r.name === 'notes');
    act(() => hot.setDataAtCell(row, hot.propToCol('section'), 'about', 'edit'));
    act(() => hot.setDataAtCell(row, hot.propToCol('widget'), 'textarea', 'edit'));
    const v = store.get('form_test').intake;
    expect(v.sections.find((s) => s.name === 'about').items).toContain('notes');
    expect(v.slots.notes.widget).toBe('textarea');
    // A new rule typed into the spare row of the filtered Rules table
    const smoker = tab.views.items.findIndex((r) => r.name === 'smoker');
    act(() => hot.selectCell(smoker, 2));
    act(() => document.querySelector('[data-tier="detail"] [data-table="rules"]').click());
    const rules = tab.hots.rules;
    const spare = tab.views.rules.length;
    act(() => rules.setDataAtCell(spare, rules.propToCol('name'), 'r_new', 'edit'));
    act(() => rules.setDataAtCell(spare, rules.propToCol('when'), 'smoker=yes', 'edit'));
    act(() => rules.setDataAtCell(spare, rules.propToCol('then'), 'info: m_smoke', 'edit'));
    const r = store.get('form_test').intake.rules;
    // It goes after the last rule shown above it.
    expect(r.map((x) => x.name)).toEqual(['r_smoker', 'r_cough_fever', 'r_minor', 'r_new']);
    expect(r[3]).toEqual({ name: 'r_new', when: ['smoker=yes'], then: [{ info: ['m_smoke'] }] });
  });

  test('with no schema row selected, the tab and the File menu form items are greyed', () => {
    const { tab, se } = makeTab();
    document.body.insertAdjacentHTML('beforeend',
      '<span class="dropdown-item disabled" id="demo-form-button"></span><span class="dropdown-item disabled" id="export-form-button"></span>');
    const greyed = () => ['form-tab-btn', 'demo-form-button', 'export-form-button']
      .map((id) => document.getElementById(id).classList.contains('disabled'));
    act(() => tab.refresh());
    expect(greyed()).toEqual([false, false, false]);
    se.getSchemaEditorSelectedSchema = () => null;
    act(() => tab.refresh());
    expect(greyed()).toEqual([true, true, true]);
    expect(document.getElementById('form-tab-message').textContent).toMatch(/Select a schema/);
    document.getElementById('demo-form-button').remove();
    document.getElementById('export-form-button').remove();
  });

  test('a new form starts from the table\'s slot groups', () => {
    const { tab, store } = makeTab();
    vi.spyOn(window, 'prompt').mockReturnValue('short');
    act(() => tab.newForm());
    const f = store.get('form_test').short;
    expect(f.class).toBe('Visit');
    expect(f.sections.map((s) => s.title)).toEqual(['Who you are', 'Measurements', 'Other']);
    expect(document.getElementById('form-tab-variation').value).toBe('short');
  });
});

describe('html editor', () => {
  test('saves the edited html, tidied; cancel gives null', async () => {
    const { openHtmlEditor } = await import('@/lib/form/htmlEditor.js');
    let p = openHtmlEditor({ title: 'Message: m1', html: 'Plain text\n\nSecond' });
    const body = document.querySelector('.dh-html-editor-body');
    expect(body.innerHTML).toBe('<p>Plain text</p><p>Second</p>');
    body.innerHTML = '<p>Hello <b>there</b></p><p><br></p><div>x</div>';
    document.querySelector('[data-act="save"]').click();
    expect(await p).toBe('<p>Hello <b>there</b></p><p>x</p>');
    p = openHtmlEditor({ html: '<p>a</p>' });
    document.querySelector('[data-act="cancel"]').click();
    expect(await p).toBeNull();
    expect(document.querySelector('.dh-html-editor')).toBeNull();
  });
});
