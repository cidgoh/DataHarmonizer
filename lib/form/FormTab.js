// Schema Editor's Form tab: edits the form layouts a schema keeps in
// extensions.forms (see lib/form/FORM_ENGINE_HELP.md), in two tiers of
// tables, like the Class and Field tabs:
//
//   top tier     Questions and text  each section's questions, text blocks
//                                    and references, with the form-only
//                                    settings of each question
//   second tier  Form details        the form's table, title, version and
//                                    form-wide settings
//                Sections            the form's sections and their parts
//                Question choices    form settings of menu values
//                Rules               one row per condition (question, test,
//                                    values); set / clear / show / hide /
//                                    enable / disable columns
//                Messages            help and document messages
//
// The second tier shows what relates to the row selected in the top tier
// (see related() in formTables.js), or every record with "Show all records".
// Html content (question wording, text blocks, messages) opens in a WYSIWYG
// editor when its cell is clicked. Every change is written straight back to
// SchemaEditor.schemaForms, which _buildSchemaYaml() saves as extensions.forms.

import YAML from 'yaml';
import HotShim from '../grid/HotShim.jsx';
import { schemaFromText } from './load.js';
import { buildFormModel, formClasses } from './model.js';
import $ from 'jquery';
import {
  variationToTables, tablesToVariation, related, choiceNames, DELIM, nameKinds, testsFor, ruleGroups,
} from './formTables.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { openHtmlEditor } from './htmlEditor.js';
import { Html } from './html.jsx';
import { ALL_TESTS } from './conditions.js';
import { dhAlert, dhConfirm } from '../utils/dialog';

const opts = (values) => values.map((v) => (typeof v === 'object' ? v : { _id: v, label: v || '(none)' }));
const INITIALLY = opts(['', 'hidden', 'disabled']);
const SECTION_TYPES = opts(['questionnaire', 'content', 'report', 'printable_form']);
const KINDS = opts(['question', 'text', 'reference']);
const WIDGETS = opts(['', 'chips', 'list', 'menu', 'textarea', 'daterange']);
const MESSAGE_TYPES = opts(['help', 'document']);
const MESSAGE_STYLES = opts(['advice', 'alert', 'info', 'document']);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plainText = (html) => {
  const d = document.createElement('div');
  d.innerHTML = String(html ?? '').replace(/<br\s*\/?>|<\/p>/gi, ' ');
  return d.textContent.replace(/\s+/g, ' ').trim();
};

const TOP = [
  { key: 'items', label: 'Questions and text' },
];
const DETAIL = [
  { key: 'details', label: 'Form details', panel: true },
  { key: 'sections', label: 'Sections', all: true },
  { key: 'values', label: 'Question choices' },
  { key: 'rules', label: 'Rules' },
  { key: 'messages', label: 'Messages' },
];
const HTML_PROPS = { sections: ['content'], items: ['content'], values: ['label', 'description'], messages: ['content'] };
const isEmptyRow = (r) => !r || !Object.entries(r).some(([k, x]) => !k.startsWith('_') && x !== '' && x !== null && x !== undefined && x !== false);

export class FormTab {
  constructor(schemaEditor) {
    this.se = schemaEditor;
    this.hots = {};
    this.views = {}; // table key -> the row objects its grid shows, in grid order
    this.tables = null; // table key -> every row object of the form
    this.schemaName = null;
    this.variation = null;
    this.schema = null;
    this.top = 'items';
    this.detail = 'values';
    this.showAll = false;
    this.selected = null; // the top-tier row whose related records the second tier shows
  }

  /** Add the tab and its pane once. */
  ensure() {
    if (document.getElementById('form-tab-btn')) return;
    // The tab bar was rebuilt (a new schema was loaded): start the pane over too.
    document.getElementById('form-tab-pane')?.remove();
    this.hots = {};
    this.views = {};
    this.schemaName = null;
    const li = document.createElement('li');
    li.className = 'nav-item disabled';
    li.id = 'tab-bar-Form';
    li.innerHTML = `<a class="nav-link disabled" id="form-tab-btn" href="#form-tab-pane" data-toggle="tab" role="tab"
      title="Lay out a table of the selected schema as a form">Form</a>`;
    this.place(li);

    // Mini tabs like the Schema Builder's other lower tabs (Prefix / Setting / …).
    const strip = (tier, list, extra = '') => `<div class="dh-lower-tab-strip form-tab-pills" data-tier="${tier}">
      ${list.map((t) => `<span class="dh-lower-panel-label" role="tab" tabindex="0" data-table="${t.key}">${t.label}</span>`).join('')}${extra}</div>`;
    const pane = document.createElement('div');
    pane.id = 'form-tab-pane';
    pane.className = 'tab-pane fade';
    pane.innerHTML = `
      <div class="form-tab">
        <div class="form-tab-bar">
          <label>Form <select id="form-tab-variation"></select></label>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="form-tab-new">New form…</button>
          <button type="button" class="btn btn-sm btn-primary" id="form-tab-demo">Demo form</button>
          <span id="form-tab-problems" class="form-tab-problems"></span>
        </div>
        <div id="form-tab-message" class="form-tab-message"></div>
        <div id="form-tab-tiers" class="form-tab-tiers">
          <div class="form-tab-tier form-tab-tier-top">
            ${strip('top', TOP)}
            <div class="form-tab-body">
              ${TOP.map((t) => `<div class="form-tab-table form-tab-top" id="form-tab-table-${t.key}" style="display:none"></div>`).join('')}
            </div>
          </div>
          <div class="form-tab-tier form-tab-tier-detail">
            ${strip('detail', DETAIL, `
              <label class="form-tab-all"><input type="checkbox" id="form-tab-show-all"> Show all records</label>
              <span id="form-tab-related" class="form-tab-related"></span>`)}
            <div class="form-tab-body">
          ${DETAIL.filter((t) => !t.panel).map((t) => `<div class="form-tab-table form-tab-detail" id="form-tab-table-${t.key}" style="display:none"></div>`).join('')}
          <div class="form-tab-details" id="form-tab-table-details" style="display:none">
            <label>Table <select id="form-tab-class"></select></label>
            <label title="The form's id in the schema (extensions.forms), as in form.html?form=…">Name <input id="form-tab-name" type="text" size="24" spellcheck="false"></label>
            <label>Title <input id="form-tab-title" type="text" size="40"></label>
            <label>Version <input id="form-tab-version" type="text" size="10"></label>
            <span class="form-tab-details-top">Description</span>
            <div id="form-tab-description" class="form-tab-description-text" role="button" tabindex="0" title="Click to edit"></div>
            <label title="How the form shows menus. A question's own Input setting overrides it.">Choices as <select id="form-tab-choices-as">
              <option value="chips_or_menu">chips, or a pulldown</option>
              <option value="chips_or_list">chips, or radio buttons and checkboxes</option>
              <option value="list">radio buttons and checkboxes (printable)</option>
              <option value="menu">pulldowns</option>
            </select></label>
            <div class="form-tab-details-checks">
              <label title="Show each respondent the questions of each section in a random order. Text blocks, references and follow-up questions stay in place."><input type="checkbox" id="form-tab-rand-questions"> Randomize questions</label>
              <label title="Show the choices of each chip or option-list question in a random order. Exclusive choices stay in place; ordered scales are only flipped."><input type="checkbox" id="form-tab-rand-choices"> Randomize choices</label>
              <label title="Where a typed answer can also be a menu value (such as a missing-value code), put a pulldown of the menu on the same line as the box."><input type="checkbox" id="form-tab-menu-beside"> Menus beside text boxes</label>
            </div>
            <div class="form-tab-details-buttons">
              <button type="button" class="btn btn-sm btn-outline-danger" id="form-tab-delete">Delete form</button>
            </div>
          </div>
            </div>
          </div>
        </div>
      </div>`;
    document.getElementById('data-harmonizer-grid')?.appendChild(pane);

    const choose = (ul, e) => {
      const a = e.target.closest('[data-table]');
      if (!a) return;
      e.preventDefault();
      if (ul.dataset.tier === 'top') {
        this.top = a.dataset.table;
        this.selected = null;
        this.showTop();
      } else {
        this.detail = a.dataset.table;
      }
      this.showDetail();
    };
    pane.querySelectorAll('.form-tab-pills').forEach((ul) => {
      ul.addEventListener('click', (e) => choose(ul, e));
      ul.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') choose(ul, e); });
    });
    pane.querySelector('#form-tab-show-all').addEventListener('change', (e) => {
      this.showAll = e.target.checked;
      this.showDetail();
    });
    pane.querySelector('#form-tab-variation').addEventListener('change', (e) => {
      this.variation = e.target.value || null;
      this.load();
    });
    pane.querySelector('#form-tab-class').addEventListener('change', (e) => this.setFormField('class', e.target.value, true));
    pane.querySelector('#form-tab-name').addEventListener('change', (e) => this.renameForm(e.target.value));
    pane.querySelector('#form-tab-title').addEventListener('change', (e) => {
      this.setFormField('title', e.target.value);
      this.fillFormMenu();
    });
    pane.querySelector('#form-tab-version').addEventListener('change', (e) => this.setFormField('version', e.target.value));
    const desc = pane.querySelector('#form-tab-description');
    desc.addEventListener('click', () => this.editDescription());
    desc.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.editDescription();
      }
    });
    pane.querySelector('#form-tab-rand-questions').addEventListener('change', (e) => this.setFormField('randomize_questions', e.target.checked || ''));
    pane.querySelector('#form-tab-rand-choices').addEventListener('change', (e) => this.setFormField('randomize_choices', e.target.checked || ''));
    pane.querySelector('#form-tab-choices-as').addEventListener('change', (e) => this.setFormField('choices_as', e.target.value === 'chips_or_menu' ? '' : e.target.value));
    pane.querySelector('#form-tab-menu-beside').addEventListener('change', (e) => this.setFormField('menu_beside_input', e.target.checked || ''));
    pane.querySelector('#form-tab-new').addEventListener('click', () => this.newForm());
    pane.querySelector('#form-tab-delete').addEventListener('click', () => this.deleteForm());
    pane.querySelector('#form-tab-demo').addEventListener('click', () => this.se.demoForm({ variation: this.variation }));

    $('#form-tab-btn').on('shown.bs.tab', () => {
      this.schemaName = null; // rebuild: other tabs may have changed the schema
      this.refresh();
      $('#add-row').closest('.input-group').addClass('d-none');
      this.se.context.footer?.updateAddRowTargets?.([]);
    });
    $('#form-tab-btn').on('hide.bs.tab', () => {
      $('#add-row').closest('.input-group').removeClass('d-none');
    });
  }

  /** Put the tab right after the Translation tab, else at the end of the tab bar. */
  place(li) {
    const translation = document.getElementById('tab-bar-Translation');
    if (translation) {
      if (translation.nextElementSibling !== li) translation.after(li);
      return;
    }
    const bar = document.getElementById('data-harmonizer-tabs');
    if (bar && bar.lastElementChild !== li) bar.appendChild(li);
  }

  /** The schema to edit: the one selected on the Schema tab, or null. */
  schemaToEdit() {
    try {
      const picked = this.se.getSchemaEditorSelectedSchema();
      return picked ? String(picked) : null;
    } catch (e) {
      return null; // nothing selected
    }
  }

  /** Grey out the Form tab (no schema selected). */
  setEnabled(on) {
    const btn = document.getElementById('form-tab-btn');
    for (const el of [btn, btn?.parentElement]) el?.classList.toggle('disabled', !on);
  }

  /** Enable the tab when there is a schema; rebuild it when it is showing. */
  refresh() {
    const btn = document.getElementById('form-tab-btn');
    if (!btn) return;
    // The tab bar may have been rebuilt; keep the tab after Translation.
    if (btn.parentElement) this.place(btn.parentElement);
    const name = this.schemaToEdit();
    this.setEnabled(!!name);
    const pane = document.getElementById('form-tab-pane');
    if (!name) {
      if (pane?.classList.contains('active')) {
        document.getElementById('form-tab-message').textContent = 'Select a schema on the Schema tab to edit its forms.';
      }
      return;
    }
    if (!pane?.classList.contains('active')) return;
    if (name !== this.schemaName) {
      this.schemaName = name;
      const forms = this.se.getSchemaForms(name) ?? {};
      if (!this.variation || !forms[this.variation]) this.variation = Object.keys(forms)[0] ?? null;
    }
    this.load();
  }

  /** The schema as Schema Editor would save it, with induced class slots. */
  readSchema() {
    const result = this.se._buildSchemaYaml(this.schemaName);
    if (!result) return null;
    return schemaFromText(result.yaml_string, 'schema.yaml');
  }

  forms(create = false) {
    return this.se.getSchemaForms(this.schemaName, create);
  }

  load() {
    const msg = document.getElementById('form-tab-message');
    msg.textContent = '';
    try {
      this.schema = this.readSchema();
    } catch (e) {
      this.schema = null;
      msg.textContent = `The schema can't be read yet: ${e.message}`;
    }
    const forms = this.forms() ?? {};
    this.fillFormMenu();
    const classes = this.schema ? formClasses(this.schema) : [];
    document.getElementById('form-tab-class').innerHTML = classes.map((c) => `<option value="${esc(c.name)}">${esc(c.title)}</option>`).join('');
    const v = this.variation ? forms[this.variation] : null;
    for (const id of ['form-tab-name', 'form-tab-delete', 'form-tab-class', 'form-tab-title', 'form-tab-version', 'form-tab-description', 'form-tab-demo', 'form-tab-rand-questions', 'form-tab-rand-choices', 'form-tab-menu-beside', 'form-tab-choices-as']) {
      document.getElementById(id).disabled = !v;
    }
    const tiers = document.getElementById('form-tab-tiers');
    if (!v) {
      if (!msg.textContent) {
        msg.textContent = classes.length
          ? 'This schema has no form layout yet. "New form…" starts one for a table. "Demo selected Form" in the File menu shows any table as a plain form.'
          : 'Add a table with fields to this schema to lay it out as a form.';
      }
      this.tables = null;
      tiers.style.display = 'none';
      document.getElementById('form-tab-problems').textContent = '';
      return;
    }
    tiers.style.display = '';
    const className = v.class && this.schema?.classes?.[v.class] ? v.class : classes[0]?.name;
    document.getElementById('form-tab-class').value = className ?? '';
    document.getElementById('form-tab-name').value = this.variation ?? '';
    document.getElementById('form-tab-title').value = v.title ?? '';
    document.getElementById('form-tab-version').value = v.version ?? '';
    document.getElementById('form-tab-rand-questions').checked = v.randomize_questions === true || v.randomize_questions === 'true';
    document.getElementById('form-tab-rand-choices').checked = v.randomize_choices === true || v.randomize_choices === 'true';
    document.getElementById('form-tab-choices-as').value = ['chips_or_list', 'list', 'menu'].includes(v.choices_as) ? v.choices_as : 'chips_or_menu';
    document.getElementById('form-tab-menu-beside').checked = v.menu_beside_input === true || v.menu_beside_input === 'true';
    this.className = className;
    this.tables = variationToTables(v, this.schema ?? {}, className);
    if (this.tables.notes?.length) msg.textContent = this.tables.notes.join(' ');
    this.showDescription(v.description);
    this.selected = null;
    this.updateProblems();
    this.showTop();
    this.showDetail();
  }

  setFormField(key, value, reload = false) {
    const forms = this.forms();
    if (!forms || !this.variation) return;
    const v = { ...(forms[this.variation] ?? {}) };
    if (value === '' || value === null || value === undefined) delete v[key];
    else v[key] = value;
    forms[this.variation] = v;
    if (reload) this.load();
    else this.updateProblems();
  }

  /** The form's description in full, as the form shows it (safe tags only). */
  showDescription(html) {
    const el = document.getElementById('form-tab-description');
    if (!el) return;
    if (this.descRoot?.el !== el) this.descRoot = { el, root: createRoot(el) };
    const text = String(html ?? '').trim();
    this.descRoot.root.render(text ? React.createElement(Html, { text }) : React.createElement('span', { className: 'form-tab-none' }, '(none)'));
  }

  async editDescription() {
    const v = this.forms()?.[this.variation];
    if (!v) return;
    const html = await openHtmlEditor({ title: 'Form description', html: v.description ?? '' });
    if (html === null) return;
    this.setFormField('description', html);
    this.showDescription(html);
  }

  newForm() {
    if (!this.schemaName) return;
    const classes = this.schema ? formClasses(this.schema) : [];
    if (!classes.length) {
      dhAlert('Add a table with fields to this schema first.');
      return;
    }
    let cls = classes[0].name;
    try {
      const picked = this.se.getSchemaEditorSelectedClass();
      if (classes.some((c) => c.name === picked)) cls = picked;
    } catch (e) { /* no class selected */ }
    const name = (window.prompt(`Name for a new form of the ${cls} table (letters, digits and _):`, `${cls}_form`) || '').trim();
    if (!name) return;
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) {
      dhAlert('A form name may use letters, digits, _ . and -, and starts with a letter or _.');
      return;
    }
    const forms = this.forms(true);
    if (forms[name]) {
      dhAlert(`This schema already has a form named "${name}".`);
      return;
    }
    // Start from the table's slot groups, as the plain form shows them.
    let sections = [];
    try {
      const m = buildFormModel(this.schema, { className: cls });
      sections = m.topSections.map((s) => ({ name: s.id, title: s.title, items: s.items.map((i) => i.id) }));
    } catch (e) {
      sections = [];
    }
    forms[name] = { title: this.schema.classes[cls]?.title || cls, class: cls, sections };
    this.variation = name;
    this.load();
  }

  /** The Form menu: each form as "Title (name)". */
  fillFormMenu() {
    const forms = this.forms() ?? {};
    const sel = document.getElementById('form-tab-variation');
    sel.innerHTML = Object.entries(forms).map(([k, v]) => `<option value="${esc(k)}">${esc(v?.title || k)} (${esc(k)})</option>`).join('')
      || '<option value="">No forms yet</option>';
    sel.value = this.variation ?? '';
  }

  /** Form details' Name: the form's key in extensions.forms. */
  renameForm(newName) {
    const forms = this.forms();
    const field = document.getElementById('form-tab-name');
    if (!forms?.[this.variation]) return;
    const name = String(newName ?? '').trim();
    const undo = (msg) => {
      if (msg) dhAlert(msg);
      field.value = this.variation;
    };
    if (!name || name === this.variation) return undo();
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) {
      return undo('A form name starts with a letter or "_" and has only letters, digits, "_" and "-", so it can go in an address (form.html?form=…).');
    }
    if (forms[name]) return undo(`This schema already has a form named "${name}".`);
    const entries = Object.entries(forms).map(([k, v]) => [k === this.variation ? name : k, v]);
    for (const k of Object.keys(forms)) delete forms[k];
    Object.assign(forms, Object.fromEntries(entries));
    this.variation = name;
    this.load();
  }

  async deleteForm() {
    const forms = this.forms();
    if (!forms?.[this.variation]) return;
    const ok = await dhConfirm(`Delete the form "${this.variation}" from this schema? Its sections, messages and rules go with it. The schema's tables and fields stay as they are.`,
      { title: 'Delete form', okLabel: 'Delete' });
    if (!ok) return;
    delete forms[this.variation];
    this.variation = Object.keys(forms)[0] ?? null;
    if (!this.variation) this.se.setSchemaForms(this.schemaName, null);
    this.load();
  }

  /** Save the tables into the form, after an edit. */
  commit() {
    const forms = this.forms();
    if (!forms || !this.variation || !this.tables) return;
    const tables = Object.fromEntries(Object.entries(this.tables).map(([k, rows]) => [k, rows.filter((r) => !isEmptyRow(r))]));
    forms[this.variation] = tablesToVariation(tables, forms[this.variation], this.schema, this.className);
    this.updateProblems();
  }

  updateProblems() {
    const el = document.getElementById('form-tab-problems');
    if (!el) return;
    try {
      const s = structuredClone(this.schema ?? {});
      s.extensions = { ...(s.extensions ?? {}), forms: { tag: 'forms', value: structuredClone(this.forms() ?? {}) } };
      const m = buildFormModel(s, { variation: this.variation });
      el.textContent = m.problems.length ? `${m.problems.length} form ${m.problems.length === 1 ? 'problem' : 'problems'}` : 'No form problems';
      el.title = m.problems.map((p) => p.text).join('\n');
      el.classList.toggle('has-problems', m.problems.length > 0);
    } catch (e) {
      el.textContent = e.message;
      el.title = '';
      el.classList.add('has-problems');
    }
  }

  showTop() {
    this.pick('top', this.top);
    if (this.tables) this.grid(this.top, this.tables[this.top]);
  }

  /** The second tier: records related to the selected top-tier row, or all of them. */
  showDetail() {
    this.pick('detail', this.detail);
    const label = document.getElementById('form-tab-related');
    const tab = DETAIL.find((t) => t.key === this.detail);
    // Show all records and the related note are for the filtered tables.
    const fixed = tab?.panel || tab?.all;
    document.querySelector('#form-tab-pane .form-tab-all').style.display = fixed ? 'none' : '';
    label.style.display = fixed ? 'none' : '';
    if (tab?.panel || !this.tables) return;
    if (tab?.all) {
      this.grid(this.detail, this.tables[this.detail]);
      return;
    }
    const all = this.tables[this.detail];
    let rows = all;
    if (!this.showAll) {
      if (this.selected && !isEmptyRow(this.selected)) {
        const rel = related(this.tables, this.schema ?? {}, this.className, this.selected);
        rows = all.filter((_, i) => rel[this.detail].has(i));
        label.textContent = `Related to ${this.selected.kind && this.selected.kind !== 'question' ? this.selected.kind : this.selected.kind ? 'question' : 'section'} ${this.selected.name}`;
      } else {
        rows = [];
        label.textContent = 'Select a row above to see its related records.';
      }
    } else label.textContent = '';
    this.grid(this.detail, rows);
  }

  pick(tier, key) {
    for (const a of document.querySelectorAll(`#form-tab-pane .form-tab-pills[data-tier="${tier}"] [data-table]`)) a.classList.toggle('active', a.dataset.table === key);
    for (const t of tier === 'top' ? TOP : DETAIL) document.getElementById(`form-tab-table-${t.key}`).style.display = t.key === key ? '' : 'none';
  }

  /** Show rows (objects of this.tables[key]) in the table's grid. */
  grid(key, rows) {
    const view = [...rows];
    this.views[key] = view;
    const { columns, colHeaders } = this.columns(key);
    const minSpareRows = key === 'values' ? 0 : 1;
    if (this.hots[key]) {
      this.hots[key].updateSettings({ columns, colHeaders, minSpareRows, data: view });
      this.hots[key].refreshDimensions();
      this.hots[key].render();
      return;
    }
    const container = document.getElementById(`form-tab-table-${key}`);
    const tab = this;
    const hot = new HotShim(container, {
      data: view,
      columns,
      colHeaders,
      width: '100%',
      height: '100%',
      rowHeaders: true,
      minSpareRows,
      manualColumnResize: true,
      columnSorting: false, // rows keep the form's order
      wordWrap: true,
      rowHeights: 23,
      contextMenu: key !== 'values',
      undo: true,
      multivaluedDelimiter: DELIM,
      search: {},
      cells(row, col, prop) {
        if (key === 'rules') return tab.ruleCell(row, prop);
        const r = tab.views[key]?.[row];
        if (key !== 'items' || !r) return {};
        // A question's title is its slot's; settings for questions only are locked on text and references.
        if (r.kind === 'question' && (prop === 'title' || prop === 'see_also')) return { readOnly: true };
        if (r.kind && r.kind !== 'question' && ['widget', 'follows', 'finish_button', 'required', 'placeholder', 'omit'].includes(prop)) return { readOnly: true };
        return {};
      },
    });
    const full = () => tab.tables[key];
    // New rows in a filtered view go after the record shown above them.
    const addToFull = (obj, at) => {
      const v = tab.views[key];
      const before = at > 0 ? v[at - 1] : null;
      const i = before ? full().indexOf(before) : -1;
      if (i >= 0) full().splice(i + 1, 0, obj);
      else full().push(obj);
    };
    hot.addHook('afterChange', (changes, source) => {
      if (!changes || source === 'loadData') return;
      const v = tab.views[key];
      for (const [row, p, , value] of changes) {
        const prop = typeof p === 'number' ? hot.colToProp(p) : p;
        let obj = v[row];
        if (!obj) {
          obj = key === 'items' ? { kind: 'text', section: tab.selected?.section ?? '' } : key === 'messages' ? { type: 'help' } : {};
          v[row] = obj;
        }
        if (!full().includes(obj)) addToFull(obj, row);
        obj[prop] = value;
        // An ordered scale is a setting of the whole enumeration.
        if (key === 'values' && prop === 'ordered') {
          for (const r of full()) if (r.enum === obj.enum) r.ordered = value;
          setTimeout(() => {
            hot.loadData(tab.views[key]);
          }, 0);
        }
      }
      tab.commit();
      if (key === 'items' || key === 'sections' || key === 'messages' || key === 'rules') tab.refreshMenus();
    });
    hot.addHook('afterCreateRow', (at, amount) => {
      const v = tab.views[key];
      const fresh = Array.from({ length: amount }, () => (key === 'items' ? { kind: 'text' } : key === 'messages' ? { type: 'help' } : {}));
      v.splice(at, 0, ...fresh);
      fresh.forEach((o, i) => addToFull(o, at + i));
      tab.commit();
    });
    hot.addHook('afterRemoveRow', (physRows) => {
      const v = tab.views[key];
      for (const r of [...(physRows ?? [])].sort((a, b) => b - a)) {
        const obj = v[r];
        v.splice(r, 1);
        const i = full().indexOf(obj);
        if (i >= 0) full().splice(i, 1);
      }
      tab.commit();
    });
    if (key === 'items') {
      hot.addHook('afterSelection', (row) => {
        const r = tab.views[key]?.[row] ?? null;
        if (r === tab.selected) return;
        tab.selected = r;
        if (!tab.showAll) tab.showDetail();
      });
    }
    hot.addHook('afterOnCellMouseDown', async (event, coords) => {
      if (coords.row < 0 || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
      const prop = hot.colToProp(coords.col);
      if (!(HTML_PROPS[key] ?? []).includes(prop)) return;
      const r = tab.views[key]?.[hot.toPhysicalRow(coords.row)] ?? {};
      const what = key === 'items'
        ? (r.kind === 'reference' ? `Reference: ${r.title || r.name || ''}` : r.kind === 'text' ? `Text: ${r.name || r.title || ''}` : `Question wording: ${r.name ?? ''}`)
        : key === 'messages' ? `Message: ${r.id ?? ''}` : key === 'values' ? `${r.enum} ${r.value}: ${prop === 'label' ? 'label' : 'hint'}` : `Section: ${r.name ?? ''}`;
      const html = await openHtmlEditor({ title: what, html: r[prop] ?? '' });
      if (html === null) return;
      hot.setDataAtCell(coords.row, coords.col, html, 'edit');
    });
    this.hots[key] = hot;
  }

  /** Menus that list sections or messages follow edits to those tables. */
  refreshMenus() {
    for (const key of Object.keys(this.hots)) {
      const { columns } = this.columns(key);
      this.hots[key].updateSettings({ columns });
    }
  }

  columns(key) {
    const sectionNames = opts(['', ...(this.tables?.sections ?? []).map((s) => s.name).filter(Boolean)]);
    const choices = opts(['', ...choiceNames(this.schema ?? {}, this.className)]);
    const messageIds = opts((this.tables?.messages ?? []).map((m) => m.id).filter(Boolean));
    const html = (data, width = 260) => ({
      data,
      width,
      readOnly: true,
      className: 'form-tab-html',
      renderer(hot, td, row, col, prop, value, cellProperties) {
        HotShim.renderers.TextRenderer(hot, td, row, col, prop, plainText(value) || '', cellProperties);
        td.title = 'Click to edit';
      },
    });
    const select = (data, source, width = 110) => ({ data, type: 'key-value-list', source, width });
    const multi = (data, source, width = 140) => ({ data, type: 'autocomplete', source, multivalued: true, width });
    const check = (data, width = 70) => ({ data, type: 'checkbox', width });
    const text = (data, width = 140, extra = {}) => ({ data, width, ...extra });
    switch (key) {
      case 'sections':
        return {
          columns: [text('name', 150), select('parent', sectionNames, 140), text('title', 200), select('section_type', SECTION_TYPES, 120),
            select('initially', INITIALLY, 90), check('parts_as_pages', 110), text('submit_button', 120), html('content', 320)],
          colHeaders: ['Name', 'Part of', 'Title', 'Type', 'Initially', 'Parts as pages', 'Submit button', 'Description'],
        };
      case 'items':
        return {
          columns: [select('section', sectionNames, 130), select('kind', KINDS, 90), text('name', 150), text('title', 180), html('content', 300),
            select('widget', WIDGETS, 90), select('follows', choices, 170), select('initially', INITIALLY, 90), text('finish_button', 130),
            multi('help', messageIds), check('required', 80), text('placeholder', 120), text('see_also', 180), check('omit', 60)],
          colHeaders: ['Section', 'Kind', 'Name (slot)', 'Title', 'Wording / text', 'Input', 'Follows', 'Initially', 'Finish button',
            'Help', 'Required', 'Placeholder', 'Link (reference)', 'Omit'],
        };
      case 'values':
        return {
          columns: [text('enum', 160, { readOnly: true }), text('value', 160, { readOnly: true }), text('title', 220, { readOnly: true }), html('label', 220),
            html('description', 200), check('exclusive', 80), select('initially', INITIALLY, 90), check('selected', 80), multi('help', messageIds),
            check('ordered', 110)],
          colHeaders: ['Enumeration', 'Value', 'Title', 'Label (html)', 'Hint', 'Exclusive', 'Initially', 'Selected', 'Help', 'Ordered scale'],
        };
      case 'messages':
        return {
          columns: [text('id', 160), select('type', MESSAGE_TYPES, 100), select('style', MESSAGE_STYLES, 100), text('title', 220), html('content', 420)],
          colHeaders: ['Message', 'Type', 'Shown as', 'Title', 'Content'],
        };
      case 'rules':
      default: {
        const menus = this.ruleMenus();
        return {
          columns: [text('name', 150), text('description', 200), select('question', menus.questions, 220),
            select('test', opts(ALL_TESTS), 110), multi('values', [], 160),
            multi('set', menus.choices, 170), multi('clear', menus.choices, 150), multi('show', menus.show, 200),
            multi('hide', menus.page, 150), multi('enable', menus.page, 150), multi('disable', menus.page, 150),
            multi('triggers', menus.triggers, 150)],
          colHeaders: ['Rule', 'Description', 'When', 'Test', 'Values', 'Set', 'Clear', 'Show', 'Hide', 'Enable', 'Disable', 'Triggers'],
        };
      }
    }
  }

  /** What the Rules table's menus list, headed by section in form order. */
  ruleMenus() {
    const items = this.tables?.items ?? [];
    const sections = this.tables?.sections ?? [];
    const valuesOf = new Map();
    for (const c of choiceNames(this.schema ?? {}, this.className)) {
      const i = c.indexOf('=');
      const q = c.slice(0, i);
      if (!valuesOf.has(q)) valuesOf.set(q, []);
      valuesOf.get(q).push(c.slice(i + 1));
    }
    this.valuesOf = valuesOf;
    const short = (t) => (t.length > 60 ? `${t.slice(0, 57)}…` : t);
    const wording = (r) => short(plainText(r.content) || r.title || '');
    const order = [...sections.map((x) => x.name).filter(Boolean)];
    for (const r of items) if (!order.includes(r.section ?? '')) order.push(r.section ?? '');
    const title = (name) => sections.find((x) => x.name === name)?.title || name || 'Not in a section';
    const build = ({ sectionsToo = false, questions = false, choices = false, texts = false }) => {
      const out = [];
      for (const sec of order) {
        const group = `s:${sec}`;
        const part = [];
        if (sectionsToo && sec) part.push({ _id: sec, label: `${sec} (the whole section)`, optgroup: group });
        for (const r of items.filter((x) => (x.section ?? '') === sec && x.name)) {
          if (r.kind === 'question' || !r.kind) {
            if (questions) part.push({ _id: r.name, label: wording(r) ? `${r.name}: ${wording(r)}` : r.name, optgroup: group });
            if (choices) for (const v of valuesOf.get(r.name) ?? []) part.push({ _id: `${r.name}=${v}`, label: `${r.name}=${v}`, optgroup: group, depth: questions ? 1 : 0 });
          } else if (texts) part.push({ _id: r.name, label: `${r.name} (${r.kind})`, optgroup: group });
        }
        if (part.length) out.push({ _id: `__${group}`, label: title(sec), isGroupHeader: true, optgroup: group }, ...part);
      }
      return out;
    };
    const named = (header, ids) => (ids.length ? [{ _id: `__${header}`, label: header, isGroupHeader: true, optgroup: header },
      ...ids.map((id) => ({ _id: id, label: id, optgroup: header }))] : []);
    const buttons = this.finishButtons();
    const ruleNames = ruleGroups(this.tables?.rules).map((g) => String(g.rows[0].name ?? '').trim()).filter((n) => n && n.toLowerCase() !== 'or');
    const messages = (this.tables?.messages ?? []).map((m) => m.id).filter(Boolean);
    const page = [...build({ sectionsToo: true, questions: true, choices: true, texts: true }), ...named('Finished response buttons', buttons)];
    return {
      questions: [...build({ questions: true }), ...named('Rules', ruleNames), ...named('Finished response buttons', buttons)],
      choices: build({ choices: true }),
      page,
      show: [...page, ...named('Messages', messages)],
      triggers: [...build({ questions: true, choices: true }), ...named('Finished response buttons', buttons)],
    };
  }

  /** Per-row menus of the Rules table: the tests and values the row's question allows. */
  ruleCell(row, prop) {
    const r = this.views.rules?.[row];
    if (!r || (prop !== 'test' && prop !== 'values')) return {};
    const q = String(r.question ?? '').trim();
    const v = this.forms()?.[this.variation] ?? {};
    const kind = q ? nameKinds(v, this.schema, this.className)(q) ?? (this.valuesOf?.has(q) ? 'question' : null) : null;
    const attr = this.schema?.classes?.[this.className]?.attributes?.[q];
    if (prop === 'test') return { source: opts(testsFor(kind, attr, this.schema ?? {})) };
    const vals = this.valuesOf?.get(q);
    const test = String(r.test ?? '');
    if (kind === 'question' && vals?.length && (test === 'equals' || test === 'not equals' || !test)) return { source: opts(vals) };
    if (kind !== 'question' || ['answered', 'not answered'].includes(test)) return { readOnly: true };
    return { editor: 'text' };
  }

  finishButtons() {
    return (this.tables?.items ?? []).filter((r) => r.kind === 'question' && r.finish_button).map((r) => `finished:${r.name}`);
  }
}

export { YAML };
