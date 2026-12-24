import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import YAML from 'yaml';
import $ from 'jquery';
import { FormTab } from '@/lib/form/FormTab.js';
import { dhAlert } from '@/lib/utils/dialog';

// Schema Builder's dialogs need its page; here they are only recorded.
vi.mock('@/lib/utils/dialog', () => ({ dhAlert: vi.fn(async () => {}), dhConfirm: vi.fn(async () => true) }));

// Schema Editor's Form tab, with a stand-in for SchemaEditor: two tiers of
// tables, the second following the row selected in the first, and edits
// written back to the schema's forms.

const yamlText = fs.readFileSync(path.join(process.cwd(), 'tests/form/fixture.yaml'), 'utf8');

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
});

function makeTab(view = 'tables') {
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
    _formPayload: vi.fn(() => ({ schema_name: 'form_test', payload: { yaml: yamlText, variation: 'intake', className: 'Visit', title: 'Intake form' } })),
  };
  const tab = new FormTab(se, { secondTier: true });
  act(() => tab.ensure());
  document.getElementById('form-tab-pane').classList.add('active');
  act(() => tab.refresh());
  if (view === 'tables') act(() => tab.setView('tables'));
  return { tab, se, store };
}

describe('Form tab', () => {
  test('Visual shows the visual form editor in a frame, which edits the same form; Tables shows the tables', () => {
    const { tab, se, store } = makeTab('visual');
    const frame = document.querySelector('#form-tab-visual .form-tab-frame');
    expect(frame).toBeTruthy();
    expect(frame.getAttribute('src')).toMatch(/^form_editor\.html\?from=schema-builder&embedded=1/);
    expect(document.getElementById('form-tab-tiers').style.display).toBe('none');
    // Menu holds Form details (which renames too), New form, Delete form, then the two views;
    // Help is last on the bar.
    const menu = document.querySelector('.form-tab-menu-list');
    expect(menu.hidden).toBe(true);
    act(() => document.getElementById('form-tab-menu').click());
    expect(menu.hidden).toBe(false);
    const shownItems = () => [...menu.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent);
    expect(shownItems()).toEqual(['Form details…', 'New form…', 'Delete form', 'Visual view', 'Tables view']);
    expect(document.getElementById('form-tab-menu-details').disabled).toBe(false);
    expect(menu.querySelector('[data-view="visual"]').getAttribute('aria-checked')).toBe('true');
    act(() => document.body.click());
    expect(menu.hidden).toBe(true);
    expect(document.querySelector('.form-tab-bar').lastElementChild.id).toBe('form-tab-help');
    expect(document.querySelector('.form-tab-views')).toBeNull(); // no switch on the bar
    // The editor says it is ready: it gets the schema as Schema Builder has it.
    const sent = [];
    frame.contentWindow.postMessage = (m) => sent.push(m);
    const from = (source, data) => act(() => window.dispatchEvent(new MessageEvent('message', { source, data })));
    from(frame.contentWindow, { type: 'dh-form-ready' });
    expect(se._formPayload).toHaveBeenCalledWith('edit', { variation: 'intake', schema: 'form_test' });
    expect(sent[0]).toMatchObject({ type: 'dh-form-payload', payload: { variation: 'intake' } });
    // The bar holds the editor's controls: they follow its state and send it commands.
    const tools = document.getElementById('form-tab-editor-tools');
    expect(tools.style.display).toBe('');
    expect(tools.querySelector('[data-cmd="mode"]')).toBeNull(); // Demo form is how it is tried
    expect(tools.querySelector('[data-cmd="showAll"]')).toBeNull(); // every part is always shown
    from(frame.contentWindow, { type: 'dh-form-editor-state', state: { canUndo: true, canRedo: false, problems: 2 } });
    expect(tools.querySelector('[data-cmd="undo"]').disabled).toBe(false);
    expect(tools.querySelector('[data-cmd="redo"]').disabled).toBe(true);
    expect(tools.querySelector('[data-cmd="problems"]').textContent).toBe('2 form problems');
    expect(tools.querySelector('[data-cmd="problems"]').disabled).toBe(false);
    act(() => tools.querySelector('[data-cmd="undo"]').click());
    act(() => tools.querySelector('[data-cmd="problems"]').click());
    expect(sent.slice(-2)).toEqual([
      { type: 'dh-form-editor-command', cmd: 'undo', value: undefined },
      { type: 'dh-form-editor-command', cmd: 'problems', value: undefined },
    ]);
    // Each edit comes straight back and replaces the form.
    const edited = { ...structuredClone(store.get('form_test').intake), title: 'Edited in the frame' };
    from(frame.contentWindow, { type: 'dh-form-editor-change', name: 'intake', form: edited });
    expect(store.get('form_test').intake.title).toBe('Edited in the frame');
    expect(document.getElementById('form-tab-variation').selectedOptions[0].textContent).toContain('Edited in the frame');
    // Messages from anywhere else, or for another form, are ignored.
    from(window, { type: 'dh-form-editor-change', name: 'intake', form: { title: 'x' } });
    from(frame.contentWindow, { type: 'dh-form-editor-change', name: 'other', form: { title: 'y' } });
    expect(store.get('form_test').intake.title).toBe('Edited in the frame');
    expect(store.get('form_test').other).toBeUndefined();
    // Tables, from the Menu: the tables show the edited form; Form details is a tab there, not on the Menu.
    act(() => document.getElementById('form-tab-menu').click());
    act(() => menu.querySelector('[data-view="tables"]').click());
    expect(document.querySelector('#form-tab-visual .form-tab-frame')).toBeNull();
    expect(document.getElementById('form-tab-tiers').style.display).toBe('');
    expect(document.getElementById('form-tab-title').value).toBe('Edited in the frame');
    expect(tab.view).toBe('tables');
    act(() => document.getElementById('form-tab-menu').click());
    expect(shownItems()).toEqual(['New form…', 'Delete form', 'Visual view', 'Tables view']);
    expect(menu.querySelector('[data-view="tables"]').getAttribute('aria-checked')).toBe('true');
    act(() => document.body.click());
    // Back on the Form tab, it opens on Visual again.
    act(() => $('#form-tab-btn').trigger('shown.bs.tab'));
    expect(tab.view).toBe('visual');
  });

  test('shows the form in two tiers', () => {
    const { tab } = makeTab();
    expect(document.getElementById('form-tab-variation').value).toBe('intake');
    expect(document.getElementById('form-tab-title').value).toBe('Intake form');
    const items = tab.hots.items.getSourceData();
    expect(items.filter((r) => r.kind === 'question').length).toBe(14);
    // Nothing selected: the second tier's tables are empty until a row is picked.
    act(() => document.querySelector('[data-tier="detail"] [data-table="values"]').click());
    expect(tab.views.values.length).toBe(0);
    expect(document.getElementById('form-tab-problems').textContent).toBe('No form problems');
    expect(document.getElementById('form-tab-problems').disabled).toBe(true); // nothing to list
  });

  test('Form details: the second tier\'s first tab in Tables, a dialog from the Menu in Visual', () => {
    const { tab, store } = makeTab();
    const pills = [...document.querySelectorAll('[data-tier="detail"] [data-table]')].map((a) => a.textContent);
    expect(pills).toEqual(['Form details', 'Sections', 'Question choices', 'Rules', 'Messages']);
    expect(document.querySelector('[data-tier="detail"] .active').dataset.table).toBe('details');
    expect([...document.querySelectorAll('[data-tier="top"] [data-table]')].map((a) => a.textContent)).toEqual(['Questions and text']);
    const dlg = document.getElementById('form-tab-details-dialog');
    const details = document.getElementById('form-tab-table-details');
    // In Tables, it is a tab of the second tier.
    expect(details.closest('.form-tab-tier-detail')).toBeTruthy();
    expect(details.style.display).toBe('');
    // The pane's parts sit inside the tab, in order: the Visual view's box too.
    const ft = document.querySelector('#form-tab-pane > .form-tab');
    expect([...ft.children].map((c) => c.id || c.className)).toEqual(['form-tab-bar', 'form-tab-message', 'form-tab-tiers', 'form-tab-visual', 'form-tab-details-dialog']);
    for (const id of ['form-tab-class', 'form-tab-title', 'form-tab-version', 'form-tab-description', 'form-tab-choices-as', 'form-tab-rand-questions', 'form-tab-rand-choices', 'form-tab-menu-beside', 'form-tab-name']) {
      expect(details.contains(document.getElementById(id))).toBe(true);
    }
    // In Visual, the Menu lends the same fields to a dialog.
    act(() => tab.setView('visual'));
    expect(dlg.hidden).toBe(true);
    act(() => document.getElementById('form-tab-menu').click());
    act(() => document.getElementById('form-tab-menu-details').click());
    expect(dlg.hidden).toBe(false);
    expect(dlg.querySelector('.form-tab-details-box').contains(details)).toBe(true);
    expect(details.style.display).toBe('');
    // The description shows in full, as html with safe tags only.
    const desc = document.getElementById('form-tab-description');
    expect(desc.textContent).toBe('(none)');
    act(() => tab.showDescription('<p>First</p><p>Second <b>bold</b><img src=x onerror="alert(1)"></p><script>alert(2)</script>'));
    expect(desc.innerHTML).toBe('<div class="html"><p>First</p><p>Second <strong>bold</strong></p></div>');
    // Clicking it opens the formatting editor (no separate Edit button).
    act(() => desc.click());
    expect(document.querySelector('.dh-html-editor')).not.toBeNull();
    act(() => document.querySelector('.dh-html-editor [data-act="cancel"]').click());
    expect(document.querySelector('.form-tab-all').style.display).toBe('none');
    const title = document.getElementById('form-tab-title');
    act(() => { title.value = 'Clinic intake'; title.dispatchEvent(new Event('change')); });
    expect(store.get('form_test').intake.title).toBe('Clinic intake');
    const menuText = () => [...document.querySelectorAll('#form-tab-variation option')].map((o) => o.textContent);
    expect(menuText()).toEqual(['Clinic intake (intake)']);
    // Name renames the form; a name that can't go in an address is refused.
    const name = document.getElementById('form-tab-name');
    expect(name.value).toBe('intake');
    act(() => { name.value = 'clinic intake'; name.dispatchEvent(new Event('change')); });
    expect(name.value).toBe('intake');
    expect(dhAlert).toHaveBeenCalledWith(expect.stringMatching(/address/));
    act(() => { name.value = 'clinic_intake'; name.dispatchEvent(new Event('change')); });
    expect(Object.keys(store.get('form_test'))).toEqual(['clinic_intake']);
    expect(menuText()).toEqual(['Clinic intake (clinic_intake)']);
    act(() => document.getElementById('form-tab-details-close').click());
    expect(dlg.hidden).toBe(true);
    expect(details.closest('.form-tab-tier-detail')).toBeTruthy(); // back in its tab
    act(() => tab.setView('tables'));
    expect(details.style.display).toBe('');
    act(() => document.querySelector('[data-tier="detail"] [data-table="values"]').click());
    expect(details.style.display).toBe('none');
    expect(document.querySelector('.form-tab-all').style.display).toBe('');
  });

  test('selecting a question shows its choices, rules and messages', () => {
    const { tab } = makeTab();
    act(() => document.querySelector('[data-tier="detail"] [data-table="values"]').click());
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
    act(() => rules.setDataAtCell(spare, rules.propToCol('question'), 'smoker', 'edit'));
    act(() => rules.setDataAtCell(spare, rules.propToCol('test'), 'equals', 'edit'));
    act(() => rules.setDataAtCell(spare, rules.propToCol('values'), 'yes', 'edit'));
    act(() => rules.setDataAtCell(spare, rules.propToCol('show'), 'm_smoke', 'edit'));
    const r = store.get('form_test').intake.rules;
    // It goes after the last rule shown above it.
    expect(r.map((x) => x.name)).toEqual(['r_smoker', 'r_cough_fever', 'r_minor', 'r_new']);
    expect(r[3]).toEqual({ name: 'r_new', preconditions: { slot_conditions: { smoker: { equals_string: 'yes' } } }, then: [{ show: ['m_smoke'] }] });
  });

  test('the Rules table offers the tests and values of each row\'s question; no table sorts', () => {
    const { tab } = makeTab();
    act(() => document.querySelector('[data-tier="detail"] [data-table="rules"]').click());
    act(() => { const a = document.getElementById('form-tab-show-all'); a.checked = true; a.dispatchEvent(new Event('change')); });
    const row = (name) => tab.views.rules.findIndex((r) => r.name === name);
    const ids = (m) => m.source.map((o) => o._id);
    expect(ids(tab.ruleCell(row('r_smoker'), 'test'))).toEqual(['equals', 'not equals', 'answered', 'not answered']);
    expect(ids(tab.ruleCell(row('r_smoker'), 'values'))).toEqual(['yes', 'no']);
    expect(ids(tab.ruleCell(row('r_minor'), 'test'))).toContain('less than');
    expect(tab.ruleCell(row('r_minor'), 'values')).toEqual({ editor: 'text' });
    const menus = tab.ruleMenus();
    expect(menus.questions.find((o) => o._id === 'smoker').label).toMatch(/^smoker: /);
    expect(menus.questions.some((o) => o.isGroupHeader && o.label === 'Rules')).toBe(true);
    expect(menus.show.some((o) => o._id === 'm_doc')).toBe(true);
    expect(menus.choices.every((o) => o.isGroupHeader || o._id.includes('='))).toBe(true);
    for (const hot of Object.values(tab.hots)) expect(hot.settings.columnSorting).toBe(false);
    // Sections lists every section, whatever is selected above.
    act(() => document.querySelector('[data-tier="detail"] [data-table="sections"]').click());
    expect(tab.views.sections.map((s) => s.name)).toEqual(['intro', 'about', 'smoking']);
  });

  test('Help opens the guide to setting up a form', () => {
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    makeTab();
    act(() => document.getElementById('form-tab-help').click());
    const dlg = document.getElementById('form-tab-help-dialog');
    expect(dlg.open).toBe(true);
    expect(dlg.textContent).toContain('Setting up a form');
    expect(dlg.textContent).toContain('extensions.forms');
    act(() => dlg.querySelector('[data-act="close"]').click());
    expect(dlg.open).toBe(false);
  });

  test('the Form tab sits right after the Translation tab', () => {
    const { tab } = makeTab();
    const bar = document.getElementById('data-harmonizer-tabs');
    bar.insertAdjacentHTML('afterbegin', '<li id="tab-bar-Schema"></li><li id="tab-bar-Translation"></li><li id="tab-bar-Class"></li>');
    act(() => tab.refresh());
    expect([...bar.children].map((li) => li.id)).toEqual(['tab-bar-Schema', 'tab-bar-Translation', 'tab-bar-Form', 'tab-bar-Class']);
  });

  test('with no schema row selected, the tab is greyed', () => {
    const { tab, se } = makeTab();
    const greyed = () => document.getElementById('form-tab-btn').classList.contains('disabled');
    act(() => tab.refresh());
    expect(greyed()).toBe(false);
    se.getSchemaEditorSelectedSchema = () => null;
    act(() => tab.refresh());
    expect(greyed()).toBe(true);
    expect(document.getElementById('form-tab-message').textContent).toMatch(/Select a schema/);
  });


  // New form… asks in a dialog; here the dialog's fields are filled as a person would.
  const answerNewForm = async (fill) => {
    const { dhConfirm } = await import('@/lib/utils/dialog');
    dhConfirm.mockImplementationOnce(async (html) => {
      const box = document.createElement('div');
      box.id = 'test-dialog';
      box.innerHTML = html;
      document.body.appendChild(box);
      // The person answers after the dialog is up.
      await new Promise((r) => setTimeout(r, 0));
      fill?.(box);
      return true;
    });
  };

  test('a new form starts from the table\'s slot groups', async () => {
    const { tab, store } = makeTab();
    await answerNewForm(() => { document.getElementById('form-new-name').value = 'short'; });
    await act(async () => { await tab.newForm(); });
    // One table: the dialog names it and offers no choice.
    expect(document.getElementById('form-new-class')).toBeNull();
    expect(document.getElementById('test-dialog').textContent).toMatch(/Clinic visit/);
    document.getElementById('test-dialog').remove();
    const f = store.get('form_test').short;
    expect(f.class).toBe('Visit');
    expect(f.sections.map((s) => s.title)).toEqual(['Who you are', 'Measurements', 'Other']);
    expect(document.getElementById('form-tab-variation').value).toBe('short');
    // New forms start with Menus beside text boxes on.
    expect(f.menu_beside_input).toBe(true);
    expect(document.getElementById('form-tab-menu-beside').checked).toBe(true);
  });

  test('with several tables, New form asks which one; the form\'s table then shows read-only', async () => {
    const { tab, se, store } = makeTab();
    const schema = YAML.parse(yamlText);
    schema.classes.Followup = { name: 'Followup', title: 'Follow-up call', slots: ['person', 'notes'] };
    const twoTables = YAML.stringify(schema);
    se._buildSchemaYaml = () => ({ schema_name: 'form_test', yaml_string: twoTables });
    act(() => tab.refresh());
    await answerNewForm((box) => {
      const sel = box.querySelector('#form-new-class');
      expect([...sel.options].map((o) => o.value)).toEqual(['Visit', 'Followup']);
      // The suggested name follows the picked table.
      sel.value = 'Followup';
      sel.dispatchEvent(new Event('change'));
    });
    await act(async () => { await tab.newForm(); });
    expect(document.getElementById('form-new-name').value).toBe('Followup_form');
    document.getElementById('test-dialog').remove();
    const f = store.get('form_test').Followup_form;
    expect(f.class).toBe('Followup');
    expect(f.title).toBe('Follow-up call');
    // Form details shows the table, and it can't be changed.
    const cls = document.getElementById('form-tab-class');
    expect(cls.value).toBe('Followup');
    expect(cls.disabled).toBe(true);
  });

  test('a cancelled New form makes nothing', async () => {
    const { tab, store } = makeTab();
    const before = Object.keys(store.get('form_test'));
    const { dhConfirm } = await import('@/lib/utils/dialog');
    dhConfirm.mockImplementationOnce(async () => false);
    await act(async () => { await tab.newForm(); });
    expect(Object.keys(store.get('form_test'))).toEqual(before);
  });
});

describe('the Form tab\'s schema', () => {
  test('every table column and Form details field comes from it, with help', async () => {
    const { tableFields, editorFields, TABLE_CLASS } = await import('@/lib/form/editorSchema.js');
    const { ALL_TESTS } = await import('@/lib/form/conditions.js');
    const { CHOICES_AS } = await import('@/lib/form/model.js');
    const { tab } = makeTab();
    for (const key of Object.keys(TABLE_CLASS)) {
      const fields = key === 'details' ? editorFields('FormDetails') : tableFields(key);
      expect(fields.length).toBeGreaterThan(2);
      for (const f of fields) {
        expect(f.title, `${key}.${f.name}`).toBeTruthy();
        expect(f.description.length, `${key}.${f.name} has help`).toBeGreaterThan(20);
      }
      if (key !== 'details') {
        const { columns, colHeaders } = tab.columns(key);
        expect(columns.map((c) => c.data)).toEqual(fields.map((f) => f.name));
        expect(colHeaders).toEqual(fields.map((f) => f.title));
      }
    }
    // The schema's menus are the ones the form engine knows.
    const values = (cls, slot) => editorFields(cls).find((f) => f.name === slot).enumValues.map((v) => v.value);
    expect(values('FormRule', 'test').sort()).toEqual([...ALL_TESTS].sort());
    expect(values('FormDetails', 'choices_as').sort()).toEqual([...CHOICES_AS].sort());
    expect(values('FormMessage', 'style')).toEqual(['advice', 'alert', 'info', 'document']);
  });

  test('a click on a column header or a Form details label shows its help', () => {
    const { tab } = makeTab();
    act(() => document.querySelector('[data-tier="detail"] [data-table="rules"]').click());
    const th = [...document.querySelectorAll('#form-tab-table-rules th.dhg-colhead')].find((h) => h.textContent.includes('Test'));
    expect(th).toBeTruthy();
    act(() => th.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    let help = document.querySelector('.form-tab-help');
    expect(help.querySelector('.form-tab-help-title').textContent).toBe('Test');
    expect(help.textContent).toMatch(/does not hold/);
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.querySelector('.form-tab-help')).toBeNull();
    const label = document.querySelector('.form-tab-help-label[data-slot="randomize_choices"]');
    expect(label.textContent).toBe('Randomize choices');
    act(() => label.click());
    help = document.querySelector('.form-tab-help');
    expect(help.textContent).toMatch(/ordered scales are only flipped/);
    expect(tab.hots.rules).toBeTruthy();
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
    expect(await p).toBe('<p>Hello <strong>there</strong></p><p>x</p>');
    p = openHtmlEditor({ html: '<p>a</p>' });
    document.querySelector('[data-act="cancel"]').click();
    expect(await p).toBeNull();
    expect(document.querySelector('.dh-html-editor')).toBeNull();
  });
});
