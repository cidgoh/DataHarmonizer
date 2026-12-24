// Schema Editor's Form tab: edits the form layouts a schema keeps in
// extensions.forms (see lib/form/FORM_SETUP_HELP.md), in two tiers of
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

import { renameInLocales } from './formLocale.js';
import { reconcileGroups } from './formSync.js';
import { rowId, ruleId } from './formEdit.js';
import YAML from 'yaml';
import HotShim from '../grid/HotShim.jsx';
import { schemaFromText, FORM_READY, FORM_PAYLOAD, FORM_EDITOR_CHANGE, FORM_EDITOR_STATE, FORM_EDITOR_COMMAND } from './load.js';
import { buildFormModel, formClasses } from './model.js';
import $ from 'jquery';
import {
  variationToTables, tablesToVariation, related, choiceNames, DELIM, nameKinds, testsFor, ruleGroups,
} from './formTables.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { openHtmlEditor } from './htmlEditor.js';
import { Markdown } from './markdown.jsx';
import setupHelp from './FORM_SETUP_HELP.md?raw';
import { Html } from './html.jsx';
import { tableFields, tableUniqueKeys, editorFields, editorClass, TABLE_CLASS, showFieldHelp, closeFieldHelp } from './editorSchema.js';
import { checkCells, placeModelProblems, mergeProblems } from './formValidate.js';
import { dhAlert, dhConfirm } from '../utils/dialog';

const opts = (values) => values.map((v) => (typeof v === 'object' ? v : { _id: v, label: v || '(none)' }));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plainText = (html) => {
  const d = document.createElement('div');
  d.innerHTML = String(html ?? '').replace(/<br\s*\/?>|<\/p>/gi, ' ');
  return d.textContent.replace(/\s+/g, ' ').trim();
};

// A Form details field's label: its title, with its description as help.
const detailField = (slot) => editorFields('FormDetails').find((f) => f.name === slot);
const lab = (slot, cls = '') => `<span class="form-tab-help-label ${cls}" data-slot="${slot}" title="${esc(detailField(slot)?.description)}">${esc(detailField(slot)?.title ?? slot)}</span>`;
const tableTab = (key, extra = {}) => ({ key, label: editorClass(TABLE_CLASS[key]).title, ...extra });
const TOP = [tableTab('items')];
// Form details: the second tier's first tab in Tables; in Visual, a dialog from the Menu.
const DETAIL = [tableTab('details', { panel: true }), tableTab('sections', { all: true }), tableTab('values'), tableTab('rules'), tableTab('messages')];
const HTML_PROPS = { sections: ['content'], items: ['content'], values: ['label', 'description'], messages: ['content'] };
// The Form details panel's control for each field, for pointing at a problem.
const DETAIL_IDS = {
  class: 'form-tab-class', name: 'form-tab-name', title: 'form-tab-title', version: 'form-tab-version',
  description: 'form-tab-description', choices_as: 'form-tab-choices-as', randomize_questions: 'form-tab-rand-questions',
  randomize_choices: 'form-tab-rand-choices', menu_beside_input: 'form-tab-menu-beside',
  missing_values_apart: 'form-tab-missing-apart', show_guidance: 'form-tab-show-guidance',
};
const tableLabel = (key) => editorClass(TABLE_CLASS[key]).title;
const isEmptyRow = (r) => !r || !Object.entries(r).some(([k, x]) => !k.startsWith('_') && x !== '' && x !== null && x !== undefined && x !== false);

/**
 * The Tables view's second row (Sections, Question choices, Rules, Messages)
 * is switched off for now (Damion, 2026-12-22): the Visual view edits all of
 * these. Set this to true, or pass { secondTier: true }, to bring the row
 * back unchanged.
 */
const SECOND_TIER = true;

export class FormTab {
  constructor(schemaEditor, { secondTier = SECOND_TIER } = {}) {
    this.se = schemaEditor;
    this.secondTier = secondTier;
    this.pendingSelect = null; // a part to select once the Visual view's editor is ready
    this.hots = {};
    this.views = {}; // table key -> the row objects its grid shows, in grid order
    this.tables = null; // table key -> every row object of the form
    this.schemaName = null;
    this.variation = null;
    this.schema = null;
    this.top = 'items';
    this.detail = 'details'; // the second tier opens on Form details
    this.showAll = false;
    this.selected = null; // the top-tier row whose related records the second tier shows
    this.problems = []; // checkProblems(): every problem, placed on a cell where it can be
    this.marking = false; // after Validate: problem cells are coloured
    this.marks = new Map(); // "table|index|field" -> the problem shown on that cell
    this.rowIndex = {}; // table -> Map(row object -> index in this.tables[table])
    this.ptr = -1; // the problem Next Error last went to
    // Visual: the visual form editor (form_editor.html) in a frame; Tables: the tables.
    // The tab opens on Visual each time; the Menu switches.
    this.view = 'visual';
    this.frame = null; // the Visual view's frame, while it shows a form
    // The Visual view's editor asks for the schema, then sends back each edit.
    // Listened for here, once for each Form tab, whatever pane it draws in.
    window.addEventListener('message', (e) => this.onFrameMessage(e));
    window.addEventListener('resize', () => this.sizeFrame());
  }

  /** Add the tab and its pane once. */
  ensure() {
    if (document.getElementById('form-tab-btn')) return;
    // The tab bar was rebuilt (a new schema was loaded): start the pane over too.
    document.getElementById('form-tab-pane')?.remove();
    this.hots = {};
    this.views = {};
    this.schemaName = null;
    this.marking = false;
    this.problems = [];
    this.detail = 'details';
    const li = document.createElement('li');
    li.className = 'nav-item disabled';
    li.id = 'tab-bar-Form';
    li.innerHTML = `<a class="nav-link disabled" id="form-tab-btn" href="#form-tab-pane" data-toggle="tab" role="tab"
      title="Lay out a table of the selected schema as a form">Form</a>`;
    this.place(li);

    // Mini tabs like the Schema Builder's other lower tabs (Prefix / Setting / …).
    const strip = (tier, list, extra = '') => `<div class="dh-lower-tab-strip form-tab-pills" data-tier="${tier}">
      ${list.map((t) => `<span class="dh-lower-panel-label" role="tab" tabindex="0" data-table="${t.key}" title="${esc(editorClass(TABLE_CLASS[t.key]).description)}">${esc(t.label)}</span>`).join('')}${extra}</div>`;
    const pane = document.createElement('div');
    pane.id = 'form-tab-pane';
    pane.className = 'tab-pane fade';
    pane.innerHTML = `
      <div class="form-tab">
        <div class="form-tab-bar">
          <label>Form <select id="form-tab-variation"></select></label>
          <span class="form-tab-menu">
            <button type="button" class="btn btn-sm btn-outline-secondary" id="form-tab-menu" aria-haspopup="menu" aria-expanded="false">Menu ▾</button>
            <span class="form-tab-menu-list" role="menu" hidden>
              <button type="button" role="menuitem" id="form-tab-menu-details" title="The form's table, name, title, version, description and display settings">Form details…</button>
              <button type="button" role="menuitem" id="form-tab-new">New form…</button>
              <button type="button" role="menuitem" id="form-tab-menu-delete" class="danger">Delete form</button>
              <span class="form-tab-menu-sep" role="separator"></span>
              <button type="button" role="menuitemradio" data-view="visual" title="Edit the form as it looks, with its rules and messages beside it">Visual view</button>
              <button type="button" role="menuitemradio" data-view="tables" title="Edit the form in tables">Tables view</button>
            </span>
          </span>
          <button type="button" class="btn btn-sm btn-primary" id="form-tab-demo">Demo form</button>
          <span class="form-tab-visual-only form-tab-editor-tools" id="form-tab-editor-tools">
            <button type="button" class="btn btn-sm btn-outline-secondary" data-cmd="undo" title="Undo (Ctrl+Z)">Undo</button>
            <button type="button" class="btn btn-sm btn-outline-secondary" data-cmd="redo" title="Redo (Ctrl+Shift+Z)">Redo</button>
            <button type="button" class="form-tab-problems" data-cmd="problems" title="List the form's problems; click one to select what it is about"></button>
          </span>
          <button type="button" id="form-tab-problems" class="form-tab-problems form-tab-tables-only" title="List the form's problems and mark them in the tables"></button>
          <button type="button" class="btn btn-sm btn-outline-secondary form-tab-help-btn" id="form-tab-help" title="How to set up a form">Help</button>
        </div>
        <div id="form-tab-message" class="form-tab-message"></div>
        <div id="form-tab-tiers" class="form-tab-tiers">
          <div class="form-tab-tier form-tab-tier-top">
            ${strip('top', TOP)}
            <div class="form-tab-body">
              ${TOP.map((t) => `<div class="form-tab-table form-tab-top" id="form-tab-table-${t.key}" style="display:none"></div>`).join('')}
            </div>
          </div>
          <div class="form-tab-tier form-tab-tier-detail"${this.secondTier ? '' : ' hidden'}>
            ${strip('detail', DETAIL, `
              <label class="form-tab-all"><input type="checkbox" id="form-tab-show-all"> Show all records</label>
              <span id="form-tab-related" class="form-tab-related"></span>`)}
            <div class="form-tab-body">
              ${DETAIL.filter((t) => !t.panel).map((t) => `<div class="form-tab-table form-tab-detail" id="form-tab-table-${t.key}" style="display:none"></div>`).join('')}
            <div class="form-tab-details" id="form-tab-table-details" style="display:none">
              <label>${lab('class')} <select id="form-tab-class"></select></label>
              <label>${lab('name')} <input id="form-tab-name" type="text" size="24" spellcheck="false"></label>
              <label>${lab('title')} <input id="form-tab-title" type="text" size="40"></label>
              <label>${lab('version')} <input id="form-tab-version" type="text" size="10"></label>
              ${lab('description', 'form-tab-details-top')}
              <div id="form-tab-description" class="form-tab-description-text" role="button" tabindex="0" title="Click to edit"></div>
              <label>${lab('choices_as')} <select id="form-tab-choices-as">
                ${(detailField('choices_as').enumValues ?? []).map((v) => `<option value="${esc(v.value)}" title="${esc(v.description)}">${esc(v.title || v.value)}</option>`).join('')}
              </select></label>
              <div class="form-tab-details-checks">
                <label><input type="checkbox" id="form-tab-rand-questions"> ${lab('randomize_questions')}</label>
                <label><input type="checkbox" id="form-tab-rand-choices"> ${lab('randomize_choices')}</label>
                <label><input type="checkbox" id="form-tab-menu-beside"> ${lab('menu_beside_input')}</label>
                <label><input type="checkbox" id="form-tab-missing-apart"> ${lab('missing_values_apart')}</label>
                <label><input type="checkbox" id="form-tab-show-guidance"> ${lab('show_guidance')}</label>
              </div>
            </div>
            </div>
          </div>
        </div>
        <div id="form-tab-visual" class="form-tab-visual" style="display:none"></div>
        <div class="form-tab-details-overlay" id="form-tab-details-dialog" role="dialog" aria-modal="true" aria-label="Form details" hidden>
          <div class="form-tab-details-box">
            <div class="form-tab-details-head"><strong>Form details</strong>
              <button type="button" class="btn btn-sm btn-outline-secondary" id="form-tab-details-close">Close</button></div>
            <div class="form-tab-details-slot"></div>
          </div>
        </div>
      </div>`;
    document.getElementById('data-harmonizer-grid')?.appendChild(pane);
    // Form details: a click on a field's name shows its help.
    pane.querySelectorAll('.form-tab-help-label').forEach((el) => el.addEventListener('click', (e) => {
      e.preventDefault();
      showFieldHelp(el, detailField(el.dataset.slot));
    }));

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
    pane.querySelector('#form-tab-missing-apart').addEventListener('change', (e) => this.setFormField('missing_values_apart', e.target.checked || ''));
    pane.querySelector('#form-tab-show-guidance').addEventListener('change', (e) => this.setFormField('show_guidance', e.target.checked || ''));
    pane.querySelector('#form-tab-problems').addEventListener('click', () => {
      this.validate();
      this.toggleProblemList();
    });
    pane.querySelector('#form-tab-new').addEventListener('click', () => this.newForm());
    pane.querySelector('#form-tab-demo').addEventListener('click', () => this.se.demoForm({ variation: this.variation, schema: this.schemaName }));
    pane.querySelectorAll('.form-tab-menu-list [data-view]').forEach((b) => b.addEventListener('click', () => this.setView(b.dataset.view)));
    // The visual editor's own controls, on this bar.
    pane.querySelectorAll('#form-tab-editor-tools [data-cmd]').forEach((el) => {
      el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', () => {
        const value = el.type === 'checkbox' ? el.checked : el.dataset.value;
        this.frame?.contentWindow?.postMessage({ type: FORM_EDITOR_COMMAND, cmd: el.dataset.cmd, value }, '*');
      });
    });
    pane.querySelector('#form-tab-menu-delete').addEventListener('click', () => this.deleteForm());
    pane.querySelector('#form-tab-menu-details').addEventListener('click', () => this.openDetails());
    pane.querySelector('#form-tab-details-close').addEventListener('click', () => this.closeDetails());
    const dlg = pane.querySelector('#form-tab-details-dialog');
    dlg.addEventListener('click', (e) => { if (e.target === dlg) this.closeDetails(); });
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('.dh-html-editor-overlay')) this.closeDetails(); });
    // The Menu button: Form details, New form, Delete form.
    const menuBtn = pane.querySelector('#form-tab-menu');
    const menuList = pane.querySelector('.form-tab-menu-list');
    const showMenu = (open) => {
      menuList.hidden = !open;
      menuBtn.setAttribute('aria-expanded', String(open));
      if (open) {
        const has = !!this.forms()?.[this.variation];
        menuList.querySelector('#form-tab-menu-details').disabled = !has;
        // Form details is a tab of its own in Tables, so the Menu offers it in Visual only.
        menuList.querySelector('#form-tab-menu-details').hidden = this.view !== 'visual';
        menuList.querySelector('#form-tab-menu-delete').disabled = !has;
      }
    };
    menuBtn.addEventListener('click', (e) => { e.stopPropagation(); showMenu(menuList.hidden); });
    menuList.addEventListener('click', () => showMenu(false));
    document.addEventListener('click', (e) => { if (!menuList.hidden && !e.target.closest?.('.form-tab-menu')) showMenu(false); });
    menuList.addEventListener('keydown', (e) => { if (e.key === 'Escape') { showMenu(false); menuBtn.focus(); } });
    pane.querySelector('#form-tab-help').addEventListener('click', () => this.openHelp());

    $('#form-tab-btn').on('shown.bs.tab', () => {
      this.schemaName = null; // rebuild: other tabs may have changed the schema
      this.view = 'visual'; // the tab opens on the Visual view
      this.refresh();
      $('#add-row').closest('.input-group').addClass('d-none');
      this.se.context.footer?.updateAddRowTargets?.([]);
    });
    $('#form-tab-btn').on('hide.bs.tab', () => {
      closeFieldHelp();
      this.closeProblemList();
      $('#add-row').closest('.input-group').removeClass('d-none');
    });
  }

  /** The authors' guide (FORM_SETUP_HELP.md) in a dialog. */
  openHelp() {
    let dlg = document.getElementById('form-tab-help-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'form-tab-help-dialog';
      dlg.className = 'form-tab-help-dialog';
      dlg.setAttribute('aria-label', 'Setting up a form');
      dlg.innerHTML = `<div class="form-tab-help-dialog-bar"><strong>Setting up a form</strong>
        <button type="button" class="btn btn-sm btn-outline-secondary" data-act="close">Close</button></div>
        <div class="form-tab-help-dialog-body"></div>`;
      document.body.appendChild(dlg);
      dlg.querySelector('[data-act="close"]').addEventListener('click', () => dlg.close());
      // A click on the backdrop closes it too.
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      createRoot(dlg.querySelector('.form-tab-help-dialog-body')).render(React.createElement(Markdown, { text: setupHelp, className: 'markdown' }));
    }
    if (dlg.showModal) dlg.showModal();
    else dlg.setAttribute('open', '');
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
    for (const id of ['form-tab-name', 'form-tab-title', 'form-tab-version', 'form-tab-description', 'form-tab-demo', 'form-tab-rand-questions', 'form-tab-rand-choices', 'form-tab-menu-beside', 'form-tab-missing-apart', 'form-tab-choices-as']) {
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
      this.showView();
      return;
    }
    tiers.style.display = '';
    const className = v.class && this.schema?.classes?.[v.class] ? v.class : classes[0]?.name;
    // Questions sit in their slot group's section; move any that a slot group
    // change left behind (sections follow slot groups).
    const fitted = reconcileGroups(v, this.schema, className);
    if (fitted !== v) forms[this.variation] = fitted;
    // A form's table is chosen when the form is made and can't change after:
    // its questions, sections and rules all name that table's fields.
    const classSel = document.getElementById('form-tab-class');
    classSel.value = className ?? '';
    classSel.disabled = true;
    classSel.title = "The table this form fills. It is chosen when the form is made and can't be changed.";
    document.getElementById('form-tab-name').value = this.variation ?? '';
    document.getElementById('form-tab-title').value = v.title ?? '';
    document.getElementById('form-tab-version').value = v.version ?? '';
    document.getElementById('form-tab-rand-questions').checked = v.randomize_questions === true || v.randomize_questions === 'true';
    document.getElementById('form-tab-rand-choices').checked = v.randomize_choices === true || v.randomize_choices === 'true';
    document.getElementById('form-tab-choices-as').value = ['chips_or_list', 'list', 'menu'].includes(v.choices_as) ? v.choices_as : 'chips_or_menu';
    document.getElementById('form-tab-menu-beside').checked = v.menu_beside_input === true || v.menu_beside_input === 'true';
    document.getElementById('form-tab-missing-apart').checked = v.missing_values_apart === true || v.missing_values_apart === 'true';
    document.getElementById('form-tab-show-guidance').checked = v.show_guidance === true || v.show_guidance === 'true';
    this.className = className;
    this.tables = variationToTables(forms[this.variation], this.schema ?? {}, className);
    if (this.tables.notes?.length) msg.textContent = this.tables.notes.join(' ');
    this.showDescription(v.description);
    this.selected = null;
    this.updateProblems();
    this.showTop();
    this.showDetail();
    this.showView();
  }

  /** Form details, from the Menu: a dialog over either view. */
  openDetails() {
    const dlg = document.getElementById('form-tab-details-dialog');
    if (!dlg || !this.forms()?.[this.variation]) return;
    const panel = document.getElementById('form-tab-table-details');
    if (this.view === 'tables') {
      // In Tables it is the second tier's first tab.
      this.detail = 'details';
      this.showDetail();
      return;
    }
    this.detailsChanged = false;
    // The one panel of fields, lent to the dialog while it is open.
    dlg.querySelector('.form-tab-details-slot').appendChild(panel);
    panel.style.display = '';
    dlg.hidden = false;
    dlg.querySelector('input, select')?.focus?.({ preventScroll: true });
  }

  /** Close Form details; the Visual view starts over to show what changed. */
  closeDetails() {
    const dlg = document.getElementById('form-tab-details-dialog');
    if (!dlg || dlg.hidden) return;
    dlg.hidden = true;
    // The panel goes back to its tab in the second tier.
    const panel = document.getElementById('form-tab-table-details');
    document.querySelector('#form-tab-pane .form-tab-tier-detail .form-tab-body')?.appendChild(panel);
    panel.style.display = this.detail === 'details' && this.view === 'tables' ? '' : 'none';
    closeFieldHelp();
    if (this.detailsChanged && this.view === 'visual') this.load();
    this.detailsChanged = false;
  }

  /** The visual editor's id for a problem's part: a section, a menu value, a rule or a message. */
  editorId(p) {
    if (p.table === 'rules') {
      const g = ruleGroups(this.tables?.rules ?? []).find((x) => p.index >= x.start && p.index <= x.end);
      return g ? ruleId(g.rows[0].name) : null;
    }
    return rowId(this.tables, p.table, p.index, this.schema ?? {}, this.className);
  }

  /** Visual or Tables: remember the choice and show the form that way. */
  setView(view) {
    this.view = view === 'tables' ? 'tables' : 'visual';
    this.closeDetails();
    if (this.schemaName) this.load();
    else this.showView();
  }

  /**
   * Show the form in the chosen view: the tables, or the visual form editor
   * in a frame. The frame starts over each time (a form, a tab or a view
   * chosen), so it always edits the schema as it is now.
   */
  showView() {
    const pane = document.getElementById('form-tab-pane');
    if (!pane) return;
    const has = !!this.tables;
    const visual = this.view === 'visual';
    pane.querySelectorAll('.form-tab-menu-list [data-view]').forEach((b) => {
      const on = b.dataset.view === this.view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    pane.querySelectorAll('.form-tab-visual-only').forEach((el) => { el.style.display = visual && has ? '' : 'none'; });
    pane.querySelectorAll('.form-tab-tables-only').forEach((el) => { el.style.display = visual ? 'none' : ''; });
    document.getElementById('form-tab-tiers').style.display = has && !visual ? '' : 'none';
    document.getElementById('form-tab-visual').style.display = has && visual ? '' : 'none';
    if (has && visual) this.openFrame();
    else this.closeFrame();
  }

  openFrame() {
    this.closeFrame();
    const box = document.getElementById('form-tab-visual');
    const frame = document.createElement('iframe');
    frame.className = 'form-tab-frame';
    frame.title = 'Visual form editor';
    frame.src = `form_editor.html?from=schema-builder&embedded=1&t=${Date.now()}`;
    box.appendChild(frame);
    this.frame = frame;
    // Say so if the editor never asks for the form (the page didn't load).
    clearTimeout(this.frameWatch);
    this.frameWatch = setTimeout(() => {
      if (this.frame === frame && !frame.dataset.ready) {
        document.getElementById('form-tab-message').textContent = 'The visual editor has not started. Is form_editor.html beside this page (in web/dist)? The Tables view still edits the form.';
      }
    }, 10000);
    this.showEditorState({}); // until the editor reports
    this.sizeFrame();
    requestAnimationFrame(() => this.sizeFrame());
  }

  closeFrame() {
    this.frame?.remove();
    this.frame = null;
  }

  /** The frame reaches to the bottom of the window. */
  sizeFrame() {
    if (!this.frame) return;
    const top = this.frame.getBoundingClientRect().top;
    this.frame.style.height = `${Math.max(420, window.innerHeight - top - 12)}px`;
  }

  /**
   * Messages from the Visual view's editor: it asks for the schema when it
   * is ready (the schema as Schema Builder has it now, as Demo form sends
   * it), then sends back the form after each edit, which replaces the form
   * here at once, so both views and Save see the same form.
   */
  onFrameMessage(e) {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    if (e.data?.type === FORM_READY) {
      this.frame.dataset.ready = 'true';
      // The schema the tables show (by name), not whichever Schema tab cell has focus.
      const got = this.se._formPayload('edit', { variation: this.variation, schema: this.schemaName });
      if (got) {
        this.frame.contentWindow.postMessage({ type: FORM_PAYLOAD, payload: got.payload }, '*');
        if (got.payload.variation !== this.variation) {
          document.getElementById('form-tab-message').textContent = `The visual editor was given the schema without the form "${this.variation}" (it has: ${got.payload.variation ?? 'none'}).`;
        }
      }
      else document.getElementById('form-tab-message').textContent = 'The visual editor could not be given this schema; the Tables view still edits the form.';
      return;
    }
    if (e.data?.type === FORM_EDITOR_STATE) {
      if (e.data.state?.error) {
        document.getElementById('form-tab-message').textContent = `The visual editor stopped: ${e.data.state.error}`;
        return;
      }
      this.showEditorState(e.data.state ?? {});
      if (this.pendingSelect) {
        this.frame.contentWindow.postMessage({ type: FORM_EDITOR_COMMAND, cmd: 'select', value: this.pendingSelect }, '*');
        this.pendingSelect = null;
      }
      return;
    }
    if (e.data?.type !== FORM_EDITOR_CHANGE) return;
    const { name, form } = e.data;
    const forms = this.forms();
    if (!forms || name !== this.variation || !form || typeof form !== 'object' || Array.isArray(form)) return;
    forms[name] = form;
    this.tables = variationToTables(form, this.schema ?? {}, this.className);
    this.fillFormMenu();
    this.updateProblems();
  }

  /**
   * A form's translations changed elsewhere (the Translations tab): hand them
   * to the visual editor, which would otherwise send back its older copy.
   */
  localesChanged(schemaName, variation) {
    if (schemaName !== this.schemaName || variation !== this.variation || !this.frame?.contentWindow) return;
    const locales = this.forms()?.[variation]?.locales ?? null;
    this.frame.contentWindow.postMessage({ type: FORM_EDITOR_COMMAND, cmd: 'locales', value: { name: variation, locales } }, '*');
  }

  /** The visual editor's state, on its controls in this bar. */
  showEditorState(st) {
    const tools = document.getElementById('form-tab-editor-tools');
    if (!tools) return;
    tools.querySelector('[data-cmd="undo"]').disabled = !st.canUndo;
    tools.querySelector('[data-cmd="redo"]').disabled = !st.canRedo;
    const p = tools.querySelector('[data-cmd="problems"]');
    const n = Number(st.problems) || 0;
    p.textContent = n ? `${n} form ${n === 1 ? 'problem' : 'problems'}` : 'No form problems';
    p.classList.toggle('has-problems', n > 0);
    p.disabled = n === 0;
    p.setAttribute('aria-expanded', String(!!st.problemsOpen));
  }

  setFormField(key, value, reload = false) {
    const forms = this.forms();
    if (!forms || !this.variation) return;
    const v = { ...(forms[this.variation] ?? {}) };
    if (value === '' || value === null || value === undefined) delete v[key];
    else v[key] = value;
    forms[this.variation] = v;
    this.detailsChanged = true;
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

  /**
   * New form… asks for the form's table (when the schema has more than one)
   * and its name. Returns {cls, name}, or null when cancelled.
   */
  async askNewForm(classes, cls) {
    const forms = this.forms() ?? {};
    const suggest = (c) => {
      let n = `${c}_form`;
      for (let i = 2; forms[n]; i++) n = `${c}_form_${i}`;
      return n;
    };
    const tablePart = classes.length > 1
      ? `<label class="form-new-row">Table <select id="form-new-class">${classes.map((c) =>
          `<option value="${esc(c.name)}"${c.name === cls ? ' selected' : ''}>${esc(c.title)} (${esc(c.name)})</option>`).join('')}</select></label>`
      : `<div class="form-new-row">Table <strong>${esc(classes[0].title)}</strong> (<code>${esc(classes[0].name)}</code>)</div>`;
    const html = `<p>A form fills the records of one table. The table can't be changed once the form is made.</p>
      ${tablePart}
      <label class="form-new-row">Form name <input id="form-new-name" type="text" size="30" spellcheck="false" value="${esc(suggest(cls))}"></label>
      <p class="muted small">Letters, digits, _ . and -, starting with a letter or _.</p>`;
    const shown = dhConfirm(html, { title: 'New form', okLabel: 'Make form', html: true });
    // Follow the picked table with the suggested name until the name is typed in.
    const sel = document.getElementById('form-new-class');
    const nameBox = document.getElementById('form-new-name');
    let typed = false;
    nameBox?.addEventListener('input', () => { typed = true; });
    sel?.addEventListener('change', () => { if (!typed && nameBox) nameBox.value = suggest(sel.value); });
    if (!(await shown)) return null;
    const picked = document.getElementById('form-new-class')?.value || cls;
    const name = (document.getElementById('form-new-name')?.value ?? '').trim();
    return { cls: classes.some((c) => c.name === picked) ? picked : cls, name };
  }

  async newForm() {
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
    const answer = await this.askNewForm(classes, cls);
    if (!answer || !answer.name) return;
    cls = answer.cls;
    const name = answer.name;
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
    // New forms put a typed answer's menu (a missing-value code) beside its box (Damion).
    forms[name] = { title: this.schema.classes[cls]?.title || cls, class: cls, sections, menu_beside_input: true };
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

  /** Every problem of the form being edited, placed on table cells where it can be. */
  checkProblems() {
    if (!this.tables) return [];
    let modelProblems;
    try {
      const sch = structuredClone(this.schema ?? {});
      sch.extensions = { ...(sch.extensions ?? {}), forms: { tag: 'forms', value: structuredClone(this.forms() ?? {}) } };
      modelProblems = buildFormModel(sch, { variation: this.variation }).problems;
    } catch (e) {
      modelProblems = [{ level: 'error', text: e.message }];
    }
    const attrs = this.schema?.classes?.[this.className]?.attributes ?? {};
    const placed = placeModelProblems(modelProblems, this.tables, (q) => attrs[q]?.range ?? null);
    const v = this.forms()?.[this.variation] ?? {};
    const details = { ...v, name: this.variation ?? '', class: v.class ?? this.className ?? '', choices_as: v.choices_as || 'chips_or_menu' };
    const menus = this.menuIds();
    const allowed = (table, row, f) => {
      if (table === 'details') return f.name === 'class' ? formClasses(this.schema ?? {}).map((c) => c.name) : null;
      if (table === 'rules' && (f.name === 'test' || f.name === 'values')) {
        const meta = this.ruleCellFor(row, f.name);
        return meta.source ? meta.source.map((o) => String(o._id)) : null;
      }
      if (table === 'items' && f.name === 'follows_value') return this.valuesOf?.get(String(row.follows ?? '').trim()) ?? null;
      if (table === 'items' && (f.name === 'selected' || f.name === 'omit_choices')) return this.valuesOf?.get(String(row.name ?? '').trim()) ?? null;
      return f.menu ? menus[f.menu] ?? null : null;
    };
    return mergeProblems(checkCells(this.tables, details, allowed), placed);
  }

  /** The ids each of the tables' own menus offers (group headings left out). */
  menuIds() {
    const out = {};
    for (const [name, list] of Object.entries(this.dynamicMenus())) {
      if (name === 'question_values' || name === 'follows_values' || name === 'item_values') continue; // per row
      out[name] = new Set((list ?? []).filter((o) => !o.isGroupHeader).map((o) => String(o._id)));
    }
    return out;
  }

  updateProblems() {
    const el = document.getElementById('form-tab-problems');
    if (!el) return;
    this.problems = this.checkProblems();
    const n = this.problems.length;
    el.textContent = n ? `${n} form ${n === 1 ? 'problem' : 'problems'}` : 'No form problems';
    el.classList.toggle('has-problems', n > 0);
    // A button only when there is something to list.
    el.disabled = n === 0;
    if (!n) this.closeProblemList();
    if (this.ptr >= n) this.ptr = -1;
    this.markCells();
    if (this.listEl) this.fillProblemList();
  }

  /** Colour the cells and Form details fields that have problems (after Validate). */
  markCells() {
    this.marks = new Map();
    this.rowIndex = {};
    for (const [key, rows] of Object.entries(this.tables ?? {})) this.rowIndex[key] = new Map(rows.map((r, i) => [r, i]));
    if (this.marking) {
      for (const p of this.problems) {
        if (!p.table || !p.field) continue;
        const k = `${p.table}|${p.index ?? ''}|${p.field}`;
        if (!this.marks.has(k)) this.marks.set(k, p);
      }
    }
    for (const [field, id] of Object.entries(DETAIL_IDS)) {
      const p = this.marks.get(`details||${field}`);
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.toggle('form-tab-invalid', !!p);
      if (p) el.dataset.problem = p.text;
      else delete el.dataset.problem;
    }
    document.getElementById('form-tab-btn')?.classList.toggle('tab-has-errors', this.marking && this.problems.length > 0);
    for (const hot of Object.values(this.hots)) hot.render();
  }

  /** The class a grid cell gets for its problem, if it has one. */
  cellMark(key, row, prop) {
    if (!this.marking || !this.marks.size) return null;
    const r = this.views[key]?.[row];
    const i = r ? this.rowIndex[key]?.get(r) : undefined;
    if (i === undefined) return null;
    const p = this.marks.get(`${key}|${i}|${prop}`);
    return p ? (p.empty ? 'empty-invalid-cell' : 'invalid-cell') : null;
  }

  /**
   * Validate: check the form being edited and mark its problems. Works when
   * the Form tab isn't showing too (the Validate button checks every tab).
   * Returns the number of problems.
   */
  validate() {
    if (!document.getElementById('form-tab-btn') || !this.prepare()) {
      document.getElementById('form-tab-btn')?.classList.remove('tab-has-errors');
      return 0;
    }
    this.marking = true;
    this.ptr = -1;
    this.updateProblems();
    return this.problems.length;
  }

  /** Make sure this.tables holds the selected form, read fresh unless the tab is showing. */
  prepare() {
    const name = this.schemaToEdit();
    if (!name) return false;
    const showing = document.getElementById('form-tab-pane')?.classList.contains('active');
    if (showing && this.tables && name === this.schemaName) return true;
    if (name !== this.schemaName) {
      this.schemaName = name;
      const forms = this.se.getSchemaForms(name) ?? {};
      if (!this.variation || !forms[this.variation]) this.variation = Object.keys(forms)[0] ?? null;
    }
    const v = this.variation ? this.forms()?.[this.variation] : null;
    if (!v) {
      this.tables = null;
      return false;
    }
    try {
      this.schema = this.readSchema();
    } catch {
      this.schema = null;
    }
    const classes = this.schema ? formClasses(this.schema) : [];
    this.className = v.class && this.schema?.classes?.[v.class] ? v.class : classes[0]?.name;
    this.tables = variationToTables(v, this.schema ?? {}, this.className);
    return true;
  }

  /** Where a problem is, in words: "Rules, r_c_103, Show". */
  problemPlace(p) {
    if (!p.table) return 'Form';
    if (p.table === 'details') return `${tableLabel('details')}, ${editorFields('FormDetails').find((f) => f.name === p.field)?.title ?? p.field}`;
    const rows = this.tables?.[p.table] ?? [];
    let row = p.index === null || p.index === undefined ? null : rows[p.index];
    if (p.table === 'rules' && row) {
      const g = ruleGroups(rows).find((x) => p.index >= x.start && p.index <= x.end);
      row = g?.rows[0] ?? row;
    }
    const name = !row ? '' : p.table === 'messages' ? row.id : p.table === 'values' ? `${row.enum ?? ''} ${row.value ?? ''}`.trim() : row.name;
    const field = p.field ? tableFields(p.table).find((f) => f.name === p.field)?.title ?? p.field : '';
    return [tableLabel(p.table), name || (p.index !== null && p.index !== undefined ? `row ${p.index + 1}` : ''), field].filter(Boolean).join(', ');
  }

  toggleProblemList() {
    if (this.listEl) this.closeProblemList();
    else this.openProblemList();
  }

  openProblemList() {
    this.closeProblemList();
    const anchor = document.getElementById('form-tab-problems');
    if (!anchor) return;
    const box = document.createElement('div');
    box.className = 'form-tab-problem-list';
    box.setAttribute('role', 'dialog');
    anchor.parentElement.appendChild(box);
    this.listEl = box;
    this.fillProblemList();
    const outside = (e) => {
      if (!box.contains(e.target) && e.target !== anchor) this.closeProblemList();
    };
    const key = (e) => {
      if (e.key === 'Escape') this.closeProblemList();
    };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', key, true);
    this.listOff = () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', key, true);
    };
  }

  fillProblemList() {
    const box = this.listEl;
    if (!box) return;
    const n = this.problems.length;
    box.innerHTML = n
      ? `<div class="form-tab-problem-head">${n} form ${n === 1 ? 'problem' : 'problems'}. Click one to go to it.</div>
        <ol>${this.problems.map((p, i) => `<li role="button" tabindex="0" data-i="${i}" class="${p.table ? '' : 'form-tab-problem-unplaced'}">
          <span class="form-tab-problem-place">${esc(this.problemPlace(p))}</span> ${esc(p.text)}</li>`).join('')}</ol>`
      : '<div class="form-tab-problem-head">No form problems.</div>';
    const go = (li) => {
      const i = Number(li.dataset.i);
      this.closeProblemList();
      this.goTo(i);
    };
    box.querySelectorAll('li').forEach((li) => {
      li.addEventListener('click', () => go(li));
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go(li);
        }
      });
    });
  }

  closeProblemList() {
    this.listOff?.();
    this.listOff = null;
    this.listEl?.remove();
    this.listEl = null;
  }

  /** Next Error on the Form tab: go to the next problem. False when there are none. */
  nextProblem() {
    if (!this.marking) this.validate();
    if (!this.problems.length) return false;
    this.goTo((this.ptr + 1) % this.problems.length);
    return true;
  }

  /** Show problem i: open its table, select its cell and say what is wrong. */
  goTo(i) {
    const p = this.problems[i];
    if (!p) return;
    this.ptr = i;
    const msg = document.getElementById('form-tab-message');
    if (msg) msg.textContent = `Problem ${i + 1} of ${this.problems.length}: ${this.problemPlace(p)}. ${p.text}`;
    if (!p.table) return;
    if (!this.secondTier && DETAIL.some((t) => t.key === p.table)) {
      // That table is switched off: show the part in the Visual view.
      this.pendingSelect = this.editorId(p);
      this.setView('visual');
      return;
    }
    if (p.table === 'details') {
      this.openDetails();
      const el = document.getElementById(DETAIL_IDS[p.field]);
      el?.scrollIntoView?.({ block: 'nearest' });
      el?.focus?.();
      return;
    }
    const row = this.tables?.[p.table]?.[p.index];
    if (!row) return;
    if (TOP.some((t) => t.key === p.table)) {
      this.top = p.table;
      this.showTop();
    } else {
      this.detail = p.table;
      this.showDetail();
      if (!this.views[p.table]?.includes(row)) {
        // Filtered to another question: show every record.
        this.showAll = true;
        const box = document.getElementById('form-tab-show-all');
        if (box) box.checked = true;
        this.showDetail();
      }
    }
    const hot = this.hots[p.table];
    const r = this.views[p.table]?.indexOf(row) ?? -1;
    if (!hot || r < 0) return;
    const col = Math.max(0, tableFields(p.table).findIndex((f) => f.name === p.field));
    hot.selectCell(r, col);
  }

  showTop() {
    this.pick('top', this.top);
    if (this.tables) this.grid(this.top, this.tables[this.top]);
  }

  /** The second tier: records related to the selected top-tier row, or all of them. */
  showDetail() {
    if (!this.secondTier) return;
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
        // Question choices keep the slot's enumeration order; other tables keep theirs.
        rows = this.detail === 'values' ? [...rel.values].map((i) => all[i]) : all.filter((_, i) => rel[this.detail].has(i));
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
    for (const t of tier === 'top' ? TOP : DETAIL) {
      const el = document.getElementById(`form-tab-table-${t.key}`);
      if (el.closest('#form-tab-details-dialog')) continue; // lent to the Form details dialog
      el.style.display = t.key === key ? '' : 'none';
    }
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
        const meta = tab.cellMeta(key, row, prop);
        const mark = tab.cellMark(key, row, prop);
        return mark ? { ...meta, className: [meta.className, mark].filter(Boolean).join(' ') } : meta;
      },
    });
    // Names are unique within a form: an edit that repeats one is refused.
    hot.addHook('beforeChange', (changes, source) => {
      if (!changes || source === 'loadData') return;
      const v = tab.views[key];
      changes.forEach((ch, i) => {
        if (!ch) return;
        const prop = typeof ch[1] === 'number' ? hot.colToProp(ch[1]) : ch[1];
        let clash = tab.nameClash(key, v[ch[0]], prop, ch[3]);
        if (!clash && key === 'sections' && prop === 'name' && !String(ch[3] ?? '').trim() && tab.sectionHolds(v[ch[0]]?.name)) {
          clash = 'This section holds questions, text or parts, so it needs its name.';
        }
        if (clash) {
          changes[i] = null;
          tab.say(clash);
        }
      });
    });
    // Questions are the table's fields: they are renamed and deleted on the Field tab.
    if (key === 'items') {
      hot.addHook('beforeRemoveRow', (physRows) => {
        const v = tab.views.items;
        if (!(physRows ?? []).some((r) => v[r]?.kind === 'question')) return undefined;
        tab.say('Questions come from the table\'s fields, so they can\'t be removed here. Delete a field on the Field tab, or tick Omit to leave it off the form.');
        return false;
      });
    }
    // A section that holds questions, text or parts stays: removing it would
    // strand them. Set Initially to hidden to keep it off the page.
    if (key === 'sections') {
      hot.addHook('beforeRemoveRow', (physRows) => {
        const v = tab.views.sections;
        const held = (physRows ?? []).map((r) => v[r]).filter((sec) => sec && tab.sectionHolds(sec.name));
        if (!held.length) return undefined;
        tab.say(`Section ${held.map((x) => `"${x.name}"`).join(', ')} holds questions, text or parts, so it can't be removed here. Set its Initially to hidden to keep it off the form.`);
        return false;
      });
    }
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
      for (const [row, p, oldValue, value] of changes) {
        const prop = typeof p === 'number' ? hot.colToProp(p) : p;
        let obj = v[row];
        if (!obj) {
          obj = key === 'items' ? { kind: 'text', section: tab.selected?.section ?? '' } : key === 'messages' ? { type: 'help' } : {};
          v[row] = obj;
        }
        if (!full().includes(obj)) addToFull(obj, row);
        const before = oldValue;
        obj[prop] = value;
        // A renamed section: its questions, parts and rules follow the new name.
        if (key === 'sections' && prop === 'name' && before && value && before !== value) tab.renameSection(String(before), String(value));
        // A renamed section, text block, reference or message: its translations follow it.
        if (((key === 'sections' || key === 'items') && prop === 'name') || (key === 'messages' && prop === 'id')) {
          const f = tab.se.getSchemaForms(tab.schemaName)?.[tab.variation];
          if (f && before && value && before !== value) {
            const l = renameInLocales(f.locales, String(before), String(value));
            if (l !== f.locales) f.locales = l;
          }
        }
        // A new question to follow: its answer is picked again.
        if (key === 'items' && prop === 'follows' && obj.follows_value && !tab.valuesOf?.get(String(value ?? ''))?.includes(obj.follows_value)) {
          obj.follows_value = '';
          setTimeout(() => hot.render(), 0);
        }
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
    // A click on a column header shows that column's help (from the schema).
    hot.addHook('beforeOnCellMouseDown', (event, coords, th) => {
      if (coords.row >= 0 || coords.col < 0) return;
      event.stopImmediatePropagation();
      showFieldHelp(th, tableFields(key)[coords.col]);
    });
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

  /** A cell's own settings: per-row menus on Rules, locked cells on Questions. */
  cellMeta(key, row, prop) {
    if (key === 'rules') return this.ruleCell(row, prop);
    const r = this.views[key]?.[row];
    if (key !== 'items' || !r) return {};
    // A question is a field of the table: its name, kind and title are the slot's.
    // Its section is its slot group's: change the slot group in the Fields tables to move it.
    if (r.kind === 'question' && ['name', 'kind', 'title', 'see_also', 'section'].includes(prop)) return { readOnly: true };
    // Embedded after choice: the choices of the question it is embedded in.
    if (prop === 'follows_value') {
      const vals = this.valuesOf?.get(String(r.follows ?? '').trim());
      return vals?.length ? { source: opts(['', ...vals]) } : { readOnly: true };
    }
    // Selected at start: the question's own menu values.
    if ((prop === 'selected' || prop === 'omit_choices') && r.kind === 'question') {
      const vals = this.valuesOf?.get(String(r.name ?? '').trim());
      return vals?.length ? { source: opts(vals) } : { readOnly: true };
    }
    // Other rows can't become questions: questions come from the table's fields.
    if (prop === 'kind') {
      const kinds = tableFields('items').find((f) => f.name === 'kind')?.enumValues ?? [];
      return { source: opts(kinds.filter((k) => k.value !== 'question').map((k) => ({ _id: k.value, label: k.title || k.value }))) };
    }
    if (r.kind && r.kind !== 'question' && ['widget', 'follows', 'follows_value', 'selected', 'omit_choices', 'finish_button', 'required', 'placeholder', 'omit'].includes(prop)) {
      // A question-only tick box isn't drawn at all on text and references.
      return ['required', 'omit'].includes(prop) ? { readOnly: true, className: 'form-tab-no-check' } : { readOnly: true };
    }
    return {};
  }

  /**
   * Why an edit can't be made, if it repeats a name: a single-slot unique key
   * of the table (form_editor.schema.yaml), checked across the form, since
   * sections, questions, text, messages and rules share one set of names.
   */
  nameClash(key, row, prop, value) {
    if (!tableUniqueKeys(key).some((k) => k.length === 1 && k[0] === prop)) return null;
    const name = String(value ?? '').trim();
    if (!name || (key === 'rules' && name.toLowerCase() === 'or')) return null;
    const where = [['sections', 'name'], ['items', 'name'], ['messages', 'id'], ['rules', 'name']];
    for (const [t, field] of where) {
      const other = (this.tables?.[t] ?? []).find((r) => r !== row && String(r?.[field] ?? '').trim() === name);
      if (!other) continue;
      const what = t === 'sections' ? 'a section' : t === 'messages' ? 'a message' : t === 'rules' ? 'a rule'
        : other.kind === 'question' ? 'a question' : `a ${other.kind || 'text'}`;
      return `"${name}" is already the name of ${what}. Names must be unique within a form, so the change wasn't made.`;
    }
    return null;
  }

  /** True when a section has questions, text or parts in it. */
  sectionHolds(name) {
    const n = String(name ?? '').trim();
    if (!n) return false;
    return (this.tables?.items ?? []).some((r) => String(r.section ?? '') === n)
      || (this.tables?.sections ?? []).some((r) => String(r.parent ?? '') === n);
  }

  /** Carry a section's new name to the rows that name it. */
  renameSection(from, to) {
    for (const r of this.tables?.items ?? []) if (String(r.section ?? '') === from) r.section = to;
    for (const r of this.tables?.sections ?? []) if (String(r.parent ?? '') === from) r.parent = to;
    const swap = (v) => {
      if (v === undefined || v === null || v === '') return v;
      const parts = Array.isArray(v) ? v.map(String) : String(v).split(DELIM).map((x) => x.trim());
      if (!parts.includes(from)) return v;
      const out = parts.map((x) => (x === from ? to : x));
      return Array.isArray(v) ? out : out.join(DELIM);
    };
    for (const r of this.tables?.rules ?? []) {
      for (const f of ['question', 'show', 'hide', 'enable', 'disable', 'triggers']) if (r[f] !== undefined) r[f] = swap(r[f]);
    }
    for (const h of Object.values(this.hots)) h.render();
  }

  say(text) {
    const msg = document.getElementById('form-tab-message');
    if (msg) msg.textContent = text;
  }

  /** Menus that list sections or messages follow edits to those tables. */
  refreshMenus() {
    for (const key of Object.keys(this.hots)) {
      const { columns } = this.columns(key);
      this.hots[key].updateSettings({ columns });
    }
  }

  /** The menus the tables' columns name (menu annotation in form_editor.schema.yaml). */
  dynamicMenus() {
    const menus = this.ruleMenus();
    return {
      sections: opts(['', ...(this.tables?.sections ?? []).map((s) => s.name).filter(Boolean)]),
      choices: opts(['', ...choiceNames(this.schema ?? {}, this.className)]),
      messages: this.messageOptions(),
      choice_questions: [{ _id: '', label: '(none)' }, ...menus.questions.filter((o) => o.isGroupHeader || this.valuesOf?.has(o._id))]
        .filter((o, i, a) => !o.isGroupHeader || a[i + 1] && !a[i + 1].isGroupHeader),
      follows_values: [],
      item_values: [],
      rule_questions: menus.questions,
      rule_choices: menus.choices,
      rule_page: menus.page,
      rule_show: menus.show,
      rule_triggers: menus.triggers,
      question_values: [],
    };
  }

  columns(key) {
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
    // Columns come from the Form tab's schema (form_editor.schema.yaml):
    // a slot's title is the header, its range or menu annotation the editor.
    const dynamic = this.dynamicMenus();
    const fields = tableFields(key);
    const columns = fields.map((f) => {
      const width = f.width ?? 140;
      if (f.html) return html(f.name, width);
      if (f.range === 'boolean') return check(f.name, width);
      if (f.menu) {
        const source = dynamic[f.menu] ?? [];
        return f.multivalued ? multi(f.name, source, width) : select(f.name, source, width);
      }
      if (f.enumValues) {
        const source = opts([...(f.required ? [] : ['']), ...f.enumValues.map((v) => ({ _id: v.value, label: v.title || v.value }))]);
        return f.multivalued ? multi(f.name, source, width) : select(f.name, source, width);
      }
      return text(f.name, width, f.readonly ? { readOnly: true } : {});
    });
    return { columns, colHeaders: fields.map((f) => f.title) };
  }

  /** The messages, as menu entries: "help_0: Its title" (else the start of its text). */
  messageOptions() {
    return (this.tables?.messages ?? []).filter((m) => m.id).map((m) => {
      let t = String(m.title ?? '').trim() || plainText(m.content).trim();
      if (t.length > 60) t = `${t.slice(0, 57)}…`;
      return { _id: String(m.id), label: t ? `${m.id}: ${t}` : String(m.id) };
    });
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
    const messages = this.messageOptions().map((o) => ({ ...o, optgroup: 'Messages' }));
    const page = [...build({ sectionsToo: true, questions: true, choices: true, texts: true }), ...named('Finished response buttons', buttons)];
    return {
      questions: [...build({ questions: true }), ...named('Rules', ruleNames), ...named('Finished response buttons', buttons)],
      choices: build({ choices: true }),
      page,
      show: [...page, ...(messages.length ? [{ _id: '__Messages', label: 'Messages', isGroupHeader: true, optgroup: 'Messages' }, ...messages] : [])],
      triggers: [...build({ questions: true, choices: true }), ...named('Finished response buttons', buttons)],
    };
  }

  /** Per-row menus of the Rules table: the tests and values the row's question allows. */
  ruleCell(row, prop) {
    return this.ruleCellFor(this.views.rules?.[row], prop);
  }

  ruleCellFor(r, prop) {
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
