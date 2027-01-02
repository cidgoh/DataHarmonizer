import './utils/jquery-global.js';
/* Top toolbar for File|Settings|Validate|Help|Template|Language menu.
 *
 * To enable DH multilingual locales: remove "display:none" from toolbar.html
 * translation_label button group.
 *
 * DH 1-many functionality is enabled at bottom of AppContext.js
 *
 */

import $ from 'jquery';
import 'jquery-ui-bundle';
import 'jquery-ui/dist/themes/base/jquery-ui.css';

import 'bootstrap/js/dist/carousel';
import 'bootstrap/js/dist/collapse';
import 'bootstrap/js/dist/dropdown';
import 'bootstrap/js/dist/modal';
import '@selectize/selectize';
import '@selectize/selectize/dist/css/selectize.bootstrap4.css';
import nestedProperty from 'nested-property';
import {isEmpty, deleteEmptyKeyVals, isEmptyUnitVal, setJSON, getAnnotationValue} from '../lib/utils/general';
import YAML from 'yaml';
import { isOcaBundle, ocaToLinkml } from './OcaToLinkml';
import {
  exportFile,
  exportJsonFile,
  pickSaveTarget,
  readFileAsync,
  updateSheetRange,
  exportWorkbook,
  modifySheetRow,
} from '../lib/utils/files';

import { MULTIVALUED_DELIMITER} from '../lib/utils/fields';
import { takeKeys, invert } from '../lib/utils/objects';
import { findBestLocaleMatch } from '../lib/utils/templates';
import { classHasForeignKey } from '../lib/utils/foreignKeys';
import { processYamlSchema, fetchAndProcessYaml } from '../lib/utils/schema_induction';
import { dhAlert, dhConfirm } from '../lib/utils/dialog';
import { utils as XlsxUtils, read as xlsxRead, set_cptable } from 'xlsx';
// Code pages for older Excel files (xlsx's browser module leaves them out).
import * as cptable from 'xlsx/dist/cpexcel.full.mjs';

if (typeof set_cptable === 'function') set_cptable(cptable);
import { FieldMapper, findHeaderRow } from '../lib/FieldMapper';
import { saveSQLiteDataFile, openSQLiteDataFile } from '../lib/utils/sqlite';
import { generateRobotOfn, writeOwlFile, parseRobotOfn,
         parseOwlOfnForSchema, buildSchemaFromOwlData, escHtmlForOwlDialog,
         ensureOfn, analyzeOwlQuality } from '../lib/utils/robot';
import { findLocalesForLangcodes, getLangFlag, INTERFACE_LANG_DISPLAY, interface_translation } from './utils/i18n';
import i18next from 'i18next';
import { setUiLanguage } from './utils/structuredPattern';

import template from './toolbar.html';
import { getMultiSelectEditor, setMultiSelectEditor } from './DataHarmonizer';
import './/toolbar.css';

import { menu } from 'schemas';
import pkg from '../package.json';

const VERSION = pkg.version;
// Prefix, Setting, UniqueKey, Extension, and EnumSource are excluded: they are
// embedded in their primary tab's lower split panel and are never standalone tabs.
const SCHEMA_EDITOR_EXPERT_TABS = '#tab-bar-Annotation, #tab-bar-Translation';

/**
 * Attempt to interpret a JSON text as a schema.
 *
 * Returns one of:
 *   { yaml: string }              — OCA bundle successfully converted to LinkML YAML
 *   { error: string, title: string } — problem; show to user as a dialog
 */
function _processSchemaJson(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { error: 'The file could not be parsed as JSON:\n' + e.message,
             title: 'Invalid JSON' };
  }
  if (isOcaBundle(obj)) {
    return { yaml: YAML.stringify(ocaToLinkml(obj)) };
  }
  // Detect older DataHarmonizer / LinkML schema serialised as JSON (deprecated format).
  if (obj && typeof obj === 'object' && typeof obj.name === 'string' &&
      (obj.classes !== undefined || obj.slots !== undefined)) {
    return {
      error: 'This appears to be a DataHarmonizer schema in the older deprecated JSON format.\n\n' +
             'Please use the YAML version of this schema instead.',
      title: 'Deprecated schema format'
    };
  }
  return {
    error: 'The selected file is not a recognised schema format.\n\n' +
           'Supported formats: YAML (LinkML), JSON (OCA bundle).',
    title: 'Unrecognised schema format'
  };
}

/** Show the OCA-loaded toast for 5 s then fade it out. */
let _ocaMessageTimer = null;
function _showOcaLoadedMessage() {
  if (_ocaMessageTimer) clearTimeout(_ocaMessageTimer);
  $('#oca-loaded-message').stop(true, true).show();
  _ocaMessageTimer = setTimeout(() => {
    $('#oca-loaded-message').fadeOut(400);
    _ocaMessageTimer = null;
  }, 5000);
}

class Toolbar {
  constructor(root, context, options = {}) {
    this.file_extensions = ['xlsx', 'xls', 'tsv', 'csv', 'json', 'sqlite', 'owl', 'ofn'];
    this.context = context;
    this.root = root;
    this.menu = menu;
    this.urlLoadedSchemas = {};
    // Set for a Schema Builder demo, whose schema exists only in memory.
    this.forcedSchema = options.forcedSchema || null;
    this.staticAssetPath = options.staticAssetPath || '';
    this.getSchema = options.getSchema || this._defaultGetSchema;
    this.getExportFormats =
      options.getExportFormats || this._defaultGetExportFormats;
    this.getLanguages = options.getLanguages || this._defaultGetLanguages;
    context.toolbar = this;
    // Memory of field mapping form content so it can be reset:
    $(this.root).append(template);

    this.initialize(options);
    this.bindEvents();

  }

  initialize(options) {
    if (options.releasesURL) {
      $('#help_release')[0].href = options.releasesURL;
    }

    this.$selectTemplate = $('#select-template');
    this.initializeLocale();

    // Defer loading the Getting Started content until it is used for the first
    // time. In ES bundles this dynamic import results in a separate output chunk,
    // which reduces the initial load size. There is no equivalent in UMD bundles,
    // in which case the content gets inlined.
    $('#getting-started-modal').on('show.bs.modal', async function () {
      const modalContainer = $('#getting-started-carousel-container');
      if (!modalContainer.html()) {
        const { getGettingStartedMarkup } = await import(
          './toolbarGettingStarted'
        );
        modalContainer.html(getGettingStartedMarkup());
      }
    });

    // If a schema was supplied directly (e.g. demo popup), register it in
    // the local menu so it appears in the template dropdown, matching the
    // behaviour of URL / file loading.
    if (options.forcedSchema) {
      this._buildMenuEntryFromSchema(options.forcedSchema, 'demo://');
    }

    // Select menu for available templates. If the `templatePath` option was
    // provided attempt to use that one. If not the first item in the menu
    // will be used.
    this.updateTemplateOptions(options.templatePath);

    // In demo mode hide template-loading controls (no switching allowed).
    if (options.forcedSchema) {
      $('#load-template-section').hide();
    }

    // The template was already loaded by AppContext.reload() in web/index.js
    // before Toolbar was constructed. Just set up the GUI state; no second
    // network fetch or context.reload() needed.
    this._loadAppSettings(); // restore persisted user preferences before first render
    this.restartInterface(this.context);

  }

  initializeLocale() {

    const translationSelect = $('#select-translation-localization').empty();
    for (const { nativeName, langcode } of Object.values(
      findLocalesForLangcodes(Object.keys(interface_translation))
    )) {
      // Use the display locale (e.g. 'fr-CA') rather than the raw i18next key
      // ('fr').  i18next automatically falls back to 'fr' at runtime when no
      // 'fr-CA' resource bundle exists in translations.json.
      const displayLocale = INTERFACE_LANG_DISPLAY[langcode] ?? langcode;
      const flag = getLangFlag(displayLocale);
      const shortText = flag ? `${flag} ${displayLocale}` : displayLocale;
      const longText  = flag ? `${flag} ${nativeName}` : nativeName;
      const opt = new Option(shortText, displayLocale);
      opt.dataset.short = shortText;
      opt.dataset.long  = longText;
      translationSelect.append(opt);
    }

    // Expand to full language names while the dropdown is open; collapse on close.
    const collapseOptions = function () {
      Array.from(this.options).forEach((opt) => { opt.text = opt.dataset.short ?? opt.text; });
    };
    translationSelect.on('mousedown touchstart', function () {
      Array.from(this.options).forEach((opt) => { opt.text = opt.dataset.long ?? opt.text; });
    });
    // blur and change cover normal selection; keydown Escape covers dismiss without selecting
    // (on macOS the native picker can close without firing blur).
    translationSelect.on('blur change', collapseOptions);
    translationSelect.on('keydown', function (e) {
      if (e.key === 'Escape') collapseOptions.call(this);
    });

    translationSelect.on('input', async () => {
      const language_update =
        translationSelect.val() !== 'en' ? translationSelect.val() : 'default';

      i18next.changeLanguage(language_update);
      setUiLanguage(language_update);

      const current_template = this.context.appConfig.template_path;
      // Templates loaded from a file or URL (incl. converted OCA bundles) have
      // no server folder to re-fetch from, so reuse the in-memory schema.
      const schema_folder = current_template.split('/')[0];
      // A Schema Builder demo counts too: its schema came from the builder, and
      // its menu key can differ from its name (CanCOGeN_Covid-19_1 when the
      // menu already lists CanCOGeN_Covid-19), so check the option directly.
      const forced_schema_for_locale =
        (this.forcedSchema || current_template.startsWith('local/') || schema_folder in this.urlLoadedSchemas)
        ? this.context.template.default.schema
        : null;

      // Cache data before reload() wipes all DH instances.
      // Cells store locale-neutral .text codes so no translation is needed.
      const dataCache = {};
      for (const dh in this.context.dhs) {
        dataCache[dh] = this.context.dhs[dh].hot.getData();
      }

      // Use schema locale overlay only if the template supports this locale;
      // pass null to reload() for unsupported locales so the default schema is used.
      const targetLocale = findBestLocaleMatch(this.context.template.locales, [
        language_update,
      ]);

      await this.context.reload(current_template, targetLocale, forced_schema_for_locale);

      // Restore data into the rebuilt DH instances.
      for (const dh in this.context.dhs) {
        if (dataCache[dh] !== undefined) {
          this.context.dhs[dh].hot.loadData(dataCache[dh]);
        }
      }

      const initialDh = this.context.getCurrentDataHarmonizer();
      Object.values(this.context.dhs).forEach((d) => this._buildSectionMenuHTML(d));
      this.applySectionMenu(initialDh);
      this.setupJumpToModal();
      this.setupFillModal();
    });
  }
  // Should fire only once per screen load/reload.
  bindEvents() {
    const self = this;

    $('#getting-started-modal').on(
      'show.bs.modal',
      this.loadGettingStartedModalContent
    );

    $('#help_contact').on('click', async () => {
      const lines = [
        i18next.t('template-contact-blurb', { defaultValue: '' }),
        i18next.t('dataharmonizer-contact-blurb', { defaultValue: '' }),
      ].filter(Boolean);
      await dhAlert(lines.join('\n\n'), { title: i18next.t('help_contact', { defaultValue: 'Contact Us' }) });
    });

    // TEMPLATE LOADING
    $('#select-template-load').on('click', () => this.loadSelectedTemplate());
    $('#upload-template-input').on('change', this.uploadTemplate.bind(this));

    // SCHEMA EDITOR
    // Load a DH schema.yaml file into this slot.
    // Prompt user for schema file name.
    $('#schema_expert').on('click', () => {
      let expert_user = $('#schema_expert').is(':checked');
      this.context.expert_user = expert_user;
      // If turning off expert mode while an expert-only tab is active, switch
      // to the Schema tab first so the user isn't left on a hidden tab.
      if (!expert_user &&
          document.getElementById('translation-tab-pane')?.classList.contains('active')) {
        $('#tab-bar-Schema a').tab('show');
      }
      $(SCHEMA_EDITOR_EXPERT_TABS).toggle(expert_user);
      // Re-render the Field/Slot tab so cells() re-evaluates readOnly state.
      this.context.dhs?.['Slot']?.hot?.render();
      // Update split-panel visibility for expert-gated lower panels
      // (e.g. Schema tab's Prefix / Setting panel).
      this.context.schemaEditor?.updateExpertSplitVisibility(expert_user);
      this._saveAppSetting('expert_user', expert_user);
    });

    $('#schema_linkml_terms').on('click', () => {
      this.context.use_linkml_terms = $('#schema_linkml_terms').is(':checked');
      // Re-label tabs: data-label-template stores the class name; look up in DH_TERMS.
      const _terms = this.context.getDhTermVars();
      $('[data-label-template]').each((_, el) => {
        const cname = el.getAttribute('data-label-template');
        el.textContent = _terms[cname] ?? cname;
      });
      // Refresh column headers in all Schema Builder DH instances.
      // getNestedHeaders() applies applyDhTerms only when schemaEditor is set,
      // so this is a no-op in regular DataHarmonizer mode.
      if (this.context.schemaEditor) {
        for (const dh of Object.values(this.context.dhs)) {
          if (dh.hot) {
            dh.hot.updateSettings({ nestedHeaders: dh.getNestedHeaders() });
          }
        }
      }
      this._saveAppSetting('use_linkml_terms', this.context.use_linkml_terms);
    });

    // Block the file picker immediately if the focused Schema row already has
    // data — prevents the user having to cancel a file dialog before seeing the
    // error.  The right-click context menu path (DataHarmonizer.js load_schema
    // callback) is intentionally left unchecked so reload-in-place still works.
    // Use showOpenFilePicker where available so we can capture the directory
    // handle for use as startIn in the subsequent Save dialog.
    $('#upload-template-yaml-dropdown-item').on('click', async (event) => {
      event.preventDefault();
      if (self.context.schemaEditor && !self.context.schemaEditor.schemaRowFreeForLoad()) return;
      if ('showOpenFilePicker' in window) {
        let handles;
        try {
          handles = await window.showOpenFilePicker({
            types: [{ description: 'Schema file', accept: { 'text/plain': ['.yaml', '.yml', '.json'] } }],
            multiple: false,
          });
        } catch (e) {
          if (e.name === 'AbortError') return;
          throw e;
        }
        const handle = handles[0];
        if (self.context.schemaEditor) self.context.schemaEditor._lastSchemaHandle = handle;
        const file = await handle.getFile();
        const text = await file.text();
        if (file.name.toLowerCase().endsWith('.json')) {
          const result = _processSchemaJson(text);
          if (result.error) { dhAlert(result.error, { title: result.title }); return; }
          self.context.schemaEditor.loadSchemaYAML(result.yaml);
          _showOcaLoadedMessage();
        } else {
          self.context.schemaEditor.loadSchemaYAML(text);
        }
      } else {
        // Fallback: trigger the hidden file input (change handler below takes over).
        $('#schema_upload').trigger('click');
      }
    });

    // Fallback change handler for browsers without showOpenFilePicker.
    $('#schema_upload').on('change', (event) => {
      const file = event.target.files[0];
      if (!file) {
        $("#schema_upload").val('');
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', (event2) => {
        if (reader.error) {
          dhAlert("Schema file was not found" + reader.error.code);
          return;
        }
        if (file.name.toLowerCase().endsWith('.json')) {
          // JSON file: attempt OCA conversion; reject anything else with a clear message.
          const result = _processSchemaJson(event2.target.result);
          if (result.error) {
            dhAlert(result.error, { title: result.title });
            return;
          }
          self.context.schemaEditor.loadSchemaYAML(result.yaml);
          _showOcaLoadedMessage();
        } else {
          self.context.schemaEditor.loadSchemaYAML(event2.target.result);
        }
        // reader.readyState will be 1 here = LOADING
      });
      // reader.readyState should be 0 here.
      // files[0] has .name, .lastModified integer and .lastModifiedDate
      reader.readAsText(file);
      $("#schema_upload").val('');
    })

    // OWL/OFN → Schema import wizard
    // Use showOpenFilePicker where available to capture the source directory.
    $('#upload-owl-dropdown-item').on('click', async (event) => {
      event.preventDefault();
      if (self.context.schemaEditor && !self.context.schemaEditor.schemaRowFreeForLoad()) return;
      if ('showOpenFilePicker' in window) {
        let handles;
        try {
          handles = await window.showOpenFilePicker({
            types: [{ description: 'OWL/OFN file', accept: { 'text/plain': ['.owl', '.ofn', '.txt'] } }],
            multiple: false,
          });
        } catch (e) {
          if (e.name === 'AbortError') return;
          throw e;
        }
        const handle = handles[0];
        if (self.context.schemaEditor) self.context.schemaEditor._lastSchemaHandle = handle;
        const file = await handle.getFile();
        await self._runOwlImportWizard(await file.text());
      } else {
        $('#upload-owl-input').val('').trigger('click');
      }
    });
    $('#upload-owl-input').on('change', async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      const contentBuffer = await readFileAsync(file);
      await self._runOwlImportWizard(contentBuffer.text);
    });
    $('#load-schema-url-confirm-btn').on('click', async () => {
      const url = $('#load-schema-url-input').val().trim();
      $('#load-schema-url-err-msg').text('');
      if (!url) {
        $('#load-schema-url-err-msg').text('Please enter a URL.');
        return;
      }
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        const text = await response.text();
        $('#load-schema-url-modal').modal('hide');
        // Detect JSON by URL suffix (Content-Type is unreliable for raw file hosts).
        if (url.split('?')[0].toLowerCase().endsWith('.json')) {
          const result = _processSchemaJson(text);
          if (result.error) {
            dhAlert(result.error, { title: result.title });
            return;
          }
          self.context.schemaEditor.loadSchemaYAML(result.yaml);
          _showOcaLoadedMessage();
        } else {
          self.context.schemaEditor.loadSchemaYAML(text);
        }
      } catch (e) {
        $('#load-schema-url-err-msg').text(`Failed to load: ${e.message}`);
      }
    });

    $('#load-template-url-confirm-btn').on('click', async () => {
      const url = $('#load-template-url-input').val().trim();
      $('#load-template-url-err-msg').text('');
      if (!url) {
        $('#load-template-url-err-msg').text('Please enter a URL.');
        return;
      }
      try {
        let schema;
        let isOca = false;
        // Detect JSON by URL suffix (Content-Type is unreliable for raw file hosts).
        // OCA bundles are converted to LinkML; other JSON (e.g. legacy DH
        // schema.json) falls through to the YAML loader, since JSON is valid YAML.
        if (url.split('?')[0].toLowerCase().endsWith('.json')) {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
          const obj = JSON.parse(await response.text());
          if (isOcaBundle(obj)) {
            schema = processYamlSchema(YAML.stringify(ocaToLinkml(obj)));
            isOca = true;
          }
        }
        if (!schema) schema = await fetchAndProcessYaml(url);
        const menuEntry = this._buildMenuEntryFromSchema(schema, url);
        if (!menuEntry) return;
        $('#load-template-url-modal').modal('hide');
        const folder = menuEntry.folder;
        const firstTemplateName = Object.keys(menuEntry.templates)[0];
        const template_path = `${folder}/${firstTemplateName}`;
        this.updateTemplateOptions(template_path);
        await this.loadSelectedTemplate();
        if (isOca) _showOcaLoadedMessage();
      } catch (e) {
        $('#load-template-url-err-msg').text(`Failed to load: ${e.message}`);
      }
    });

    $('#save-template-button').on('click', () => {
      this.context.schemaEditor.saveSchema();
    });

    $('#demo-schema-button').on('click', () => {
      this.context.schemaEditor.demoSchema();
    });

    $('#export-standalone-button').on('click', () => {
      this.context.schemaEditor.exportStandaloneHtml();
    });

    $('#compare-schemas-button').on('click', () => {
      this.context.schemaEditor.openCompareModal();
    });

    $('#compare-schemas-run-btn').on('click', () => {
      const schemaA = $('#compare-schema-a-select').val();
      const schemaB = $('#compare-schema-b-select').val();
      if (!schemaA || !schemaB) return;
      if (schemaA === schemaB) {
        $('#compare-schemas-status').text('Please select two different schemas.').show();
        $('#compare-schemas-results').hide();
        return;
      }
      $('#compare-schemas-status').text('Building report…').show();
      $('#compare-schemas-results').hide();
      setTimeout(() => {
        try {
          const results = this.context.schemaEditor.compareSchemas(schemaA, schemaB);
          const html = this.context.schemaEditor.renderCompareReport(results, schemaA, schemaB);
          $('#compare-schemas-results').html(html).show();
          $('#compare-schemas-status').hide();
        } catch (e) {
          $('#compare-schemas-status').text('Error: ' + e.message).show();
        }
      }, 0);
    });

    $('#copy-to-schema-menu-button').on('click', () => {
      const dh = this.context.getCurrentDataHarmonizer();
      this.context.schemaEditor.openCopyToSchemaModal(dh);
    });

    $('#copy-to-schema-confirm-btn').on('click', () => {
      this.context.schemaEditor.executeCopyToSchema();
    });

    // DATA FILE
    $('#new-dropdown-item, #clear-dropdown-workspace').on('click', this.createNewFile.bind(this));
    $('#open-file-input').on('change', this.openDataFile.bind(this));
    $('#save-as-dropdown-item').on('click', () => { this._saveAsJsonOnly = false; this.showSaveAsModal(); });
    $('#save-as-dropdown-workspace').on('click', () => { this._saveAsJsonOnly = true; this.showSaveAsModal(); });
    $('#save-as-json-use-index').on('change', this.toggleJsonIndexKey);
    $('#save-as-confirm-btn').on('click', this.saveDataFile.bind(this));
    $('#save-as-modal').on('hidden.bs.modal', this.resetSaveAsModal);
    $('#save-as-modal').on('hidden.bs.modal', () => {
      // Re-show all options except .owl/.ofn (robot-mode only; _updateSaveOptions controls them).
      $('#file-ext-save-as-select option:not(#save-as-owl-option):not(#save-as-ofn-option)').show();
    });
    $('#save-as-modal').on('show.bs.modal', () => {
      this._setDefaultSaveDelimiter();
      this._updateSaveOptions();
    });
    $('#file-ext-save-as-select').on('change', () => this._updateSaveOptions());
    $('#export-to-confirm-btn').on('click', this.exportFile.bind(this));
    $('#export-to-format-select').on(
      'change',
      this.updateExportFileSuffix.bind(this)
    );
    $('#export-to-modal').on(
      'hidden.bs.modal',
      this.resetExportModal.bind(this)
    );
    $('#export-to-dropdown-item').on('click', this.showExportModal.bind(this));
    $('#show-all-cols-dropdown-item').on(
      'click',
      this.showAllColumns.bind(this)
    );
    $('#show-required-cols-dropdown-item').on(
      'click',
      this.showRequiredColumns.bind(this)
    );
    $('#show-recommended-cols-dropdown-item').on(
      'click',
      this.showRecommendedColumns.bind(this)
    );
    $(this.root).on(
      'click',
      '.show-section-dropdown-item',
      this.showSectionColumns.bind(this)
    );
    const showRowsSelectors = [
      '#show-all-rows-dropdown-item',
      '#show-valid-rows-dropdown-item',
      '#show-invalid-rows-dropdown-item',
    ];
    $(showRowsSelectors.join(',')).on(
      'click',
      this.toggleRowVisibility.bind(this)
    );
    $('#clear-all-tab-filters-dropdown-item').on('click', this.clearAllTabFilters.bind(this));
    $('#reset-col-widths-dropdown-item').on('click', () => {
      for (const dh of Object.values(this.context.dhs)) {
        dh.resetColWidths();
      }
    });
    // stopPropagation keeps the Settings dropdown open when toggling the section list.
    $('#section-label').on('click', (e) => e.stopPropagation());
    $('#next-error-button').on('click', this.locateNextError.bind(this));
    $('#validate-btn').on('click', this.validate.bind(this));
    // Settings > Multi-select editor: the grid's own menu or the selectize
    // pop-up list, for every table. The current choice is highlighted.
    const markMultiSelectEditor = () =>
      $('.multiselect-editor-item').each((i, el) =>
        $(el).toggleClass('active', el.dataset.editor === getMultiSelectEditor())
      );
    $('.multiselect-editor-item').on('click', (e) => {
      setMultiSelectEditor(e.currentTarget.dataset.editor);
      markMultiSelectEditor();
    });
    markMultiSelectEditor();
    $('#help_reference').on('click', this.showReference.bind(this));


    $('#search-field').on('keyup search', (event) => {
      // See lib/grid/README.md (Plugins: search)

      // Translation tab has its own standalone HOT — handle it separately.
      const translHot = this.context.schemaEditor?.translationTabHot;
      const isTranslTab = !!translHot &&
          document.getElementById('translation-tab-pane')?.classList.contains('active');
      if (isTranslTab) {
        const searchPlugin = translHot.getPlugin('search');
        if (!searchPlugin) return;
        const rawResults = searchPlugin.query(event.target.value);
        // Exclude the hidden _pathTpl column; filter-bar uses loadData so all
        // rows currently in HOT are always visible.
        const pvCol = this.context.schemaEditor.translationPathTplColIdx ?? -1;
        const results = rawResults.filter(r => r.col !== pvCol);
        this.context.schemaEditor.translationQueryResult = results;
        this.context.schemaEditor.translationSearchPtr = -1; // reset on every new query
        translHot.render();
        $('#previous-search-button, #next-search-button').toggle(results.length > 0);
        $('#search-hidden-hint').hide();
        if (event.key === 'Enter' && results.length > 0) $('#next-search-button').trigger('click');
        return;
      }

      let dh = this.context.getSearchTargetDH?.() ?? this.context.getCurrentDataHarmonizer();
      if (!dh) return;
      const search = dh.hot.getPlugin('search');

      // Build a picklist _id→label map so the custom queryMethod in DataHarmonizer
      // can match search text against display labels (not only stored key values).
      // E.g. searching "beaverhill" finds cells whose stored value is "Q2295580".
      {
        const colCount = dh.hot.countCols();
        const picklistMap = new Map();
        for (let col = 0; col < colCount; col++) {
          const src = dh.hot.getCellMeta(0, col).source;
          if (!Array.isArray(src)) continue;
          for (const item of src) {
            if (item._id && item.label && !item.isGroupHeader && !picklistMap.has(item._id)) {
              picklistMap.set(item._id, item.label);
            }
          }
        }
        dh._searchPicklistMap = picklistMap;
      }

      // search.query() returns all matching cells including rows hidden by the
      // Display filter.  Restrict navigation results to visible rows only so
      // that hidden rows are neither navigated to nor revealed by scrollTo().
      const allResults = search.query(event.target.value); // Array of (row, col, data)
      const hiddenRowsPlugin = dh.hot.getPlugin('hiddenRows');
      const hiddenSet = hiddenRowsPlugin
        ? new Set(hiddenRowsPlugin.getHiddenRows())
        : new Set();
      dh.queryResult = allResults.filter(r => !hiddenSet.has(r.row));
      dh.hot.render();
      const hasVisible  = dh.queryResult.length > 0;
      const hasHidden   = allResults.length > dh.queryResult.length;
      const hasQuery    = event.target.value.length > 0;
      $('#previous-search-button, #next-search-button').toggle(hasVisible);
      $('#search-hidden-hint').toggle(hasHidden && hasQuery);
      if (event.key === 'Enter' && hasVisible) $('#next-search-button').trigger('click');
    });

    $('#previous-search-button, #next-search-button')
      .hide()
      .on('click', this.searchNavigation.bind(this));

    // Display dropdown menu: "Show all records" checkbox for the current
    // primary tab.  Stop propagation on input clicks so the dropdown stays
    // open.  Hidden radio buttons (display-main-type) are kept for backward
    // compat and synced here and in SchemaEditor on tab switch.
    $('#display-dropdown-btn-group input').on('click', (e) => {
      e.stopPropagation();
    });
    $('#show-all-records-cb').on('change', () => {
      const checked = $('#show-all-records-cb').is(':checked');
      const dh = this.context.getCurrentDataHarmonizer();
      if (dh) this.context.schemaEditor?._setTabShowAll(dh.template_name, checked);
      // Sync hidden radios so all existing code that reads display-main-type still works.
      $('#display-all-records-radio').prop('checked', checked);
      $('#display-records-by-key-radio').prop('checked', !checked);
      // Sync concise-view checkbox FIRST so refreshTabDisplay → _applyConciseView
      // reads the already-updated state and applies or removes FK column hiding.
      this._syncConciseViewToDisplayMode();
      this.context.refreshTabDisplay();
      // Re-evaluate any active search against the new hidden-row set so the
      // nav buttons and hidden-results hint reflect the updated Display filter.
      if ($('#search-field').val()) {
        $('#search-field').trigger('keyup');
      }
    });

    // Concise view: hide FK columns when in key-display mode.
    // Apply to every DH instance so subordinate tables (e.g. PermissibleValue)
    // are also updated when the checkbox is toggled.
    $('#concise-view-checkbox').on('change', () => {
      Object.values(this.context.dhs || {}).forEach(dh => this._applyConciseView(dh));
      this._saveAppSetting('concise_view', $('#concise-view-checkbox').is(':checked'));
      // Re-size all visible split-panel HOT boxes: column count changed.
      this.context.schemaEditor?._resizeActiveSplitPanels();
    });

    // "Validate by column" now only controls Next Error / search direction.
    // tabMoves/enterMoves are fixed at { row:0, col:1 } (always right) in
    // DataHarmonizer.js so there is nothing to sync here on checkbox change.
    $('#validate_by_column').on('change', () => {
      this._saveAppSetting('validate_by_column', $('#validate_by_column').is(':checked'));
    });

    $('#smooth_search_navigation').on('change', () => {
      this._saveAppSetting('smooth_search_navigation', $('#smooth_search_navigation').is(':checked'));
    });

    $('#fixed_row_height').on('change', () => {
      this._saveAppSetting('fixed_row_height', $('#fixed_row_height').is(':checked'));
      this._applyRowHeightSetting();
    });

    // Cmd+F / Ctrl+F: focus the search field instead of the browser's find bar.
    // When a modal dialog (Bootstrap or an open <dialog>, e.g. the Form tab's
    // Help) is open, skip interception so the browser's native
    // find runs instead — the user can then search the dialog content directly.
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        if (document.querySelector('.modal.show, dialog[open]')) return;
        const searchField = document.getElementById('search-field');
        if (searchField) {
          e.preventDefault();
          // HOT's normal unlisten path is triggered by a mousedown outside its
          // container.  A programmatic focus() call (this code path) produces no
          // mousedown, so HOT stays in "listening" mode and intercepts the first
          // character the user types in the search field as a cell-edit keystroke.
          // Explicitly unlisten so keystrokes reach the search field instead.
          const dh = this.context.getSearchTargetDH?.() ?? this.context.getCurrentDataHarmonizer();
          if (dh?.hot) dh.hot.unlisten();
          searchField.focus();
          searchField.select();
        }
      }
    });

    // Restore HOT keyboard listening when the search field loses focus so that
    // arrow-key navigation and other HOT shortcuts work again after a search.
    // When the user clicks directly on a HOT cell, HOT's own focus handler also
    // calls listen() — the double call is harmless.
    document.getElementById('search-field')?.addEventListener('blur', () => {
      const dh = this.context.getSearchTargetDH?.() ?? this.context.getCurrentDataHarmonizer();
      if (dh?.hot) dh.hot.listen();
    });

  };

  /************************** Top Level Menu Commands ************************/

  async loadGettingStartedModalContent() {
    const modalContainer = $('#getting-started-carousel-container');
    if (!modalContainer.html()) {
      const { getGettingStartedMarkup } = await import(
        './toolbarGettingStarted'
      );
      modalContainer.html(getGettingStartedMarkup());
    }
  };

  // Move forward or backwards through search results.
  // Don't use jquery td.current etc. selectors - non-existent if not visible.
  searchNavigation(event) {
    let direction = $(event.target).is('#next-search-button') ? 1 : -1;
    const animated = $('#smooth_search_navigation').is(':checked');

    // Translation tab: use its standalone HOT and stored results.
    const translHot = this.context.schemaEditor?.translationTabHot;
    const isTranslTab = !!translHot &&
        document.getElementById('translation-tab-pane')?.classList.contains('active');
    if (isTranslTab) {
      const se = this.context.schemaEditor;
      const results = se.translationQueryResult;
      if (!results?.length) return;
      // Use a persistent pointer so navigation never depends on HOT's selection
      // state (which resets when the grid loses focus on button click).
      let ptr = (se.translationSearchPtr ?? -1) + direction;
      if (ptr < 0) ptr = results.length - 1;
      else if (ptr >= results.length) ptr = 0;
      se.translationSearchPtr = ptr;
      const item = results[ptr];
      this._scrollHotTo(translHot, item.row, item.col, animated);
      return;
    }

    let dh = this.context.getSearchTargetDH?.() ?? this.context.getCurrentDataHarmonizer();
    if (!dh.queryResult?.length) return;

    // When "Validate & search by column" is checked, navigate column-first
    // (top-to-bottom within each column, then advance to the next column).
    // Otherwise use the default row-first order returned by HOT's search plugin.
    const byColumn = $('#validate_by_column').is(':checked');
    const results = byColumn
      ? [...dh.queryResult].sort((a, b) => a.col - b.col || a.row - b.row)
      : dh.queryResult;

    let current = dh.current_selection;
    let ptr;
    if (current[0] === null)
      ptr = 0; // If no current item, focus on first result.
    else {
      ptr = results.findIndex((e) => e.row == current[0] && e.col == current[1]);
      if (ptr < 0) {
        // Current cell is not itself a search result.  Find the nearest result
        // in the direction of travel from the user's current position so that
        // pressing > or < starts from where they are, not from result[0].
        const [curRow, curCol] = current;
        const isAfter = byColumn
          ? (r) => r.col > curCol || (r.col === curCol && r.row > curRow)
          : (r) => r.row > curRow || (r.row === curRow && r.col > curCol);
        if (direction === 1) {
          ptr = results.findIndex(isAfter);
          if (ptr < 0) ptr = 0; // nothing after current position → wrap to first
        } else {
          const revIdx = [...results].reverse().findIndex((r) => !isAfter(r));
          ptr = revIdx < 0 ? results.length - 1 : results.length - 1 - revIdx;
        }
      } else {
        ptr = ptr + direction;
        if (ptr < 0)
          ptr = results.length - 1;
        else if (ptr >= results.length)
          ptr = 0;
      }
    }
    let item = results[ptr];
    dh.scrollTo(item.row, item.col, animated, true /* alwaysScroll */);
  };

  /**
   * Select (row, col) in a bare grid and bring it into view the way
   * DataHarmonizer.scrollTo() does.  Used by the Translation tab, which has
   * no DH wrapper.
   */
  _scrollHotTo(hot, row, col, animated = true) {
    hot.selectCell(row, col, row, col, false);
    hot.scrollToCell(row, col, { align: 'center', smooth: animated });
  }

  // Load Toolbar dialogue with all menu.json display:true template names
  // and paths.  If given template_path is among them, then ensure that one
  // is selected (otherwise default is to load first one in menu).
  updateTemplateOptions(template_path = null) {
    this.$selectTemplate.empty();
    // There can be a case where no templates are available because display
    // == false for all of them.
    for (const [, schema_obj] of Object.entries(this.menu)) {
      // malformed entry if no 'templates' attribute
      const schema_folder = schema_obj.folder;
      const templates = schema_obj['templates'] || {};
      // Skip schema entirely when every template has display:false.
      if (!Object.values(templates).some((t) => t.display === true)) continue;
      for (const [template_name, template_obj] of Object.entries(templates)) {
        const path = schema_folder + '/' + template_name;
        const label = Object.keys(templates).length == 1
            ? template_name : path;
        if (template_obj.display === true) {
          this.$selectTemplate.append(new Option(label, path));
          if (path == template_path) {
            this.$selectTemplate.val(path);
          }
        }
      }
    }
    // Hide "... from menu" when no display:true templates exist.
    const hasMenuTemplates = this.$selectTemplate.children().length > 0;
    $('#select-template-modal-button').toggle(hasMenuTemplates);

    // The schema-editor-menu section is always reset to hidden here —
    // updateGUI() re-evaluates visibility after each template load.
    $('#schema-editor-menu').hide();
    $('#schema-editor-settings-section').hide();

  };

  async uploadTemplate() {
    const dh = this.context.getCurrentDataHarmonizer();
    const file = $('#upload-template-input')[0].files[0];
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext !== 'json' && ext !== 'yaml') {
      this.showError(
        'upload-template',
        'Please upload a template schema.json or schema.yaml file'
      );
    } else {
      await this.loadSelectedTemplate(file);
      $('#upload-template-input')[0].value = '';
      dh.clearValidationResults();
      dh.current_selection = [null, null, null, null];
    }
  };

  async createNewFile() {
    const allDhs = Object.values(this.context.dhs);
    // Check whether any tab has data, not just the first one.
    const isNotEmpty = allDhs.some(
      (d) => d.hot.countRows() - d.hot.countEmptyRows() > 0
    );
    if (isNotEmpty) {
      const confirmed = await dhConfirm(
        i18next.t('clear-data-prompt', { defaultValue: 'Clear existing data?' }),
        {
          dangerous: true,
          okLabel: i18next.t('clear-data-confirm-btn', { defaultValue: 'Clear' }),
        }
      );
      if (!confirmed) return;
    }
    // Clear every DH tab — schemas with multiple independent root classes
    // (e.g. SWO) have tabs that are not reachable through the first DH's
    // dependents relation, so we iterate all instead.
    for (const d of allDhs) {
      clearDH(d);
    }
    $('#file_name_display').text('');

    // Reset dependent-row state so the "Record(s) by selected key" breadcrumb
    // (Schema: … / Table: … / Field: …) does not show stale data from the
    // cleared workspace.  clearDH() empties the HOT tables but does not update
    // dependent_rows; without this, crudUpdateRecordPath() keeps the old trail.
    // Explicitly deselect every table first so getSelected() returns null and
    // has_selection is correctly set to false throughout the cascade.
    for (const d of allDhs) {
      d.hot.deselectCell();
    }
    const firstDh = allDhs[0];
    if (firstDh) {
      this.context.crudCalculateDependentKeys(firstDh.template_name);
    }
    this.context.refreshTabDisplay();
  };

  /**
   * Apply the current fixed_row_height checkbox value to all live HOT instances.
   * Called when the checkbox changes and (via createHot reading the checkbox)
   * automatically at HOT creation time.
   */
  _applyRowHeightSetting() {
    const h = $('#fixed_row_height').is(':checked') ? 23 : undefined;
    Object.values(this.context.dhs || {}).forEach(dh => {
      if (dh.hot) dh.hot.updateSettings({ rowHeights: h });
    });
  }

  /** Persist one app-level setting to localStorage. */
  _saveAppSetting(key, value) {
    try {
      const settings = JSON.parse(localStorage.getItem('dh_settings') || '{}');
      settings[key] = value;
      localStorage.setItem('dh_settings', JSON.stringify(settings));
    } catch (_) {
      // localStorage unavailable (private mode, storage quota, etc.)
    }
  }

  /**
   * Restore app-level settings from localStorage and apply them.
   * Called once from the constructor before the first restartInterface().
   */
  _loadAppSettings() {
    let settings;
    try {
      settings = JSON.parse(localStorage.getItem('dh_settings') || '{}');
    } catch (_) {
      return;
    }

    if ('concise_view' in settings) {
      // Store so _updateConciseViewVisibility (called inside restartInterface
      // after _loadAppSettings) uses the saved value instead of resetting to true.
      this._conciseViewSaved = settings.concise_view;
      $('#concise-view-checkbox').prop('checked', settings.concise_view);
    }

    if ('validate_by_column' in settings) {
      $('#validate_by_column').prop('checked', settings.validate_by_column);
    }

    if ('smooth_search_navigation' in settings) {
      $('#smooth_search_navigation').prop('checked', settings.smooth_search_navigation);
    }

    if ('fixed_row_height' in settings) {
      $('#fixed_row_height').prop('checked', settings.fixed_row_height);
    }

    if ('expert_user' in settings) {
      const expert_user = settings.expert_user;
      $('#schema_expert').prop('checked', expert_user);
      this.context.expert_user = expert_user;
      $(SCHEMA_EDITOR_EXPERT_TABS).toggle(expert_user);
      this.context.dhs?.['Slot']?.hot?.render();
      // Show/hide expert-gated lower panels (e.g. Schema tab's Prefix/Setting).
      // _initSchemaTabSplitLayout runs before restoreAppSettings, so expert_user
      // was not yet set when showSplit() was first called; correct that now.
      this.context.schemaEditor?.updateExpertSplitVisibility(expert_user);
    }

    if ('use_linkml_terms' in settings) {
      const use_linkml_terms = settings.use_linkml_terms;
      $('#schema_linkml_terms').prop('checked', use_linkml_terms);
      this.context.use_linkml_terms = use_linkml_terms;
      if (use_linkml_terms) {
        const _terms = this.context.getDhTermVars();
        $('[data-label-template]').each((_, el) => {
          const cname = el.getAttribute('data-label-template');
          el.textContent = _terms[cname] ?? cname;
        });
        if (this.context.schemaEditor) {
          for (const dh of Object.values(this.context.dhs)) {
            if (dh.hot) dh.hot.updateSettings({ nestedHeaders: dh.getNestedHeaders() });
          }
        }
      }
    }
  }

  restartInterface(myContext) {
    // No template loaded yet (empty-menu deployment before user loads a file).
    if (!myContext.template) return;
    $('#dh-mode-badge').text((myContext.schemaEditor ? 'Schema Builder' : 'DataHarmonizer') + ' v' + VERSION);
    this.updateGUI(
      myContext.getCurrentDataHarmonizer(),
      myContext.getTemplateName()
    );
    this._updateConciseViewVisibility();
    Object.values(myContext.dhs || {}).forEach(dh => this._applyConciseView(dh));
    // Re-apply export menu state here so it is correct even when the toolbar
    // was constructed after context.reload() ran (e.g. the demo popup path),
    // in which case the toggle in AppContext.reload() fired before the element
    // existed and had no effect.
    $('#export-to-dropdown-item').toggle(!isEmpty(this.context.export_formats));
    // Commented out: selectCell(0,0)/deselectCell() was used to trigger
    // crudCalculateDependentKeys via afterSelectionEnd, but reload() already
    // calls crudCalculateDependentKeys directly, making this redundant.
    // Leaving here in case a HOT filter-related regression surfaces.
    //let hot = myContext.getCurrentDataHarmonizer().hot;
    //hot.selectCell(0, 0); // triggered deactivation of dependent tables with incomplete keys
    //hot.deselectCell();   // prevent accidental edits
  }

  /**
   * User clicks on "Data -> Open" menu item"
   */
  async openDataFile() {
    const file = $('#open-file-input')[0].files[0];
    if (!file) {
      // Happens when user cancels open action.
      return;
    }

    const file_parts = file.name.split('.');
    const ext = file.name.split('.').pop();

    if (!this.file_extensions.includes(ext)) {
      this.showError(
        'open',
        `Only ${this.file_extensions.join(', ')} files are supported`
      );
      return;
    }

    // Reset the file input so the same file can be re-opened if needed.
    $('#open-file-input')[0].value = '';

    console.log('reload 2: openDataFile');

    let loaded = false;
    if (ext === 'json') {
      // Await so that context.reload() inside openJSONDataFile completes and
      // creates the tab DOM elements BEFORE restartInterface runs updateGUI.
      // Without await, updateGUI fires while the tabs are being rebuilt, so
      // $(SCHEMA_EDITOR_EXPERT_TABS).toggle(expert_user) targets old/missing
      // elements and expert-only tabs appear visible after every workspace open.
      loaded = await this.openJSONDataFile(file);
      this.restartInterface(this.context); // To handle possible locale change
    }

    // SQLite: read the binary, extract tables, load via the tabular pipeline.
    else if (ext === 'sqlite') {
      const arrayBuffer = await file.arrayBuffer();
      const raw_data = await openSQLiteDataFile(arrayBuffer, this.context);
      this.loadTabularData(file, raw_data);
      loaded = true;
    }

    // OWL/OFN: parse Functional Notation back into DH tabular data.
    else if (ext === 'owl' || ext === 'ofn') {
      loaded = await this.openOwlDataFile(file);
    }

    // Here we're loading tsv, csv, (just one template/class)
    // OR xls, xlsx (which can have a schema with multiple classes)
    else {
      loaded = await this.openTabularDataFile(file);
    }

    if (loaded) {
      $('#file_name_display').text(file.name);
      // Set the default Save As name from the loaded data file.  Placed here
      // (after restartInterface) so it overrides the schema-name default that
      // updateGUI() writes on every schema load.
      $('#base-name-save-as-input').val(file_parts[0]);
      $('#file-ext-save-as-select').val(ext);
    }
  }    

  /** 
  * JSON and .xls/.xlsx are formats that contains schema URI that data pertains
  * to.  For JSON this can have the extra step of requesting users to load the 
  * schema if it isn't already loaded.
  * As well it has the "in_language" locale code, and its Container class holds
  * attributes object that lists data for one or more templates / Classes.
  * THIS IS GETTING A SCHEMA RELOAD JUST BECAUSE OF A POTENTIAL LANGUAGE CHANGE
  * AS PROVIDED IN JSON DATA FILE in_language="...".
    {
      "schema": "https://example.com/folder",
      "version": "x.y.z",
      "in_language": "en",
      "container": {(class table name): [{row 1 object}, {row 2 object}, ...], ...}
    }
  */
  async openJSONDataFile(file) {

    const contentBuffer = await readFileAsync(file);
    let jsonData;
    try {
      jsonData = JSON.parse(contentBuffer.text);
    } 
    catch (error) {
      throw new Error('Invalid JSON data', error);
    }
    
    // Validate whether data file has minimum necessary Schema components.
    // Future: change .schema label to .schema_uri
    const metaDataFields = ['schema', 'in_language', 'container'];
    const matches = metaDataFields.filter(element => !(element in jsonData)).toString();
    if (matches) {
      dhAlert(`The JSON data file's metadata is not compatible for loading! Missing fields: ${matches}`);
      return false;
    };
    // Default version to 0 for schemas that omit the version field.
    if (!('version' in jsonData)) jsonData.version = 0;

    /**
     * If a JSON file is being loaded, it's schema uri must match its schema
     * uri to the current loaded schema. Check loaded schema, but if not there,
     * lookup in menu. Then if provided, load schema in_language locale.
     * 
     * Future: automate detection of json file schema via menu datastructure.
     * In which case template_path below has to be changed to match.
     */
    const schema = this.context.getSchemaRef();
    if (jsonData.schema != schema.id) {
      dhAlert(i18next.t('load-data-schema-mismatch', { schema: jsonData.schema }));
      return false;
    };

    // Does interface language switch to match data content
    this.check_locale(jsonData.in_language); 

    const template_path = this.context.appConfig.template_path;
    // e.g. canada_covid19/CanCOGeN_Covid-19
    // For uploaded (URL-loaded) schemas the server has no copy to fetch, so pass
    // the in-memory cached schema as forced_schema so reload() doesn't attempt a
    // server fetch and silently produce an empty-class template.
    const [_schema_folder] = template_path.split('/');
    const cachedSchema = this.urlLoadedSchemas?.[_schema_folder] ?? null;
    await this.context.reload(template_path, jsonData.in_language, cachedSchema)

    // First construct a set of data tables from input file's perspective
    const raw_data = {}; // data[table]{header:..., data:...}
    const messages = [];

    /**
     * The JSON file should have one or more tables in it that match to loaded
     * schema. The data is usually *sparse*, so we have to read ALL keys per
     * row to determine if they are new, and recreate data as 
     */
    for (const [template_name, dh] of Object.entries(this.context.dhs)) {

      const data = jsonData.container[dh.container_name];
      if (!data) {
        messages.push(`The LinkML schema "${schema.name}" template "${template_name}" has NO corresponding table in the uploaded data file.  The data file's tabs or tables are: "${Object.keys(jsonData.container)}".  Consequently, no data will be loaded.  Either a new table has been added to schema, or the wrong schema is loaded.\n`);
        continue;
      }

      /**
       * JSON rows are sparse objects (only keys with values are included).
       * Collect all unique field names across all rows to build the header,
       * then convert each row-object to a value-array aligned to that header.
       * This makes JSON data compatible with the same tabular loading pipeline.
       */
      const header = [];
      data.forEach((row) => {
        Object.keys(row).forEach((key) => {
          if (!header.includes(key)) header.push(key);
        });
      });

      // Convert each sparse row-object to a dense array of values.
      // Array-valued fields (multivalued slots stored as JSON arrays) are
      // joined with MULTIVALUED_DELIMITER so they match the tabular format.
      const data_matrix = data.map((row) => header.map((field) => {
        const val = row[field] ?? null;
        return Array.isArray(val)
          ? val.filter(v => v != null && v !== '').map(v => String(v).trim()).join(MULTIVALUED_DELIMITER)
          : val;
      }));

      // JSON data SHOULD USE slot_names BUT some test files have slot_titles.
      const matches = header.filter((element) => dh.slot_names.includes(element) || dh.slot_titles.includes(element)).length;
      // raw_data only contains templates that match incoming data tables.
      raw_data[template_name] = {
        header: header,
        data: data_matrix,
        matches: matches,
        table_name: dh.container_name
      }

    };
    // JSON is now saved with locale titles for enum fields.  Reverse-map
    // those titles back to .text codes before handing off to FieldMapper,
    // because the KeyValueListEditor stores and validates against .text codes.
    for (const [template_name, raw] of Object.entries(raw_data)) {
      const dh = this.context.dhs[template_name];
      if (!dh) continue;
      // Build title→text lookup per enum column
      const titleToText = {};
      raw.header.forEach((slot_name) => {
        const col_idx = dh.slot_name_to_column[slot_name];
        const slot = col_idx !== undefined ? dh.slots[col_idx] : null;
        if (!slot?.merged_permissible_values) return;
        const map = {};
        Object.values(slot.merged_permissible_values).forEach((pv) => {
          if (pv.title && pv.title !== pv.text) map[pv.title] = pv.text;
        });
        if (Object.keys(map).length) titleToText[slot_name] = map;
      });
      // Apply reverse maps; track actual conversions for console/user feedback
      let conversionCount = 0;
      const convertedCols = new Set();
      raw.data = raw.data.map((row) =>
        row.map((value, col_idx) => {
          if (!value || typeof value !== 'string') return value;
          const reverseMap = titleToText[raw.header[col_idx]];
          if (!reverseMap) return value;
          const header = raw.header[col_idx];
          if (value.includes(MULTIVALUED_DELIMITER)) {
            const parts = value.split(MULTIVALUED_DELIMITER);
            const mapped = parts.map((v) => reverseMap[v] ?? v);
            if (mapped.some((v, i) => v !== parts[i])) { conversionCount++; convertedCols.add(header); }
            return mapped.join(MULTIVALUED_DELIMITER);
          }
          const mapped = reverseMap[value];
          if (mapped !== undefined) { conversionCount++; convertedCols.add(header); }
          return mapped ?? value;
        })
      );
      if (conversionCount > 0) {
        const cols = [...convertedCols].join(', ');
        console.log(
          `Picklist choice titles to values conversion: ${conversionCount} value(s) in template "${template_name}", columns: ${cols}`
        );
        messages.push(
          `Picklist choice titles to values conversion: ${conversionCount} picklist value(s) automatically converted from display labels to schema codes in columns: ${cols}.`
        );
      }
    }
    if (messages.length) {
      await dhAlert(messages.join('\n'));
    }

    // Robot mode: validate the ROBOT directive row (file row 1) against the
    // current schema's slot robot annotations before loading.
    if (!await this._validateRobotRows(raw_data)) return false;

    this.loadTabularData(file, raw_data);
    // Rebuild the Schema Builder's per-schema translation locales from the
    // Extension tab rows (name==='locales'), which hold the full locales object.
    this._reconstructLocalesMetadata(!!raw_data?.Schema);
    return true;
  }

  /**
   * After a JSON workspace load, set each schema's translation locales
   * (SchemaEditor.schemaLocales, by schema name) from the Extension tab's
   * "value" column. When the file replaced the Schema tab, locales of schemas
   * without an Extension locales row are cleared, so none are left over from
   * an earlier schema of the same name.
   * @param {Boolean} schemaReloaded the file held Schema tab data.
   */
  _reconstructLocalesMetadata(schemaReloaded = false) {
    const se       = this.context.schemaEditor;
    const dh_ext   = this.context.dhs['Extension'];
    if (!se || !this.context.dhs['Schema'] || !dh_ext) return;

    const hot_ext  = dh_ext.hot;
    const ext_schema_id_col = dh_ext.slot_name_to_column['schema_id'];
    const ext_name_col      = dh_ext.slot_name_to_column['name'];
    const ext_value_col     = dh_ext.slot_name_to_column['value'];
    if ([ext_schema_id_col, ext_name_col, ext_value_col].some(c => c === undefined)) return;

    if (schemaReloaded) se.schemaLocales.clear();
    for (let phys = 0; phys < hot_ext.countSourceRows(); phys++) {
      if (hot_ext.getSourceDataAtCell(phys, ext_name_col) !== 'locales') continue;
      const schemaName = hot_ext.getSourceDataAtCell(phys, ext_schema_id_col);
      const rawValue   = hot_ext.getSourceDataAtCell(phys, ext_value_col);
      // Extension tab stores the full {tag:'locales', value:<locales dict>} object.
      // Mirror what loadSchemaYAML does: schema.extensions?.locales?.value
      const localesObj = rawValue?.value;
      if (schemaName && localesObj && typeof localesObj === 'object') {
        se.setSchemaLocales(String(schemaName), localesObj);
      }
    }
    // Form layouts (extensions.forms) the same way, from the "forms" rows.
    if (schemaReloaded) se.schemaForms?.clear();
    for (let phys = 0; phys < hot_ext.countSourceRows(); phys++) {
      if (hot_ext.getSourceDataAtCell(phys, ext_name_col) !== 'forms') continue;
      const schemaName = hot_ext.getSourceDataAtCell(phys, ext_schema_id_col);
      let rawValue = hot_ext.getSourceDataAtCell(phys, ext_value_col);
      if (typeof rawValue === 'string') {
        try { rawValue = JSON.parse(rawValue); } catch (e) { rawValue = null; }
      }
      const formsObj = rawValue && typeof rawValue === 'object' && 'value' in rawValue ? rawValue.value : rawValue;
      if (schemaName && formsObj && typeof formsObj === 'object') {
        se.setSchemaForms?.(String(schemaName), structuredClone(formsObj));
      }
    }
    se.pruneSchemaLocales();
  }

  /**
   * Load an OWL Functional Notation (.owl) file by parsing its class blocks
   * back into DH tabular raw_data and handing off to loadTabularData().
   *
   * Returns true when data was loaded successfully, false otherwise.
   */
  async openOwlDataFile(file) {
    const contentBuffer = await readFileAsync(file);
    let raw_data;
    try {
      raw_data = parseRobotOfn(
        ensureOfn(contentBuffer.text),
        this.context.template.default.schema,
        this.context.dhs
      );
    } catch (err) {
      await dhAlert(`Could not parse OWL file: ${err.message}`);
      return false;
    }

    if (!Object.keys(raw_data).length) {
      await dhAlert('No data could be extracted from the OWL file. Ensure the schema has "application: robot" annotations and the file contains class blocks.');
      return false;
    }

    if (!await this._validateRobotRows(raw_data)) return false;

    // Extract OWL metadata (duplicate labels etc.) before passing raw_data to
    // loadTabularData, which only knows about DH template names as keys.
    const owlMeta = raw_data.__owl_meta;
    if (owlMeta) delete raw_data.__owl_meta;

    this.loadTabularData(file, raw_data);

    // Update the Statistics tab with OWL quality metadata from the loaded file.
    if (owlMeta && this.context.schemaEditor) {
      if (owlMeta.duplicateLabels?.length) {
        this.context.schemaEditor.setOwlDuplicateLabels(owlMeta.duplicateLabels);
      }
      if (owlMeta.typeIssueIndividuals?.length) {
        this.context.schemaEditor.setOwlTypeIssues(owlMeta.typeIssueIndividuals);
      }
    }

    return true;
  }

  /**
   * In robot application mode, compare the first data row of each table in
   * raw_data against the slot `robot` annotations declared in the schema.
   *
   * Differences are grouped into three categories, relative to the schema:
   *   - change:   both schema and file have a value but they differ
   *   - addition: schema has a robot annotation that is absent from the file
   *   - removal:  file row 1 has a value but the schema no longer annotates it
   *
   * If any table has at least one difference, a single confirm dialog is shown
   * listing all differences across all Container tabs.  The user can Accept
   * (proceed; _ensureRobotRow will update row 0 to the current schema after
   * hot.loadData()) or Cancel (abort the load entirely).
   *
   * Returns true when no differences are found, or when the user accepts.
   * Returns false when the user cancels — the caller should abort the load.
   *
   * @param {Object} raw_data  { [template_name]: { header, data, … } }
   * @returns {Promise<boolean>}
   */
  async _validateRobotRows(raw_data) {
    const allDiffs = {}; // { template_name: [ diff, … ] }

    for (const [template_name, raw] of Object.entries(raw_data)) {
      const dh = this.context.dhs[template_name];
      if (!dh || dh._application !== 'robot') continue;
      if (!raw.data?.length) continue;

      // Does this table's schema have any robot annotations at all?
      const hasAnnotations = dh.slots.some(
        slot => !!String(getAnnotationValue(slot?.annotations, 'robot') ?? '')
      );
      if (!hasAnnotations) continue;

      // Build a name/title → raw column-index map from the file header.
      const rawColByHeader = {};
      raw.header.forEach((h, i) => { rawColByHeader[h] = i; });

      // Apply the same 80% match heuristic as _ensureRobotRow() to decide
      // whether raw.data[0] is actually a robot directive row.
      // If it isn't (file was saved without one, or is a legacy file), skip
      // validation here — _ensureRobotRow() will silently insert the row after
      // hot.loadData().  Without this guard, real data values in row 0 would be
      // compared against robot annotations and generate a large spurious diff table.
      let annotatedCount = 0, matchCount = 0;
      dh.slots.forEach((slot) => {
        if (!slot) return;
        const sv = String(getAnnotationValue(slot.annotations, 'robot') ?? '').trim();
        if (!sv) return;
        annotatedCount++;
        const ci = rawColByHeader[slot.name] ?? rawColByHeader[slot.title] ?? -1;
        if (ci === -1) return;
        if (String(raw.data[0][ci] ?? '').trim() === sv) matchCount++;
      });
      const looksLikeRobotRow = annotatedCount > 0 && (matchCount / annotatedCount) >= 0.8;
      if (!looksLikeRobotRow) continue; // _ensureRobotRow handles the missing-row case

      const diffs = [];
      dh.slots.forEach((slot) => {
        if (!slot) return;
        const schemaVal = String(getAnnotationValue(slot.annotations, 'robot') ?? '').trim();
        // Resolve the slot's raw column index via name or title.
        const rawColIdx = rawColByHeader[slot.name] ?? rawColByHeader[slot.title] ?? -1;

        if (rawColIdx === -1) {
          // Column absent from file header: flag only when schema has an annotation.
          if (schemaVal) {
            diffs.push({ slot_title: slot.title ?? slot.name, schema_value: schemaVal, file_value: '', type: 'addition' });
          }
          return;
        }

        const fileVal = String(raw.data[0][rawColIdx] ?? '').trim();
        if (schemaVal === fileVal) return;    // exact match — no diff
        if (!schemaVal && !fileVal) return;   // both empty — no diff

        const type = !schemaVal ? 'removal' : !fileVal ? 'addition' : 'change';
        diffs.push({ slot_title: slot.title ?? slot.name, schema_value: schemaVal, file_value: fileVal, type });
      });

      if (diffs.length) allDiffs[template_name] = diffs;
    }

    if (!Object.keys(allDiffs).length) return true; // nothing to report — proceed

    // Build an HTML table of differences across all Container tabs.
    const typeLabel = {
      change:   'Changed',
      addition: 'Missing from file',
      removal:  'Extra in file (removed from schema)',
    };

    let html = '<div style="max-height:60vh;overflow-y:auto">';
    for (const [tname, diffs] of Object.entries(allDiffs)) {
      html += `<p><strong>Table: ${tname}</strong></p>`;
      html += '<table class="table table-sm table-bordered" style="font-size:0.85em">';
      html += '<thead><tr><th>Column</th><th>File row&nbsp;1 value</th>'
            + '<th>Schema annotation</th><th>Change</th></tr></thead><tbody>';
      for (const d of diffs) {
        const sc   = d.schema_value ? `<code>${d.schema_value}</code>` : '<em>—</em>';
        const file = d.file_value   ? `<code>${d.file_value}</code>`   : '<em>—</em>';
        html += `<tr><td>${d.slot_title}</td><td>${file}</td><td>${sc}</td>`
              + `<td>${typeLabel[d.type]}</td></tr>`;
      }
      html += '</tbody></table>';
    }
    html += '<p class="text-muted mt-1" style="font-size:0.85em">'
          + 'Accepting will update the robot directive row to match the current schema annotations.</p>';
    html += '</div>';

    return dhConfirm(html, {
      title: 'Robot Directive Row Changes',
      html: true,
      okLabel: 'Accept',
      cancelLabel: 'Cancel load',
    });
  }

  /**
   * FUTURE: read in "Schema" tab in the workbook to get the schema, version,
   * and locale information. Currently its assumed that loaded data should fit
   * pre-loaded schema.
   */
  async openTabularDataFile(file) {
    let workbook;
    const messages = [];

    try {
      let contentBuffer = await readFileAsync(file);
      // XLSX/XLS are binary ZIP archives: pass raw bytes as Uint8Array.
      // TSV/CSV are text: pass the UTF-8 decoded string directly so that
      // multi-byte characters (e.g. U+2019) are preserved correctly.
      // Using type:'binary' with an ArrayBuffer misinterprets every UTF-8
      // multi-byte sequence as separate Latin-1 characters.
      const fileExt = file.name.split('.').pop().toLowerCase();
      const isBinaryFormat = fileExt === 'xlsx' || fileExt === 'xls';
      workbook = xlsxRead(
        isBinaryFormat ? new Uint8Array(contentBuffer.binary) : contentBuffer.text,
        {
          type: isBinaryFormat ? 'array' : 'string',
          raw: true,
          cellDates: true, // Ensures date formatted as YYYY-MM-DD dates
          dateNF: 'yyyy-mm-dd',
        }
      );
    }
    catch (error) {
      throw new Error('Invalid spreadsheet data', error);
    }

    // First construct a set of data tables from input file's perspective
    const raw_data = {}; // data[table]{header:..., data:...}

    for (const [template_name, dh] of Object.entries(this.context.dhs)) {

      let sheet_name = dh.getSpreadsheetName(workbook); // relevant to given dh.
      if (!sheet_name) {
        messages.push(`The LinkML schema "${this.context.getSchemaRef().name}" template "${template_name}" has NO corresponding table in the uploaded data file.  The data file's tabs or tables are: "${workbook.SheetNames}".  Consequently, no data will be loaded.  Either a new table has been added to schema, or the wrong schema is loaded.\n`);
        continue;
      }

      const worksheet = updateSheetRange(workbook.Sheets[sheet_name]);
      // Load data pretending that header row is first row, but it is usually
      // on 2nd row.
      // 1 = first row contains header and output is array of arrays. 
      // 0 = ditto, and output is objects; 
      // [array of strings] = these become headers, and sheet data starts at row 0
      const matrix = XlsxUtils.sheet_to_json(worksheet, {header: 1, raw: false, range: 0});

      // Calculate REAL headerRow - usually it is 2nd row of tsv/csv/xlsx data):
      const [header_row, matches] = findHeaderRow(dh, matrix);

      // A DH template/tab had NO fields matching to respective data table!
      // It is possibly a new table in schema and so will be allowed in as
      // an empty table.
      if (header_row < 1 || matches === 0) {
        // Check whether the file headers match a different locale's slot titles,
        // and if so hint that the user should switch language before loading.
        let localeHint = '';
        const candidateHeaders = new Set(
          [...(matrix[0] || []), ...(matrix[1] || [])].filter(Boolean)
        );
        let bestLocale = null, bestCount = 0;
        for (const [localeCode, localeData] of Object.entries(this.context.template.translations)) {
          const attrs = localeData.schema?.classes?.[template_name]?.attributes || {};
          const count = Object.values(attrs).filter(a => a.title && candidateHeaders.has(a.title)).length;
          if (count > bestCount) { bestCount = count; bestLocale = localeCode; }
        }
        if (bestLocale) {
          const optionVal = bestLocale === 'default' ? 'en' : bestLocale;
          const localeName = $(`#select-translation-localization option[value="${optionVal}"]`).text() || bestLocale;
          localeHint = i18next.t('no-matching-fields-locale-hint', { count: bestCount, locale: localeName });
        }
        messages.push(i18next.t('no-matching-fields-warning', {
          schema: this.context.getSchemaRef().name,
          template: template_name,
          hint: localeHint,
        }) + '\n');
        continue;
      }

      // raw_data only contains templates which were matched to incomming
      // data tables.  Data starts at calculated header row.
      raw_data[template_name] = {
        header: matrix[header_row-1], // an array of [{field_name: value}...]
        data: matrix.slice(header_row),
        matches: matches,
        table_name: sheet_name
      }

    };

    // Pre-validation: determine whether the file uses '|' or ';' as its
    // multivalued delimiter, record the choice in dh._saveDelimiter for
    // round-trip fidelity, then normalise to the internal '|' representation.
    // • '|'-delimited files: already use the internal delimiter — no rewrite.
    // • ';'-delimited files: normalise ';' → '|' so the rest of the pipeline
    //   (validation, rendering, save) always sees '|'.
    // dh._saveDelimiter is always written so loading a new file clears any
    // flag left by a prior load.
    // This pass must run BEFORE the title→text block below so that pipe-joined
    // titles (e.g. "Apple Title|Banana Title") are split correctly.
    for (const [template_name, raw] of Object.entries(raw_data)) {
      const dh = this.context.dhs[template_name];
      if (!dh) continue;

      // Build slot lookups by name and by title
      const titleToSlotCol = {};
      dh.slots.forEach((slot, col_idx) => {
        if (slot?.title) titleToSlotCol[slot.title] = col_idx;
      });

      // Collect the raw.data column indices that correspond to multivalued slots
      const multivaluedCols = new Set();
      raw.header.forEach((header, idx) => {
        const slot_col = dh.slot_name_to_column[header] ?? titleToSlotCol[header];
        if (slot_col !== undefined && dh.slots[slot_col]?.multivalued) {
          multivaluedCols.add(idx);
        }
      });

      if (multivaluedCols.size === 0) {
        // No multivalued columns in this file: nothing to sniff or normalise.
        // If the schema declares a delimiter, keep it; otherwise default to ';'.
        if (!dh._schemaDelimiter) dh._saveDelimiter = ';';
        continue;
      }

      let usePipe;
      if (dh._schemaDelimiter) {
        // Schema-level list_delimiter takes precedence; skip sniffing.
        // _saveDelimiter is kept in sync so it always coincides with _schemaDelimiter.
        usePipe = dh._schemaDelimiter === '|';
        console.log(`[list_delimiter] file load: template="${template_name}" _schemaDelimiter="${dh._schemaDelimiter}" usePipe=${usePipe}`);
      } else {
        // Sniff all multivalued cells across every column.  Only count cells
        // that split into 2+ non-empty parts — this excludes template-directive
        // strings like "SPLIT=|" (one non-empty part) that happen to contain |
        // but are not genuinely multivalued.  Semicolon wins on a tie.
        let pipeCells = 0;
        let semicolonCells = 0;
        for (const row of raw.data) {
          for (const col_idx of multivaluedCols) {
            const val = row[col_idx];
            if (typeof val === 'string') {
              if (val.includes('|') &&
                  val.split('|').filter(v => v.trim().length > 0).length >= 2)
                pipeCells++;
              if (val.includes(';') &&
                  val.split(';').filter(v => v.trim().length > 0).length >= 2)
                semicolonCells++;
            }
          }
        }
        // Document-wide decision: use | only when pipe appears in strictly more
        // cells than semicolon across the whole sheet.
        usePipe = pipeCells > 0 && pipeCells > semicolonCells;
      }

      // Always (re-)set so a new load clears a stale flag from a prior file
      dh._saveDelimiter = usePipe ? '|' : ';';

      if (usePipe) continue; // | files are already in the internal representation

      // Normalise ; → | (internal delimiter) in every multivalued column.
      // Only normalise cells that split into 2+ non-empty parts so that
      // values containing ; within them (but not as separators) are preserved.
      raw.data = raw.data.map((row) =>
        row.map((val, col_idx) => {
          if (!multivaluedCols.has(col_idx)) return val;
          if (typeof val !== 'string' || !val.includes(';')) return val;
          const parts = val.split(';').map(v => v.trim());
          if (parts.filter(v => v.length > 0).length < 2) return val;
          return parts.join(MULTIVALUED_DELIMITER); // | now
        })
      );
    }

    // Tabular files may be saved with permissible-value titles rather than
    // text/key codes (the default save option).  Reverse-map any title values
    // back to their .text codes before FieldMapper processes the data, so that
    // validation succeeds.  Tabular headers may be slot names OR slot titles,
    // so look up each column by both.
    for (const [template_name, raw] of Object.entries(raw_data)) {
      const dh = this.context.dhs[template_name];
      if (!dh) continue;
      // Build header→slot lookup by both slot.name and slot.title
      const headerToSlot = {};
      dh.slots.forEach((slot) => {
        if (slot.name)  headerToSlot[slot.name]  = slot;
        if (slot.title) headerToSlot[slot.title] = slot;
      });
      // For each column that has enum permissible_values, map title→text
      const titleToText = {};
      raw.header.forEach((header) => {
        const slot = headerToSlot[header];
        if (!slot?.merged_permissible_values) return;
        const map = {};
        Object.values(slot.merged_permissible_values).forEach((pv) => {
          if (pv.title && pv.title !== pv.text) map[pv.title] = pv.text;
        });
        if (Object.keys(map).length) titleToText[header] = map;
      });
      if (Object.keys(titleToText).length === 0) continue;
      // Apply reverse maps; track actual conversions for console/user feedback
      let conversionCount = 0;
      const convertedCols = new Set();
      raw.data = raw.data.map((row) =>
        row.map((value, col_idx) => {
          if (!value || typeof value !== 'string') return value;
          const reverseMap = titleToText[raw.header[col_idx]];
          if (!reverseMap) return value;
          const header = raw.header[col_idx];
          if (value.includes(MULTIVALUED_DELIMITER)) {
            const parts = value.split(MULTIVALUED_DELIMITER);
            const mapped = parts.map((v) => reverseMap[v] ?? v);
            if (mapped.some((v, i) => v !== parts[i])) { conversionCount++; convertedCols.add(header); }
            return mapped.join(MULTIVALUED_DELIMITER);
          }
          const mapped = reverseMap[value];
          if (mapped !== undefined) { conversionCount++; convertedCols.add(header); }
          return mapped ?? value;
        })
      );
      if (conversionCount > 0) {
        const cols = [...convertedCols].join(', ');
        console.log(
          `Picklist choice titles to values conversion: ${conversionCount} value(s) in template "${template_name}", columns: ${cols}`
        );
        messages.push(
          `Picklist choice titles to values conversion: ${conversionCount} picklist value(s) automatically converted from display labels to schema codes in columns: ${cols}.`
        );
      }
    }

    if (messages.length) {
      await dhAlert(messages.join('\n'));
    }

    // Robot mode: validate the ROBOT directive row against the current schema
    // annotations before loading.
    if (!await this._validateRobotRows(raw_data)) return false;

    this.loadTabularData(file, raw_data);
    return true;
  }

  /* Here raw_data might not have right field headers, so it is tested against
   * loaded schema, and any missmatches trigger popup display of fields for
   * user to review and map. Tables without mismatches are loaded immediately.
   * Tables with missmatches are loaded after users field map (if any) is
   * established.
   */
  loadTabularData(file, raw_data) {

    // Propagate enumRootOntIds from raw_data to DH instances so the cells()
    // callback can disable the parent column for top-level enum root rows.
    // Clear the set when loading non-OWL data (enumRootOntIds absent).
    Object.entries(this.context.dhs).forEach(([tname, dh]) => {
      if (raw_data[tname]?.enumRootOntIds?.size) {
        dh._enumRootOntIds = raw_data[tname].enumRootOntIds;
      } else {
        delete dh._enumRootOntIds;
      }
    });

    const fieldMapper = new FieldMapper(this.context, file, raw_data);

    /** 
     * Examine data file for content appropriate for each tab in DH, loading
     * in order provided by schema. No need to add this dh to fieldMapper if: 
     * 
     * 1) all data fields have been matched to template. In this scenario
     *    template might have some new fields which will be empty on load.
     * 2) Some data fields haven't matched, but all the matches complete
     *    the template.
     * 
     * Field content requirements are managed by validation system elsewhere.
     */
    Object.entries(this.context.dhs).forEach(([template_name, dh]) => {
      let data = raw_data[template_name];
      if (!data) return;
      // 29, 34 total, 173 fields total.
      //console.log("MATCHES",data.matches,data.header.length,dh.slots.length);
      const needs_modal = (data.matches != data.header.length) && (data.matches != dh.slots.length);
      // Always compute slot_to_data_col_matches; only build modal HTML when needed.
      fieldMapper.appendFieldMappingModal(dh, needs_modal);
    });

    if (fieldMapper.field_mapping_html) {
      // The specify headers modal displays incongruities in ALL DH tab field
      // mapping. It is appended to when problem spotted in mapping below.
      // FieldMapper will hot.loadData tables from revised mapping.
      fieldMapper.renderFieldMappingModal();
      this.context.runBehindLoadingScreen(fieldMapper.show);
    }
    else {
      // No issues with field mapping so load all the data.
      fieldMapper.loadMappedData();
    }

  }

  // Localize the DOM app interface to same language as the data file.
  // Requires translation file to have given data file locale.
  check_locale(language = 'en') {
    const i18nextLang = language === 'en' ? 'default' : language;
    if (i18nextLang !== i18next.language) {
      i18next.changeLanguage(i18nextLang);
      setUiLanguage(i18nextLang);
      $('#select-translation-localization').val(language);
      $(document).localize();
    }
  }

  /***************************** SAVE DATA FILES ****************************/

  /**
   * Updates save-option defaults whenever the format selector changes or the
   * modal opens.  JSON forces slot.name headers and code-key picklist values;
   * non-JSON defaults depend on the active locale.
   */
  /**
   * Preselect the multivalued separator for a tabular save: the schema's
   * list_delimiter if it has one, otherwise the separator of the loaded data
   * file, otherwise ';'.  Both are held in dh._saveDelimiter.
   */
  _setDefaultSaveDelimiter() {
    const dh = this.context.getCurrentDataHarmonizer?.();
    const delimiter = dh?._schemaDelimiter || dh?._saveDelimiter || ';';
    $(delimiter === '|' ? '#save-delimiter-pipe' : '#save-delimiter-semicolon').prop('checked', true);
  }

  _updateSaveOptions() {
    // Show .owl (OFN) option only when at least one active DH is in robot mode.
    const isRobotMode = Object.values(this.context.dhs || {}).some(
      dh => dh._application === 'robot'
    );
    $('#save-as-owl-option').toggle(isRobotMode);
    $('#save-as-ofn-option').toggle(isRobotMode);

    // In Schema Builder workspace context only JSON export is supported.
    if (this._saveAsJsonOnly) {
      $('#file-ext-save-as-select option:not([value="json"])').hide();
      $('#file-ext-save-as-select').val('json');
    }
    const ext = $('#file-ext-save-as-select').val();
    const isOwl    = ext === 'owl' || ext === 'ofn';
    const isJson   = ext === 'json' || isOwl;
    const isSqlite = ext === 'sqlite';
    const $localeSelect = $('#select-translation-localization');
    const lang = $localeSelect.val();

    // OWL output has its own option; header and picklist options are irrelevant.
    $('#save-header-options').toggle(!isOwl);
    $('#save-picklist-options').toggle(!isOwl);
    $('#save-owl-linked-labels-option').toggle(isRobotMode && isOwl);
    // JSON and OWL keep multiple values as arrays, and SQLite stores them as
    // JSON arrays, so the separator only applies to .xlsx, .xls, .tsv and .csv.
    $('#save-delimiter-options').toggle(!isJson && !isSqlite);

    if (!isOwl) {
      // Column headers: force Name + visually disable for JSON and SQLite
      // (SQLite always stores slot names for language-independent round-trip fidelity).
      const disableHeaders = isJson || isSqlite;
      $('#save-header-options input').prop('disabled', disableHeaders);
      $('#save-header-options').css('opacity', disableHeaders ? 0.5 : 1);
      if (disableHeaders) {
        $('#save-header-name').prop('checked', true);
      } else {
        $('#save-header-title').prop('checked', true);
      }

      // Picklist: also disable all choices for JSON
      $('#save-picklist-options input').prop('disabled', isJson);
      $('#save-picklist-options').css('opacity', isJson ? 0.5 : 1);

      // Picklist defaults
      if (isJson) {
        $('#save-picklist-code').prop('checked', true);
      } else {
        $('#save-picklist-locale').prop('checked', true);
      }

      // Update locale label text with the active locale name
      const selectedText = $localeSelect.find('option:selected').text() || lang || 'Locale';
      $('#save-picklist-locale').closest('label').contents().filter(function () {
        return this.nodeType === 3;
      }).last().replaceWith(` Label (${selectedText})`);
    }
  }

  // Save one tab, or 1-many tabs of data in format given by form controls.
  async saveDataFile() {
    const ext = $('#file-ext-save-as-select').val();
    // Strip the selected extension suffix if the user already typed it in the
    // filename (e.g. "swo_software.owl" with .owl selected → "swo_software.owl.owl").
    const baseName = $('#base-name-save-as-input').val()
      .replace(new RegExp(`\\.${ext}$`, 'i'), '');
    const lang = $('#select-translation-localization').val();
    if (!baseName) {
      $('#save-as-err-msg').text('Specify a file name');
      return;
    }

    const saveOptions = {
      headerFormat:   $('input[name="save-header-format"]:checked').val()   || 'title',
      picklistFormat: $('input[name="save-picklist-format"]:checked').val() || 'locale_label',
      multivaluedDelimiter: $('input[name="save-delimiter-format"]:checked').val(),
    };

    // SQLite and OWL/OFN always use slot names as column headers.
    // OWL/OFN (robot-ofn) needs JSON-structured data (arrays for multivalued slots).
    const isOfnExt = ext === 'owl' || ext === 'ofn';
    const effectiveSaveOptions =
      ext === 'sqlite' || isOfnExt
        ? { ...saveOptions, headerFormat: 'name' }
        : saveOptions;
    // For OWL/OFN output, fetch data in JSON dict-of-rows form so multivalued
    // slots are JS arrays.  For all other formats, use the requested ext as normal.
    const dataExt = isOfnExt ? 'json' : ext;
    const container_datasets = this.getContainerData(dataExt, effectiveSaveOptions);

    // Count output files so pickSaveTarget can choose showSaveFilePicker (1
    // file) vs showDirectoryPicker (many files).  XLSX/XLS/JSON/SQLite/OWL/OFN = 1 file.
    const fileCount =
      ext === 'json' || ext === 'xlsx' || ext === 'xls' || ext === 'sqlite' || isOfnExt
        ? 1
        : Object.keys(container_datasets).length;

    // Acquire a save target NOW, while still in the user-gesture context.
    // runBehindLoadingScreen() delays via setTimeout, which breaks the gesture
    // chain required by the File System Access API.
    // Returns null when the API is unavailable (file://, Firefox, Safari) or
    // the user cancels — callee falls back to the saveAs() download behaviour.
    const saveTarget = await pickSaveTarget(
      `${baseName}.${ext.split(' ')[0]}`, ext, fileCount
    );

    if (ext === 'json') {
      this.saveJSONDataFile(container_datasets, baseName, ext, saveTarget);
    }

    // OWL/OFN: generate OWL Functional Notation and write to file.
    // Validation dialogs were already shown in showSaveAsModal().
    else if (isOfnExt) {
      const schema = this.context.template.default.schema;
      const includeLinkedLabels = $('#save-owl-linked-labels').prop('checked') === true;
      const { ofnString } = generateRobotOfn(container_datasets, schema, this.context.dhs, baseName,
        { includeLinkedLabels });
      await this.context.runBehindLoadingScreen(writeOwlFile, [ofnString, baseName, saveTarget, ext]);
    }

    // SQLite: pack all container tables into a single .sqlite database.
    else if (ext === 'sqlite') {
      await this.context.runBehindLoadingScreen(saveSQLiteDataFile, [
        container_datasets, baseName, saveTarget, this.context.dhs,
      ]);
    }

    // Here we process .xlsx, .xls, .tsv, .csv
    else {
      this.saveTabularDataFile(container_datasets, baseName, ext, lang, saveTarget);
    }

    $('#save-as-modal').modal('hide');
  }

  async saveJSONDataFile(container_datasets, baseName, ext, saveTarget = null) {
    const schema = this.context.template.default.schema;
    const JSONFormat = {
      schema: schema.id,
      version: schema.version ?? 0,
      in_language: schema.in_language || 'en',
      saved: new Date().toISOString(), // when this file was saved
      container: container_datasets
    };

    // Clear out empty values in each Container attribute's content (an
    // array of given LinkML class's objects)
    for (const class_name in JSONFormat.container) {
      for (const row in JSONFormat.container[class_name]) {
        const obj = JSONFormat.container[class_name][row];
        deleteEmptyKeyVals(obj);
      };
    }

    await this.context.runBehindLoadingScreen(exportJsonFile, [
      JSONFormat,
      baseName,
      saveTarget,
    ]);
  }

  async saveTabularDataFile(container_datasets, baseName, ext, lang = 'en', saveTarget = null) {

    const container_table_names =
      this.context.template.default.schema.classes.Container.attributes;

    const sectionCoordinatesByClass = Object.values(this.context.dhs).reduce(
      (acc, dh) => {
        const sectionTiles = dh.sections.map((s) => s.title);
        const takeSections = takeKeys(sectionTiles);
        return Object.assign(acc, {
          [dh.container_name]: invert(
            takeSections(dh.getColumnCoordinates())
          ),
        });
      },
      {}
    );

    // The workbook is set up with Container tab names.
    let MultiEntityWorkbook = XlsxUtils.book_new();

    // Loop through each sheet in the DH combined container datasets
    for (const container_name in container_datasets) {
      // Convert data to an array of arrays for xlsx
      const xlsx_table = XlsxUtils.json_to_sheet(container_datasets[container_name]);
      // Add the worksheet to the workbook
      XlsxUtils.book_append_sheet(MultiEntityWorkbook, xlsx_table, container_name);
      // Behaviour different for xlsx vs tsv files etc?
      if (!(container_datasets[container_name].length > 0)) {
        modifySheetRow(
          MultiEntityWorkbook,
          container_name,
          this.context.dhs[container_table_names[container_name].range].slot_names,
          -1 // Signals to insert a row
        );
      }
      // 1 row of section headers
      modifySheetRow(
        MultiEntityWorkbook,
        container_name,
        sectionCoordinatesByClass[container_name],
        -1
      );
    }

    // Add Schema tab for exell outputs
    if (ext == 'xlsx' || ext == 'xls') {
      const schema = this.context.template.default.schema;
      const container_table_list = Object.keys(schema.classes?.Container?.attributes || {}).join(';');
      const activeLocale = (lang && lang !== 'default') ? lang : (schema.in_language || 'en');
      const xlsx_table = [
        ["id", "name", "version", "in_language", "container"],
        [schema.id, schema.name, schema.version, activeLocale, container_table_list]
      ];
      const ws = XlsxUtils.aoa_to_sheet(xlsx_table);
      XlsxUtils.book_append_sheet(MultiEntityWorkbook, ws, 'Schema');
    }

    // Saving one file here for xls, xlsx, or multiple files for tsv/csv.
    // For multi-sheet TSV/CSV each file is named "{prefix}_{ClassName}.tsv".
    // The prefix is default_prefix (trailing ':' stripped) when present,
    // otherwise the schema name.  Single-sheet exports use baseName as-is.
    const schema = this.context.template?.default?.schema;
    const rawPrefix = schema?.default_prefix ?? '';
    const basePrefix = rawPrefix
      ? rawPrefix.replace(/:$/, '')
      : (schema?.name ?? '');
    const sheetPrefix = (ext !== 'xlsx' && ext !== 'xls' && basePrefix)
      ? `${basePrefix}_`
      : '';
    await this.context.runBehindLoadingScreen(exportWorkbook, [
      MultiEntityWorkbook,
      baseName,
      ext,
      saveTarget,
      sheetPrefix,
    ]);
  }

  /** 
   * Returns dictionary of pertinent tab classes and their tabular row data.
   * Container's attribute names are usually plural forms of class names, 
   * but may be more arbitrary. They are used directly in JSON and xls/xlsx
   * output.
   * 
   * Look through a schema Container's attributes and for each one, if it is
   * a loaded DH template/tab, return an array of rows where each is a DH 
   * instance.
   * 
   * @param {String} ext - file type, which influences controls how column
   *        headers should be named.
   */
  getContainerData(ext, options = {}) {
    const { headerFormat = 'title', picklistFormat = 'locale_label', multivaluedDelimiter } = options;
    // JSON always uses slot.name; for tabular, respect the headerFormat option.
    const useNameHeader = ext === 'json' || headerFormat === 'name';

    let Container = {};

    // A schema's defined Container class where details of which classes to
    // include in one or one-to-many tabular data saved format are contained.
    const container_attributes =
      this.context.template.default.schema.classes.Container.attributes;

    // Loop that processes container tables
    for (const [attribute_name, attribute] of Object.entries(container_attributes)) {

      if (!attribute.range || !this.context.dhs[attribute.range]) {
        console.warn(`Schema Container attribute "${attribute_name}" has no .range pointing to schema class.`);
        continue;
      }

      const dh = this.context.dhs[attribute.range]
      const table = [];

      // Robot mode: build the directive values from slot annotations.
      // Used to (a) detect and skip the directive row already in HOT and
      // (b) prepend a canonical directive row for TSV/CSV output.
      // JSON/XLS/XLSX omit the directive row entirely.
      let robotValues = null;
      let hotRow0IsRobotRow = false;
      if (dh._application === 'robot' && dh.slots?.length) {
        const vals = dh.slots.map(slot =>
          String(getAnnotationValue(slot.annotations, 'robot') ?? '')
        );
        if (vals.some(v => v)) {
          robotValues = vals;
          // Detect if HOT row 0 is already the directive row (≥80% match).
          // This covers the active tab; hidden tabs haven't had the row
          // written yet, so their row 0 is real data or empty.
          if (dh.hot.countRows() > 0) {
            const r0 = dh.slots.map((_, c) =>
              String(dh.hot.getSourceDataAtCell(0, c) ?? '')
            );
            const annotated = vals.filter(v => v).length;
            const matched = vals.filter((v, i) => v && r0[i].trim() === v.trim()).length;
            hotRow0IsRobotRow = annotated > 0 && (matched / annotated) >= 0.8;
          }
        }
      }

      // Loop through each row of DH tab data and create a structure that
      // includes all slot keys. row is an object with indexes 0, 1 ... for each column

      for (const [rowIndex, row] of dh.hot.getSourceData().entries()) {
        // Skip HOT row 0 from the data scan when it is already the robot
        // directive row.  A canonical row will be prepended below from schema
        // annotations for all formats (except SQLite), so skipping prevents
        // the HOT-stored row from appearing twice.  Hidden tabs haven't had the
        // row written yet (hotRow0IsRobotRow === false), so their row 0 is real
        // data and is not skipped here.
        if (robotValues && hotRow0IsRobotRow && rowIndex === 0) continue;
        // Ignore empty rows.  getSourceData() returns minRows phantom rows as
        // null-filled arrays; isEmpty() misses those because arrays always have
        // numeric keys, so add an explicit all-empty array check.
        if (isEmpty(row) || (Array.isArray(row) && row.every(isEmptyUnitVal)))
          continue;

        // Pre-populate row_dict in schema slot order so the output keys always
        // appear in the same order regardless of how HOT stored the row
        // internally.  For JSON, deleteEmptyKeyVals (called in saveJSONDataFile)
        // strips the '' placeholders, leaving only populated fields — but in
        // their schema-order insertion positions.
        let row_dict = {};
        Object.values(dh.slots).forEach((slot) => {
          row_dict[useNameHeader ? slot.name : slot.title] = '';
        });

        // Helper: resolve a stored _id code to the requested picklist output format.
        const getEnumValue = (_value, slot) => {
          if (picklistFormat === 'code') return _value;
          return this.getValueByNameOrTitle(_value, slot.merged_permissible_values);
        };

        // Iterate over the columns in a row
        Object.entries(row).forEach(([index, value]) => {
          const slot_name = dh.slot_names[index];
          const slot = dh.slots[dh.slot_name_to_column[slot_name]];
          let new_value = value;
          if (!isEmptyUnitVal(value)) { // 'undefined' / null / '';

            /** A slot might have a menu selection such as a null value.
             * But it might also be a number like age, or boolean. HANDLE
             * conversion of numbers and booleans by slot datatype.
             * If a slot has sources it means one of its ranges is a picklist.
            */
            const convert = (_value) => setJSON(
              slot.sources ? getEnumValue(_value, slot) : _value,
              slot.datatype
            );

            if (slot.multivalued === true) {
              // Convert each value separately; setJSON() on the delimited
              // string would keep only the first number.
              new_value = String(value).split(MULTIVALUED_DELIMITER)
                .map((_value) => convert(_value.trim()));
              if (ext !== 'json') {
                // Tabular formats: join back to a delimited string, with the
                // separator chosen in the Save as dialog, else the schema's or
                // loaded file's (dh._saveDelimiter), else ';'.
                // SQLite splits on the internal '|' and stores a JSON array.
                const delimiter = ext === 'sqlite'
                  ? MULTIVALUED_DELIMITER
                  : (multivaluedDelimiter || dh._saveDelimiter || ';');
                new_value = new_value.length === 1
                  ? new_value[0]
                  : new_value.join(delimiter);
              }
              // JSON: always keep an array so a single value round-trips as
              // ["foo"] not "foo" — the slot is declared multivalued regardless
              // of how many values are present.
            }
            else {
              new_value = convert(value);
            }

          }

          row_dict[useNameHeader ? slot_name : slot.title] = new_value;

        })
        // Append to table.
        table.push(row_dict);

      } // End of DH data row processing.

      // In robot mode, prepend the ROBOT directive row immediately after the
      // column-header row.  Built from schema annotations (not from HOT) so it
      // is always canonical, even for tabs that haven't been visited yet.
      // For JSON: deleteEmptyKeyVals (called in saveJSONDataFile) will strip
      // the empty-string entries so only slots with robot annotations appear.
      // SQLite is excluded: relational tables don't use flat ROBOT directive rows.
      if (robotValues && ext !== 'sqlite') {
        const robotRowDict = {};
        dh.slots.forEach((slot, i) => {
          robotRowDict[useNameHeader ? slot.name : slot.title] = robotValues[i] ?? '';
        });
        table.unshift(robotRowDict);
      }

      Container[attribute_name] = table;

    };

    return Container
  }

  /**
   * Looks up a permissible value by its _id key and returns its display title,
   * falling back to the .text code if no title is defined.
   * @param {string} value - the stored _id / .text code
   * @param {Object} value_list - slot.merged_permissible_values or slot.default_merged_permissible_values
   */
  getValueByNameOrTitle(value, value_list) {
    if (isEmpty(value_list)) return value;
    if (!(value in value_list)) return value;
    return value_list[value].title || value_list[value].text;
  }

/*
export function titleOverText(enm) {
  try {
    return typeof enm.title !== 'undefined' ? enm.title : enm.text;
  } catch (e) {
    console.error(e, enm);
  }
}
*/

  async showSaveAsModal() {
    const dh = this.context.getCurrentDataHarmonizer();
    if (!$.isEmptyObject(dh.invalid_cells)) {
      const confirmed = await dhConfirm(
        i18next.t('save-as-warning', { defaultValue: 'You have invalid cells. Continue saving?' }),
        { dangerous: true, okLabel: i18next.t('template-continue', { defaultValue: 'Continue' }) }
      );
      if (!confirmed) return;
    }

    // For robot-mode schemas, validate data integrity before showing the
    // format/filename dialog — issues exist regardless of output format chosen.
    const isRobotMode = Object.values(this.context.dhs || {}).some(
      d => d._application === 'robot'
    );
    if (isRobotMode) {
      const schema = this.context.template.default.schema;
      const container_datasets = this.getContainerData('json', { headerFormat: 'name' });
      const { warnings, duplicateIris, labelConflicts = [] } = generateRobotOfn(
        container_datasets, schema, this.context.dhs, ''
      );

      const esc = (s) => String(s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

      // Soft warnings: metadata conflicts on shared terms and/or unresolved labels.
      // Terms that appear in multiple tabs with identical metadata are expected
      // (sub-tree enumerations) and do not require user attention.
      const differingIris = duplicateIris.filter(d => d.metadataDiffers);
      if (differingIris.length > 0 || warnings.length > 0) {
        let html = '';

        if (differingIris.length > 0) {
          html += '<p class="mb-1">The following terms appear in more than one tab with '
            + 'conflicting metadata (definitions, synonyms, etc.). '
            + 'Review before continuing.</p>'
            + '<div style="max-height:200px;overflow-y:auto">'
            + '<table class="table table-sm table-bordered" style="font-size:0.85em">'
            + '<thead><tr><th>Term ID</th><th>Label</th><th>Tabs</th><th>Metadata</th></tr></thead>'
            + '<tbody>';
          for (const { subjectIri, subjectLabel, tabs } of differingIris) {
            html += `<tr><td>${esc(subjectIri)}</td><td>${esc(subjectLabel)}</td>`
              + `<td>${esc(tabs.join(' '))}</td>`
              + '<td class="text-danger fw-bold">⚠ Differs</td></tr>';
          }
          html += '</tbody></table></div>';
        }

        if (warnings.length > 0) {
          // One row per tab and name: the name that could not be turned into
          // an IRI and its OWL entity type, or, for a value that could not be
          // read at all, the problem.  A label that names two terms is said so.
          const curie = (iri) => String(iri).replace(/^<|>$/g, '')
            .replace(/^(?:http:\/\/purl\.obolibrary\.org\/obo\/|obo:)([A-Za-z]+)_(\w+)$/, '$1:$2');
          const conflicts = new Map(labelConflicts.map(c => [String(c.label).toLowerCase(), c]));
          const notFound = (label) => {
            const c = conflicts.get(String(label).toLowerCase());
            return c ? `names ${c.iris.length} terms: ${c.iris.map(curie).join(', ')}`
              : 'not found';
          };
          const TYPE_OF = { class: 'owl:Class', property: 'owl:ObjectProperty', individual: 'owl:NamedIndividual' };
          const rowMap = new Map(); // `${tab}|${type}|${label.lower}` → row
          const addRow = (tab, type, label, problem) => {
            const key = `${tab}|${type}|${String(label).toLowerCase()}`;
            if (!rowMap.has(key)) rowMap.set(key, { tab, type, label, problem });
          };
          for (const { containerAttr: tab, message } of warnings) {
            let m;
            if ((m = message.match(/^could not resolve ((?:(?:class|property|individual) "[^"]*"(?:, )?)+) in "/))) {
              // Names in a class expression: class "a", property "b", …
              for (const [, kind, name] of m[1].matchAll(/(class|property|individual) "([^"]*)"/g)) {
                addRow(tab, TYPE_OF[kind], name, kind === 'property' ? 'not found' : notFound(name));
              }
            }
            else if ((m = message.match(/^could not resolve parent class "(.+)"$/)))
              addRow(tab, 'owl:Class', m[1], notFound(m[1]));
            else if ((m = message.match(/^could not resolve class "([^"]+)"$/)))
              addRow(tab, 'owl:Class', m[1], notFound(m[1]));
            else if ((m = message.match(/^could not resolve annotation property "(.+)"$/)))
              addRow(tab, 'owl:AnnotationProperty', m[1], 'not found');
            else if ((m = message.match(/^could not resolve property "(.+)"$/)))
              addRow(tab, 'owl:ObjectProperty', m[1], 'not found');
            else if ((m = message.match(/^could not resolve "(.+)" for ObjectSomeValuesFrom\(/)))
              addRow(tab, 'owl:Class', m[1], notFound(m[1]));
            else if ((m = message.match(/^could not resolve "(.+)" for (?:ObjectHasValue\(|annotation IRI \(|axiom annotation \()/)))
              addRow(tab, 'owl:NamedIndividual', m[1], notFound(m[1]));
            else {
              // A value that could not be read: its first quoted part as the label.
              const q = message.match(/"([^"]*)"/);
              addRow(tab, '', q ? q[1] : '', message);
            }
          }
          // Sort by tab, then type, then label.
          const cmp = (x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' });
          const warnRows = [...rowMap.values()].sort((a, b) =>
            cmp(a.tab, b.tab) || cmp(a.type, b.type) || cmp(a.label, b.label));
          html += '<p class="mb-1 mt-2">The following names could not be turned into IRIs, or a '
            + 'value could not be read. Add a name that is not found to the <strong>Labels</strong> '
            + 'lookup table; a label that names two terms needs one of them renamed or left out. '
            + 'Then try saving again.</p>'
            + '<div style="max-height:240px;overflow-y:auto">'
            + '<table class="table table-sm table-bordered" style="font-size:0.85em">'
            + '<thead><tr><th>Tab</th><th>TYPE</th><th>label</th><th>problem</th></tr></thead>'
            + '<tbody>';
          for (const { tab, type, label, problem } of warnRows) {
            html += `<tr><td>${esc(tab)}</td><td>${esc(type)}</td><td>${esc(label)}</td>`
              + `<td>${esc(problem)}</td></tr>`;
          }
          html += '</tbody></table></div>';
        }

        const proceed = await dhConfirm(html, {
          title:       'OWL Save — Review Issues',
          html:        true,
          okLabel:     'Continue',
          cancelLabel: 'Cancel',
        });
        if (!proceed) return;
      }
    }

    $('#save-as-modal').modal('show');
  }

  toggleJsonIndexKey(evt) {
    $('#save-as-json-index-key').prop('disabled', !evt.target.checked);
  }

  resetSaveAsModal() {
    $('#save-as-err-msg').text('');
    // Questionable: To prevent quirk of javascript inability to save file by same 
    // name twice we have to clear out field and then put its contents back in.
    //const baseName = $('#base-name-save-as-input').val();
    //$('#base-name-save-as-input').val('').val(baseName);
  }

  async exportFile() {
    const current_language = i18next.language;
    i18next.changeLanguage('default');
    $(document).localize();

    const baseName = $('#base-name-export-to-input').val();
    const exportFormat = $('#export-to-format-select').val();
    if (!exportFormat) {
      $('#export-to-err-msg').text('Select a format');
      return;
    }
    if (!baseName) {
      $('#export-to-err-msg').text('Specify a file name');
      return;
    }
    const format = this.context.export_formats[exportFormat];

    // Pick save target while still in the user-gesture context (see saveDataFile).
    const saveTarget = await pickSaveTarget(
      `${baseName}.${format.fileType}`, format.fileType, 1
    );

    // A format's method returns a row matrix (saved through SheetJS), or text
    // (saved as it is, e.g. an OWL file), or null to cancel.  It may be async.
    const output = await format.method(this.context.getCurrentDataHarmonizer(), {
      context: this.context,
      baseName,
      dialogs: { dhAlert, dhConfirm },
      robot: { generateRobotOfn, writeOwlFile },
    });
    if (output === null || output === undefined) {
      i18next.changeLanguage(current_language);
      $(document).localize(current_language);
      return;
    }
    if (typeof output === 'string') {
      await this.context.runBehindLoadingScreen(writeOwlFile, [
        output, baseName, saveTarget, format.fileType,
      ]);
    } else {
      await this.context.runBehindLoadingScreen(exportFile, [
        output,
        baseName,
        format.fileType,
        saveTarget,
      ]);
    }

    i18next.changeLanguage(current_language);
    $(document).localize(current_language);
    $('#export-to-modal').modal('hide');
  }

  // Each export triggers a specific file suffix, so indicate this to user.
  updateExportFileSuffix() {
    const exportFormat = $('#export-to-format-select').val();
    $('#export_file_suffix').text(
      '.' + this.context.export_formats[exportFormat].fileType
    );
  }

  resetExportModal() {
    $('#export-to-err-msg').text('');
    $('#base-name-export-to-input').val('');
  }

  async showExportModal() {
    if (!$.isEmptyObject(this.context.getCurrentDataHarmonizer().invalid_cells)) {
      const confirmed = await dhConfirm(
        i18next.t('export-to-invalid-warning', { defaultValue: 'You have invalid cells. Continue exporting?' }),
        { dangerous: true, okLabel: i18next.t('template-continue', { defaultValue: 'Continue' }) }
      );
      if (!confirmed) return;
    }
    $('#export-to-modal').modal('show');
  }

  showAllColumns() {
    this.toggleColumnVisibility('showAllColumns');
  }

  showRequiredColumns() {
    this.toggleColumnVisibility('showRequiredColumns');
  }

  showRecommendedColumns() {
    this.toggleColumnVisibility('showRecommendedColumns');
  }

  showSectionColumns(event) {
    // Keep the dropdown open so multiple sections can be checked.
    event.stopPropagation();

    // Toggle this item's checkbox.
    const $item = $(event.currentTarget);
    const $cb = $item.find('.show-section-checkbox');
    $cb.prop('checked', !$cb.prop('checked'));

    // Collect all currently checked section titles.
    const checkedTitles = [];
    $('#section-menu .show-section-checkbox:checked').each(function () {
      checkedTitles.push(
        $(this).closest('.show-section-dropdown-item').data('section-title')
      );
    });

    const dh = this.context.getCurrentDataHarmonizer();
    dh._visState ??= { colMode: 'all', sections: [], rowMode: 'all' };

    if (checkedTitles.length === 0) {
      // Last checkbox cleared → restore full column view and activate Show All.
      $('#show-all-cols-dropdown-item, #show-required-cols-dropdown-item, #show-recommended-cols-dropdown-item')
        .removeClass('disabled');
      $('#show-all-cols-dropdown-item').addClass('disabled');
      dh.showAllColumns();
      dh._visState.colMode = 'all';
      dh._visState.sections = [];
    } else {
      // One or more sections checked → deactivate the other column controls.
      $('#show-all-cols-dropdown-item, #show-required-cols-dropdown-item, #show-recommended-cols-dropdown-item')
        .removeClass('disabled');
      dh.showColumnsBySectionTitles(checkedTitles);
      dh._visState.colMode = 'sections';
      dh._visState.sections = checkedTitles;
    }
    // Keep selected sections visible in the <summary> when the list is collapsed.
    $('#section-active-summary').text(checkedTitles.join(', '));
  }

  toggleColumnVisibility(method, arg) {
    const dh = this.context.getCurrentDataHarmonizer();
    $('#show-all-cols-dropdown-item, #show-required-cols-dropdown-item, #show-recommended-cols-dropdown-item')
      .removeClass('disabled');
    $(event.currentTarget).addClass('disabled');
    // Clear section checkboxes — another column mode is now active.
    $('.show-section-checkbox').prop('checked', false);
    dh[method](arg);
    // Record the new column-filter mode for this tab.
    dh._visState ??= { colMode: 'all', sections: [], rowMode: 'all' };
    dh._visState.colMode = { showAllColumns: 'all', showRequiredColumns: 'required',
      showRecommendedColumns: 'recommended' }[method] ?? 'all';
    dh._visState.sections = [];
  }

  toggleRowVisibility(event) {
    const dh = this.context.getCurrentDataHarmonizer();
    if (event.target.id === 'show-all-rows-dropdown-item') {
      this.clearCurrentTabFilters();
    }
    dh.changeRowVisibility(event.target.id);
    // Track row-filter mode for this tab and update button active state.
    dh._visState ??= { colMode: 'all', sections: [], rowMode: 'all' };
    dh._visState.rowMode = {
      'show-all-rows-dropdown-item': 'all',
      'show-valid-rows-dropdown-item': 'valid',
      'show-invalid-rows-dropdown-item': 'invalid',
    }[event.target.id] ?? 'all';
    $('#show-all-rows-dropdown-item, #show-valid-rows-dropdown-item, #show-invalid-rows-dropdown-item')
      .removeClass('disabled');
    $(event.currentTarget).addClass('disabled');
  }

  // Restore the Settings menu highlight state to match dh's recorded visibility
  // mode. Called by tabChange() each time the user switches tabs, and by
  // updateGUI() on initial template load. applySectionMenu() handles restoring
  // the section checkboxes; this method handles the three column-mode buttons
  // and the three row-mode buttons.
  _restoreVisibilityUI(dh) {
    const s = (dh._visState ??= { colMode: 'all', sections: [], rowMode: 'all' });

    // Column-mode buttons
    $('#show-all-cols-dropdown-item, #show-required-cols-dropdown-item, #show-recommended-cols-dropdown-item')
      .removeClass('disabled');
    if (s.colMode === 'all')         $('#show-all-cols-dropdown-item').addClass('disabled');
    if (s.colMode === 'required')    $('#show-required-cols-dropdown-item').addClass('disabled');
    if (s.colMode === 'recommended') $('#show-recommended-cols-dropdown-item').addClass('disabled');
    // colMode === 'sections': no button active; checkboxes show state via applySectionMenu().

    // Row-mode buttons
    $('#show-all-rows-dropdown-item, #show-valid-rows-dropdown-item, #show-invalid-rows-dropdown-item')
      .removeClass('disabled');
    if (s.rowMode === 'all')     $('#show-all-rows-dropdown-item').addClass('disabled');
    if (s.rowMode === 'valid')   $('#show-valid-rows-dropdown-item').addClass('disabled');
    if (s.rowMode === 'invalid') $('#show-invalid-rows-dropdown-item').addClass('disabled');
  }

  // Show/hide the Concise view checkbox and reset it to checked.
  // Called each time a template is loaded.
  _updateConciseViewVisibility() {
    const isMultiTab = Object.keys(this.context.dhs).length > 1;
    $('#concise-view-item').toggle(isMultiTab);
    if (isMultiTab) {
      // Use the user's saved preference; fall back to true (on) for first-time users.
      $('#concise-view-checkbox').prop('checked', this._conciseViewSaved ?? true);
    }
    $('#record-hierarchy-div').toggle(isMultiTab);
    this._syncConciseViewToDisplayMode();
  }

  // Disable + uncheck Concise view when "All records" is selected (all key
  // columns must be visible in that mode or related records are ambiguous).
  // Saves the prior checked state so it can be restored when leaving "All".
  // Visibility of the item itself is governed by _updateConciseViewVisibility.
  _syncConciseViewToDisplayMode() {
    const isAllMode = $('input[name="display-main-type"]:checked').val() === 'all';
    const $checkbox = $('#concise-view-checkbox');
    const $item     = $('#concise-view-item');
    if (isAllMode) {
      if ($checkbox.is(':checked')) this._conciseWasChecked = true;
      $checkbox.prop('checked', false).prop('disabled', true);
      $item.addClass('disabled');
    } else {
      $checkbox.prop('disabled', false);
      $item.removeClass('disabled');
      // Restore checked state if it was programmatically unchecked for "All".
      if (this._conciseWasChecked) {
        $checkbox.prop('checked', true);
        this._conciseWasChecked = false;
      }
    }
  }

  // Hide FK (foreign-key) columns on the given DH tab when Concise view is
  // active (checkbox checked) and the display mode is "Record(s) by selected
  // key".  Restores all columns when either condition is false, but only if
  // we previously hid them (avoids clobbering the user's column-filter choice).
  _applyConciseView(dh) {
    if (!dh) return;
    // UniqueKey (Table key) and Annotation tabs always show all columns regardless
    // of concise-view state: UniqueKey's class_id and schema_id context are essential
    // for understanding which class each unique key belongs to; Annotation context
    // columns (annotation_type, class_name, slot_name) are equally essential.
    if (this.context.schemaEditor &&
        (dh.template_name === 'UniqueKey' || dh.template_name === 'Annotation')) return;
    const fkSlotNames = Object.keys(
      this.context.relations?.[dh.template_name]?.dependent_slots || {}
    );
    if (fkSlotNames.length === 0) return;

    // On the Schema Builder's Field (Slot) and Table Derived/Custom Fields (ClassSlot)
    // tabs, keep class_id always visible — it is essential context for identifying
    // which class each slot belongs to.
    // On the Picklist choices (PermissibleValue) and Picklist config (EnumSource)
    // subordinate tabs, keep enum_id always visible for the same reason.
    const keepVisible = new Set();
    if (this.context.schemaEditor) {
      if (dh.template_name === 'Slot' || dh.template_name === 'ClassSlot')
        keepVisible.add('class_id');
      if (dh.template_name === 'PermissibleValue' || dh.template_name === 'EnumSource')
        keepVisible.add('enum_id');
    }
    const fkCols = fkSlotNames
      .filter((s) => !keepVisible.has(s))
      .map((s) => dh.slot_name_to_column?.[s])
      .filter((c) => c !== undefined);
    if (fkCols.length === 0) return;

    const concise = $('#concise-view-checkbox').is(':checked');
    const isKeyMode = $('input[name="display-main-type"]:checked').val() === '';

    if (concise && isKeyMode) {
      dh.showAllColumns();
      dh.hideColumns(fkCols);
      dh._conciseViewActive = true;
    } else if (dh._conciseViewActive) {
      dh.showAllColumns();
      dh._conciseViewActive = false;
    }

    // HOT's fixedColumnsLeft counts physical columns (hidden ones included).
    // Walk left-to-right until N visible columns have been passed, then set
    // fixedColumnsLeft to that physical index so exactly N columns stay frozen.
    // On the Schema Builder Slot tab, freeze 2 visible columns in full view so
    // both Schema ID and Slot ID stay anchored; collapse to 1 in concise view.
    const freezeCount = (this.context.schemaEditor && dh.template_name === 'Slot' && !dh._conciseViewActive)
      ? 2 : 1;
    const hiddenColsPlugin = dh.hot.getPlugin('hiddenColumns');
    const hidden = new Set(hiddenColsPlugin.getHiddenColumns());
    const totalCols = dh.hot.countCols();
    let physIdx = 0;
    let visibleSeen = 0;
    while (physIdx < totalCols && visibleSeen < freezeCount) {
      if (!hidden.has(physIdx)) visibleSeen++;
      physIdx++;
    }
    dh.hot.updateSettings({ fixedColumnsLeft: physIdx });
  }

  clearCurrentTabFilters() {
    const dh = this.context.getCurrentDataHarmonizer();
    const filtersPlugin = dh.hot.getPlugin('filters');
    if (filtersPlugin.isEnabled()) {
      filtersPlugin.clearConditions();
      filtersPlugin.filter();
      // filter() calls hot.render() internally, but filtersRowsMap.clear() can
      // trigger an intermediate render while the TrimmingMap is still in flux.
      // A second render here runs after the map is fully settled, so
      // toPhysicalRow() is stable and afterRenderer re-applies validation CSS
      // to any newly-revealed cells.
      dh.hot.render();
    }
  }

  clearAllTabFilters() {
    $('#display-all-records-radio').prop('checked', true);
    this.context.refreshTabDisplay();
  }

  // Needs to be revised - unclear when row index is being referenced, or an
  // entire row
  locateNextError() {
    // Schema Builder's Form tab: step through the form's problems.
    const formTab = this.context.schemaEditor?.formTab;
    if (formTab && document.getElementById('form-tab-pane')?.classList.contains('active')) {
      formTab.nextProblem();
      return;
    }
    const dh = this.context.getCurrentDataHarmonizer();
    let focus_row = dh.current_selection[0];
    let focus_col = dh.current_selection[1];

    if (Object.keys(dh.invalid_cells).length === 0) {
      // No errors to navigate.
      return;
    }

    // invalid_cells is keyed by physical row. Build a visual-row view so that
    // navigation coordinates match what scrollTo() and current_selection expect.
    // Skip rows that are trimmed (filters plugin, toVisualRow → null) OR hidden
    // (hiddenRows plugin — they have a visual index but aren't rendered).
    const hiddenPhysRows = new Set(
      dh.hot.getPlugin('hiddenRows').getHiddenRows()
    );
    const visual_invalid = {};
    for (const [physRowStr, cols] of Object.entries(dh.invalid_cells)) {
      const physRow = Number(physRowStr);
      if (hiddenPhysRows.has(physRow)) continue;
      const vRow = dh.hot.toVisualRow(physRow);
      if (vRow != null) visual_invalid[vRow] = cols;
    }
    const all_rows = Object.keys(visual_invalid).sort((a, b) => Number(a) - Number(b));

    if (all_rows.length === 0) {
      // All error rows are hidden or trimmed — guide the user to reveal them.
      $('#hidden-errors-message').stop(true, true).show().delay(8000).fadeOut('slow');
      return;
    }

    if ($('#validate_by_column').is(':checked')) {
      // Column-first: scan down each column, then advance to the next column.
      // Build col_index: { colNum: [visualRowNum, ...] } sorted ascending.
      const col_index = {};
      for (const [vRow, cols] of Object.entries(visual_invalid)) {
        for (const col of Object.keys(cols)) {
          const c = Number(col);
          if (!col_index[c]) col_index[c] = [];
          col_index[c].push(Number(vRow));
        }
      }
      const all_cols = Object.keys(col_index).map(Number).sort((a, b) => a - b);
      for (const c of all_cols) {
        col_index[c].sort((a, b) => a - b);
      }

      if (focus_row === null) {
        focus_col = all_cols[0];
        focus_row = col_index[focus_col][0];
      } else {
        const col_rows = col_index[Number(focus_col)];
        if (col_rows) {
          // Try to advance to the next error row in the same column.
          const next_rows = col_rows.filter((r) => r > Number(focus_row));
          if (next_rows.length) {
            focus_row = next_rows[0];
          } else {
            // Bottom of this column — move to the next column (wrap to first).
            const next_cols = all_cols.filter((c) => c > Number(focus_col));
            focus_col = next_cols.length ? next_cols[0] : all_cols[0];
            focus_row = col_index[focus_col][0];
          }
        } else {
          // Current column has no errors — jump to the nearest column that does.
          const next_cols = all_cols.filter((c) => c > Number(focus_col));
          focus_col = next_cols.length ? next_cols[0] : all_cols[0];
          focus_row = col_index[focus_col][0];
        }
      }
    } else {
      // Row-first (original behaviour): scan across columns within a row,
      // then advance to the next row.
      const error1_row = all_rows[0];
      if (focus_row === null) {
        focus_row = error1_row;
        focus_col = Object.keys(visual_invalid[focus_row])[0];
      } else {
        const rows = all_rows.filter((row) => row >= focus_row);

        if (focus_row == rows[0]) {
          let cols = Object.keys(visual_invalid[focus_row]);
          cols = cols.filter((col) => col > focus_col);
          if (cols.length) {
            focus_col = parseInt(cols[0]);
          } else {
            focus_row = rows.length > 1 ? rows[1] : error1_row;
            focus_col = Object.keys(visual_invalid[focus_row])[0];
          }
        } else {
          focus_row = rows.length ? rows[0] : error1_row;
          let inv_focus = visual_invalid[focus_row];
          if (inv_focus)
            focus_col = Object.keys(inv_focus)[0];
          else focus_col = 0;
        }
      }
    }

    // Suppress the afterSelectionEnd handler from clearing _navigatedViaNextError
    // during the programmatic selectCell() that scrollTo() triggers internally.
    // After scrollTo returns (afterSelectionEnd has already fired synchronously),
    // we set the flag so afterChange and beforeKeyDown know the user arrived here
    // via Next Error and should jump to the following error when they Tab out.
    // Like search's < and >: the error lands in the middle of the table,
    // scrolling smoothly when "Smooth search navigation" is on.
    dh._suppressClearNavFlag = true;
    dh.scrollTo(focus_row, focus_col, $('#smooth_search_navigation').is(':checked'), true);
    dh._suppressClearNavFlag = false;
    dh._navigatedViaNextError = true;
  }

  async validate() {
    const context = this.context;
    // Dismiss any lingering "hidden rows invalid" message from a previous state.
    $('#hidden-errors-message').stop(true, true).hide();

    await context.runBehindLoadingScreen(async () => {
      for (const [class_name, dh] of Object.entries(context.dhs)) {
        await dh.validate();

        const $tabLink = $(`#tab-bar-${class_name} > a`);
        if (Object.keys(dh.invalid_cells).length > 0) {
          $tabLink.addClass('tab-has-errors');

          // If errors exist on hidden rows the user cannot see them; switch
          // to "All records" view so every error is visible.
          const hiddenRowsPlugin = dh.hot.getPlugin('hiddenRows');
          const hiddenRows = new Set(hiddenRowsPlugin.getHiddenRows());
          const hasErrorOnHiddenRow = Object.keys(dh.invalid_cells)
            .some((row) => hiddenRows.has(Number(row)));
          if (hasErrorOnHiddenRow) {
            dh.changeRowVisibility('show-all-rows-dropdown-item');
          }
        } else {
          $tabLink.removeClass('tab-has-errors');
        }
      }
    });

    // Schema Builder: the Form tab's form is checked too.
    const formTab = context.schemaEditor?.formTab;
    const formProblems = formTab?.validate?.() ?? 0;
    const formShowing = !!formTab && document.getElementById('form-tab-pane')?.classList.contains('active');

    const dh = context.getCurrentDataHarmonizer();
    if (formShowing ? formProblems > 0 : Object.keys(dh.invalid_cells).length > 0) {
      $('#next-error-button').show();
      $('#no-error-button').hide();
    } else {
      $('#next-error-button').hide();
      $('#no-error-button').show().delay(5000).fadeOut('slow');
    }

    // Restore the current tab's display state (sort order + row filter).
    // changeRowVisibility() called above for any DH with errors on hidden rows
    // un-hides all rows without re-applying the active FK filter or sort, so
    // the display can be left in an incorrect state after validation completes.
    context.refreshTabDisplay();
  }

  showReference() {
    const dh = this.context.getCurrentDataHarmonizer();
    dh.renderReference();
    // Prevents another popup on repeated click if user focuses away from
    // previous popup.
    return false;
  }

  showError(prefix, message) {
    dhAlert(message, { title: 'Error' });
  }

  hideValidationResults() {
    const dh = this.context.getCurrentDataHarmonizer();
    dh.clearValidationResults();
  }

  // LoadSelectedTemplate either comes from
  // 1) loadFromFile reference to a whole schema file in which case template
  // menu is redone based on schema's templates, and FIRST 'dh_interface'
  // template is selected.
  // OR
  // 2) loadFromMenu where $selectTemplate.val() contains a schema_name &
  // template_name combo, and we use this.getSchema() to fetch schema,
  // and then load template.

  async loadSelectedTemplate(file = null) {
    // NOTE: Schema Name vs Template Name:
    // Example:
    // "template_path": "canada_covid19/CanCOGeN Covid-19",
    // "schema_name": "canada_covid19",       // left side of template path
    // "template_name": "CanCOGeN Covid-19",  // right side of template path
    //
    // [...]
    // "schema": {
    //   "name": "CanCOGeN_Covid-19", // name of schema in template
    //   [...]
    // }
    // The name conventions needs revision throughout the codebase for clarity
    //

    let isOca = false;

    const loadFromFile = async (file) => {
      let schema;
      try {
        const contentBuffer = await readFileAsync(file);
        const ext = file.name.split('.').pop().toLowerCase();

        if (ext === 'yaml') {
          // Parse and induce the schema from a raw YAML file using the same
          // logic as the browser runtime (linkml:types injection + class induction).
          schema = processYamlSchema(contentBuffer.text);
        } else {
          schema = JSON.parse(contentBuffer.text);
          // OCA bundle: convert to LinkML, then induce like a YAML schema.
          if (isOcaBundle(schema)) {
            schema = processYamlSchema(YAML.stringify(ocaToLinkml(schema)));
            isOca = true;
          }
        }

        // If the top-level object has a 'Container' key the file is a data
        // export, not a schema — reject it early.
        if (schema.Container) {
          dhAlert("This doesn't appear to be a DataHarmonizer schema!  Cancelling upload.");
          return null;
        }

        this.context.export_formats = {};
      } catch (err) {
        console.error(err);
        return null;
      }

      // Use the same tree_root detection and menu-registration logic as URL
      // loading so the dropdown is updated identically in both cases.
      const menuEntry = this._buildMenuEntryFromSchema(schema, `file://${file.name}`);
      if (!menuEntry) return null;

      const folder = menuEntry.folder;
      const firstTemplateName = Object.keys(menuEntry.templates)[0];
      const template_path = `${folder}/${firstTemplateName}`;
      this.updateTemplateOptions(template_path);

      return { template_path, schema, useForced: true };
    };

    const loadFromMenu = async () => {
      const template_path = this.$selectTemplate.val();
      if (!template_path) {
        dhAlert("Error: loadFromFile() was unable to load a default schema because no schemas or templates exist or have a display:true setting (in /web/templates/menu.json)");
        return false;
      }
      const [schema_folder, template_name] = template_path.split('/');
      // URL-loaded schemas are cached in memory; pass as forced_schema so
      // Template.create() doesn't attempt a server fetch for a non-existent folder.
      const cachedSchema = this.urlLoadedSchemas[schema_folder];
      if (cachedSchema) {
        return { template_path, schema: cachedSchema, useForced: true };
      }
      const schema = await this.getSchema(schema_folder, template_name);
      return { template_path, schema };
    };

    // If given a file, load that, otherwise select first menu item
    let loadResult = file ? await loadFromFile(file) : await loadFromMenu();
    if (!loadResult) return;
    let { template_path, schema, useForced } = loadResult;

    // Error checking: if menu lists a class name that no longer exists in LinkML spec
    // then alert user (developer) of issue, and return without change.
    const [, template_name] = template_path.split('/');
    
    if (!(template_name in schema.classes)) {
      dhAlert(`Warning: The requested schema template ${template_path} could not be loaded. If present in the menu.json file, its entry likely needs to be updated by a DataHarmonizer schema maintainer.`);
      return;
    }

    // RELOAD THE INTERFACE BY INTERACTING WITH THE CONTEXT
    // For menu loads (file === null), don't pass forced_schema: Template.create
    // will fetch the schema fresh from the server, preserving all locale data
    // embedded in schema.extensions.locales. Passing forced_schema for menu
    // loads caused buildTemplateFromUploadedSchema() to strip locales, making
    // the first language switch silently fail (supportsLocale = false).
    console.log('reload 3: loadSelectedTemplate');
    this.context
      .reload(template_path, null, (file || useForced) ? schema : null)
      .then(this.restartInterface.bind(this))
      .then(() => { if (isOca) _showOcaLoadedMessage(); });

    // SETUP MODAL EVENTS
    // moved to AppContext.js onDHTabChange event handler.
    /*
    $(document).on('dhCurrentChange', (event, extraData) => {
      const dh = extraData.dh;
      const class_name = dh.template_name;
      this.setupSectionMenu(dh);
      // Jump to modal as well
      this.setupJumpToModal(dh);
      this.setupFillModal(dh);
      dh.clearValidationResults();
      let dependent_report = dh.context.dependent_rows.get(class_name);
    //  await dh.filterByKeys(dh, class_name, dependent_report.fkey_vals);
      //dh.hot.render(); // Required to update picklist choices ????
    });
    */
    // INTERNATIONALIZE THE INTERFACE
    // Interface manually controlled via language pulldown.
    //i18next.changeLanguage('default');
    $(document).localize();


    // ISSUE: dhs aren't setup yet, due to asynchronous .reload() ???
    // Or it is that dh.context is getting overwritten too late.
  }

  updateGUI(dh, template_name) {
    //$('#template_name_display').text(template_name);
    $('#file_name_display').text('');
    // Default Save As name when a new schema is loaded (no data file yet).
    // Priority: schema's default_prefix (trailing ':' stripped) → schema name.
    // openDataFile() overrides this with the data file's base name after a
    // successful load, so the most-recently-loaded file always wins.
    const schema = this.context.template?.default?.schema;
    const rawPrefix = schema?.default_prefix ?? '';
    const defaultName = rawPrefix
      ? rawPrefix.replace(/:$/, '')
      : (schema?.name ?? template_name ?? '');
    $('#base-name-save-as-input').val(defaultName);
    const selectExportFormat = $('#export-to-format-select');
    selectExportFormat.children(':not(:first)').remove();
    Object.entries(this.context.export_formats).forEach(([option, details]) => {
      if (!details.pertains_to || details.pertains_to.includes(template_name)) {
        selectExportFormat.append(new Option(option, option));
      }
    });

    // Locale options come from translations.json (the UI translation superset).
    // 'en' is always first; INTERFACE_LANG_DISPLAY maps storage keys to display
    // codes (e.g. 'fr' → 'fr-CA').  i18next falls back from 'fr-CA' to 'fr'
    // at runtime when no country-specific bundle exists in translations.json.
    const interfaceLangcodes = Object.keys(interface_translation);
    // Guarantee 'en' is first.
    const orderedLangcodes = ['en', ...interfaceLangcodes.filter(l => l !== 'en')];
    const displayValues = orderedLangcodes.map(l => INTERFACE_LANG_DISPLAY[l] ?? l);

    const currentTranslationVal = $('#select-translation-localization').val();
    const translationSelect = $('#select-translation-localization').empty();
    for (const { nativeName, langcode } of Object.values(
      findLocalesForLangcodes(orderedLangcodes)
    )) {
      const displayLocale = INTERFACE_LANG_DISPLAY[langcode] ?? langcode;
      const flag = getLangFlag(displayLocale);
      const shortText = flag ? `${flag} ${displayLocale}` : displayLocale;
      const longText  = flag ? `${flag} ${nativeName}` : nativeName;
      const opt = new Option(shortText, displayLocale);
      opt.dataset.short = shortText;
      opt.dataset.long  = longText;
      translationSelect.append(opt);
    }
    // Restore the previously selected locale, mapping legacy codes (e.g. 'fr')
    // to the current display value (e.g. 'fr-CA') via best-match fallback.
    const resolvedVal = currentTranslationVal
      ? (findBestLocaleMatch(displayValues, [currentTranslationVal]) ?? displayValues[0])
      : displayValues[0];
    translationSelect.val(resolvedVal);

    const helpSop = $('#help_sop');
    const template_classes =
      this.context.template.schema.classes[template_name];
    if (template_classes?.see_also) {
      if (Array.isArray(template_classes.see_also))
        helpSop.attr('href', template_classes.see_also[0]).show();
      else
        helpSop.attr('href', template_classes.see_also).show(); 
    } else {
      helpSop.hide();
    }

    let schema_editor = this.context.getCurrentDataHarmonizer().schema.name === 'DH_LinkML';
    let expert_user = $('#schema_expert').is(':checked');
    $('#schema-editor-menu').toggle(schema_editor);
    $('#schema-editor-settings-section').toggle(schema_editor);
    $('#data-manager-menu').toggle(!schema_editor);
    $(SCHEMA_EDITOR_EXPERT_TABS).toggle(expert_user);
    $('#slot_report_control').hide();

    Object.values(this.context.dhs).forEach((d) => this._buildSectionMenuHTML(d));
    this.applySectionMenu(dh);
    this._restoreVisibilityUI(dh);
    this.setupJumpToModal();
    this.setupFillModal();
    dh.clearValidationResults();
  }

  // Called once at template load. Handlers read getCurrentDataHarmonizer()
  // lazily so they always target the active tab without needing a re-bind.
  setupFillModal() {
    const fillColumnInput = $('#fill-column-input').empty();
    fillColumnInput.selectize({
      valueField: 'title',
      labelField: 'title',
      searchField: ['title'],
      openOnFocus: true,
    });

    $('#fill-modal').off('shown.bs.modal').on('shown.bs.modal', () => {
      const dh = this.context.getCurrentDataHarmonizer();
      const selectizeInstance = fillColumnInput[0].selectize;
      selectizeInstance.clear();
      selectizeInstance.clearOptions();
      selectizeInstance.clearCache();
      selectizeInstance.addOption(dh.slots);
      $('#fill-value-input').val('');
      selectizeInstance.open();
    });

    $('#fill-button').off('click').on('click', () => {
      const dh = this.context.getCurrentDataHarmonizer();
      dh.fillColumn(fillColumnInput.val(), $('#fill-value-input').val());
      $('#fill-modal').modal('hide');
    });
  }

  // Called once at template load. Handlers read getCurrentDataHarmonizer() lazily.
  setupJumpToModal() {
    let jumpToInput = $('#jump-to-input').empty();
    jumpToInput.selectize({ openOnFocus: true });

    $('#jump-to-modal').off('shown.bs.modal').on('shown.bs.modal', () => {
      const dh = this.context.getCurrentDataHarmonizer();
      const columnCoordinates = dh.getColumnCoordinates();
      const selectizeInstance = jumpToInput[0].selectize;
      selectizeInstance.clear();
      selectizeInstance.clearOptions();
      selectizeInstance.clearCache();
      selectizeInstance.addOption(
        Object.keys(columnCoordinates).map((col) => ({ text: col, value: col }))
      );
      selectizeInstance.open();
    });

    $('#jump-to-input').off('change').on('change', (e) => {
      if (!e.target.value) return;
      const dh = this.context.getCurrentDataHarmonizer();
      const columnX = dh.getColumnCoordinates()[e.target.value];
      const sel = dh.hot.getSelectedLast();
      const currentRow = sel ? sel[0] : 0;
      dh.hot.selectCell(currentRow, columnX);
      $('#jump-to-modal').modal('hide');
    });
  }

  // Build and cache the section-menu HTML for one DH instance. Called for
  // every DH at template load and locale change (i18n text may differ).
  _buildSectionMenuHTML(dh) {
    dh._sectionMenuHTML = dh.sections.map((section, index) =>
      `<div id="show-section-${index}" class="dropdown-item show-section-dropdown-item"` +
      ` data-section-title="${section.title}"` +
      ` style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem">` +
      `<span data-i18n="${section.title}">${i18next.t(section.title)}</span>` +
      `<input type="checkbox" class="show-section-checkbox" style="pointer-events:none;flex-shrink:0">` +
      `</div>`
    ).join('');
  }

  // Swap in the cached section-menu HTML for dh and restore its checkbox state.
  applySectionMenu(dh) {
    $('#section-menu').html(dh._sectionMenuHTML || '');
    $('#section-menu').localize();
    // Restore which sections were checked for this tab.
    const s = dh._visState;
    const hasSections = s?.colMode === 'sections' && s.sections.length;
    if (hasSections) {
      const titleSet = new Set(s.sections);
      $('#section-menu .show-section-dropdown-item').each(function () {
        $(this).find('.show-section-checkbox')
          .prop('checked', titleSet.has($(this).data('section-title')));
      });
    }
    // Keep selected sections visible in the <summary> when the list is collapsed.
    $('#section-active-summary').text(hasSections ? s.sections.join(', ') : '');
  }

  // NOT USED UNLESS LOADING FILE?
  async _defaultGetSchema(schemaName) {
    return this.menu[schemaName].schema;
  }

  /**
   * Builds and registers a menu entry from a URL-fetched schema.
   * Determines tree_root classes, handles name collisions with _1/_2 suffixes,
   * adds the entry to this.menu, and caches the schema in this.urlLoadedSchemas.
   * Returns the new menu entry object, or null if no tree_root classes found.
   */
  _buildMenuEntryFromSchema(schema, sourceUrl) {
    // Determine tree_root classes via:
    // 1) annotations.tree_root (any truthy value — explicit {tag,value} or shorthand)
    // 2) tree_root === true                    (bare boolean shorthand)
    // 3) is_a === 'dh_interface'               (legacy DH convention)
    // Container and dh_interface are always excluded — they are structural
    // classes and never correspond to a displayable DH template tab.
    let treeRootClasses = Object.entries(schema.classes || {})
      .filter(([name, cls]) =>
        name !== 'Container' &&
        name !== 'dh_interface' &&
        (
          !!getAnnotationValue(cls.annotations, 'tree_root') ||
          cls.tree_root === true ||
          cls.is_a === 'dh_interface'
        )
      )
      .map(([name]) => name);

    // Fallback: Container attribute ranges — determine if FK-based or independent.
    if (treeRootClasses.length === 0 && schema.classes && 'Container' in schema.classes) {
      const containerRanges = [];
      Object.entries(schema.classes.Container.attributes || {}).forEach(([, cls_attr]) => {
        if (cls_attr.range in schema.classes) containerRanges.push(cls_attr.range);
      });
      if (containerRanges.length === 1) {
        // Single Container attribute: no ambiguity, use it directly.
        treeRootClasses = [containerRanges[0]];
      } else if (containerRanges.length > 1) {
        // Multiple Container attribute ranges: always offer 'Container' (all tables)
        // as a template option. Loading the Container template loads every class
        // regardless of whether they have FK relations or are independent.
        //
        // For FK-based schemas the FK hierarchy root class is listed first so it
        // remains the default; 'Container' (all tables) follows as an alternative.
        // For independent schemas 'Container' is listed first as the natural default.
        const anyHasFk = containerRanges.some(range =>
          classHasForeignKey(schema, range)
        );
        if (anyHasFk) {
          // FK hierarchy: root class first (FK mode is the default), then all-tables.
          const rootClass =
            containerRanges.find((range) => !classHasForeignKey(schema, range))
            || containerRanges[0];
          treeRootClasses = [rootClass, 'Container', ...containerRanges.filter(r => r !== rootClass)];
        } else {
          // Independent classes: all-tables view is the natural default.
          treeRootClasses = ['Container', ...containerRanges];
        }
      }
    }

    // Single-class schema fallback: no tree_root markers and no Container, but
    // exactly one real class — synthesize a Container and use that class as the
    // template, enabling URL-loaded single-class schemas to load and export JSON.
    if (treeRootClasses.length === 0) {
      const realClasses = Object.keys(schema.classes || {}).filter(
        n => n !== 'Container' && n !== 'dh_interface'
      );
      if (realClasses.length === 1) {
        const singleClass = realClasses[0];
        schema.classes['Container'] = {
          name: 'Container',
          tree_root: true,
          attributes: {
            [`${singleClass}Data`]: {
              name: `${singleClass}Data`,
              rank: 1,
              inlined_as_list: true,
              range: singleClass,
              multivalued: true,
            },
          },
        };
        treeRootClasses = [singleClass];
      }
    }

    // Multi-class schema fallback: no tree_root markers, no Container, multiple
    // real classes. Synthesize a Container with all classes and present an
    // "(all tables)" entry first followed by individual per-class entries.
    if (treeRootClasses.length === 0) {
      const realClasses = Object.keys(schema.classes || {}).filter(
        n => n !== 'Container' && n !== 'dh_interface'
      );
      if (realClasses.length > 1) {
        const containerAttrs = {};
        realClasses.forEach((cls, i) => {
          containerAttrs[`${cls}Data`] = {
            name: `${cls}Data`,
            rank: i + 1,
            inlined_as_list: true,
            range: cls,
            multivalued: true,
          };
        });
        schema.classes['Container'] = {
          name: 'Container',
          tree_root: true,
          attributes: containerAttrs,
        };
        treeRootClasses = ['Container', ...realClasses];
      }
    }

    if (treeRootClasses.length === 0) {
      dhAlert(
        'No tree_root classes could be determined from this schema.\n' +
        'Expected classes with tree_root:true, is_a:dh_interface, or a Container class.'
      );
      return null;
    }

    // Unique schema key — handle collisions with _1, _2, … suffixes
    const baseName = schema.name || 'url_schema';
    let schemaKey = baseName;
    let suffix = 1;
    while (schemaKey in this.menu) {
      schemaKey = `${baseName}_${suffix++}`;
    }

    // Locales declared in schema.extensions.locales
    const localeKeys = Object.keys(schema.extensions?.locales?.value || {});

    const templates = {};
    for (const className of treeRootClasses) {
      // 'Container' in the multi-class fallback displays as "{schema name} (all tables)"
      const displayName = className === 'Container'
        ? `${schema.name || 'Schema'} (all tables)`
        : className;
      templates[className] = { name: displayName, display: true };
    }

    const menuEntry = {
      folder: schemaKey,
      id: schema.id || sourceUrl,
      version: schema.version || '',
      templates,
      ...(localeKeys.length ? { locales: localeKeys } : {}),
    };

    this.menu[schemaKey] = menuEntry;
    this.urlLoadedSchemas[schemaKey] = schema;

    return menuEntry;
  }

  // NOT USED UNLESS LOADING FILE?
  // Default Toolbar function getting exportFormats suitable for chosen template.
  async _defaultGetExportFormats(_schemaName) {
    return this.context.export_formats;
  }

  async _defaultGetLanguages() {
    return {
      default: {
        langcode: 'default',
        nativeName: 'Default',
      },
    };
  }

  /**
   * OWL/OFN → Schema import wizard.
   * Step 1: parse OFN → collect classes/properties.
   * Step 2: show class-picker dialog → user selects root classes.
   * Step 3: build schema → show property usage report.
   * Step 4: (optional) show warnings dialog.
   * Step 5: load schema into Schema Editor.
   *
   * @param {string} ofnText - raw OFN file content
   */
  async _runOwlImportWizard(ofnText) {
    const self = this;

    // --- Step 1: Convert OWL/XML → OFN if needed, then parse ---
    let owlData;
    let owlQuality = null;
    try {
      owlData = parseOwlOfnForSchema(ensureOfn(ofnText));
      owlQuality = analyzeOwlQuality(owlData);
    } catch (e) {
      dhAlert(
        'The selected file could not be read as an OWL import.<br><br>' +
        'This feature supports <b>OWL Functional Notation (OFN)</b> and <b>OWL/XML</b> formats. ' +
        'OFN and OWL/XML files are produced by tools such as ROBOT, Protégé, or DataHarmonizer itself.<br><br>' +
        'Turtle and RDF/XML are not yet supported.<br><br>' +
        `Detail: ${e.message}`,
        { title: 'OWL Import — Cannot Read File', html: true }
      );
      return;
    }

    const { iriToLabel, classDeclarationIris, deprecatedIris, propDeclarationIris, hierarchy, filePrefixes } = owlData;

    // Infer the ontology's local ID prefix (e.g. "SWO_") and digit width (e.g. 7
    // for SWO_0001001, 8 for FOODON_00001001) from declared class IRIs.
    // Returns { prefix, digitLen } based on the most frequent pattern observed.
    const _inferIdInfo = () => {
      // pfxCounts: prefix → { count, digitLenCounts: Map<len, count> }
      const pfxCounts = new Map();
      for (const iri of classDeclarationIris) {
        let local = '';
        let bestLen = 0;
        for (const base of Object.values(filePrefixes)) {
          if (iri.startsWith(base) && base.length > bestLen) { local = iri.slice(base.length); bestLen = base.length; }
        }
        if (!local) local = iri.replace(/.*[/#]/, '');
        const m = local.match(/^([A-Z][A-Z0-9]*_)(\d+)$/);
        if (!m) continue;
        const [, pfx, digits] = m;
        if (!pfxCounts.has(pfx)) pfxCounts.set(pfx, { count: 0, digitLenCounts: new Map() });
        const entry = pfxCounts.get(pfx);
        entry.count++;
        entry.digitLenCounts.set(digits.length, (entry.digitLenCounts.get(digits.length) ?? 0) + 1);
      }
      if (!pfxCounts.size) return { prefix: '', digitLen: 7 };
      const [bestPfx, bestEntry] = [...pfxCounts.entries()].sort((a, b) => b[1].count - a[1].count)[0];
      const digitLen = [...bestEntry.digitLenCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return { prefix: bestPfx, digitLen };
    };
    const { prefix: idPrefix, digitLen: idDigitLen } = _inferIdInfo();

    // --- Step 2: Class picker (hierarchical tree view) ---
    // Include only IRIs that are declared OWL classes, have a label, are not deprecated,
    // and are not OBO formatting artifacts (oboInOwl namespace = ObsoleteClass etc.).
    const OBOIOWL = 'http://www.geneontology.org/formats/oboInOwl#';
    const classIriSet = new Set();
    for (const iri of classDeclarationIris) {
      if (
        iriToLabel.has(iri) &&
        !deprecatedIris.has(iri) &&
        !iri.startsWith(OBOIOWL)
      ) classIriSet.add(iri);
    }

    if (!classIriSet.size) {
      dhAlert('No OWL classes with labels were found in this file.', { title: 'OWL Import' });
      return;
    }

    // Build parent→children restricted to labeled classes.
    const treeChildren = new Map(); // parentIri → [childIri, ...]
    const hasParent    = new Set(); // IRIs that have at least one parent in classIriSet
    for (const iri of classIriSet) {
      const parents = hierarchy.get(iri);
      if (parents) {
        for (const par of parents) {
          if (classIriSet.has(par)) {
            if (!treeChildren.has(par)) treeChildren.set(par, []);
            treeChildren.get(par).push(iri);
            hasParent.add(iri);
          }
        }
      }
    }
    // Sort children alpha by label.
    for (const [, children] of treeChildren) {
      children.sort((a, b) => {
        const la = iriToLabel.get(a) ?? a;
        const lb = iriToLabel.get(b) ?? b;
        return la < lb ? -1 : la > lb ? 1 : 0;
      });
    }

    // Pre-compute ALL-descendant counts (not just direct children) so each
    // node can display a total count badge.
    const descCount = new Map(); // iri → number of all descendants in classIriSet
    const _countDesc = (iri) => {
      if (descCount.has(iri)) return descCount.get(iri);
      const kids = treeChildren.get(iri) ?? [];
      let total = kids.length;
      for (const kid of kids) total += _countDesc(kid);
      descCount.set(iri, total);
      return total;
    };
    for (const iri of classIriSet) _countDesc(iri);

    // Build tree HTML using native <details>/<summary> for expand/collapse.
    // No JS event handlers needed — the browser handles toggle natively.
    // Open 2 levels by default (depth 0 and 1).
    let nodeCounter = 0;
    const buildTreeHtml = (iri, depth) => {
      const id    = ++nodeCounter;
      const label = iriToLabel.get(iri) ?? iri;
      const kids  = treeChildren.get(iri) ?? [];
      const cbId  = `owl-cb-${id}`;
      const count = descCount.get(iri) ?? 0;

      const cbHtml =
        `<input class="owl-class-cb" type="checkbox" id="${cbId}" ` +
        `value="${escHtmlForOwlDialog(iri)}" ` +
        `style="margin:0 4px 0 0;vertical-align:middle;">` +
        `<label for="${cbId}" ` +
        `style="font-weight:normal;margin:0;vertical-align:middle;cursor:pointer;">` +
        `${escHtmlForOwlDialog(label)}` +
        `</label>`;

      // Each level adds exactly 1.2em relative to its parent container.
      // depth=0 (roots) need no extra left padding; nested levels each add 1.2em.
      const leftPad = depth === 0 ? '0' : '1.2em';

      if (!kids.length) {
        return (
          `<div data-owl-node style="padding:2px 0 2px ${leftPad};">` +
          `<span style="display:inline-block;width:1em;"></span>` +
          cbHtml +
          `</div>`
        );
      }

      const countBadge =
        `<span style="font-size:0.75em;color:#6c757d;margin-left:5px;">[${count}]</span>`;
      const openAttr = ''; // all collapsed; user expands what they need

      const childrenHtml = kids.map(c => buildTreeHtml(c, depth + 1)).join('');

      return (
        `<details data-owl-node${openAttr} style="padding-left:${leftPad};">` +
        `<summary style="list-style:none;display:flex;align-items:center;` +
        `padding:2px 0;cursor:default;">` +
        `<span class="owl-tog" style="display:inline-block;width:1em;text-align:center;` +
        `cursor:pointer;user-select:none;font-size:0.85em;margin-right:2px;">&#9658;</span>` +
        cbHtml + countBadge +
        `</summary>` +
        childrenHtml +
        `</details>`
      );
    };

    // Top-level roots = labeled classes with no labeled parent, sorted alpha.
    const roots = [...classIriSet]
      .filter(iri => !hasParent.has(iri))
      .sort((a, b) => {
        const la = iriToLabel.get(a) ?? a;
        const lb = iriToLabel.get(b) ?? b;
        return la < lb ? -1 : la > lb ? 1 : 0;
      });

    const treeInner = roots.map(r => buildTreeHtml(r, 0)).join('');

    const esc = escHtmlForOwlDialog;
    const idPrefixHtml = idPrefix ? `<code>${esc(idPrefix)}</code>` : '';
    // Build zero-padded example placeholders that match the observed digit width.
    // e.g. digitLen=7 → exStart="0100000", exEnd="0199999"
    //      digitLen=8 → exStart="01000000", exEnd="01999999"
    const _dLen = idDigitLen || 7;
    const _exStart = '0' + '1' + '0'.repeat(_dLen - 2);
    const _exEnd   = '0' + '1' + '9'.repeat(_dLen - 2);
    const idRangeSection =
      `<div style="margin-top:0.6rem;border-top:1px solid #dee2e6;padding-top:0.5rem;font-size:0.9em;">` +
      `<p style="margin:0 0 0.35rem;font-weight:500;">Optional: ID range for new term assignment</p>` +
      `<div style="display:flex;gap:1.2rem;align-items:center;flex-wrap:wrap;margin-bottom:0.3rem;">` +
      `<label style="display:flex;align-items:center;gap:0.3em;">Start:&nbsp;${idPrefixHtml}` +
      `<input type="text" inputmode="numeric" pattern="[0-9]*" id="dh-owl-idrange-start"` +
      ` style="width:${_dLen + 1}em;" placeholder="${_exStart}"></label>` +
      `<label style="display:flex;align-items:center;gap:0.3em;">End:&nbsp;${idPrefixHtml}` +
      `<input type="text" inputmode="numeric" pattern="[0-9]*" id="dh-owl-idrange-end"` +
      ` style="width:${_dLen + 1}em;" placeholder="${_exEnd}"></label>` +
      `</div>` +
      `<p style="margin:0;color:#6c757d;font-size:0.85em;">` +
      `Specifying this range enables DataHarmonizer to pick the next available ID for new terms.</p>` +
      `</div>`;

    const pickerHtml =
      `<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.4rem;">` +
      `<span style="flex:1;font-size:0.9em;">Select one or more root classes to become schema tabs:</span>` +
      `<input type="search" id="dh-owl-filter"` +
      ` style="width:20ch;padding:2px 6px;border:1px solid #ced4da;border-radius:4px;font-size:0.9em;"` +
      ` placeholder="Search\u2026">` +
      `</div>` +
      `<div id="dh-owl-tree-container" style="max-height:280px;overflow-y:auto;border:1px solid #dee2e6;` +
      `border-radius:4px;padding:0.4rem 0.6rem;font-size:0.9em;">` +
      `<style>#dh-dialog-modal details > summary::-webkit-details-marker{display:none}` +
      `#dh-dialog-modal details[open] .owl-tog{transform:rotate(90deg)}</style>` +
      treeInner +
      `</div>` +
      `<div style="margin-top:0.6rem;border-top:1px solid #dee2e6;padding-top:0.5rem;font-size:0.9em;">` +
      `<label style="display:flex;align-items:center;gap:0.4em;cursor:pointer;">` +
      `<input type="checkbox" id="dh-owl-scope1" checked>` +
      `Also create a tab for each object property\u2019s range class</label></div>` +
      idRangeSection;

    const _confirmPromise = dhConfirm(pickerHtml, {
      title: 'OWL Import \u2014 Select Root Classes',
      html: true,
      okLabel: 'Build Schema',
      cancelLabel: 'Cancel',
    });

    // Wire up button-state and filter AFTER modal body is in DOM.
    // _showDialog sets innerHTML synchronously before triggering Bootstrap show.
    {
      const _modal      = document.getElementById('dh-dialog-modal');
      const _okBtn      = document.getElementById('dh-dialog-ok');
      const _filterInp  = document.getElementById('dh-owl-filter');

      // Disable Build Schema until at least one checkbox is checked.
      if (_okBtn) _okBtn.disabled = true;
      const _updateBtn = () => {
        if (_okBtn) _okBtn.disabled =
          !_modal.querySelectorAll('.owl-class-cb:checked').length;
      };
      _modal.querySelectorAll('.owl-class-cb').forEach(cb =>
        cb.addEventListener('change', _updateBtn)
      );

      const _applyFilter = () => {
        const q = (_filterInp?.value ?? '').trim().toLowerCase();
        const tree = document.getElementById('dh-owl-tree-container');
        if (!tree) return;
        const allNodes = [...tree.querySelectorAll('[data-owl-node]')];
        if (!q) { allNodes.forEach(el => { el.style.display = ''; }); return; }
        const showSet = new Set();
        tree.querySelectorAll('.owl-class-cb').forEach(cb => {
          const text = (cb.nextElementSibling?.textContent ?? '').toLowerCase();
          if (text.includes(q)) {
            let el = cb.closest('[data-owl-node]');
            while (el) { showSet.add(el); el = el.parentElement?.closest('[data-owl-node]'); }
          }
        });
        allNodes.forEach(el => {
          el.style.display = showSet.has(el) ? '' : 'none';
          if (showSet.has(el) && el.tagName === 'DETAILS') el.open = true;
        });
      };
      if (_filterInp) {
        _filterInp.addEventListener('input', _applyFilter);
        // Stop keydown events from bubbling to Bootstrap's modal handler.
        _filterInp.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            _filterInp.value = '';
            _applyFilter();
          }
        });
      }
    }

    const ok1 = await _confirmPromise;
    // Restore OK button enabled state for future modal uses.
    const _okBtnReset = document.getElementById('dh-dialog-ok');
    if (_okBtnReset) _okBtnReset.disabled = false;
    if (!ok1) return;

    // The modal body DOM persists after hide animation; query it now.
    const selectedRootIris = [...document.querySelectorAll('#dh-dialog-modal .owl-class-cb:checked')]
      .map(el => el.value);
    const scope1 = document.getElementById('dh-owl-scope1')?.checked ?? true;

    // Read optional ID range inputs; pad to observed digit width and prepend prefix.
    const _idRangeVal = (id) => {
      const raw = document.getElementById(id)?.value?.trim() ?? '';
      if (!raw) return '';
      const padded = raw.padStart(idDigitLen || 7, '0');
      return idPrefix ? `${idPrefix}${padded}` : padded;
    };
    const idrangeStart = _idRangeVal('dh-owl-idrange-start');
    const idrangeEnd   = _idRangeVal('dh-owl-idrange-end');

    if (!selectedRootIris.length) {
      dhAlert('Select at least one class.', { title: 'OWL Import' });
      return;
    }

    // --- Step 3: Build schema ---
    let yaml, warnings, propUsageStats;
    try {
      ({ yaml, warnings, propUsageStats } = buildSchemaFromOwlData(
        owlData, selectedRootIris,
        { scopeDepth: scope1 ? 1 : 0, idrangeStart, idrangeEnd }
      ));
    } catch (e) {
      dhAlert(`Schema generation failed: ${e.message}`, { title: 'OWL Import Error' });
      return;
    }

    // --- Step 3.5: Range suggestions dialog ---
    // For properties whose range was inferred to a single class (1RC path),
    // offer the user a chance to broaden the range to an ancestor class.
    // Each suggestion has: propIri, propLabel, classContextLabels,
    //   inferred: { iri, label, menuItemCount, usageCount },
    //   ancestors: [{ iri, label, menuItemCount }]  (closest first)
    const rangeSugs = propUsageStats?.rangeSuggestions ?? [];
    let rangeOverrides = new Map(); // propIri → chosen ancestor IRI

    if (rangeSugs.length > 0) {
      const esc = escHtmlForOwlDialog;
      // Sort so changed-recommendation entries (low-use, has ancestor) appear first.
      const sortedSugs = [...rangeSugs].sort((a, b) => {
        const aChanged = (a.inferred.usageCount <= 3 && a.ancestors.length > 0) ? 0 : 1;
        const bChanged = (b.inferred.usageCount <= 3 && b.ancestors.length > 0) ? 0 : 1;
        return aChanged - bChanged;
      });
      // Build a unique radio-button name per property using an index (IRIs may
      // contain characters that break HTML attribute syntax).
      const rows35 = sortedSugs.map((sug, idx) => {
        const name = `dh-owl-range-${idx}`;
        // Choices: most-abstract ancestor first, inferred last.
        const ancestorsSorted = [...sug.ancestors].reverse(); // most-abstract first
        const choices = [...ancestorsSorted, sug.inferred];

        // For low-usage inferences (≤ 3 uses), auto-suggest the closest labelled
        // ancestor instead of the inferred leaf, since it's likely too specific.
        const defaultChoice = (sug.inferred.usageCount <= 3 && sug.ancestors.length > 0)
          ? sug.ancestors[0]   // sug.ancestors[0] = closest ancestor (before reversal)
          : sug.inferred;

        // Drop option — appears above the range choices, no separator here.
        const ctxName = sug.classContextLabels.length === 1
          ? sug.classContextLabels[0]
          : sug.classContextLabels.slice(0, 2).join(' / ') + (sug.classContextLabels.length > 2 ? '…' : '');
        const dropHtml =
          `<label style="display:block;margin:0 0 3px;cursor:pointer;color:#666;">` +
          `<input type="radio" name="${esc(name)}" value="__drop__" ` +
          `style="margin-right:4px;">` +
          `<em>Drop this slot from ${esc(ctxName)}</em>` +
          `</label>`;

        // Range choices with depth-based indentation (30 px per level, index 0 = root).
        // When inferred is not the recommended choice, highlight the recommendation in green bold.
        const inferredIsDefault = (defaultChoice === sug.inferred);
        const rangeHtml = choices.map((c, ci) => {
          const isInferred   = c === sug.inferred;
          const isRecommended = !inferredIsDefault && c === defaultChoice;
          const checked      = (c === defaultChoice) ? ' checked' : '';
          const indent       = ci * 30;
          let labelStyle     = isInferred ? 'font-style:italic;' : '';
          if (isRecommended) labelStyle += 'color:#196419;font-weight:bold;';
          const badge = isInferred
            ? ` <span style="color:#555;font-size:0.85em;">(${c.usageCount} use${c.usageCount !== 1 ? 's' : ''}, ${c.menuItemCount} items — inferred)</span>`
            : ` <span style="${isRecommended ? 'color:#196419;' : 'color:#555;'}font-size:0.85em;">(${c.menuItemCount} items${isRecommended ? ' — recommended' : ''})</span>`;
          return (
            `<label style="display:block;margin:1px 0;cursor:pointer;padding-left:${indent}px;${labelStyle}">` +
            `<input type="radio" name="${esc(name)}" value="${esc(c.iri)}"${checked} ` +
            `style="margin-right:4px;">` +
            `${esc(c.label)}${badge}` +
            `</label>`
          );
        }).join('');

        const ctx = sug.classContextLabels.length
          ? sug.classContextLabels.map(esc).join(', ')
          : '<em>—</em>';

        return (
          `<tr style="border-top:1px solid #dee2e6;">` +
          `<td style="padding:6px 8px;vertical-align:top;white-space:nowrap;">${ctx}</td>` +
          `<td style="padding:6px 8px;vertical-align:top;white-space:nowrap;">${esc(sug.propLabel)}</td>` +
          `<td style="padding:6px 8px;vertical-align:top;">${dropHtml}${rangeHtml}</td>` +
          `</tr>`
        );
      }).join('');

      const html35 =
        `<style>#dh-dialog-modal .modal-dialog{max-width:860px}</style>` +
        `<p style="margin:0 0 0.4rem;">` +
        `The following properties have a <em>single inferred range class</em>. ` +
        `You can broaden the range to a labelled ancestor class — or keep the inferred class (default).` +
        `</p>` +
        `<p style="margin:0 0 0.5rem;color:#555;font-size:0.92em;">` +
        `Inferred range classes are not inserted into the property OWL definition since that would often interfere with the broader intent of such properties. ` +
        `Instead they are used to populate LinkML enumeration choices in the context of the given class.` +
        `</p>` +
        `<div style="overflow-x:auto;max-height:60vh;overflow-y:auto;">` +
        `<table style="border-collapse:collapse;width:100%;font-size:0.9em;">` +
        `<thead><tr>` +
        `<th style="position:sticky;top:0;background:#fff;text-align:left;padding:4px 8px;box-shadow:0 2px 0 #aaa;z-index:1;">Class context</th>` +
        `<th style="position:sticky;top:0;background:#fff;text-align:left;padding:4px 8px;box-shadow:0 2px 0 #aaa;z-index:1;">Property / Slot</th>` +
        `<th style="position:sticky;top:0;background:#fff;text-align:left;padding:4px 8px;box-shadow:0 2px 0 #aaa;z-index:1;">Range choices (most general → inferred)</th>` +
        `</tr></thead>` +
        `<tbody>${rows35}</tbody>` +
        `</table>` +
        `</div>`;

      const ok35 = await dhConfirm(html35, {
        title: 'OWL Import — Property Range Suggestions',
        html: true,
        okLabel: 'Apply',
        cancelLabel: 'Skip',
      });

      if (ok35) {
        // Collect radio selections; record any choice that differs from the
        // inferred IRI — covers both ancestor broadening and '__drop__'.
        sortedSugs.forEach((sug, idx) => {
          const name = `dh-owl-range-${idx}`;
          const sel  = document.querySelector(`input[name="${name}"]:checked`);
          if (sel && sel.value !== sug.inferred.iri) {
            rangeOverrides.set(sug.propIri, sel.value); // IRI or '__drop__'
          }
        });
      }
    }

    // --- Step 3.6: Rebuild with overrides if user chose any ---
    if (rangeOverrides.size > 0) {
      try {
        ({ yaml, warnings, propUsageStats } = buildSchemaFromOwlData(
          owlData, selectedRootIris,
          { scopeDepth: scope1 ? 1 : 0, idrangeStart, idrangeEnd, rangeOverrides }
        ));
      } catch (e) {
        dhAlert(`Schema generation failed on rebuild: ${e.message}`, { title: 'OWL Import Error' });
        return;
      }
    }

    // --- Step 4: Load ---
    self.context.schemaEditor.loadSchemaYAML(yaml);
    // Pass OWL import stats to the Statistics tab (renderStatisticsTab is also
    // called by loadSchemaYAML without stats; this second call adds the coverage data).
    self.context.schemaEditor.renderStatisticsTab(propUsageStats);
    // Surface OWL quality issues (duplicate labels, NamedIndividual type problems)
    // in the Statistics tab so the user sees them without leaving Schema Builder.
    if (owlQuality && self.context.schemaEditor) {
      self.context.schemaEditor.setOwlImportQuality(owlQuality);
    }
  }

}


/**
 * Clears out data from a dataharmonizer instance. preserve_settings = 
 * boolean flag which keeps settings. The "Data > New" menu option clears
 * these out. Settings may be reset as well, which may be good
 * for reloading of data from a data file?
 */
export function clearDH(dh, preserve_settings = false) {
  dh.clearValidationResults();
  dh.current_selection = [null, null, null, null];
  if (preserve_settings)
    dh.hot.clear(); // only clears the data
  else
    dh.hot.updateSettings({data : []}); // Clears all settings in the table as well as data.
};

/** 
 * Using browser "localStorage" to have settings that persist with user.
 */
export function readBrowserDHSettings() {
  let dh_settings_yaml = localStorage.getItem('dataharmonizer_settings');
  if (!dh_settings_yaml) {
    // Provide basic shell of all DH browser-based settings here
    return {'schema' : {}}
  }
  return YAML.parse(dh_settings_yaml);
}

export function saveBrowserDHSettings(dh_settings) {
  localStorage.setItem('dataharmonizer_settings', YAML.stringify(dh_settings));
}

// Option to clear out localStorage 'dataharmonizer_settings'
export function deleteBrowserDHSettings() {
  localStorage.removeItem('dataharmonizer_settings');
}

export default Toolbar;
