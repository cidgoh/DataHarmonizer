import './utils/jquery-global.js';
import '@selectize/selectize';
import Handsontable from 'handsontable';
import $ from 'jquery';
import i18next from 'i18next';
import { renderContent, urlToClickableAnchor } from './utils/content';
import { dhAlert, dhConfirm } from './utils/dialog';
import { isEmpty, rowIsEmpty, isEmptyUnitVal, getAnnotationValue } from '../lib/utils/general';

import {
  changeCase,
  formatMultivaluedValue,
  getNumericConstraints,
  getUnitDescription,
  MULTIVALUED_DELIMITER,
  parseMultivaluedValue
} from './utils/fields';

import { checkProvenance,
  itemCompare,
  validateValAgainstVocab,
  validateValsAgainstVocab,
} from './utils/validation';

import 'handsontable/dist/handsontable.full.css';
import './data-harmonizer.css';
import '@selectize/selectize/dist/css/selectize.bootstrap4.css';

import contentModals from './contentModals.html';
import HelpSidebar from './HelpSidebar';
import Validator from './Validator';
import { readBrowserDHSettings, saveBrowserDHSettings } from './Toolbar';

import pkg from '../package.json'; // Retrieves package version id.
const VERSION = pkg.version;
const VERSION_TEXT = 'DataHarmonizer v' + VERSION;

import {
  DateEditor,
  DatetimeEditor,
  TimeEditor,
  KeyValueListEditor,
  keyValueListValidator,
  keyValueListRenderer,
  multiKeyValueListRenderer,
} from './editors';

Handsontable.renderers.registerRenderer('multiKeyValueListRenderer', multiKeyValueListRenderer);

Handsontable.cellTypes.registerCellType('key-value-list', {
  editor: KeyValueListEditor,
  validator: keyValueListValidator,
  renderer: keyValueListRenderer,
});

Handsontable.cellTypes.registerCellType('dh.datetime', {
  editor: DatetimeEditor,
  renderer: Handsontable.renderers.getRenderer('autocomplete'),
});
Handsontable.cellTypes.registerCellType('dh.date', {
  editor: DateEditor,
  renderer: Handsontable.renderers.getRenderer('autocomplete'),
});
Handsontable.cellTypes.registerCellType('dh.time', {
  editor: TimeEditor,
  renderer: Handsontable.renderers.getRenderer('autocomplete'),
});

/**
 * Estimate the pixel width needed to display `text` as a HOT column header.
 * Used to size checkbox-type columns to their label width so they don't
 * waste horizontal space. Text columns are intentionally left to HOT's
 * content-based autoColumnSize.
 *
 * The font string should approximate HOT's header rendering (Bootstrap 4
 * default sans-serif at ~13px).  If results look too narrow or too wide,
 * adjust CHECKBOX_COL_PADDING or the font.
 */
const CHECKBOX_COL_FONT    = '13px sans-serif';
const CHECKBOX_COL_PADDING = 45; // px of horizontal padding (sort/filter controls + cell padding)

function checkboxColWidth(text) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = CHECKBOX_COL_FONT;
  return Math.ceil(ctx.measureText(text).width) + CHECKBOX_COL_PADDING;
}

/**
 * An instance of DataHarmonizer has a schema, a domElement, and a
 * handsontable .hot object
 */
class DataHarmonizer {
  root = null;
  template_name = null;
  schema = null; // Schema holding all templates
  sections = null; // Specific template from schema
  slots = null;
  slot_names = null;
  hot = null;
  menu = null;
  export_formats = {}; // Formats that a given template can export to.
  invalid_cells = null;
  // Currently selected cell range[row,col,row2,col2]
  current_selection = [null, null, null, null];

  constructor(root, context, options = {}) {
    // table schema
    this.schema = options.schema;
    this.context = context;

    // interface layout pass-ins
    this.root = root;
    this.hotRoot = options.hotRoot || $('<div>').addClass('dh-hot-root').appendTo(this.root)[0];
    this.modalsRoot = options.modalsRoot || document.querySelector('body');
    this.loadingScreenRoot = options.loadingScreenRoot || this.root;

    this.template_name = options.template_name || null;
    this.field_settings = options.fieldSettings || {};
    this.slots = null;
    this.slot_names = null;
    this.hot_override_settings = options.hot_override_settings || {};

    this.helpSidebarOptions = Object.assign(
      { enabled: true },
      options.helpSidebar || {}
    );
    this.columnHelpEntries = options.columnHelpEntries || [
      'column',
      'slot_uri',
      'description',
      'unit',
      'guidance',
      'examples',
      'menus',
    ];
    this.dateFormat = options.dateFormat || 'yyyy-MM-dd';
    this.datetimeFormat = options.datetimeFormat || 'yyyy-MM-dd hh:mm aa';
    this.timeFormat = options.timeFormat || 'hh:mm aa';
    this.dateExportBehavior = options.dateExportBehavior || 'JSON_SCHEMA_FORMAT';
    this.validator = new Validator(this.schema, MULTIVALUED_DELIMITER, {
      dateFormat: this.dateFormat,
      datetimeFormat: this.datetimeFormat,
      timeFormat: this.timeFormat,
    });
    this.self = this;

    // Use help sidebar by default unless turned off by client
    if (this.helpSidebarOptions.enabled) {
      const opts = Object.assign({}, this.helpSidebarOptions);
      opts.onToggle = (open) => {
        if (typeof this.helpSidebarOptions.onToggle === 'function') {
          this.helpSidebarOptions.onToggle(open);
        }
      };
      this.helpSidebar = new HelpSidebar(this.root, opts);
    }

    $(this.modalsRoot).append(contentModals);

    // Field descriptions.
    // Double-click on a column header label opens the help/description dialog.
    // The beforeOnCellMouseDown hook below suppresses HOT's column-select on
    // mousedown over secondary-header-text so that row selection is preserved
    // while the user completes the double-click.
    $(this.root).on('dblclick', '.secondary-header-text', (e) => {
      // NOTE: innerText is no longer a stable reference due to i18n
      // Ensure hitting currentTarget instead of child
      // with innerText so we can guarantee the reference field.
      const field_reference = $(e.currentTarget).parents('.secondary-header-cell').attr('data-ref');
      const field = this.slots.find((field) => field.title === field_reference);
      if (!field) return;
      $('#field-description-text').html(this.getComment(field));
      $('#field-description-modal').modal('show');
    });

  }

  render() {
    this.hot.render();
  }

  // Called by toolbox.js validate()
  async validate() {
    // const data = this.getTrimmedData();
    const rowStart = 0;
    const rowEnd = this.hot.countRows() - this.hot.countEmptyRows(true) - 1;
    const colStart = 0;
    const colEnd = this.hot.countCols() - 1;
    const data = this.hot.getData(rowStart, colStart, rowEnd, colEnd);

    // doPreValidationRepairs(data) cleans some kinds of [row][column] value without
    // signaling changes.
    await this.doPreValidationRepairs(data); // Screen refresh requires await().
    // getInvalidCells returns errors keyed by data-array index, which equals the
    // visual row index (getData skips hidden rows, so index i == visual row i).
    // Convert to physical row indices so markings remain correct after rows are
    // shown or hidden without re-running validation.
    const visual_errors = this.getInvalidCells(data);
    this.invalid_cells = {};
    for (const [vRowStr, cols] of Object.entries(visual_errors)) {
      const physRow = this.hot.toPhysicalRow(Number(vRowStr));
      if (physRow != null) this.invalid_cells[physRow] = cols;
    }
    this.hot.render();
  }

  /**
   * Create a blank instance of Handsontable.
   * @param {Object} template.
   * @return {Object} Handsontable instance.
   */
  createHot(data = []) {
    const self = this;
    this.invalid_cells = {};
    if (this.hot) {
      this.hot.destroy(); // handles already existing data
      this.hot = null;
    }

    this.hot = new Handsontable(this.hotRoot, {
      licenseKey: 'non-commercial-and-evaluation'
    });

    // Track user-resized column widths so they survive updateSettings({columns})
    // calls (HOT 15 signature: newSize, column, isDoubleClick).
    this._userColWidths = null; // null = no user overrides; {} = at least one set
    this.hot.addHook('afterColumnResize', (newSize, column) => {
      if (!this._userColWidths) this._userColWidths = {};
      this._userColWidths[column] = newSize;
      this._persistColWidths();
    });

    // Apply ifabsent defaults to sibling columns when the user commits the
    // first value into a completely-empty row.  Registered via addHook (not
    // updateSettings) so it survives subsequent updateSettings calls such as
    // enableMultiSelection().
    //
    // Why afterChange instead of afterBeginEditing + setDataAtCell:
    // HOT closes the active text editor when setDataAtCell is called while it
    // is open (even on sibling cells), discarding whatever the user has typed.
    // Calling it synchronously in afterBeginEditing swallows the first
    // character; deferring it with setTimeout(0) still fires while the editor
    // is open and swallows 1-2 chars depending on Playwright CDP round-trip
    // timing.  Using a one-shot afterChange listener guarantees setDataAtCell
    // runs only after Tab/Enter has closed the editor and committed the value.
    this.hot.addHook('afterBeginEditing', (row, col) => {
      if (!this.slots?.length) return;
      const physRow = this.hot.toPhysicalRow(row);
      const isRowEmpty = this.slots.every((_, c) => {
        const v = this.hot.getSourceDataAtCell(physRow, c);
        return v === null || v === undefined || v === '';
      });
      if (!isRowEmpty) return;

      // One-shot afterChange listener: fires once the first user-driven edit
      // on this row is committed, then fills remaining empty siblings.
      const applyDefaults = (changes, source) => {
        if (!changes) return;
        if (['loadData', 'updateData', 'upload', 'add_row',
             'validation_revert', 'cascade_rename'].includes(source)) return;
        if (!changes.some(([r]) => r === row)) return;
        this.hot.removeHook('afterChange', applyDefaults);
        const defaults = [];
        for (let c = 0; c < this.slots.length; c++) {
          if (c === col) continue;
          const v = this.hot.getSourceDataAtCell(physRow, c);
          if (v !== null && v !== undefined && v !== '') continue;
          const val = this._evaluateIfAbsent(this.slots[c]?.ifabsent);
          if (val !== null) defaults.push([row, c, val]);
        }
        if (defaults.length) this.hot.setDataAtCell(defaults, 'add_row');
      };
      this.hot.addHook('afterChange', applyDefaults);
    });

    // Robot mode: after any loadData call, ensure row 0 contains the ROBOT
    // directive values from slot 'robot' annotations.
    // The self-referential enum is NOT rebuilt here — schema.yaml ships with
    // correct OWL-derived permissible_values and those are maintained via
    // targeted CRUD updates (afterChange / afterRemoveRow) rather than a
    // full table scan.
    this.hot.addHook('afterLoadData', () => {
      // Guard prevents infinite recursion when _ensureRobotRow calls loadData
      // for hidden tabs.
      if (this._application === 'robot' && !this._robotRowIniting) {
        this._ensureRobotRow();
      }
    });

    // When rows are inserted or deleted, physical row indices in invalid_cells
    // no longer match the grid, so clear them.  The user will need to re-validate.
    this.hot.addHook('afterCreateRow', () => { self.invalid_cells = {}; });
    this.hot.addHook('afterRemoveRow', () => { self.invalid_cells = {}; });

    // Self-referential enum: apply targeted CRUD updates to permissible_values
    // whenever a cell that contributes to that enum is edited.
    //
    // labelCol  change → add / rename / delete the enum entry.
    //   Rename also cascade-updates the parent column for every row that
    //   stored the old label as its parent value.
    // ontIdCol  change → update meaning on the entry for the current row.
    // parentCol change → update is_a   on the entry for the current row.
    //
    // source '_selfRefCascade' is the tag used for the cascade parent-rename
    // writes so that this hook ignores its own follow-on changes.
    this.hot.addHook('afterChange', (changes, source) => {
      if (!this._selfRefEnum || !changes) return;
      if (source === 'robot_init' || source === '_selfRefCascade') return;

      const { enumName, labelColIndex, ontIdColIndex, isAColIndex, parentSlotIndex } =
        this._selfRefEnum;
      const pv = this.schema.enums[enumName]?.permissible_values;
      if (!pv) return;

      let dirty = false;
      const startRow = this._application === 'robot' ? 1 : 0;

      for (const change of changes) {
        if (!change) continue;
        const [row, col, oldVal, newVal] = change;
        if (row < startRow) continue;

        const oldStr = oldVal != null ? String(oldVal).trim() : '';
        const newStr = newVal != null ? String(newVal).trim() : '';

        if (col === labelColIndex) {
          if (oldStr === newStr) continue;

          if (oldStr) {
            // Remove the old key (whether renaming or clearing).
            const existing = pv[oldStr] ?? { text: oldStr };
            delete pv[oldStr];

            if (newStr) {
              // Rename: carry over all existing metadata with updated text.
              pv[newStr] = { ...existing, text: newStr };

              // Repoint any is_a that referenced the old label.
              for (const entry of Object.values(pv)) {
                if (entry.is_a === oldStr) entry.is_a = newStr;
              }

              // Cascade: update the parent column for every row whose stored
              // parent value matches the old label.
              const rowCount = this.hot.countRows();
              const cascadeWrites = [];
              for (let r = startRow; r < rowCount; r++) {
                const p = this.hot.getSourceDataAtCell(r, parentSlotIndex);
                if (p != null && String(p).trim() === oldStr) {
                  cascadeWrites.push([r, parentSlotIndex, newStr]);
                }
              }
              if (cascadeWrites.length) {
                this.hot.setDataAtCell(cascadeWrites, '_selfRefCascade');
              }
            }
            // If newStr is empty the entry is simply gone (deleted above).
          } else if (newStr) {
            // A previously empty label cell now has a value: add a new entry.
            const entry = { text: newStr };
            if (ontIdColIndex >= 0) {
              const m = this.hot.getSourceDataAtCell(row, ontIdColIndex);
              if (m != null && String(m).trim()) entry.meaning = String(m).trim();
            }
            const p = this.hot.getSourceDataAtCell(row, parentSlotIndex);
            if (p != null && String(p).trim()) entry.is_a = String(p).trim();
            if (isAColIndex >= 0) {
              const a = this.hot.getSourceDataAtCell(row, isAColIndex);
              if (a != null && String(a).trim()) entry.is_a = String(a).trim();
            }
            pv[newStr] = entry;
          }
          dirty = true;

        } else if (col === ontIdColIndex) {
          const labelVal = this.hot.getSourceDataAtCell(row, labelColIndex);
          const label = labelVal != null ? String(labelVal).trim() : '';
          if (!label) continue;
          if (!pv[label]) pv[label] = { text: label };
          if (newStr) pv[label].meaning = newStr; else delete pv[label].meaning;
          dirty = true;

        } else if (col === parentSlotIndex) {
          const labelVal = this.hot.getSourceDataAtCell(row, labelColIndex);
          const label = labelVal != null ? String(labelVal).trim() : '';
          if (!label) continue;
          if (!pv[label]) pv[label] = { text: label };
          if (newStr) pv[label].is_a = newStr; else delete pv[label].is_a;
          dirty = true;
        }
      }

      if (dirty) this._refreshSelfRefEnumSlotCache();
    });

    // Self-referential enum: when a row is removed, delete its enum entry.
    this.hot.addHook('afterRemoveRow', (index, amount) => {
      if (!this._selfRefEnum) return;
      // The rows have already been removed from source data; we can no longer
      // read the labels from HOT.  Instead, diff the current pv keys against
      // labels still present in the table to find which entries were removed.
      const { enumName, labelColIndex } = this._selfRefEnum;
      const pv = this.schema.enums[enumName]?.permissible_values;
      if (!pv) return;

      const startRow = this._application === 'robot' ? 1 : 0;
      const rowCount = this.hot.countRows();
      const presentLabels = new Set();
      for (let r = startRow; r < rowCount; r++) {
        const v = this.hot.getSourceDataAtCell(r, labelColIndex);
        if (v != null && String(v).trim()) presentLabels.add(String(v).trim());
      }
      let dirty = false;
      for (const key of Object.keys(pv)) {
        if (!presentLabels.has(key)) {
          delete pv[key];
          dirty = true;
        }
      }
      if (dirty) this._refreshSelfRefEnumSlotCache();
    });

    // This catches case where user dblclicks on column label, and just wants
    // to see help info. Without this check, column is selected first, which
    // blows away row selection.
    Handsontable.hooks.add('beforeOnCellMouseDown', function(event, coords) {
       // Check if a column header was clicked
      // closest(): the click may land on a child, e.g. the unit <span>.
      if (coords.row < 0 && event.srcElement.closest?.('.secondary-header-text')) {
        event.stopImmediatePropagation(); // Prevent default behavior and bubbling
      }
    }, this.hot);

    if (this.slots) {
      // Lazy-compute the owner prefix pattern for robot-mode read-only rows.
      // Rows whose ontology_id doesn't start with this prefix are imported terms
      // from an external ontology and should not be edited.
      let _ownerPattern = undefined; // undefined = not yet computed, null = no pattern
      const getOwnerPattern = () => {
        if (_ownerPattern !== undefined) return _ownerPattern;
        if (self._application !== 'robot') { _ownerPattern = null; return null; }
        const sch = self.context.template?.default?.schema;

        // Primary: use idrange_start annotation (e.g. 'SWO_0100000' → ^SWO_)
        const raw = getAnnotationValue(sch?.annotations, 'idrange_start');
        if (raw) {
          const m = /^(.+?)([_:])([0-9]+)$/.exec(String(raw).trim());
          if (m) {
            const esc = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            _ownerPattern = new RegExp(`^${esc}[_:]`, 'i');
            return _ownerPattern;
          }
        }

        // Fallback: dominant namespace from schema enum permissible_values meanings.
        // More reliable than class_uri when the tab's root concept is defined in an
        // external ontology (e.g. Organization.class_uri = obo:OBI_0000245 but all
        // SWO-defined organization entries use obo:SWO_).
        // Counts occurrences of each "prefix:ABBREV_" token across all enum meanings
        // and picks the most frequent one as the owner namespace.
        if (!self.container_name) return null;
        {
          const nsCounts = new Map();
          for (const enumDef of Object.values(sch?.enums ?? {})) {
            for (const pvDef of Object.values(enumDef.permissible_values ?? {})) {
              const meaning = pvDef?.meaning;
              if (!meaning) continue;
              const ci = meaning.indexOf(':');
              if (ci <= 0) continue;
              const local = meaning.slice(ci + 1);
              const lm = /^([A-Za-z][A-Za-z0-9]*)([_:])/.exec(local);
              if (!lm) continue;
              const ns = `${meaning.slice(0, ci)}:${lm[1]}${lm[2]}`;
              nsCounts.set(ns, (nsCounts.get(ns) ?? 0) + 1);
            }
          }
          if (nsCounts.size) {
            const [topNs] = [...nsCounts.entries()].sort((a, b) => b[1] - a[1])[0];
            const ci = topNs.indexOf(':');
            const esc1 = topNs.slice(0, ci).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const esc2 = topNs.slice(ci + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            _ownerPattern = new RegExp(`^${esc1}:${esc2}`, 'i');
            return _ownerPattern;
          }
        }

        _ownerPattern = null;
        return null;
      };

      const hot_settings = {
        //...hot_copy_paste_settings,
        data: data, // Enables true reset
        nestedHeaders: this.getNestedHeaders(), // Provides section / column rows.
        autoColumnSize: true, // Enable automatic column size calculation
        columns: this.getColumns(),
        colHeaders: true,
        rowHeaders: true,
        renderallrows: false,
        manualRowMove: true,
        copyPaste: true,
        outsideClickDeselects: false, // for maintaining selection between tabs
        manualColumnResize: true,
        manualRowResize: false, // Note Handsontable has a bug according to Claude: What's happening: When the context menu opens (right-click), the ManualRowResize plugin's _onContextMenu handler tries to clean up its resize-guide DOM element by calling parent.removeChild(element). But a HOT re-render (triggered by, e.g., hidden-rows plugin recalculating, or switching selection across a tab with many rows) has already detached and re-created that DOM node, so the parent no longer holds the original node reference — causing the NotFoundError. 
        //colWidths: [100], //Just fixes first column width
        minRows: 5,
        minSpareRows: 0,
        width: '100%',
        height: '100%',
        fixedRowsTop: 0,
        // Custom queryMethod extends the default substring match to also search
        // picklist display labels (not just stored _id values).  The label map
        // (_searchPicklistMap) is built by Toolbar before each search.query() call.
        search: {
          queryMethod: (queryStr, value) => {
            if (!queryStr) return false;
            const q = queryStr.toLowerCase();
            if (String(value ?? '').toLowerCase().includes(q)) return true;
            const map = this._searchPicklistMap;
            if (!map || !map.size) return false;
            // Handle both single-select and multi-select values (internal delimiter).
            return String(value ?? '').split(MULTIVALUED_DELIMITER).some(part => {
              const label = map.get(part.trim());
              return label ? label.toLowerCase().includes(q) : false;
            });
          },
        },
        fixedColumnsLeft: 1, // Future: enable control of this.
        manualColumnFreeze: true,
        // Tab and Enter always move right regardless of the "Validate by column"
        // setting.  That setting controls only Next Error direction and search
        // order — not cell navigation during normal editing.  When the user
        // arrives at an invalid cell via the Next Error button and then fixes it,
        // the afterChange / beforeKeyDown hooks trigger Next Error programmatically,
        // using the Validate-by-column direction at that point.
        tabMoves:   { row: 0, col: 1 },
        enterMoves: { row: 0, col: 1 },
        hiddenColumns: {
          copyPasteEnabled: true,
          indicators: true,
          columns: [],
        },
        filters: true,
        hiddenRows: {
          rows: [],
        },
        // Fixed row height: when enabled all rows stay at 23 px so scroll
        // position calculations (scrollViewportTo) are always accurate.
        // The checkbox default is 'checked', so this applies unless the user
        // has explicitly disabled it in Settings.
        rowHeights: $('#fixed_row_height').is(':checked') ? 23 : undefined,
        // Seeing if this fixes rapid scroll triggering error "Error: Could not find identifiable element"
        viewportRowRenderingOffset: 30,
        // Handsontable's validation is extremely slow with large datasets.
        // REEXAMINE ABOVE assumption now that setDataAtCell() problem solved.
        invalidCellClassName: '',
        licenseKey: 'non-commercial-and-evaluation',

        // observeChanges: true, // TEST THIS https://forum.handsontable.com/t/observechange-performance-considerations/3054

        // TESTING May 15, 2025         
        // Handsontable note: Directly replicating the full filter UI within the cell's right-click context menu is not a standard feature and would require significant custom development.
        dropdownMenu: ['filter_by_condition', 'filter_by_value', 'filter_action_bar'],

        // https://handsontable.com/docs/javascript-data-grid/context-menu/
        contextMenu: {
          items: {
            remove_row: {
              name() { return i18next.t('context-menu-remove-rows'); },
              async callback() {
                await self.removeSelectedRows();
              },
            },
            row_above: {
              name() { return i18next.t('context-menu-insert-row-above'); },
              callback () {
                // Ensuring that rows inserted into foreign-key dependent tables
                // take in the appropriate focused foreign-key values on creation.
                self.addRows('insert_row_above', 1, self.hot.getSelected()[0][0]);
              },
            },
            row_below: {
              name() { return i18next.t('context-menu-insert-row-below'); },
              callback() {
                // As above.  self.hot.toPhysicalRow()
                self.addRows(
                  'insert_row_above',
                  1, parseInt(self.hot.getSelected()[0][0]) + 1
                );
              },
            },
            'hsep1': '---------',
            load_schema: {
              name() { return i18next.t('context-menu-load-schema'); },
              hidden() {
                return self.template_name != 'Schema';
              },
              callback() {
                if (self.context.schemaEditor && !self.context.schemaEditor.schemaRowFreeForLoad()) return;
                $('#schema_upload').click();
              }
            },
            save_schema: {
              name() { return i18next.t('context-menu-save-schema'); },
              hidden() {
                return self.template_name != 'Schema';
              },
              callback() {self.context.schemaEditor.saveSchema()}
            },
            preview_schema: {
              name() { return i18next.t('context-menu-demo'); },
              hidden() {
                return self.template_name != 'Schema';
              },
              callback() { self.context.schemaEditor.demoSchema(); }
            },
            copy_to_schema: {
              name() { return i18next.t('context-menu-copy-to-schema'); },
              hidden() {
                const schema = self.context.dhs.Schema;
                return schema?.schema.name !== "DH_LinkML";
              },
              callback() {
                self.context.schemaEditor.openCopyToSchemaModal(self);
              }
            },
            // FUTURE Implementation
            // Issue is that this doesn't freeze the column user is on.  It 
            // freezes the first unfrozen column to left.  
            // Possibly switching to reference columns by name might fix.
            /*
            freeze_column: {

              name: 'freeze column'
            },
            unfreeze_column: {
              name: 'unfreeze column'
            },
            */

            /* Issue: Handsontable doesn't provide filter menu via cell 
             * like it does on column header. Only predefined filters 
             * can be triggered here.
            filter_by_condition etc.: {
              name: 'Filter by condition',
            }
            */

            reset_filter: {
              name() { return i18next.t('context-menu-reset-filter'); },
              disabled() {
                const filtersPlugin = self.hot.getPlugin('filters');
                const filters = filtersPlugin.exportConditions();
                return (filters.length === 0);
              },
              callback() {
                const filtersPlugin = self.hot.getPlugin('filters');
                filtersPlugin.clearConditions();
                filtersPlugin.filter();
              }
            },
            'hsep3': '---------',
            translations: {
              name() { return i18next.t('context-menu-translations'); },
              hidden() {
                const schema = self.context.dhs.Schema; 
                // Hide if not in schema editor.
                if (schema?.schema.name !== "DH_LinkML") return true;
              },
              disabled() {
                const schema = self.context.dhs.Schema; 
                // Hide if not in schema editor.
                if (schema?.schema.name !== "DH_LinkML") return true;
                // Hide if not translation fields.
                if (!(self.template_name in self.context.schemaEditor.TRANSLATABLE)) return true;
                // Hide if no locales.
                // Prefer HOT's live selection (accurate after display-mode filter
                // changes visual indices); fall back to cached current_selection.
                const _sel = schema.hot.getSelected();
                const current_row = _sel?.length ? _sel[0][0] : schema.current_selection[0];
                if (current_row === null || current_row === undefined || current_row < 0
                    || current_row >= schema.hot.countRows())
                  return true;
                const locales = schema.hot.getCellMeta(current_row, 0).locales;
                return !locales;
              },
              callback() {self.context.schemaEditor.translationForm(self)}
            },
          }
        },
        // FIXING ISSUE WHERE HIGHLIGHTED FIELDS AREN'T IN GOOD SHAPE AFTER SORTING.
        afterColumnSort: function () {
        //  if (self.schema.name === 'DH_LinkML' && self.template_name === 'Slot') {
        //    // Somehow on first call the this.context.dhs doesnt exist yet, so passing self.
        //    self.schemaSlotClassView(self); 
        //  }
        },

        afterFilter: function () {
          // column: 0, conditions: ('cancogen_covid-19', "eq", [], operation: "conjunction"

        },
        //beforePaste:
        //afterPaste:

        /**
         * Before carrying out user-specificed changes to one or more cells,
         * validate changes to prevent:
         * - any unique (key) column slot from getting a duplicate.
         * - any unique_key slot combination from getting a duplicate.
         * - any other table's foreign key relations from being compromised.
         *   - includes catching unintended deletions or updates.
         * Also check to see if changes should trigger other rules.
         *
         * One assumption: no functioning primary/foreign key slot can have
         * null values.
         * beforeChange source: https://handsontable.com/docs/8.1.0/tutorial-using-callbacks.html#page-source-definition
         *
         * Note: on fresh load of data - including empty dataset with default
         * # rows, this event can be triggered "silently" on update of fields likedata
         * empty provenance field.
         * @param {Array} grid_changes array of [row, column, old value (incl. undefined), new value (incl. null)].
         * @param {String} action can be CopyPaste.paste, multiselect_change, ... thisChange
         */
        beforeChange: function (grid_changes, action) {
          // Ignore addition of new records to table. 
          //ISSUE: prevalidate fires on some things?
          // "multiselect_change" occurs at moment when user clicks on column header.
          if (['add_row','upload','prevalidate','multiselect','batch_updates',
               'cascade_confirm','locale_confirm','robot_init'].includes(action))
            return; // Allow whatever was going to happen.
          if (!grid_changes) return; // Is this ever the case?

          // Robot mode: data row 0 is a read-only ROBOT directive row.
          // Null out any user-driven changes that target row 0.
          if (self._application === 'robot') {
            for (let i = 0; i < grid_changes.length; i++) {
              if (grid_changes[i] && grid_changes[i][0] === 0) {
                grid_changes[i] = null;
              }
            }
          }

          // Self-referential enum: block parent selections that would create a cycle
          // (term is own parent, or term is a descendant of the proposed parent).
          if (self._selfRefEnum) {
            const { labelColIndex, parentSlotIndex } = self._selfRefEnum;
            for (let i = 0; i < grid_changes.length; i++) {
              const change = grid_changes[i];
              if (!change) continue;
              const [row, col, , newVal] = change;
              if (col !== parentSlotIndex) continue;
              if (!newVal) continue; // clearing parent is always allowed
              const rawLabel = self.hot.getSourceDataAtCell(row, labelColIndex);
              const termLabel = rawLabel != null ? String(rawLabel).trim() : '';
              if (!termLabel) continue;
              if (self._wouldCreateCycle(termLabel, String(newVal).trim())) {
                grid_changes[i] = null;
                console.warn(`[selfRefEnum] Blocked circular parent: "${newVal}" is a descendant of or equal to "${termLabel}"`);
              }
            }
          }
          console.log('beforeChange', grid_changes, action);


          /* TRICKY CASE: for tables depending on some other table for their
           * primary keys, grid_changes might involve "CopyPaste.paste" action
           * onto other columns which cause new rows to be added at bottom
           * with empty values in read-only primary key fields. Need to extend
           * change list in this case to include insertion of primary key(s).
           */

          /* Cut & paste can include 2 or more
           * changes in different columns on a row, or on multiple rows, so we
           * need to validate 1 row at a time. Row_changes data structure enables
           * this.
           */
          let row_changes = self.getRowChanges(grid_changes);
          console.log("row_changes", row_changes);

          // Validate each row of changes
          for (const row in row_changes) {
            let changes = row_changes[row];

            /* TEST for change in Schema in_language
             * If new languages added or deleted, prompt to confirm.
             */
            if (self.context.schemaEditor && self.template_name === 'Schema' 
              && 'locales' in changes) {
              return self.context.schemaEditor.setLocales(changes, grid_changes, self.hot);
            };

            /* TEST FOR DUPLICATE IN IDENTIFIER SLOT
             * Change request cancelled (sudden death) if user tries to change
             * an identifier (unique key) value but this would result in a
             * duplicate key. This isn't necessarily the same as a .unique_keys
             * slot, so we lead with a check on this.
             */
            for (const slot_name in changes) {
              let change = changes[slot_name];
              if (change.slot.identifier == true && change.value != null) {
                // Look for collision with an existing row's column value.
                // Change hasn't been implemented yet so we won't run into
                // change's row.
                let search_row = self.context.crudFindRowByKeyVals(self, {
                  [slot_name]: change.value,
                });
                if (search_row !== false && search_row != row) {
                  dhAlert(
                    `Skipping change on row ${
                      parseInt(row) + 1
                    } because this would create a duplicate key! Check:\n\n * [${slot_name}] change to "${
                      change.value
                    }"\n`
                  );
                  return false;
                }
              }
            }

            /* TEST FOR CHANGE TO UNIQUE_KEY
             * Similar to a class's identifier slot(s), if a class has a
             * unique_key with >=1 slot then multiple changes to key must be
             * tested for duplicates as well as multiple possible impacts on
             * dependent tables.
             *
             * NOTE: user can be updating one field of a primary key; neets to
             * be able to edit it in incomplete form.
             *
             * NOTE: If user clears out a value in one slot of a unique_key
             * - This case is handled below in TEST FOR CHANGE TO
             * DEPENDENT TABLE. Turning a component of a unique key into null
             * in itself doesn't necessarily trigger anything other than a
             * validation error on that construct when user presses "Validate".
             * Note: Validator.js validate() also has step for applying the
             * doUniquenessValidation() method on unique_key_slots.
             *
             * Determine if change(s) contribute to a complete unique_key, and
             * if so test if there's a duplication of that key. If key slot data
             * entry is unfinished, then no need to throw error.
             * Requires that we iterate through class's unique_keys list,
             * seeing if any new column (changes[0]) value (changes[3]) pertains
             * to one. If so, test to see if key has a value.  If no value,
             * then skip key, otherwise test new key uniqueness.
             *
             * However, any field being used as the target of a foreign key of
             * another table, if it had a value and that changes, leaving no
             * other key with the same value that foreign table key could use
             * in its place, necessitates a cancel of that operation.  ???????
             *
             * Only route to making a change to a unique key is in the
             * "change_primary_key" right-click menu option above.
             *
             * Assumption, if user hasn't changed an existing unique_key, then
             * no need to test it for duplicate. Let general validation button
             * handle that case.
             *
             *  [class]: {
             *    "unique_keys": {
             *      "grdisample_id": {
             *        "unique_key_name": "grdisample_id",
             *        "unique_key_slots": [
             *          "sample_collector_sample_id"
             *        ],
             *
             * ISSUE: currently can set a key field to blank.  PROBABLY block that.
             */

            // Examine each unique_key
            for (let key_name in self.template.unique_keys) {
              // Determine if key has a full set of values (complete=true)
              let [complete, changed, keyVals, change_log] =
                self.context.crudHasCompleteUniqueKey(self, row, key_name, changes);
              if (complete && changed) {
                // Here we have complete unique_keys entry to test for duplication
                let duplicate_row = self.context.crudFindRowByKeyVals(
                  self,
                  keyVals
                );
                // There is a matching row so fail this action.
                if (duplicate_row && duplicate_row != row) {
                  dhAlert(
                    `Your change cannot be completed because it would lead to a primary key [${key_name}] duplicate on row ${
                      parseInt(row) + 1
                    }! Check:\n\n ${change_log}`
                  );
                  return false;
                }
                // Full changed unique_key here, and no duplicates, so on its
                // own this is ok.  Dependent table record test below will
                // prompt user if any implications to dependent records.
              }
            }

            // GUARD: block clearing a target-slot value.
            // Emptying a field that child tables reference as a FK would
            // orphan those records.  Reject before reaching the cascade dialog.
            for (const slot_name in changes) {
              const change = changes[slot_name];
              const newEmpty = change.value === null || change.value === undefined
                || String(change.value).trim() === '';
              const wasSet  = change.old_value !== null && change.old_value !== undefined
                && String(change.old_value).trim() !== '';
              if (newEmpty && wasSet
                  && self.context.relations?.[self.template_name]?.target_slots?.[slot_name]) {
                dhAlert(
                  `"${slot_name}" on row ${parseInt(row) + 1} cannot be cleared ` +
                  `because other records reference it as a foreign key.\n\n` +
                  `To remove the record entirely, delete the whole row.`
                );
                return false;
              }
            }

            // UPDATE CASE: TEST FOR CHANGE TO DEPENDENT TABLE FOREIGN KEY(S)
            // NOTE: if primary key change accepted below after prompt, then
            // data change involked here is to dependent table data, and this
            // happens in advance of root table key changes.
            const change_prelude = `Your key change on ${self.template_name} row ${parseInt(row) + 1} would also change existing dependent table records, and this cannot be undone. Do you want to continue?  Check:\n`;

            let [change_report, change_message] = self.getChangeReport(self.template_name, true, changes);

            //console.log("change report", change_report, change_message);
            //console.log("relations", self.context.relations)
            // Show async confirm before cascading subordinate changes.
            // Block the change now; re-apply via setDataAtCell if confirmed.
            if (change_message) {
              dhConfirm(change_prelude + change_message).then((confirmed) => {
                if (confirmed) {
                  // Apply cascade to dependent tables first.
                  for (let [dependent_name, dependent_obj] of Object.entries(change_report)) {
                    if (dependent_name != self.template_name) {
                      if (dependent_obj.rows?.length) {
                        let dependent_dh = self.context.dhs[dependent_name];
                        self.hot.suspendExecution();
                        dependent_dh.hot.batchRender(() => {
                          for (let dep_row of dependent_obj.rows) {
                            Object.entries(dependent_obj.key_changed_vals).forEach(([dep_slot, dep_value]) => {
                              let dep_col = dependent_dh.slot_name_to_column[dep_slot];
                              dependent_dh.hot.setSourceDataAtCell(dep_row, dep_col, dep_value);
                            });
                          }
                        });
                        self.hot.resumeExecution();
                      }
                    }
                  }
                  // Re-apply original changes; cascade is done so beforeChange
                  // will skip the confirm (action === 'cascade_confirm').
                  self.hot.setDataAtCell(
                    grid_changes.map(([row, col, , newValue]) => [row, col, newValue]),
                    'cascade_confirm'
                  );
                }
              });
              return false; // block the change pending user response
            }

          } // end of row in row_change

          let triggered_changes = [];
          for (const change of grid_changes) {
            if (!change) continue; // null entries signal a cancelled change
            // When a change in one field triggers a change in another field.
            // Check field change rules
            self.fieldChangeRules(change, self.slots, triggered_changes);
          }
          // Add any indirect field changes onto end of existing changes.
          if (triggered_changes) {
            grid_changes.push(...triggered_changes);
          }
          //return false; will cancel this, yielding no changes.
        },

        // If a change is carried out in the grid but user doesn't
        // change selection, e.g. just edits 1 cell content, then
        // an afterSelection isn't triggered. THEREFORE we have to
        // trigger a crudCalculateDependentKeys() call here.
        // action e.g. edit, updateData, CopyPaste.paste
        afterChange: function (grid_changes, action) {
          if (['upload','updateData','batch_updates'].includes(action)) {
            // This is being called for every cell change in an 'upload'
            // Note: 'CopyPaste.paste' is intentionally NOT skipped here —
            // paste may introduce duplicate keys, so crudCalculateDependentKeys
            // must still run. Users click Validate for full error highlighting.
            return;
          }

          // Trigger only if change to some key slot child needs.
          if (grid_changes) {
            let row_changes = self.getRowChanges(grid_changes);
            console.log("afterChange()", row_changes, self.hasRowKeyChange(self.template_name, row_changes))
            if (self.hasRowKeyChange(self.template_name, row_changes)) {
              self.context.crudCalculateDependentKeys(self.template_name);
              // If in schema editor mode, update or insert to name field (a
              // key field) of class, slot or enum (should cause update in
              // compiled enums and slot flatVocabularies.
            }

            // Re-validate rows that already have errors so cell styling stays in
            // sync without a full re-validate.  If Tab was pressed, also
            // revalidate the edited row even if it had no prior errors — that
            // lets us catch a valid cell that just became invalid.
            // Note: uniqueness / identifier duplicate errors are NOT updated
            // here; they remain stale until the next full validate() call.
            const tabWasPressed = self._tabKeyPressed;
            self._tabKeyPressed = false;
            const rowsToRevalidate = new Set();
            const prevInvalidChangedCells = [];
            let tabChangedCell = null; // first changed cell when Tab was pressed
            for (const [vRow, col] of grid_changes) {
              const physRow = self.hot.toPhysicalRow(vRow);
              if (physRow == null) continue;
              if (tabWasPressed && tabChangedCell == null) {
                tabChangedCell = { physRow, col };
              }
              if (self.invalid_cells[physRow]) {
                rowsToRevalidate.add(physRow);
                if (self.invalid_cells[physRow][col] !== undefined) {
                  prevInvalidChangedCells.push({ physRow, col });
                }
              }
            }
            // If Tab was pressed on a row not already queued, add it so we can
            // detect a valid→invalid transition on the edited cell.
            if (tabWasPressed && tabChangedCell && !rowsToRevalidate.has(tabChangedCell.physRow)) {
              rowsToRevalidate.add(tabChangedCell.physRow);
            }
            if (rowsToRevalidate.size > 0) {
              const data = self.hot.getData();
              for (const physRow of rowsToRevalidate) {
                const vRow = self.hot.toVisualRow(physRow);
                if (vRow == null) continue;
                // In robot mode, visual row 0 is ROBOT directives — never validate it.
                if (self._application === 'robot' && vRow === 0) continue;
                const rowErrors = self.validator.validateRow(data, self.slot_names, vRow);
                if (Object.keys(rowErrors).length === 0) {
                  delete self.invalid_cells[physRow];
                } else {
                  self.invalid_cells[physRow] = rowErrors;
                }
              }
              self.hot.render();
              // Refresh the floating status bar for the currently focused cell,
              // in case it was one of the re-validated cells.
              self._updateStatusBar();
              // If all errors on this tab are now resolved, restore tab styling and buttons.
              if (Object.keys(self.invalid_cells).length === 0) {
                $(`#tab-bar-${self.template_name} > a`).removeClass('tab-has-errors');
                $('#next-error-button').hide();
                // Only show "No errors" if the user actually fixed a previously
                // invalid cell — not when editing a cell that was already valid.
                if (prevInvalidChangedCells.length > 0) {
                  $('#no-error-button').show().delay(5000).fadeOut('slow');
                }
              }
              // Track cells that became valid (for picker/dropdown Tab navigation in beforeKeyDown).
              const firstFixed = prevInvalidChangedCells.find(
                ({ physRow, col }) => !self.invalid_cells[physRow]?.[col]
              );
              if (firstFixed) self._cellJustFixed = firstFixed;

              // Tab navigation after editing:
              //   cell now invalid (was valid or invalid) → return to it
              //   cell was invalid, now valid, other errors remain, AND user arrived
              //     here via the Next Error button → go to Next Error
              //   all other cases → HOT's tabMoves/enterMoves stand (move right)
              if (tabWasPressed && tabChangedCell) {
                const { physRow, col } = tabChangedCell;
                const nowInvalid = self.invalid_cells[physRow]?.[col] !== undefined;
                if (nowInvalid) {
                  setTimeout(() => {
                    const vRow = self.hot.toVisualRow(physRow);
                    if (vRow != null) self.hot.selectCell(vRow, col);
                  }, 0);
                } else if (prevInvalidChangedCells.length > 0
                    && Object.keys(self.invalid_cells).length > 0
                    && self._navigatedViaNextError) {
                  // Was invalid, now valid, more errors remain, and we got here via
                  // Next Error → jump to the next error (direction per validate_by_column).
                  self._navigatedViaNextError = false; // consumed; locateNextError re-sets it
                  setTimeout(() => {
                    const vRow = self.hot.toVisualRow(physRow);
                    if (vRow != null) {
                      self.hot.selectCell(vRow, col);
                      $('#next-error-button').trigger('click');
                    }
                  }, 0);
                }
                // else: normal edit (or manually-navigated invalid cell) — HOT's
                // tabMoves / enterMoves stand (move right).
              }
            }
          }
        },

        /*
         * Test if user-focused row has changed.  If so, then possibly
         * foreign key values that make up some dependent table's record(s)
         * have changed, so that table's view should be refreshed. Dependent
         * tables determine what parent foreign key values they need to filter view by.
         * This event is not directly involved in row content change.
         *
         * As well, refresh schema menus if selected schema has changed.
         * col can == -1 for entire row selection; row can == -1 or -2 for 
         * header row selection
         */
        // https://handsontable.com/docs/javascript-data-grid/api/hooks/#afterselection
        afterSelectionEnd: (row, column, row2, column2, _selectionLayerLevel, _action) => {

          //console.log("afterSelectionEnd",self.schema, row, column, row2, column2, _selectionLayerLevel)

          /* This is getting triggered twice. Trap and exit.
           * Claude explanation:  Not DOM event bubbling — Handsontable's hook system is internal, entirely separate from the DOM event system. The double-fire is caused by Handsontable's own plugin system re-triggering the selection hook as a side effect of the work done inside the handler.

          The causal chain:
          1. User clicks a cell → Handsontable fires afterSelectionEnd
          2. Handler detects a row change → calls crudCalculateDependentKeys
          3. That leads (through refreshTabDisplay) to tabFilter on dependent DH instances
          4. tabFilter calls, in sequence:
            - filtersPlugin.clearConditions() — clears any active filter conditions
            - hiddenRowsPlugin.showRows(shown) / hideRows(hidden) — changes the visible row set
            - dh.hot.resumeExecution() — flushes all queued plugin operations at once
            - dh.render() — redraws the table
          The resumeExecution() flush is what causes it. When Handsontable flushes queued operations after hiding/showing rows, it internally re-validates and re-applies the current selection
          to account for the fact that visual row indices may have shifted. That re-validation fires afterSelectionEnd again on the same instance with identical coordinates — same row, column,row2, column2.
          The suspendExecution() / resumeExecution() pattern is recommended by Handsontable for batching plugin operations, but it comes with the side effect that the selection hooks can re-fire during the flush. It is specifically not the filtersPlugin.clearConditions() call alone, nor the hide/show calls alone — it's the combination flushed together via
          resumeExecution().

          The deduplication guard in the handler (current_selection coordinate comparison → early return) is the correct way to handle this. It's a well-known Handsontable quirk with the
          HiddenRows + Filters plugin combination.
          */
          if (row === self.current_selection[0]
            && column === self.current_selection[1]
            && row2 === self.current_selection[2]
            && column2 === self.current_selection[3]
          ) {
            //console.log('Double event: afterSelectionEnd', row, column, row2, column2, _selectionLayerLevel, _action)
            return false
          }
          // A genuine user-initiated selection change: clear the "arrived via Next
          // Error" flag so that Tab on this cell uses normal right-movement rather
          // than triggering the next-error jump.  _suppressClearNavFlag is set by
          // locateNextError() around its own programmatic selectCell() call so that
          // its navigation does not clear the flag it is about to set.
          if (!self._suppressClearNavFlag) {
            self._navigatedViaNextError = false;
          }
          // If the user clicked away from a just-fixed picker/dropdown cell without
          // pressing Tab, discard the flag so it doesn't linger.
          if (self._cellJustFixed) {
            const physRow = self.hot.toPhysicalRow(row);
            if (physRow !== self._cellJustFixed.physRow || column !== self._cellJustFixed.col) {
              self._cellJustFixed = null;
            }
          }
          // ORDER IS IMPORTANT HERE. Must calculate row_change, column_change,
          // and then set current_selection so crudCalculateDependentKeys() can get
          // the right possibly NEW schema_id !!!
          // self.current_selection[0] === null || 
          // self.current_selection[1] === null || 
          const row_change = !(self.current_selection[0] === row);
          self.current_selection = [row, column, row2, column2];
          if (column < 0) column = 0;
          if (row < 0) row = 0;

          // FUTURE Efficiency: test for change in dependent key value across
          // rows, if none, skip this.
          // Skip when "Display: All records" is active — no dependent filtering
          // should happen and tabs must remain enabled.
          if (row_change && $('input[name="display-main-type"]:checked').val() !== 'all') { // primary_key slot cell value change case handled in afterChange() event above.
            self.context.crudCalculateDependentKeys(self.template_name);
          }

          // - See if sidebar info is required for top column click.
          if (this.helpSidebar) {
            if (column > -1) {
              const field = self.slots[column];
              const helpContent = self.getComment(field);
              self.helpSidebar.setContent(helpContent);
            } else self.helpSidebar.close();
          }

          // Show a floating tooltip above the focused cell when it is invalid.
          // Deferred one animation frame so that:
          //   (a) HOT has finished re-rendering the cell's DOM element (getCell()
          //       returns null when the row hasn't been painted yet, e.g. row 0
          //       after scrolling up via Next Error), and
          //   (b) any afterScrollVertically/Horizontally hide-events have already
          //       fired synchronously, so we show last and win.
          requestAnimationFrame(() => self._updateStatusBar());

          // Horizontal-scroll correction for keyboard navigation (Enter, Tab, arrows).
          // HOT natively scrolls to keep the newly selected cell visible, but this
          // can cause jarring horizontal drift when the cell is already well within
          // the left portion of the unfrozen viewport.  The rule:
          //   • Cell in the LEFT  half of the unfrozen viewport → restore the
          //     pre-keypress scrollLeft (no horizontal movement).
          //   • Cell in the RIGHT half                          → centre the cell
          //     horizontally in the unfrozen viewport.
          if (self._preNavScrollLeft != null) {
            const _savedScroll = self._preNavScrollLeft;
            self._preNavScrollLeft = null;
            const _col = column, _row = row;
            requestAnimationFrame(() => {
              const wt = self.hot.rootElement?.querySelector('.wtHolder');
              if (!wt) return;
              const frozenPane   = self.hot.rootElement?.querySelector('.ht_clone_left');
              const frozenWidth  = frozenPane?.offsetWidth ?? 0;
              const viewportW    = wt.clientWidth - frozenWidth;
              const cellEl       = self.hot.getCell(_row, _col);
              if (!cellEl) return;
              const holderRect   = wt.getBoundingClientRect();
              const cellRect     = cellEl.getBoundingClientRect();
              const cellRelLeft  = cellRect.left - holderRect.left - frozenWidth;
              if (cellRelLeft < viewportW / 2) {
                // Left half — undo any horizontal drift caused by HOT's native scroll.
                wt.scrollLeft = _savedScroll;
              } else {
                // Right half — centre the cell horizontally.
                wt.scrollLeft = Math.max(
                  0,
                  wt.scrollLeft + cellRelLeft + cellRect.width / 2 - viewportW / 2
                );
              }
            });
          }

          return true;
        },

        // Detect Tab for Tab-to-next-error navigation. Two cases:
        //  1. Editor open (text/numeric/etc): set flag, afterChange handles navigation.
        //  2. Editor already closed (picker/dropdown committed its value, cursor still
        //     on the same cell): if that cell was just fixed, refocus + Next Error.
        beforeKeyDown: (e) => {
          // Save the horizontal scroll position before any navigation key is
          // processed.  afterSelectionEnd uses this to decide whether to undo
          // HOT's native scroll (cell in left half) or centre the cell (right half).
          if (['Enter','Tab','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
            const _wt = self.hot.rootElement?.querySelector('.wtHolder');
            self._preNavScrollLeft = _wt ? _wt.scrollLeft : null;
          }

          // Ctrl+N / Cmd+N — scroll right to the first column of the next section.
          // Shift+Ctrl+N / Shift+Cmd+N — scroll left to the first column of the previous section.
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const sel = self.hot.getSelected()?.[0];
            if (sel) {
              const currentCol = sel[1];
              // Build an ordered list of each section's start column index.
              let colPtr = 0;
              const sectionStarts = self.sections.map((section) => {
                const start = colPtr;
                colPtr += section.children.length;
                return start;
              });
              const targetCol = e.shiftKey
                // Previous: largest section start that is strictly less than currentCol.
                ? sectionStarts.filter((s) => s < currentCol).at(-1)
                // Next: smallest section start that is strictly greater than currentCol.
                : sectionStarts.find((s) => s > currentCol);
              if (targetCol !== undefined) {
                const row = Math.max(sel[0], 0);
                // Select without auto-scroll (scrollToCell=false), then
                // scroll explicitly with snapToRight=false so the target
                // column lands at the left edge of the viewport.
                self.hot.selectCell(row, targetCol, row, targetCol, false);
                self.hot.scrollViewportTo(row, targetCol, false, false);
              }
            }
            return;
          }

          if (e.key !== 'Tab') return;
          if (self.hot.getActiveEditor()?.isOpened()) {
            // Case 1: afterChange will fire with the committed value and navigate.
            self._tabKeyPressed = true;
          } else if (self._cellJustFixed && Object.keys(self.invalid_cells).length > 0
              && self._navigatedViaNextError) {
            // Case 2: picker/dropdown already closed, the fixed cell was reached via
            // Next Error → re-select it and jump to the next error.
            const sel = self.hot.getSelected()?.[0];
            if (sel) {
              const physRow = self.hot.toPhysicalRow(sel[0]);
              if (physRow === self._cellJustFixed.physRow && sel[1] === self._cellJustFixed.col) {
                const { physRow: fPhysRow, col: fCol } = self._cellJustFixed;
                self._cellJustFixed = null;
                self._navigatedViaNextError = false; // consumed; locateNextError re-sets it
                setTimeout(() => {
                  const vRow = self.hot.toVisualRow(fPhysRow);
                  if (vRow != null) {
                    self.hot.selectCell(vRow, fCol);
                    $('#next-error-button').trigger('click');
                  }
                }, 0);
              }
            }
          }
        },

        // Commit drag-and-drop row reordering into the underlying source data.
        // manualRowMove only updates the visual→physical index mapping; calling
        // loadData with the rows read in visual order resets the mapper so
        // physical order matches what the user sees.

        // HOT 15 passes movedRows as [] in afterRowMove, but populates it
        // correctly in beforeRowMove. Capture the count here for use below.
        beforeRowMove: (movedRows) => {
          self._pendingMoveCount = movedRows.length;
        },

        afterRowMove: (movedRows, finalIndex, dropIndex, movePossible, orderChanged) => {
          if (!orderChanged) return;
          const numMoved = self._pendingMoveCount || 1;
          // getData() returns the current visual-order rows as plain arrays,
          // avoiding HOT-internal wrapper objects from getSourceDataAtRow.
          const reordered = self.hot.getData();
          self.invalid_cells = {}; // physical row indices will reset; stale cache must be cleared
          // Capture scroll position before loadData resets it. Row count and
          // heights are unchanged (reorder only), so the same scrollTop pixel
          // value restores the same visual position after the reload.
          const wtHolder = self.hot.rootElement?.querySelector('.wtHolder');
          const scrollTop = wtHolder?.scrollTop ?? 0;
          self.hot.loadData(reordered);
          // loadData() resets the hiddenRows plugin, revealing all rows.
          // In "Records by selected key" mode, re-apply the tab filter so only
          // rows matching the current key selection remain visible.
          // In "All records" mode all rows were already visible, so no re-apply
          // is needed (and doing so would trigger unwanted cross-tab side effects).
          if (($('input[name="display-main-type"]:checked').val() ?? '') !== 'all') {
            self.context?.refreshTabDisplay();
          }
          setTimeout(() => {
            if (wtHolder) wtHolder.scrollTop = scrollTop;
            // Re-select exactly the moved rows without auto-scrolling the
            // viewport (selectCell's 5th arg false = no scroll-to-cell).
            const lastCol = Math.max(0, self.hot.countCols() - 1);
            self.hot.selectCell(finalIndex, 0, finalIndex + numMoved - 1, lastCol, false);
          }, 0);
        },

        // Hide the validation status bar while scrolling — repositioning it
        // on every scroll event is unreliable near the header and footer edges.
        // It reappears on the next cell selection (afterSelectionEnd).
        afterScrollHorizontally: () => { const bar = document.getElementById('validation-status-bar'); if (bar) bar.style.display = 'none'; },
        afterScrollVertically:   () => { const bar = document.getElementById('validation-status-bar'); if (bar) bar.style.display = 'none'; },

        // Single-click-to-open for key-value-list (single-select dropdown) cells.
        // First click selects the cell; a click on the already-selected cell opens
        // the editor immediately, without requiring a double-click.
        // _singleClickPreCell captures the HOT selection *before* each mousedown so
        // we can tell whether the user clicked on a cell that was already focused.
        beforeOnCellMouseDown: (event, coords) => {
          if (coords.row < 0 || coords.col < 0 || event.button !== 0) {
            self._singleClickPreCell = null;
            return;
          }
          const sel = self.hot.getSelected();
          self._singleClickPreCell = sel ? { row: sel[0][0], col: sel[0][1] } : null;
        },

        afterOnCellMouseDown: (event, coords) => {
          if (coords.row < 0 || coords.col < 0 || event.button !== 0) return;
          if (event.shiftKey || event.ctrlKey || event.metaKey) return;
          const pre = self._singleClickPreCell;
          if (!pre || pre.row !== coords.row || pre.col !== coords.col) return;
          const meta = self.hot.getCellMeta(coords.row, coords.col);
          if (meta.type !== 'key-value-list'
              && meta.meta?.datatype !== 'multivalued'
              && meta.type !== 'dh.date'
              && meta.type !== 'dh.datetime'
              && meta.type !== 'dh.time') return;
          if (!self.hot.getActiveEditor()?.isOpened()) {
            // Pass null (not '') so BaseEditor.beginEditing() falls through to
            // stringify(originalValue) and sets the TEXTAREA to the current cell
            // value.  Passing '' satisfies typeof==='string' and resets the
            // TEXTAREA to empty, causing getValue() to return '' on click-away
            // and silently clearing the cell.
            self.hot._getEditorManager()?.openEditor(null, null);
          }
        },

        // Hide the validation status bar when the cell editor opens, and size
        // the textarea to match the cell's displayed dimensions.
        afterBeginEditing: (row, col) => {
          const bar = document.getElementById('validation-status-bar');
          if (bar) bar.style.display = 'none';

          const editor = self.hot.getActiveEditor();
          if (!editor?.TEXTAREA) return;
          const cell = self.hot.getCell(row, col);
          if (!cell) return;
          const rect = cell.getBoundingClientRect();
          editor.TEXTAREA.style.boxSizing = 'border-box';
          editor.TEXTAREA.style.overflowY = 'auto';

          if (cell.classList.contains('tabFieldTd')) {
            // Clipped schema-editor cell: allow textarea to be wider than the
            // cell (capped by CSS max-width:380px), with height limited to ~5 lines.
            editor.TEXTAREA.style.minWidth = rect.width + 'px';
            editor.TEXTAREA.style.maxHeight = '5lh';
          } else {
            // Multi-line cell: match the textarea to the cell's displayed size
            // so the editing area feels continuous with what was displayed.
            editor.TEXTAREA.style.width = rect.width + 'px';
            editor.TEXTAREA.style.minWidth = rect.width + 'px';
            editor.TEXTAREA.style.height = rect.height + 'px';
          }
        },

        // Bit of a hackey way to RESTORE classes to secondary headers. They are
        // removed by Handsontable when re-rendering main table.
        afterGetColHeader: function (column, TH, headerlev) {
          // Detect the field-name header row by the .secondary-header-text
          // marker embedded in getNestedHeaders() — reliable regardless of
          // how many nested-header levels are present (e.g. robot mode has 1).
          if (!$(TH).find('.secondary-header-text').length) return;
          // Enables double-click listener for column help
          $(TH).addClass('secondary-header-cell');
          if (column > -1) {
            const field = self.slots[column];

            // field referencing
            if (field.title) {
              // create a reference as an alternative to innerText
              // although this is done due to i18n, make it independently failing
              // since another function relies on this being present
              $(TH).attr('data-ref', field.title);
            }

            // field presence — remove stale class first so toggling required↔recommended works
            $(TH).removeClass('required recommended');
            if (field.recommended) $(TH).addClass('recommended');
            else if (field.required) $(TH).addClass('required');
          }
        },

        afterRenderer: (TD, row, col) => {
          // invalid_cells is keyed by physical row; convert visual row before lookup
          // so markings survive show/hide operations without re-validating.
          const physRow = self.hot.toPhysicalRow(row);
          if (physRow != null && Object.prototype.hasOwnProperty.call(self.invalid_cells, physRow)) {
            if (Object.prototype.hasOwnProperty.call(self.invalid_cells[physRow], col)) {
              // For readOnly cells (robot-directive-cell, imported-ontology-cell),
              // still apply the invalid-cell class so errors remain visible in
              // disabled rows.  The CSS cascade ensures the validation-error
              // background overrides the silver disabled-row background.
              const msg =
                self.invalid_cells[physRow][col] === 'This field is required';
              $(TD).addClass(msg ? 'empty-invalid-cell' : 'invalid-cell');
            }
          }
        },
        // Robot mode: row 0 is the directive row (always read-only); data rows whose
        // ontology_id doesn't match the schema's idrange_start prefix are imported
        // ontology terms and should not be edited.
        cells(row, col) {
          if (self._application === 'robot' && row === 0) {
            return { readOnly: true, className: 'robot-directive-cell' };
          }
          if (row > 0) {
            const pattern = getOwnerPattern();
            if (pattern) {
              const ontIdColIdx = self.slot_name_to_column?.['ontology_id'];
              if (ontIdColIdx !== undefined && ontIdColIdx !== null) {
                const physRow = self.hot.toPhysicalRow(row);
                if (physRow != null) {
                  const idVal = String(
                    self.hot.getSourceDataAtCell(physRow, ontIdColIdx) ?? ''
                  ).trim();
                  if (idVal && !pattern.test(idVal)) {
                    return { readOnly: true, className: 'imported-ontology-cell' };
                  }
                }
              }
            }
            // Disable the parent cell for enum root rows so users cannot
            // assign a parent to the top-level concept (which would create a
            // circular hierarchy in the generated OWL).
            if (self._application === 'robot') {
              const roots = self._enumRootOntIds;
              if (roots?.size) {
                const parentColIdx = self.slot_name_to_column?.['parent'];
                if (parentColIdx !== undefined && parentColIdx !== null && col === parentColIdx) {
                  const ontIdColIdx = self.slot_name_to_column?.['ontology_id'];
                  if (ontIdColIdx !== undefined && ontIdColIdx !== null) {
                    const physRow = self.hot.toPhysicalRow(row);
                    if (physRow != null) {
                      const idVal = String(
                        self.hot.getSourceDataAtCell(physRow, ontIdColIdx) ?? ''
                      ).trim();
                      if (idVal && roots.has(idVal)) {
                        return { readOnly: true, className: 'robot-directive-cell' };
                      }
                    }
                  }
                }
              }
            }
          }
          return {};
        },
        ...this.hot_override_settings, // custom overrides from DH setup.
      };

      // DEFAULT multiColumnSorting settings which are overriden in initTab()
      hot_settings.multiColumnSorting = {
        sortEmptyCells: true, // false = empty rows at end of table regardless of sort
        indicator: true, // true = header indicator
        headerAction: true, // true = header double click sort
      }

      // Within the SchemaEditor template context, this adds settings based on
      // particular tabs, e.g. Slot Editor "Slot". It modifies hot_settings above;
      this.context.schemaEditor?.initTab(this, this.template_name, hot_settings);

      this.hot.updateSettings(hot_settings);

      this.enableMultiSelection();

      // Restore any column widths persisted from a previous session for this
      // schema + tab combination.  The schema key is already resolvable here
      // (getSchemaRef() returns the active schema for both DH and SchemaEditor
      // initial load).
      this.restoreColWidths();
    } else {
      console.warn(
        'This template had no sections and fields: ' + this.template_name
      );
    }
  }
  

  // Handsontable search extension for future use (fixed their example).
  // DH search defaults to any substring match (See hot_settings above).
  // Function below provides string exact match (incl. case sensitivity)
  searchMatchCriteria (queryStr, value) {
    return queryStr.toString() === value?.toString();
  }

  /**
   * Evaluate a LinkML `ifabsent` expression and return the string value to
   * place in a cell, or `null` if the expression is unrecognised.
   *
   * Supported syntax (https://linkml.io/linkml/schemas/slots.html#default-values):
   *   string(text)          → the literal text
   *   int(N)                → integer as string
   *   float(N.M)            → float as string
   *   True / False          → boolean literal
   *   date("YYYY-MM-DD")    → date string
   *   datetime("ISO8601")   → datetime string
   *   EnumName(choice)      → the enum choice text (CamelCase function name)
   *
   * @param {string|undefined} expr - The ifabsent expression from the slot definition.
   * @return {string|null} The default cell value, or null if not applicable.
   */
  _evaluateIfAbsent(expr) {
    if (!expr) return null;
    const s = String(expr).trim();
    let m;
    // string(text)
    m = s.match(/^string\((.+)\)$/);
    if (m) return m[1];
    // int(N)
    m = s.match(/^int\((-?\d+)\)$/);
    if (m) return m[1];
    // float(N.M)
    m = s.match(/^float\((-?\d+(?:\.\d+)?)\)$/);
    if (m) return m[1];
    // Boolean literals
    if (s === 'True') return 'True';
    if (s === 'False') return 'False';
    // date("YYYY-MM-DD")
    m = s.match(/^date\("(.+)"\)$/);
    if (m) return m[1];
    // datetime("ISO8601")
    m = s.match(/^datetime\("(.+)"\)$/);
    if (m) return m[1];
    // EnumName(choice) — CamelCase enum reference
    m = s.match(/^[A-Z][A-Za-z0-9]*\((.+)\)$/);
    if (m) return m[1];
    return null;
  }

  clearValidationResults() {
    $('#next-error-button,#no-error-button').hide();
    $('#validation-status-bar').hide();
    this.invalid_cells = {};
    this.hot.render();
  }

  /**
   * Update (or hide) the floating validation status bar for the currently
   * focused cell.  Safe to call any time; creates the DOM element on first use.
   */
  _updateStatusBar() {
    if (!document.getElementById('validation-status-bar')) {
      const el = document.createElement('div');
      el.id = 'validation-status-bar';
      document.body.appendChild(el);
    }
    const bar = document.getElementById('validation-status-bar');

    const [selRow, selCol] = this.current_selection;
    // Pass topmost=true so HOT returns the element from the highest-stacking
    // overlay — for frozen-left columns that is .ht_clone_left (the visible
    // frozen pane), not the .ht_master element which may be scrolled off-screen.
    const cell = (selRow >= 0 && selCol >= 0)
      ? this.hot.getCell(selRow, selCol, true)
      : null;
    const physRow = cell ? this.hot.toPhysicalRow(selRow) : null;
    const rawMsg = physRow != null ? this.invalid_cells[physRow]?.[selCol] : undefined;

    if (rawMsg && cell) {
      // Deduplicate lines (any_of sub-validators may repeat the same message).
      const unique = [...new Set(rawMsg.split('\n').filter(s => s.trim()))];
      bar.textContent = unique.join('; ');
      bar.style.display = 'block';

      // Position below the cell; fall back to above if it would enter the footer
      // or viewport bottom.  The footer (#dh-layout-footer) is in normal flow
      // with no z-index, so z-index cannot keep the bar "under" it — we must
      // clamp vertically instead.
      const cellRect  = cell.getBoundingClientRect();
      const barRect   = bar.getBoundingClientRect();
      const gap       = 4;
      const footerEl  = document.getElementById('dh-layout-footer');
      const maxBottom = footerEl
        ? footerEl.getBoundingClientRect().top - gap
        : window.innerHeight - gap;

      let top = cellRect.bottom + gap;
      if (top + barRect.height > maxBottom) top = cellRect.top - barRect.height - gap;
      top = Math.max(gap, Math.min(top, maxBottom - barRect.height));

      let left = cellRect.left;
      const overflow = left + barRect.width - window.innerWidth;
      if (overflow > 0) left = Math.max(0, left - overflow);
      bar.style.top  = top  + 'px';
      bar.style.left = left + 'px';
    } else {
      bar.style.display = 'none';
    }
  }

  
  getLocales() {
    if (this.template_name === 'Schema'  && this.schema.name === 'DH_LinkML') {
      // Locales are stored in 1st column of selected row of Schema class table.
      const schema_metadata = this.hot.getCellMeta(this.current_selection[0], 0);
      if (!('locales' in schema_metadata)) 
        schema_metadata.locales = {};
      return schema_metadata.locales
    }
    else {
      // locales stored in a given DH's schema.
      // Read-only, no opportunity to create them here.
      return this.schema.extensions?.locales?.value;
    }
  }

  /**
   * Remove every currently selected row, prompting for confirmation when the
   * deletion would cascade to dependent records.  Shared by the right-click
   * "Remove row(s)" context-menu item and the Delete-key handler.
   */
  async removeSelectedRows() {
    const selectedRanges = this.hot.getSelected() || [];
    const visualRowSet = new Set();
    for (const [r1, , r2] of selectedRanges) {
      const lo = Math.min(r1, r2);
      const hi = Math.max(r1, r2);
      for (let r = lo; r <= hi; r++) visualRowSet.add(r);
    }
    const visualRows = [...visualRowSet].sort((a, b) => a - b);
    if (!visualRows.length) return;

    // Pre-compute the dependency report for every selected row.  selectCell is
    // called so that crudGetDependentKeyVals reads the correct primary-key values.
    const rowReports = visualRows.map((vRow, i) => {
      this.hot.selectCell(vRow, 0, vRow, 0, false);
      const [change_report, change_message] = this.getChangeReport(this.template_name);
      return { vRow, rowNum: i + 1, change_report, change_message };
    });

    // When multiple rows are selected and at least one has dependent records,
    // show a summary report and ask the user to delete affected rows individually
    // so they can review each dependency before confirming.
    if (visualRows.length > 1) {
      const withDeps = rowReports.filter(r => r.change_message.length);
      if (withDeps.length) {
        const summary = withDeps
          .map(({ rowNum, change_message }) => `Row ${rowNum}:\n${change_message}`)
          .join('\n\n');
        await dhAlert(
          `${withDeps.length} of the ${visualRows.length} selected rows have dependent records` +
          ` that would also be deleted:\n\n${summary}\n\n` +
          `Please delete rows with dependents one at a time to review each dependency report.`
        );
        return;
      }
    }

    // Single row, or multiple rows with no dependents: proceed with deletion.
    const rowsToDelete = [];
    for (const { vRow, change_report, change_message } of rowReports) {
      if (!change_message.length) {
        // No cascading dependents — safe to delete without prompting.
        rowsToDelete.push(vRow);
      } else {
        // Single row with dependents — show the cascade-confirm dialog.
        if (await dhConfirm(
          `WARNING: Deleting this row will also delete dependent records and cannot be undone:\n${change_message}`,
          { dangerous: true, okLabel: 'Delete' }
        )) {
          for (const [dependent_name, dependent_obj] of Object.entries(change_report)) {
            if (dependent_obj.rows?.length) {
              this.context.crudDeleteRowsByPhysical(dependent_name, dependent_obj.rows);
            }
          }
          rowsToDelete.push(vRow);
        }
      }
    }

    if (!rowsToDelete.length) return;

    if (this.context?.schemaEditor) {
      // Use loadData (same as crudDeleteRowsByPhysical) rather than alter() so
      // hidden rows are handled correctly and the hiddenRows plugin state is
      // preserved.  loadData does not fire afterRemoveRow, so the post-removal
      // cleanup is done here explicitly.
      const physRows = new Set(rowsToDelete.map(vRow => this.hot.toPhysicalRow(vRow)));
      const newData = this.hot.getSourceData().filter((_, idx) => !physRows.has(idx));
      this.hot.loadData(newData);
      this.hot.deselectCell();
      this.context.schemaEditor.refreshMenusForTab(this.template_name);
      this.context.crudCalculateDependentKeys(this.template_name);
      setTimeout(() => this.context.refreshTabDisplay(), 0);
    } else {
      // Standard (non-SchemaEditor) path: alter fires afterRemoveRow and allows
      // HOT to manage undo/redo.  Delete in descending order so earlier visual
      // indices are not shifted by later removals.
      for (const vRow of rowsToDelete.sort((a, b) => b - a)) {
        this.hot.alter('remove_row', vRow);
      }
    }
  }

  /**
   * Returns a dependent_report of changed table rows, as well as an affected
   * key slots summary.  Given changes object is user's sot edits, if any, on
   * a row. 
   *  
   * The skippable = true parameter enables this report to exit quickly rather
   * than doing a deep recursive dive. This is for the case where we are 
   * testing an update action on class_name, but if no dependents are affected
   * then we don't have to do a dive into examining each of its dependents. 
   * Both view and delete actions require deep dive so are not skippable.
   * 
   * Note, this can be triggered per row where say an empty data provenance field
   * is updated silently.
   * 
   * @param {String} class_name name of class (DataHarmonizer instance) to start from.
   * @param {Boolean} skippable: yes = don't do deep dive if no keys have changed for class name.
   * @param {Object} changes dictionary pertaining to a particular dh row's slots.
   * @returns {Object} dependent_report dictionary of class_names and the key slot related data and change-affected rows
   * @returns {String} change_message echoes description of entailed changes in dependent tables.
   */
  getChangeReport(class_name, skippable=false, changes = {}, forBroadCount=false) {
    let dependent_report = {};
    let change_message = '';

    // If skippable, determine if changes apply to any target slots.  
    // If no pertinent key changes, return an empty report
    if (skippable && ! this.hasRowKeyChange(class_name, {0:changes})) { //dummy row_changes row
      return [dependent_report, change_message];
    }

    // Copy and generate messaging for cascading classes and their related rows report
    this.context.crudGetDependentRows(class_name, skippable, changes, forBroadCount);
    for (let [dependent_name] of this.context.relations[class_name].dependents.entries()) {

      let dependent_rep = this.context.dependent_rows.get(dependent_name);
      //console.log("report for ", dependent_name, dependent_rep)
      dependent_report[dependent_name] = dependent_rep;

      if (class_name != dependent_name && dependent_rep.count) {
        let fkey_vals = Object.entries(dependent_rep.fkey_vals)
        .filter(([, y]) => y != null)
        .join('\n      ')
        .replaceAll(',', ': ');
        change_message += `\n - ${dependent_rep.count} ${dependent_name} record(s) with key:\n      ${fkey_vals}`;
      }
    }
    return [dependent_report, change_message];
  }


  hasRowKeyChange(class_name, changes) {
    // OBSOLETE: If a change affects a slot that is a target of other tables, return true.
    // UPDATED: using .unique_key_slots rather than .target_slots
    const class_relations = this.context.relations[class_name];
    for (const key in class_relations.unique_key_slots) { //, ...class_relations.target_slots]
      for (const [, change] of Object.entries(changes)) {
        //console.log("CHANGE",class_name, "change", change,"KEY", key, row)
        if (key in change) {
          return true;
        }
      }
    }
    return false;
  }

  /* Return row_change to validate cell changes, row by row. 
    It is a
   * tacitly ordered dict of row #s.
   * {[row]: {[slot_name]: {old_value: _, value: _} } }
   */
  // GRID CHANGES NOW REFERENCES slot_name aka column name
  getRowChanges(grid_changes) {
    let row_changes = {};

    for (const change of grid_changes) {
      if (!change) continue; // null entries signal a cancelled change (e.g. robot row-0 guard)
      // FUTURE switch to this when implementing Handsontable col.data=[slot_name]
      // let slot = this.slots[this.slot_name_to_column[change[1]]]
      let slot = this.slots[change[1]];
      if (!slot)
        continue; // Case possibly happens on cut and paste or undo function.

      let row = change[0];
      // A user entry of same value as existing one is
      // still counted as a change, so blocking that case here.
      // Also blocking any falsy equality - null & '' & undefined
      if (change[2] !== change[3] || !change[2] != !change[3]) {
        if (!(row in row_changes)) {
          row_changes[row] = {};
        }

        row_changes[row][slot.name] = {
          slot: slot,
          col: change[1],
          old_value: change[2],
          value: change[3],
        };
      }
    }
    return row_changes;
  }

  updateColumnSettings(columnIndex, options) {
    const currentColumns = this.hot.getSettings().columns || [];
    currentColumns[columnIndex] = {
      ...currentColumns[columnIndex],
      ...options,
    };
    // Preserve user-resized column widths by injecting them into the column
    // definitions before updateSettings rebuilds the column config.
    if (this._userColWidths) {
      for (const [col, width] of Object.entries(this._userColWidths)) {
        const idx = parseInt(col);
        if (currentColumns[idx]) currentColumns[idx] = { ...currentColumns[idx], width };
      }
    }

    // updateSettings({columns}) resets HOT's hidden-columns, hidden-rows, and
    // multiColumnSorting plugin state.  Capture all three before the call so
    // they can be restored after.
    const hiddenRowsPlugin = this.hot.getPlugin('hiddenRows');
    const prevHiddenRows = hiddenRowsPlugin?.getHiddenRows?.() ?? [];
    const hiddenColsPlugin = this.hot.getPlugin('hiddenColumns');
    const prevHiddenCols = hiddenColsPlugin?.getHiddenColumns?.() ?? [];
    const sortPlugin = this.hot.getPlugin('multiColumnSorting');
    const prevSortConfig = sortPlugin?.getSortConfig?.() ?? [];
    this.hot.updateSettings({ columns: currentColumns });
    // Restore sort config if a sort was active before updateSettings wiped it.
    if (prevSortConfig.length > 0) sortPlugin.sort(prevSortConfig);
    // Restore hidden columns, merging prev state with any permanently hidden columns
    // (e.g. tree_root on the Class tab).
    const colsToRestore = [...new Set([...prevHiddenCols, ...(this._permanentlyHiddenCols ?? [])])];
    if (colsToRestore.length > 0) hiddenColsPlugin.hideColumns(colsToRestore);
    // Restore hidden rows if any were active.
    if (prevHiddenRows.length > 0) {
      hiddenRowsPlugin.hideRows(prevHiddenRows);
      this.hot.render();
    }
    // Re-apply concise view (hidden columns).
    if (this._conciseViewActive) this.context.toolbar?._applyConciseView(this);
  }

  // ── Column-width persistence ────────────────────────────────────────────────

  /** localStorage key components for this DH's column widths. */
  _colWidthsSchemaKey() {
    // In SchemaEditor mode, use the currently-loaded schema name (the one the
    // user selected in the Schema tab), not the editor's own schema name.
    // In plain DH mode, use the context's schema name.
    return (
      this.context?.schemaEditor?.getSchemaEditorSelectedSchema?.() ??
      this.context?.getSchemaRef?.()?.name ??
      'default'
    );
  }

  /** Save current _userColWidths for this tab under its schema key.
   * Column keys are stored as slot names (not integer indices) so that widths
   * survive column reordering. */
  _persistColWidths() {
    if (!this._userColWidths) return;
    const schemaKey = this._colWidthsSchemaKey();
    const dh_settings = readBrowserDHSettings();
    dh_settings.schema ??= {};
    dh_settings.schema[schemaKey] ??= {};
    dh_settings.schema[schemaKey].colWidths ??= {};
    // Convert in-memory integer-keyed map to slot-name-keyed map for storage.
    const namedWidths = {};
    for (const [col, width] of Object.entries(this._userColWidths)) {
      const slotName = this.slot_names?.[parseInt(col)] ?? col;
      namedWidths[slotName] = width;
    }
    dh_settings.schema[schemaKey].colWidths[this.template_name] = namedWidths;
    saveBrowserDHSettings(dh_settings);
  }

  /**
   * Clear stale in-memory widths and load any persisted widths for `schemaKey`
   * (defaults to the currently active schema).  Called by SchemaEditor after a
   * schema is loaded so each tab picks up its remembered column widths.
   */
  restoreColWidths(schemaKey) {
    this._userColWidths = null;
    const key = schemaKey ?? this._colWidthsSchemaKey();
    const saved = readBrowserDHSettings().schema?.[key]?.colWidths?.[this.template_name];
    if (!saved || !Object.keys(saved).length) return;

    this._userColWidths = {};
    for (const [key, width] of Object.entries(saved)) {
      // Keys may be slot names (current format) or column indices (legacy format).
      let col;
      if (this.slot_name_to_column && key in this.slot_name_to_column) {
        col = this.slot_name_to_column[key];
      } else {
        col = parseInt(key);
        if (isNaN(col)) continue;
      }
      this._userColWidths[col] = parseInt(width);
    }

    // Inject saved widths into column definitions and apply via updateSettings.
    // At schema-load time hidden-rows/cols and sort are in their initial state,
    // so the simpler direct call is safe here.
    const currentColumns = [...(this.hot.getSettings().columns || [])];
    for (const [col, width] of Object.entries(this._userColWidths)) {
      const idx = parseInt(col);
      if (currentColumns[idx]) currentColumns[idx] = { ...currentColumns[idx], width };
    }
    this.hot.updateSettings({ columns: currentColumns });
  }

  /**
   * Clear all user-set column widths for this tab: wipes the in-memory cache,
   * removes the persisted entry from localStorage, and strips explicit `width`
   * from column definitions so HOT reverts to auto-sizing.
   */
  resetColWidths() {
    this._userColWidths = null;

    // Remove from localStorage.
    const schemaKey = this._colWidthsSchemaKey();
    const dh_settings = readBrowserDHSettings();
    if (dh_settings.schema?.[schemaKey]?.colWidths?.[this.template_name]) {
      delete dh_settings.schema[schemaKey].colWidths[this.template_name];
      saveBrowserDHSettings(dh_settings);
    }

    // Strip explicit width from column defs and call updateSettings with the
    // same hidden-rows/cols/sort save-restore dance used by updateColumnSettings.
    const currentColumns = (this.hot.getSettings().columns || []).map(col => {
      const rest = { ...col };
      delete rest.width;
      return rest;
    });
    const hiddenRowsPlugin = this.hot.getPlugin('hiddenRows');
    const prevHiddenRows = hiddenRowsPlugin?.getHiddenRows?.() ?? [];
    const hiddenColsPlugin = this.hot.getPlugin('hiddenColumns');
    const prevHiddenCols = hiddenColsPlugin?.getHiddenColumns?.() ?? [];
    const sortPlugin = this.hot.getPlugin('multiColumnSorting');
    const prevSortConfig = sortPlugin?.getSortConfig?.() ?? [];
    this.hot.updateSettings({ columns: currentColumns });
    if (prevSortConfig.length > 0) sortPlugin.sort(prevSortConfig);
    const colsToRestore = [...new Set([...prevHiddenCols, ...(this._permanentlyHiddenCols ?? [])])];
    if (colsToRestore.length > 0) hiddenColsPlugin.hideColumns(colsToRestore);
    if (prevHiddenRows.length > 0) {
      hiddenRowsPlugin.hideRows(prevHiddenRows);
      this.hot.render();
    }
    if (this._conciseViewActive) this.context.toolbar?._applyConciseView(this);
  }

  // ───────────────────────────────────────────────────────────────────────────

  /** Called via Footer.js, and also in right click menu DH contextMenu click
   * row_above, row_below.
   * numRows is specified number of rows to add to current dh table. If table
   * has foreign key(s) to another table, the other table's focused row will
   * control foreign key values added to this table.
   * @param {String} row_where = 'insert_row_below' | 'insert_row_above'
   */
  addRows(row_where, numRows, startRowIndex = false) {
    numRows = parseInt(numRows); // Coming from form string input.
    // Get the VISUAL (not source) starting row index where the new rows will be added
    if (startRowIndex === false) {
      // Count visual row because hot.alter below modifies visual rows not source rows
      startRowIndex = this.hot.countRows(); //countSourceRows()
    } else {
      // HOT uses -1 for header rows (e.g. when right-clicking the column header).
      // Clamp to 0 so hot.alter / setDataAtCell don't throw "Expecting an unsigned number".
      startRowIndex = Math.max(0, startRowIndex);
    }

    // Pre-compute ontology ID allocation (robot mode only) BEFORE hot.alter()
    // inserts the new empty rows, so the scan sees only pre-existing data.
    const ontologyAllocation = this._allocateOntologyIds(numRows);

    // Register a one-shot afterCreateRow listener that applies ifabsent defaults
    // to every newly created row.  afterCreateRow fires with the actual (index, amount)
    // where HOT placed the rows, so this works for both insert_row_above and
    // insert_row_below regardless of position.
    const applyIfAbsentDefaults = (index, amount) => {
      this.hot.removeHook('afterCreateRow', applyIfAbsentDefaults);
      if (!this.slots?.length) return;
      const changes = [];
      for (let row = index; row < index + amount; row++) {
        for (let col = 0; col < this.slots.length; col++) {
          const val = this._evaluateIfAbsent(this.slots[col]?.ifabsent);
          if (val !== null) changes.push([row, col, val]);
        }
      }
      // In robot mode, populate ontology_id for each new row with a fresh,
      // collision-free ID whose numeric suffix follows the global maximum
      // found across all loaded DH instances.
      if (ontologyAllocation) {
        const { ids, colIdx } = ontologyAllocation;
        for (let i = 0; i < ids.length && i < amount; i++) {
          changes.push([index + i, colIdx, ids[i]]);
        }
      }
      if (changes.length) this.hot.setDataAtCell(changes, 'add_row');
    };
    this.hot.addHook('afterCreateRow', applyIfAbsentDefaults);

    let parents = this.context.crudGetParents(this.template_name);
    // If this has no foreign key parent table(s) then go ahead and add x rows.
    if (isEmpty(parents)) {
      // Insert the new rows below the last existing row
      this.hot.alter(row_where, startRowIndex, numRows);
      // hot.alter() can reset HOT's hidden-columns plugin state; re-apply concise view.
      if (this._conciseViewActive) this.context.toolbar?._applyConciseView(this);
      // Scroll to show the last new row at the bottom of the viewport.
      const lastNewRow = startRowIndex + numRows - 1;
      this.hot.selectCell(lastNewRow, 0);
      this.hot.scrollViewportTo({ row: lastNewRow, verticalSnap: 'bottom' });
      return;
    }

    // Here we have a dependent table that must locate values in its parent
    // table(s) for primary key values.
    let [required_selections, errors] =
      this.context.crudGetForeignKeyValues(parents);
    if (errors) {
      // Prompt user to select appropriate parent table row(s) first.
      // FRINGE ISSUE: When user selects row/cell on subordinate table, then mouse-clicks on disabled tab, and then add-row, they get popup pertaining to disabled tab table.
      this.hot.removeHook('afterCreateRow', applyIfAbsentDefaults);
      $('#empty-parent-key-modal-info').html(errors);
      $('#empty-parent-key-modal').modal('show');
      return;
    }

    // NEW ROWS ARE ADDED HERE.
    this.hot.alter(row_where, startRowIndex, numRows);
    this.hot.selectCell(startRowIndex, 0);
    this.hot.scrollViewportTo({ row: startRowIndex + numRows - 1, verticalSnap: 'bottom' });
    // Populate new rows with selected foreign key value(s)
    // "add_row" is critical so we can ignore that in before_change event.
    // Otherwise a dependent view with "this change will impact ..."
    // message will be triggered.
    this.hot.batchRender(() => {
      for (let row = startRowIndex; row < startRowIndex + numRows; row++) {
        Object.entries(required_selections).forEach(([slot_name, value]) => {
          const col = this.slot_name_to_column[slot_name];
          this.hot.setDataAtCell(row, parseInt(col), value.value, 'add_row');
        });
      }
    });
    // hot.alter() can reset HOT's hidden-columns plugin state; re-apply concise view.
    if (this._conciseViewActive) this.context.toolbar?._applyConciseView(this);
  }

  /**
   * Hides the columns at the specified indexes within the Handsontable instance.
   *
   * @param {number[]} columns Array of column indexes to be hidden.
   */
  hideColumns(columns) {
    const hiddenColsPlugin = this.hot.getPlugin('hiddenColumns');
    hiddenColsPlugin.hideColumns(columns);
    this.render();
  }

  showAllColumns() {
    this.hot.scrollViewportTo(0, 1);
    const hiddenColsPlugin = this.hot.getPlugin('hiddenColumns');
    const hidden = hiddenColsPlugin.getHiddenColumns();
    if (hidden) hiddenColsPlugin.showColumns(hidden);
    // Re-hide columns that must remain permanently hidden (e.g. tree_root on Class tab).
    if (this._permanentlyHiddenCols?.size > 0) {
      hiddenColsPlugin.hideColumns([...this._permanentlyHiddenCols]);
    }
    this.render();
  }

  showRequiredColumns() {
    this._updateVisibility((field) => !field.required);
  }

  showRecommendedColumns() {
    this._updateVisibility((field) => !(field.required || field.recommended));
  }

  /**
   * Updates column visibility based on a provided filter "exclusionFunction".
   *
   * @param {Function} exclusionFunction determines if a column should be excluded from showing. It receives the field object and index and returns a boolean where true means the column should be hidden.
   */
  _updateVisibility(exclusionFunction) {
    this.showAllColumns();
    const hiddenColumns = this.slots
      .map(exclusionFunction)
      .reduce((acc, hide, index) => {
        if (hide) acc.push(index);
        return acc;
      }, []);
    this.hideColumns(hiddenColumns);
  }

  /**
   * Shows only the columns belonging to a specific section title within the table.
   * Optionally, it can also show or hide the first column.
   *
   * @param {string} sectionTitle The section title based on which columns will be filtered.
   * @param {boolean} showFirstColumn If true, the first column will always be shown regardless of the section title. Defaults to true.
   */
  showColumnsBySectionTitle(sectionTitle, showFirstColumn = true) {
    if (this.slots.some((field) => field.section_title === sectionTitle)) {
      this._updateVisibility(
        (field, index) =>
          // don't hide the first column (which is typically an ID)
          !(showFirstColumn && index === 0) &&
          field.section_title !== sectionTitle
      );
    }
  }

  showColumnsBySectionTitles(sectionTitles, showFirstColumn = true) {
    const titleSet = new Set(sectionTitles);
    if (this.slots.some((field) => titleSet.has(field.section_title))) {
      this._updateVisibility(
        (field, index) =>
          !(showFirstColumn && index === 0) &&
          !titleSet.has(field.section_title)
      );
    }
  }

  // FUTURE: use Handsontable filter instead.
  changeRowVisibility(id) {
    // Grid becomes sluggish if viewport outside visible grid upon re-rendering
    this.hot.scrollViewportTo(0, 1);

    // getHiddenRows() returns visual indices; showRows() expects visual — correct.
    const hiddenRowsPlugin = this.hot.getPlugin('hiddenRows');
    const hidden = hiddenRowsPlugin.getHiddenRows();
    hiddenRowsPlugin.showRows(hidden);

    // Work entirely in physical row space: invalid_cells keys are physical
    // (see validation code) and isEmptyRow() takes physical indices.
    const physRows = [...Array(this.hot.countSourceRows()).keys()];
    const emptyPhysRows = physRows.filter((row) => this.hot.isEmptyRow(row));
    let hiddenPhysRows = [];

    if (id === 'show-valid-rows-dropdown-item') {
      hiddenPhysRows = Object.keys(this.invalid_cells).map(Number);
      hiddenPhysRows = [...hiddenPhysRows, ...emptyPhysRows];
    } else if (id === 'show-invalid-rows-dropdown-item') {
      const invalidPhysSet = new Set(
        Object.keys(this.invalid_cells).map(Number)
      );
      hiddenPhysRows = physRows.filter((row) => !invalidPhysSet.has(row));
      hiddenPhysRows = [...hiddenPhysRows, ...emptyPhysRows];
    }

    // hideRows() expects visual indices; convert from physical before passing.
    if (hiddenPhysRows.length > 0) {
      hiddenRowsPlugin.hideRows(
        hiddenPhysRows.map((physRow) => this.hot.toVisualRow(physRow))
      );
    }
    this.render();
  }

  // Hide all rows
  filterAll(dh) {
    // Access the Handsontable instance's filter plugin
    const filtersPlugin = dh.hot.getPlugin('filters');
    if (filtersPlugin.isEnabled()) {

      // Clear any existing filters
      filtersPlugin.clearConditions();

      // Add a filter condition that no row will satisfy
      // For example, set a condition on the first column to check if the value
      // equals a non-existent value
      filtersPlugin.addCondition(0, 'eq', ['###NO_ROW_MATCH###']);

      dh.hot.suspendExecution();
      // Apply the filter to hide all rows
      filtersPlugin.filter();
      dh.hot.resumeExecution();
    }
  }

  filterAllEmpty(dh) {
    dh.hot.suspendExecution();
    const filtersPlugin = dh.hot.getPlugin('filters');

    // Clear any existing filters
    filtersPlugin.clearConditions();

    // Apply a filter condition to hide all empty rows
    filtersPlugin.addCondition((row /*col, value*/) => {
      return !dh.hot.getDataAtRow(row).every(isEmptyUnitVal);
    });

    filtersPlugin.filter();
    dh.hot.resumeExecution();
  }

 

  // Ensuring popup hyperlinks occur for any URL in free-text.
  renderSemanticID(curieOrURI, as_markup = false) {
    if (curieOrURI) {
      if (curieOrURI.toLowerCase().startsWith('http')) {
        if (as_markup) return `[${curieOrURI}](${curieOrURI})`;

        return `<a href="${curieOrURI}" target="_blank">${curieOrURI}</a>`;
      } 
      else if (curieOrURI.includes(':')) {
        const [prefix, reference] = curieOrURI.split(':', 2);
        if (prefix && reference && prefix in this.schema.prefixes) {
          // Lookup curie - handle both simple string format and object format
          const prefixEntry = this.schema.prefixes[prefix];
          const prefixRef =
            typeof prefixEntry === 'string'
              ? prefixEntry
              : prefixEntry['prefix_reference'];
          if (prefixRef) {
            let url = prefixRef + reference;
            if (as_markup) return `[${curieOrURI}](${url})`;
            return `<a href="${url}" target="_blank">${curieOrURI}</a>`;
          }
        }
        return `${curieOrURI}`;
      }
    }
    return '';
  }

  /**
   * Presents reference guide in a popup.
   * @param {String} mystyle simple css stylesheet commands to override default.
   */
  renderReference(mystyle = null) {
    let schema_template = this.schema.classes[this.template_name];

    let style = `
    body {
      background-color:#fff;
      font-family: arial;
      margin:5% 5% 5% 5%;
    }
    
    table {
      width: 100%;
      table-layout: fixed;
    }
    
    table tr.section {
      background-color:#f0f0f0;
      padding:10px;
      font-size:1.5rem;
    }
    .coding_name {font-size: .7rem}
    table th {font-weight: bold; text-align: left; font-size:1.3rem;}
    table th.label {font-weight:bold; width: 25%}
    table th.description {width: 20%}
    table th.guidance {width: 30%}
    table th.example {width: 15%}
    table th.data_status {width: 15%}
    table td {vertical-align: top; padding:5px;border-bottom:1px dashed silver;}
    table td.label {font-weight:bold;}
    
    ul { padding: 0; }
    span.required {font-weight:normal;background-color:yellow}
    span.recommended {font-weight:normal;background-color:plum}
    `;

    if (mystyle != null) {
      style = mystyle;
    }

    let enum_list = {}; // Build list of enums actually used in this template
    let row_html = '';
    const applyTitle = this.context?.schemaEditor
      ? (s) => this.context.applyDhTermsToTitle(s)
      : (s) => s;

    for (const section of this.sections) {
      row_html += `<tr class="section">
      <td colspan="${this.columnHelpEntries.length - 1}"><h4>${
        section.title || section.name
      }</h4></td>
      </tr>
      `;

      for (const slot of section.children) {
        if (slot.sources) {
          for (let source of slot.sources)
            enum_list[source] = true;
        }
        const slot_dict = this.getCommentDict(slot);

        const slot_uri = this.renderSemanticID(slot_dict.slot_uri);

        row_html += '<tr>';
        if (this.columnHelpEntries.includes('column')) {
          row_html += `<td class="label">
            ${applyTitle(slot_dict.title)}<br>
            <span class="coding_name">(${slot_dict.name})</span><br>
          ${slot_uri} ${slot.required ? '<span class="required"> required </span>':''} ${slot.recommended ? '<span class="recommended"> recommended </span>':''}${
            slot_dict.unit && this.columnHelpEntries.includes('unit')
              ? `<br>${i18next.t('help-sidebar__unit')}: ${slot_dict.unit}` : ''}</td>`;
        }
        if (this.columnHelpEntries.includes('description')) {
          row_html += `<td>${slot_dict.description}</td>`;
        }
        if (this.columnHelpEntries.includes('guidance')) {
          row_html += `<td>${slot_dict.guidance}</td>`;
        }
        if (this.columnHelpEntries.includes('examples')) {
          row_html += `<td>${slot_dict.examples}</td>`;
        }
        if (this.columnHelpEntries.includes('menus')) {
          row_html += ` <td>${slot_dict.menus || ''}</td>`;
        }
        row_html += '</tr>';
      }
    }

    // Only include enumerations that exist in a given template.
    let enum_html = '';
    for (const key of Object.keys(this.schema.enums).sort()) {
      if (key in enum_list) {
        const enumeration = this.schema.enums[key];
        enum_html += `<tr class="section">
        <td colspan="4" id="${enumeration.name}">${enumeration.title ? enumeration.title + '<br><span class="coding_name">(' + enumeration.name + ')</span>' : enumeration.name} ${this.renderSemanticID(
          enumeration.enum_uri)}</td>
        </tr>`;

        for (const item_key in enumeration.permissible_values) {
          const item = enumeration.permissible_values[item_key];
          let title = !item.title || item.title == item_key ? '' : item.title;
          enum_html += `<tr>
          <td>${this.renderSemanticID(item.meaning)}</td>
          <td>${item_key}</td>
          <td>${title}</td>
          <td>${item.description || ''}</td>
          </tr>`;
        }
      }
    }

    if (enum_html)
      enum_html = `<thead><tr>
        <th>${i18next.t('help-semantic_uri')}</th>
        <th>${i18next.t('help-sidebar__code')}</th>
        <th>${i18next.t('help-sidebar__title')}</th>
        <th>${i18next.t('help-sidebar__description')}</th>
      </tr></thead>` + enum_html;

    var win = window.open(
      '',
      'Reference',
      'toolbar=no,location=yes,directories=no,status=no,menubar=no,scrollbars=yes,resizable=yes,width=1000,height=600'
    );

    win.document.open(); // For reloads
    win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${i18next.t('reference_guide_title')} "${
      applyTitle(schema_template.title || schema_template.name)
    }" template</title>
  <meta name="description" content="${schema_template.description || ''}">
  <style>${style}</style>
</head>
<body>
  <div>
    <h2>${i18next.t('reference_guide_title')} "${
      applyTitle(schema_template.title || schema_template.name)
    }" template</h2>
    <hr/>
    <p>${(this.context?.applyDhTerms
        ? this.context.applyDhTerms(schema_template.description || '')
        : schema_template.description) || ''}</p>
    
    <table>
      <thead>
        <tr>
    ${
      this.columnHelpEntries.includes('column')
        ? `<th class="label">${i18next.t('help-sidebar__column')}</th>`
        : ''
    }
    ${
      this.columnHelpEntries.includes('description')
        ? `<th class="description">${i18next.t(
            'help-sidebar__description'
          )}</th>`
        : ''
    }
    ${
      this.columnHelpEntries.includes('guidance')
        ? `<th class="guidance">${i18next.t('help-sidebar__guidance')}</th>`
        : ''
    }
    ${
      this.columnHelpEntries.includes('examples')
        ? `<th class="example">${i18next.t('help-sidebar__examples')}</th>`
        : ''
    }
    ${
      this.columnHelpEntries.includes('menus')
        ? `<th class="data_status">${i18next.t('help-sidebar__menus')}</th>`
        : ''
    }
          </tr>
        </thead>
        <tbody>
          ${row_html}
        </tbody>
      </table>
    </div>
    <div>
      <br>
      <table>
        <thead>
          <tr class="section">
            <th colspan="4"><h3>${i18next.t('help-picklists')}</h3></th>
          </tr>
        </thead>
        <tbody>${enum_html}</tbody>
      </table>
    </div>
  </body>
</html>`);
    return false;
  }

  /**
   * Get the 0-based y-index of every field on the grid.
   * @param {Object} data See TABLE.
   * @return {Object<String, Number>} Fields mapped to their 0-based y-index on
   *     the grid.
   */
  getFieldYCoordinates() {
    const ret = {};
    for (const [i, field] of this.slots.entries()) {
      ret[field.title] = i;
    }
    return ret;
  }

  getColumnCoordinates() {
    const ret = {};
    let column_ptr = 0;
    for (const section of this.sections) {
      ret[section.title] = column_ptr;
      for (const column of section.children) {
        ret[' . . ' + column.title] = column_ptr;
        column_ptr++;
      }
    }
    return ret;
  }

  /**
   * Scroll grid to specified column.
   * @param {String} row 0-based index of row to scroll to.
   * @param {String} column 0-based index of column to scroll to.
   * @param {Object} data See TABLE.
   * @param {Object} hot Handsontable instance of grid.
   */
  scrollTo(row, column, animated = false, alwaysScroll = false) {
    const hiddenColsPlugin = this.hot.getPlugin('hiddenColumns');
    const hidden = hiddenColsPlugin.getHiddenColumns();
    if (hidden.includes(column)) {
      // If user wants to scroll to a hidden column, make all columns unhidden
      this.showAllColumns();
    }

    // If the target row is hidden (e.g. by a slot-type or FK row filter on
    // the Field tab), unhide it first so selectCell/scrollViewportTo can
    // actually navigate to it vertically.
    // getHiddenRows() and showRows() both use visual row indices in HOT 15.
    const hiddenRowsPlugin = this.hot.getPlugin('hiddenRows');
    if (hiddenRowsPlugin) {
      const hiddenRows = hiddenRowsPlugin.getHiddenRows();
      if (hiddenRows.includes(row)) {
        hiddenRowsPlugin.showRows([row]);
        this.hot.render();
      }
    }

    // Read viewport bounds BEFORE selectCell.  HOT's getFirstFullyVisibleRow()
    // reads from an internal row-tracker that selectCell updates even when
    // scrollToCell=false is passed.  Restoring wtHolder.scrollTop after the
    // fact corrects the DOM scroll position but does NOT resync HOT's internal
    // tracker — so reading the bounds after selectCell returns stale (drifted)
    // values.  Reading them first captures the user's true eye position.
    const firstVisRow = this.hot.getFirstFullyVisibleRow();
    const lastVisRow  = this.hot.getLastFullyVisibleRow();
    const firstVisCol = this.hot.getFirstFullyVisibleColumn();
    const lastVisCol  = this.hot.getLastFullyVisibleColumn();

    // Snapshot the scroll position and wtHolder reference before selectCell.
    // HOT can scroll the viewport when deselecting a previously off-screen
    // cell even when scrollToCell=false is passed — restoring afterwards
    // ensures the smooth-scroll animation starts from the correct position.
    const wtHolder = this.hot.rootElement?.querySelector('.wtHolder');
    const origTop  = wtHolder?.scrollTop  ?? 0;
    const origLeft = wtHolder?.scrollLeft ?? 0;

    // scrollToCell=false: suppress HOT's built-in auto-scroll so the
    // scrollViewportTo call below has full control over the final position.
    // (HOT's auto-scroll always snaps to the top/start edge, which conflicts
    // with the 'bottom'/'end' snap used for backward navigation.)
    this.hot.selectCell(
      parseInt(row),
      parseInt(column),
      parseInt(row),
      parseInt(column),
      false
    );

    // Undo any viewport drift caused by selectCell (see note above).
    if (wtHolder) {
      wtHolder.scrollTop  = origTop;
      wtHolder.scrollLeft = origLeft;
    }

    const rowBefore = row    < firstVisRow;
    const rowAfter  = row   >= lastVisRow;
    const colBefore = column < firstVisCol;
    const colAfter  = column >= lastVisCol;

    // alwaysScroll: treat in-viewport targets as rowAfter so search navigation
    // always repositions the result near the top of the viewport.
    const needsVertical   = rowBefore || rowAfter || (alwaysScroll && !rowBefore);
    const effectRowAfter  = rowAfter  || (alwaysScroll && !rowBefore);
    const effectRowBefore = rowBefore;

    if (needsVertical || colBefore || colAfter) {
      // wtHolder, origTop, origLeft captured before selectCell above.

      if (animated && wtHolder) {
        // Let HOT jump to the target synchronously — no browser paint occurs
        // yet because we're still in the same JS task.
        if (effectRowAfter)  this.hot.scrollViewportTo({ row: Math.max(0, row - 1), verticalSnap:   'top'    });
        if (effectRowBefore) this.hot.scrollViewportTo({ row: row + 1,              verticalSnap:   'bottom' });
        if (colAfter)  this.hot.scrollViewportTo({ col: Math.max(0, column - 1), horizontalSnap: 'start'  });
        if (colBefore) this.hot.scrollViewportTo({ col: column + 1,              horizontalSnap: 'end'    });

        // scrollViewportTo() marks HOT's internal scroll state dirty but does
        // not always flush the result into wtHolder.scrollLeft/scrollTop
        // synchronously.  render() forces that flush.  We are still inside the
        // same JS task so no browser paint occurs before we restore the
        // original position two lines below.
        this.hot.render();

        // Read the resolved pixel target for both axes.
        const targetTop  = wtHolder.scrollTop;
        const targetLeft = wtHolder.scrollLeft;

        // Restore original position (still in the same JS task — still no paint).
        wtHolder.scrollTop  = origTop;
        wtHolder.scrollLeft = origLeft;

        // In the next animation frame the browser paints the original position,
        // then a single native scrollTo animates both axes together so neither
        // can cancel the other.
        requestAnimationFrame(() => {
          wtHolder.scrollTo({ top: targetTop, left: targetLeft, behavior: 'smooth' });
        });
      } else {
        if (effectRowAfter)  this.hot.scrollViewportTo({ row: Math.max(0, row - 1), verticalSnap:   'top'    });
        if (effectRowBefore) this.hot.scrollViewportTo({ row: row + 1,              verticalSnap:   'bottom' });
        if (colAfter)  this.hot.scrollViewportTo({ col: Math.max(0, column - 1), horizontalSnap: 'start'  });
        if (colBefore) this.hot.scrollViewportTo({ col: column + 1,              horizontalSnap: 'end'    });
      }
    }

  }

  /**
   * Parses binary spreadsheet data into a JSON matrix and processes it for use.
   * If header rows are detected in the data, they are removed, and any additional
   * data transformations or field change rules are applied before returning.
   * In cases where headers need to be defined or are incomplete, a modal is triggered
   * for user specification.
   *
   * Trying to offer flexibility that user can load a schema class from a
   * spreadsheet that may have several tabs with variations on tab name as 
   * class name or title or as a Container attribute name.  That doesn't mean
   * the sheet can be re-saved back into its source file though.
   * 
   * This runs separately for each tab in schema. HOWEVER - all tabs are
   * sharing a dialogue about whether tabular data lines up with specification.
   * 
   * WARNING: making this async messes with loading order, leading to some tabs
   * not having data?

   * @param {string|Buffer} data - The binary string or buffer of the spreadsheet data.
   * @returns {Array<Array<?>>|null} A matrix representing the processed spreadsheet data.
   *                                  Returns `null` if headers need to be specified by the user.
   * @throws Will throw an error if the given data cannot be read as a workbook.
   */

  getSpreadsheetName(workbook) {

    // Defaults to 1st tab if current DH instance doesn't match sheet tab.
    // Excel xls, xlsx worksheet tabs are plural container attribute names
    // rather than template_name or template title.
    const sheet_names = workbook.SheetNames;

    // Default is to try processing first tab if no tab name match
    // If loading a tsv or csv file, default will be something like "Sheet1".
    let sheet_name = sheet_names[0]; 
    // template.name is language-invariant so most reliable
    if (sheet_names.includes(this.template.name))
      sheet_name = this.template.name;
    // This is a Language dependent option:
    else if (this.template.title && sheet_names.includes(this.template.title)) {
      sheet_name = this.template.title; 
    }
    // If loading tsv or csv, don't try matching sheet name to Container
    else if (sheet_names.length > 1 && 'Container' in this.schema.classes) {
      // A given Container attribute [e.g. CanCOGeNCovid19Data] may have a 
      // .range that matches this template name.  If so, find the container
      // attribute name (usually plural) as spreadsheet tab name.
      const match = Object.entries(this.schema.classes['Container'].attributes)
        // cls_key = name = usually plural container attribute name
        .find(([, { range }]) => range == this.template.name);
      if (match) {
        sheet_name = match[0];
      }
    }
    //console.log("WORKBOOK", workbook.Sheets, sheet_name)
    if (!(sheet_name in workbook.Sheets)) {
      return false;
    }
    return sheet_name;

  }

  /***************************** PRIVATE functions *************************/

  /**
   * Construct a dictionary of source field names pointing to column index
   * USED IN GRDI export.js
   * 
   * @param {Object} fields A flat version of data.js.
   * @return {Map<String, Integer>} Dictionary of all fields.
   */
  getFieldNameMap(fields) {
    const map = {};
    for (const [fieldIndex, field] of fields.entries()) {
      map[field.name] = fieldIndex;
    }
    return map;
  }

  /**
   * Construct a dictionary of source field TITLES pointing to column index
   * USED IN GRDI export.js
   * 
   * @param {Object} fields A flat version of data.js.
   * @return {Map<String, Integer>} Dictionary of all fields.
   */
  getFieldTitleMap(fields) {
    const map = {};
    for (const [fieldIndex, field] of fields.entries()) {
      map[field.title] = fieldIndex;
    }
    return map;
  }

  /**
   * Create a matrix containing the nested headers supplied to Handsontable.
   * These headers are HTML strings, with useful selectors for the primary and
   * secondary header cells.
   * @return {Array<Array>} Nested headers for Handontable grid.
   */
  getNestedHeaders() {
    const sections = this.sections;
    const rows = [[], []];
    // applyTitle translates individual column (slot) titles via exact DH_TERMS
    // lookup (e.g. "Class ID" → "Table ID" in common-language mode).
    // Section group headers (parent.title) are plain class/section names and
    // are rendered as-is; they do not contain {{...}} placeholders.
    const applyTitle = this.context?.schemaEditor
      ? (s) => this.context.applyDhTermsToTitle(s)
      : (s) => s;
    for (const parent of sections) {
      rows[0].push({
        label: `<h5 class="pt-2 pl-1">${parent.title}</h5>`,
        colspan: parent.children.length,
      });
      for (const child of parent.children) {
        const required = child.required ? ' required' : '';
        const recommended = child.recommended ? ' recommended' : '';
        rows[1].push(
          `<div class="secondary-header-text${required}${recommended}">${applyTitle(child.title)}</div>`
        );
      }
    }
    return rows;
  }

  /**
   * Returns true when this DH's HOT container is in an active (visible) tab pane.
   * HOT operations that internally call scrollViewportTo (alter, setDataAtCell, etc.)
   * fail with a viewport error when the table is inside a hidden Bootstrap tab pane
   * because the walkontable viewport has not been initialized.
   */
  _isTabVisible() {
    const pane = this.hot.rootElement?.closest('.tab-pane');
    return !pane || pane.classList.contains('active');
  }

  /**
   * In robot application mode, ensure data row 0 contains ROBOT directive
   * values taken from each slot's 'robot' annotation.
   *
   * Rules:
   *  - If row 0 already matches all non-empty robot annotations → no-op.
   *  - If row 0 is entirely empty → write robot values.
   *  - If row 0 has data that doesn't match → insert an empty row above, then write.
   *
   * Visible tabs use alter() + setDataAtCell() (source 'robot_init').
   * Hidden tabs use loadData() instead — setDataAtCell internally calls
   * scrollViewportTo, which crashes when walkontable has not yet been
   * initialised for a hidden Bootstrap tab pane.  loadData replaces the
   * entire source array and does not trigger any scroll-to-cell operation.
   * _robotRowIniting guards the afterLoadData hook against infinite recursion.
   *
   * Called for all tabs on data load, including hidden ones.
   */
  _ensureRobotRow() {
    if (!this.slots?.length) return;

    const robotValues = this.slots.map(slot =>
      String(getAnnotationValue(slot.annotations, 'robot') ?? '')
    );

    // Skip if no slots have robot annotations at all.
    if (robotValues.every(v => !v)) return;

    const rowCount = this.hot.countRows();

    // --- Detect what action is needed (visibility-agnostic) ---
    let needInsert = false;
    let changes = [];   // [row, col, value] — row is always 0

    if (rowCount === 0) {
      needInsert = true;
      changes = robotValues.map((v, c) => [0, c, v]).filter(([,, v]) => v !== '');
    } else {
      const currentRow0 = this.slots.map((_, c) =>
        String(this.hot.getSourceDataAtCell(0, c) ?? '')
      );

      // A stale robot row is detected if >= 80% of annotated cells already hold
      // their expected value (after trimming). This tolerates minor formatting
      // differences in a small number of cells (e.g. SC '%' vs SC %) while
      // reliably distinguishing a robot header from real data rows.
      const annotatedCount = robotValues.filter(v => v).length;
      const matchCount = robotValues.filter(
        (val, i) => val && currentRow0[i].trim() === val.trim()
      ).length;
      const looksLikeRobotRow = annotatedCount > 0 && (matchCount / annotatedCount) >= 0.8;

      // Exact match on all annotated cells → nothing to do.
      const alreadyCorrect = looksLikeRobotRow &&
        robotValues.every((val, i) => !val || currentRow0[i] === val);
      if (alreadyCorrect) return;

      if (!looksLikeRobotRow && currentRow0.some(v => v)) {
        // Row 0 is non-empty data with no match to any robot annotation → push it down.
        needInsert = true;
      }
      // Otherwise (empty row 0, or stale robot row) → overwrite in place, no insert.
      changes = robotValues.map((v, c) => [0, c, v]).filter(([,, v]) => v !== '');
    }

    if (!needInsert && !changes.length) return;

    // --- Apply changes, branching on tab visibility ---
    if (this._isTabVisible()) {
      // Visible tab: alter + setDataAtCell work normally here.
      if (needInsert) {
        this.hot.alter('insert_row_above', 0, 1, 'robot_init');
      }
      if (changes.length) {
        this.hot.setDataAtCell(changes, 'robot_init');
      }
      // Force a full re-render so cells(row===0) is freshly evaluated for every
      // row.  Without this, Handsontable's partial render after alter() can leave
      // the robot-directive-cell/readOnly styling on the data row that was
      // shifted from visual row 0 to visual row 1.
      this.hot.render();
    } else {
      // Hidden tab: build the new source array and call loadData, which does
      // not trigger scrollViewportTo.
      const src = this.hot.getSourceData().map(row =>
        Array.isArray(row) ? [...row] : new Array(this.slots.length).fill('')
      );
      if (needInsert) {
        src.unshift(new Array(this.slots.length).fill(''));
      }
      if (!src[0]) src[0] = new Array(this.slots.length).fill('');
      for (const [, c, v] of changes) {
        src[0][c] = v;
      }
      this._robotRowIniting = true;
      try {
        this.hot.loadData(src);
      } finally {
        this._robotRowIniting = false;
      }
    }
  }

  /**
   * In robot application mode, pre-allocates `numRows` fresh ontology IDs for
   * the current DH by scanning **all** loaded DH instances for already-used
   * numeric suffixes within the range defined by the schema-level annotations
   * `idrange_start` (required) and `idrange_end` (optional upper bound).
   *
   * `idrange_start` (e.g. `SWO_0100000`) provides:
   *   - the prefix and separator character ('_' or ':')
   *   - the zero-padding width for all generated IDs
   *   - the numeric floor of the allocation range
   *
   * IDs are filled gap-first from `idrange_start` upward: if `SWO_0100003`
   * and `SWO_0100007` are already in use, the next two IDs allocated are
   * `SWO_0100000` and `SWO_0100001` before the occupied ones are reached.
   * IDs above gaps that are already occupied are simply skipped over.
   *
   * Returns `{ ids: string[], colIdx: number }` or `null` when the current
   * DH has no `ontology_id` slot or the schema has no `idrange_start`.
   * Logs a warning and returns a partial result if `idrange_end` is reached.
   *
   * Future extension: move `idrange_start`/`idrange_end` to per-class
   * annotations to give each class its own numeric sub-range.
   */
  _allocateOntologyIds(numRows) {
    if (this._application !== 'robot') return null;

    const colIdx = this.slot_name_to_column?.['ontology_id'];
    if (colIdx === undefined || colIdx === null) return null;

    const schema = this.context.template?.default?.schema;

    // idrange_start is required; it defines the floor, separator, and padding.
    const idrangeStartRaw = getAnnotationValue(schema?.annotations, 'idrange_start');
    if (!idrangeStartRaw) return null;

    const startMatch = /^(.+?)([_:])([0-9]+)$/.exec(String(idrangeStartRaw).trim());
    if (!startMatch) return null;

    const prefix    = startMatch[1];
    const separator = startMatch[2];
    const padWidth  = startMatch[3].length;
    const startNum  = parseInt(startMatch[3], 10);

    // Optional upper-bound safety check.
    const idrangeEndRaw = getAnnotationValue(schema?.annotations, 'idrange_end');
    const endNum = idrangeEndRaw
      ? parseInt(/([0-9]+)$/.exec(String(idrangeEndRaw).trim())?.[1], 10)
      : Infinity;

    // Collect all numeric suffixes already in use within [startNum, endNum].
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^${escapedPrefix}[_:]([0-9]+)$`);

    const existingNums = new Set();
    for (const dh of Object.values(this.context.dhs)) {
      const dhColIdx = dh.slot_name_to_column?.['ontology_id'];
      if (dhColIdx === undefined || dhColIdx === null) continue;
      const rowCount = dh.hot.countSourceRows();
      for (let row = 0; row < rowCount; row++) {
        const raw = dh.hot.getSourceDataAtCell(row, dhColIdx);
        if (!raw) continue;
        const m = pattern.exec(String(raw).trim());
        if (!m) continue;
        const num = parseInt(m[1], 10);
        if (num >= startNum && num <= endNum) existingNums.add(num);
      }
    }

    // Fill gaps from startNum upward; skip occupied slots, stop at endNum.
    const ids = [];
    let candidate = startNum;
    while (ids.length < numRows) {
      if (candidate > endNum) {
        console.warn(
          `[ontology_id] Range exhausted: cannot allocate ${numRows} IDs` +
          ` within ${idrangeStartRaw}–${idrangeEndRaw ?? '∞'}`
        );
        break;
      }
      if (!existingNums.has(candidate)) {
        ids.push(`${prefix}${separator}${String(candidate).padStart(padWidth, '0')}`);
        existingNums.add(candidate); // prevent intra-batch collisions
      }
      candidate++;
    }

    return ids.length ? { ids, colIdx } : null;
  }

  /**
   * In robot application mode, detect whether this tab's class has a "parent"
   * slot whose enum is self-referential (enum_uri === class_uri). When found,
   * store metadata in `this._selfRefEnum` so _rebuildSelfRefEnum() can
   * dynamically populate the parent dropdown from this table's rows.
   *
   * Detection criteria:
   *  - schema has application: robot
   *  - this class has class_uri: X
   *  - schema has an enum with enum_uri: X
   *  - this class has a slot named 'parent' that uses that enum
   *  - this class has a slot with slot_uri 'rdfs:label' (or name 'rdfs:label')
   */
  _setupSelfRefEnum() {
    if (this._application !== 'robot') return;

    const classObj = this.schema?.classes?.[this.template_name];
    const classUri = classObj?.class_uri;
    if (!classUri) return;

    // Find the 'parent' slot whose enum source has enum_uri matching class_uri.
    // Search via the slot (not by scanning all enums) to avoid false matches when
    // multiple enums share the same enum_uri.
    const parentSlotIndex = this.slots.findIndex(slot =>
      slot.name === 'parent' &&
      slot.sources?.some(src => this.schema.enums?.[src]?.enum_uri === classUri)
    );
    if (parentSlotIndex < 0) return;

    const enumName = this.slots[parentSlotIndex].sources.find(
      src => this.schema.enums?.[src]?.enum_uri === classUri
    );
    if (!enumName) return;

    // rdfs:label is required; it provides the permissible value key and text.
    const labelColIndex = this.slots.findIndex(
      s => s.slot_uri === 'rdfs:label' || s.name === 'rdfs:label'
    );
    if (labelColIndex < 0) return;

    const ontIdColIndex = this.slots.findIndex(s => s.name === 'ontology_id');
    const isAColIndex   = this.slots.findIndex(s => s.name === 'is_a');

    this._selfRefEnum = { enumName, parentSlotIndex, labelColIndex, ontIdColIndex, isAColIndex };
    // Initialise the slot cache from schema.yaml's existing permissible_values
    // (OWL-derived at generation time).  No table scan needed.
    this._refreshSelfRefEnumSlotCache();
  }

  /**
   * Sync the slot cache for the self-referential parent enum from the current
   * value of schema.enums[enumName].permissible_values.
   *
   * Called after every CRUD mutation (add / rename / delete entry, update
   * meaning or is_a) so the HOT parent-column dropdown stays up to date.
   * Also called once from _setupSelfRefEnum() to initialise the dropdown
   * from the schema.yaml values without scanning the table.
   */
  _refreshSelfRefEnumSlotCache() {
    const { enumName, parentSlotIndex } = this._selfRefEnum;
    const permissibleValues = this.schema.enums[enumName]?.permissible_values ?? {};

    const parentSlot = this.slots[parentSlotIndex];
    parentSlot.permissible_values ??= {};
    parentSlot.permissible_values[enumName] = permissibleValues;
    parentSlot.merged_permissible_values = { ...permissibleValues };

    const flatVocab = this.context.stringifyNestedVocabulary(permissibleValues);
    parentSlot.flatVocabulary      = [...flatVocab];
    parentSlot.flatVocabularyLCase = flatVocab.map(v => v.trim().toLowerCase());

    this.updateColumnSettings(parentSlotIndex, { source: this.updateSources(parentSlot) });
  }

  /**
   * Rebuild the self-referential parent enum from the current HOT table data.
   *
   * Row 0 is the ROBOT directive row and is skipped. Each subsequent non-empty
   * row contributes one permissible value:
   *   rdfs:label  → permissible value key and text
   *   ontology_id → meaning
   *   is_a        → parent in the hierarchy (preserves the indented menu structure)
   *
   * After rebuilding, the HOT column source for the 'parent' slot is refreshed
   * via updateColumnSettings() so the dropdown reflects the latest table contents.
   *
   * NOTE: this full-scan rebuild is no longer called automatically.  The enum
   * is maintained incrementally via CRUD operations in afterChange /
   * afterRemoveRow.  This method is kept for explicit "sync from table" use.
   */
  _rebuildSelfRefEnum() {
    // Defer to shown.bs.tab if the containing tab pane is not yet visible.
    if (!this._isTabVisible()) {
      this._selfRefEnumPending = true;
      return;
    }

    const { enumName, parentSlotIndex, labelColIndex, ontIdColIndex, isAColIndex } = this._selfRefEnum;

    const permissibleValues = {};
    const rowCount = this.hot.countRows();
    // Row 0 in robot mode is the ROBOT directive row; start from row 1.
    const startRow = this._application === 'robot' ? 1 : 0;

    for (let row = startRow; row < rowCount; row++) {
      const rawLabel = this.hot.getSourceDataAtCell(row, labelColIndex);
      const label = rawLabel != null ? String(rawLabel).trim() : '';
      if (!label) continue;

      const pv = { text: label };

      if (ontIdColIndex >= 0) {
        const meaning = this.hot.getSourceDataAtCell(row, ontIdColIndex);
        if (meaning != null && String(meaning).trim()) pv.meaning = String(meaning).trim();
      }

      // The parent column's stored value IS the is_a for this term in the
      // hierarchy — selecting a parent term sets that row's ontology is_a.
      // A dedicated is_a column (if present) takes precedence.
      const parentVal = this.hot.getSourceDataAtCell(row, parentSlotIndex);
      if (parentVal != null && String(parentVal).trim()) pv.is_a = String(parentVal).trim();
      if (isAColIndex >= 0) {
        const isA = this.hot.getSourceDataAtCell(row, isAColIndex);
        if (isA != null && String(isA).trim()) pv.is_a = String(isA).trim();
      }

      permissibleValues[label] = pv;
    }

    // Keep the schema enum in sync so setSlotRangeLookup-style callers stay consistent.
    if (this.schema.enums[enumName]) {
      this.schema.enums[enumName].permissible_values = permissibleValues;
    }

    // Update the slot caches (mirrors what AppContext.setSlotRangeLookup does).
    const parentSlot = this.slots[parentSlotIndex];
    parentSlot.permissible_values ??= {};
    parentSlot.permissible_values[enumName] = permissibleValues;
    parentSlot.merged_permissible_values = { ...permissibleValues };

    const flatVocab = this.context.stringifyNestedVocabulary(permissibleValues);
    parentSlot.flatVocabulary     = [...flatVocab];
    parentSlot.flatVocabularyLCase = flatVocab.map(v => v.trim().toLowerCase());

    // Refresh the HOT column source for the parent slot.
    this.updateColumnSettings(parentSlotIndex, { source: this.updateSources(parentSlot) });
  }

  /**
   * Returns true if setting proposedParent as the parent of termLabel would
   * create a cycle in the self-referential enum hierarchy.
   *
   * A cycle exists when:
   *  - proposedParent === termLabel (direct self-reference), OR
   *  - termLabel already appears in proposedParent's ancestor chain
   *    (termLabel is an ancestor of proposedParent; making proposedParent
   *     the parent of termLabel would close a loop).
   */
  _wouldCreateCycle(termLabel, proposedParent) {
    if (proposedParent === termLabel) return true;
    const { parentSlotIndex, enumName } = this._selfRefEnum;
    const pv = this.slots[parentSlotIndex]?.permissible_values?.[enumName] ?? {};
    const visited = new Set();
    let current = proposedParent;
    while (current) {
      if (current === termLabel) return true;
      if (visited.has(current)) break; // guard against pre-existing cycles in data
      visited.add(current);
      current = pv[current]?.is_a ?? null;
    }
    return false;
  }

  /**
   * Create an array of cell properties specifying data type for all grid
   * columns. In past avoided handsontable validation here but this should be
   * reexamined. IT MAY BE that using batch() operations and not setDataAtCell,
   * that this is now solved.
   *
   * @param {Object} data See TABLE.
   * @return {Array<Object>} Cell properties for each grid column.
   */
  getColumns() {
    let ret = [];

    // NOTE: this single loop lets us assume that columns are produced in the same indexical order as the fields
    // Translating between columns and fields may be necessary as one can contain more information than the other.
    for (let slot of this.slots) {
      let col = {};
      if (slot.required) {
        col.required = slot.required;
      }
      if (slot.recommended) {
        col.recommended = slot.recommended;
      }

      col.name = slot.name;
      // FUTURE: Implement this - it allows columns to be referenced by name,
      // but affects a number of handsontable calls, e.g. event 
      // grid_changes[1] is slot name instead of integer.
      // col.data = slot.name;

      /* A field with .sources indicates that one or more enumerations 
       * are involved, and so it should use a select or multiselect 
       * pulldown menu.
       * Both have to handle indentation of choices where enumeration
       * has "is_a" parents.
       * Note that single select pulldown list handled by enablemultiselection()
       * has div class="handsontableEditor listbox handsontable".
       */ 
      // HOT 16.1 upgrade note: PR #11773 (https://github.com/handsontable/handsontable/pull/11773)
      // adds a native key/value feature for autocomplete and dropdown editors: source can be an
      // array of {key, value} objects, the editor shows values to the user but persists key/value
      // objects to the dataset.  It also adds valueGetter/valueSetter at table/column/cell level.
      // When upgrading, the custom 'key-value-list' cell type (single-select enums below) could be
      // replaced by the native autocomplete/dropdown key/value source, and multiKeyValueListRenderer
      // could delegate to HOT's own value-display path instead of maintaining a parallel renderer.
      col.source = null;
      if (slot.sources) {
        col.source = this.updateSources(slot);
        if (slot.multivalued === true) {
          col.type = 'autocomplete';
          // Prevents 'autocomplete' renderer which is regular pulldown from
          // showing as well:
          col.editor = 'text';
          col.renderer = 'multiKeyValueListRenderer';
          col.meta = {datatype: 'multivalued'} // metadata
        } else {
          // Autocomplete allows filter as you type selection but source expecting just a single word.
          //col.type = 'autocomplete'; // Issue is HandsonTable 13.0.1 doesn't provide indentation.
          col.type = 'key-value-list';
        }
      } else if (slot.multivalued === true) {
        // Free-text multivalued: no enum source.  Mirror the enum-backed
        // multivalued setup so HOT treats the column consistently.
        // col.source is left null; enableMultiSelection() detects via
        // meta.meta.datatype rather than requiring a truthy source.
        col.type = 'autocomplete';
        col.editor = 'text'; // suppress the autocomplete dropdown
        col.renderer = 'multiKeyValueListRenderer';
        col.meta = {datatype: 'multivalued'};
      }

      switch (slot.datatype) {
        case 'xsd:boolean':
          // Only use native checkbox for pure boolean fields. Fields that also
          // have vocabulary sources (e.g. NullValueField mixed with boolean)
          // remain key-value-list so their picklist values are preserved.
          if (!slot.sources) {
            col.type = 'checkbox';
            col.checkedTemplate = true;
            col.uncheckedTemplate = false;
            col.width = checkboxColWidth(slot.title || slot.name || '');
          }
          break;
        case 'xsd:date':
          col.type = 'dh.date';
          col.allowInvalid = true; // making a difference?
          col.flatpickrConfig = {
            dateFormat: this.dateFormat, //yyyy-MM-dd
            enableTime: false,
          };
          break;
        case 'xsd:dateTime':
          col.type = 'dh.datetime';
          col.flatpickrConfig = {
            dateFormat: this.datetimeFormat,
          };
          break;
        case 'xsd:time':
          col.type = 'dh.time';
          col.flatpickrConfig = {
            dateFormat: this.timeFormat,
          };
          break;
      }

      if (typeof slot.getColumn === 'function') {
        col = slot.getColumn(this, col);
      }

      ret.push(col);
    }

    return ret;
  }

  /** Function for initializing Handsontable dropdown and key-value-list element
   * source.  Call to refresh a given col specification with dynamic content.
   *  Note that Dataharmonizer ".sources" => Column ".source"
   */
  updateSources(slot) {
    let options = [];
    const multiSource = slot.sources.length > 1;

    slot.sources.forEach((source) => {
      // Prepend a non-selectable group header for slots with multiple sources.
      if (multiSource) {
        const groupTitle = this.schema.enums?.[source]?.title || source;
        options.push({
          depth:         0,
          label:         groupTitle,
          value:         '\x00' + source,
          _id:           '\x00' + source,
          optgroup:      source,
          isGroupHeader: true,
        });
      }

      if (!slot.permissible_values || !(source in slot.permissible_values)) {
        dhAlert(`Schema Programming Error: Slot range references enumeration ${source} but this was not found in enumeration dictionary`);
      }
      // This case catches empty menus, which merits an error in end-user DH but is ok in Schema Builder.
      else if ((this.schema.name !== "DH_LinkML") && !slot.permissible_values[source]) {
        dhAlert(`Schema Programming Error: Slot range enumeration's ${source} has no selections!`);
      }
      else {
        const sortedItems = this._buildSortedSourceItems(
          slot.permissible_values[source] || {}
        );
        sortedItems.forEach(item => { item.optgroup = source; });
        options.push(...sortedItems);
      }
    });
    // Pre-compute the widest visible label (text + depth indentation) so the
    // single-select KeyValueEditor can size its column without re-measuring
    // every time the dropdown opens.  Depth indentation matches the CSS
    // .selectDepth_N { padding-left: N*20px } rules in data-harmonizer.css.
    // Font approximates the HOT cell font (0.82rem ≈ 13px sans-serif).
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = '13px sans-serif';
    let maxLabelPx = 0;
    for (const item of options) {
      if (!item.isGroupHeader) {
        const w = ctx.measureText(item.label).width + (item.depth || 0) * 20;
        if (w > maxLabelPx) maxLabelPx = w;
      }
    }
    options.maxLabelPx = Math.ceil(maxLabelPx);

    //console.log("picklist for ", slot.name, options, slot.multivalued)
    return options;
  }

  /**
   * Build a flat list of options from a permissible_values map, optionally
   * sorted alphabetically within each is_a sibling group.
   *
   * Alphabetical sorting is applied only when all three conditions hold:
   *   1. The schema defines at least one translation locale
   *      (schema.extensions.locales.value is non-empty).
   *   2. Every permissible-value key in this enum is non-numeric.
   *      Numeric keys (e.g. '1'–'9') indicate an ordered scale that must
   *      not be rearranged.
   *   3. Every key equals its pv.title, meaning the schema author used
   *      display-friendly labels as keys rather than opaque codes.
   *      When keys and titles differ the key carries domain-defined order.
   *
   * When the conditions are not met the schema-defined insertion order is
   * preserved throughout, including within is_a hierarchies.
   *
   * @param {Object} pvMap  permissible_values object for one enum source
   * @returns {Array<{depth,label,value,_id}>}
   */
  _buildSortedSourceItems(pvMap) {
    const items = Object.values(pvMap);

    // Determine whether alphabetical sorting is appropriate for this enum.
    const hasLocales =
      Object.keys(this.schema?.extensions?.locales?.value || {}).length > 0;
    const shouldSort = hasLocales && Object.entries(pvMap).every(([key, pv]) => {
      // Condition 2: reject numeric keys (e.g. '1', '2', '9').
      if (key.trim() !== '' && !isNaN(key)) return false;
      // Condition 3: reject keys that differ from their display title.
      if (pv.title !== undefined && key !== pv.title) return false;
      return true;
    });

    // Group by parent code (null = root).
    // A pv appears under its is_a parent (or null for root items) AND under
    // each code listed in its mixins array, allowing one item to surface under
    // multiple thematic parents (e.g. a river that spans two provinces).
    // Map preserves insertion order, so schema order is kept when not sorting.
    const byParent = new Map();
    byParent.set(null, []);
    for (const pv of items) {
      const parents = [pv.is_a ?? null];
      if (Array.isArray(pv.mixins)) {
        for (const mp of pv.mixins) {
          if (!parents.includes(mp)) parents.push(mp);
        }
      }
      for (const parent of parents) {
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push(pv);
      }
    }

    // Sort each sibling group alphabetically by display label (only if warranted).
    if (shouldSort) {
      for (const siblings of byParent.values()) {
        siblings.sort((a, b) =>
          (a.title || a.text).localeCompare(b.title || b.text)
        );
      }
    }

    // Pre-compute which terms need a disambiguation suffix.
    // A term needs one when its display title is shared by another term in the
    // same enum (same label, different key) OR when it has at least one mixin.
    // The suffix lists the titles of the is_a parent and each mixin parent,
    // e.g. "Adams Lake (Thompson Country; Columbia-Shuswap)".
    const titleCount = new Map();
    for (const pv of items) {
      const lbl = pv.title || pv.text;
      titleCount.set(lbl, (titleCount.get(lbl) ?? 0) + 1);
    }
    const getLabel = (pv) => {
      const lbl = pv.title || pv.text;
      const isDupe  = (titleCount.get(lbl) ?? 0) > 1;
      const hasMixins = Array.isArray(pv.mixins) && pv.mixins.length > 0;
      if (!isDupe && !hasMixins) return lbl;
      const parentCodes = [
        ...(pv.is_a ? [pv.is_a] : []),
        ...(Array.isArray(pv.mixins) ? pv.mixins : []),
      ];
      if (parentCodes.length === 0) return lbl;
      const parentTitles = parentCodes.map(code => {
        const p = pvMap[code];
        return p ? (p.title || p.text || code) : code;
      });
      return `${lbl} (${parentTitles.join('; ')})`;
    };

    // DFS traversal to produce a flat array that preserves depth.
    // `emitted` tracks every code that has already been rendered; a pv is
    // rendered at most once (under its first-encountered parent, which is
    // always the is_a parent when one exists).  This prevents duplicates
    // when a pv lists both is_a and mixins that point to sibling parents,
    // while the disambiguation label still shows all parent names.
    // `emitted` also guards against cycles: once a code is emitted it is
    // never recursed into again.
    const result = [];
    const emitted = new Set();
    const traverse = (parentCode, depth) => {
      for (const pv of byParent.get(parentCode) || []) {
        if (emitted.has(pv.text)) continue;
        emitted.add(pv.text);
        result.push({
          depth,
          label:   getLabel(pv),
          value:   pv.text,
          _id:     pv.text,
          aliases: Array.isArray(pv.aliases) ? pv.aliases.join(' ') : '',
        });
        traverse(pv.text, depth + 1);
      }
    };
    traverse(null, 0);
    return result;
  }

  /**
   * Enable multiselection input control on cells which have options and a multivalued metadata type.
   * Indentation workaround: multiples of "  " double space before label are
   * taken to be indentation levels.
   * @param {Object} hot Handonstable grid instance.
   * @param {Object} data See TABLE.
   * @return {Object} Grid instance with multiselection enabled on columns
   * specified as such in the vocabulary.
   */
  enableMultiSelection() {
    const self = this;
    const dh = this.hot;
    this.hot.addHook('afterBeginEditing', function (row, col) {
        let meta = dh.getColumnMeta(col);
        if (meta.meta?.datatype === 'multivalued') {

          $('#multiselect-text').html(
            `<span>${self.slots[col].title}</span>
            <select multiple class="multiselect" rows="15"></select>`
          );

          // Separate group-header items (inserted by updateSources for multi-source
          // slots) from the actual selectable options.  Selectize's native optgroups
          // API is used so headers are rendered but are never selectable.
          // meta.source is null for pure free-text multivalued columns.
          const allSource       = meta.source || [];
          const optgroups       = allSource
            .filter(o => o.isGroupHeader)
            .map(o => ({ value: o.optgroup, label: o.label }));
          // Always create a new array so the allowFreeText pre-population loop
          // cannot mutate meta.source and leak cell-specific free-text values
          // into subsequent cells in the same column.
          const selectableOpts  = optgroups.length > 0
            ? allSource.filter(o => !o.isGroupHeader)
            : allSource.slice();
          const hasGroups       = optgroups.length > 0;

          const selectizeCfg = {
            plugins:      ['remove_button'], // adds × to each chip for click-to-remove
            maxItems:     null,
            searchField:  ["_id", "label", "aliases"], // also match key and aliases
            options:      selectableOpts,
            delimiter:    MULTIVALUED_DELIMITER,
            items:        dh.getDataAtCell(row, col)?.split(MULTIVALUED_DELIMITER) || [],
            hideSelected: false,
            // Use plain substring matching so that regex special characters
            // like ( ) [ ] in the typed query are handled safely by sifter's
            // own escape_regex().  The default respect_word_boundaries:true
            // prepends \b to every token regex; \b\( never matches because (
            // is a non-word char preceded by a space (also non-word), so no
            // word boundary exists there.  Disabling word-boundary mode makes
            // the search a pure case-insensitive substring filter.
            respect_word_boundaries: false,
            // Do not open the dropdown automatically when the input receives
            // programmatic focus (shown.bs.modal step 1).  The dropdown is
            // opened explicitly in a setTimeout after all HOT/Bootstrap frame
            // cycles have settled (step 2), which avoids focus-stealing races.
            openOnFocus: false,
            // Keep the cursor in the input after a selection so the user can
            // continue typing or make additional picks without an extra click.
            onChange: function() {
              this.focus();
            },
            render: {
              // Label shown for a selected item in the input control.
              item: function (data, escape) {
                return '<div>' + escape(data.label) + '</div>';
              },
              // Each option row in the dropdown list.
              option: (data, escape) => {
                let indentation = 'selectDepth_' + (parseInt(data.depth) + 1);
                return `<div class="option ${
                  data.value === '' ? 'selectize-dropdown-emptyoptionlabel' : ''
                } ${indentation}">${escape(data.label)}</div>`;
              },
            },
            // Fade the dropdown in rather than revealing it instantly.
            // An instantaneous appearance can place menu items under the mouse
            // cursor, causing a mouseover/mousedown event to fire and
            // inadvertently add an item to the selection.  The brief fade
            // keeps the menu unclickable long enough that no such event fires.
            //
            // NOTE: the previous implementation used $dropdown.hide().slideDown(200).
            // The synchronous .hide() (display:none) caused browsers to silently
            // move keyboard focus from the Selectize <input> to document.body,
            // leaving the text cursor absent when the cell had pre-existing values.
            // Using opacity + pointer-events avoids any display change and therefore
            // does not disturb focus on the sibling .selectize-input element.
            onDropdownOpen: function($dropdown) {
              $dropdown
                .css({ opacity: 0, 'pointer-events': 'none' })
                .animate({ opacity: 1 }, 200, function () {
                  $(this).css({ opacity: '', 'pointer-events': '' });
                });
            },
          };

          if (hasGroups) {
            selectizeCfg.optgroups     = optgroups;
            selectizeCfg.optgroupField = 'optgroup';
            selectizeCfg.render.optgroup_header = (data, escape) =>
              `<div class="dh-selectize-group-header">${escape(data.label)}</div>`;
          }

          // Enable Selectize's `create` option for free-text entry when:
          //   (a) the column has no enum vocabulary (pure free-text multivalued), or
          //   (b) the slot mixes a string/token range with enum sources.
          // slot.datatype is 'xsd:token' for WhitespaceMinimizedString/token and
          // 'string' for the plain string type; other datatypes (integer, date, …)
          // must not enable free-text creation in a picklist context.
          // col is a visual column index; self.slots is indexed by physical column.
          // Convert so that hidden/reordered columns don't produce the wrong slot.
          const physCol = dh.toPhysicalColumn ? dh.toPhysicalColumn(col) : col;
          const slot = self.slots[physCol];
          const isFreeTextOnly = !meta.source?.length; // pure free-text: null or empty source
          const allowFreeText = isFreeTextOnly
            || slot?.datatype === 'xsd:token' || slot?.datatype === 'string';
          if (allowFreeText) {
            // Treat undefined datatype as token (trim + collapse spaces) for
            // pure free-text columns whose type may not resolve in meta-schema.
            const isToken = slot?.datatype === 'xsd:token' || !slot?.datatype;
            // Pre-populate options with any existing free-text values that are
            // not part of the enum vocabulary so Selectize displays them as
            // already-selected items when the modal opens.
            const existingOptValues = new Set(selectableOpts.map(o => o.value));
            const normalizedItems = [];
            for (const v of (selectizeCfg.items || [])) {
              const norm = isToken
                ? v.trim().replace(/\s+/g, ' ')
                : v.trim();
              if (norm && !existingOptValues.has(norm)) {
                selectableOpts.push({ value: norm, label: norm, _id: norm, depth: 0 });
                existingOptValues.add(norm);
              }
              if (norm) normalizedItems.push(norm);
            }
            // For pure free-text columns replace items with normalised values so
            // they match the option value fields added above.  Enum-backed items
            // stay as-is since their keys already match the vocabulary.
            if (isFreeTextOnly) selectizeCfg.items = normalizedItems;
            // create: function — called when the user types a value and presses Enter.
            selectizeCfg.create = (input) => {
              const v = isToken
                ? input.trim().replace(/\s+/g, ' ')
                : input.trim();
              return { value: v, label: v, _id: v, depth: 0 };
            };
          }

          $('#multiselect-text .multiselect')
            .selectize(selectizeCfg) // must be rendered when html is visible
            // See https://selectize.dev/docs/events

          // HACK TO GET A SINGLE beforeChange event on "OK" of .selectize
          // so that validation happens only once on updated multiselect items.
          // This is key to saving selected content.
          $('#multiselect-modal button[data-dismiss]').off().on('click', function () {
            // Scope to the clicked button's own modal so that in multi-DH contexts
            // (schema editor with 12 DH instances, each appending #multiselect-modal
            // to body) we read from the active modal rather than the first DOM match.
            const $thisModal = $(this).closest('[id="multiselect-modal"]');
            let newValCsv = formatMultivaluedValue(
              $thisModal.find('.multiselect').val()
            );
            // Only write back if the value actually changed.  An empty Selectize
            // produces '' while the HOT cell may hold null; treating both as ''
            // prevents spurious beforeChange events (which trigger the SchemaEditor
            // propagation dialog) when OK is pressed without making any edits.
            const currentVal = dh.getDataAtCell(row, col) ?? '';
            if (newValCsv !== currentVal) {
              dh.setDataAtCell(row, col, newValCsv, 'multiselect_change');
            }
          })

          // Cancel the HOT text editor BEFORE showing the modal.
          // modal('show') moves focus to the modal, which causes HOT's textarea
          // to fire focusout → finishEditing(false) → commits '' to the cell.
          // On the second visit to a non-empty cell (e.g. locales='sq'), this
          // triggers beforeChange(old='sq', new='') → setLocales → DELETE dialog.
          // finishEditing(true) cancels the editor without committing, preventing
          // the spurious beforeChange.
          if (dh.getActiveEditor()?.isOpened()) {
            dh.getActiveEditor().finishEditing(true); // cancel, no beforeChange
          }
          $('#multiselect-modal').modal('show');
          // finishEditing above causes HOT to schedule listen()/rootElement.focus()
          // via rAF/setTimeout.  Calling unlisten() here prevents HOT from fighting
          // Bootstrap's focus trap: without this, Bootstrap intercepts HOT's focus
          // attempt and redirects focus to the .modal element, leaving the Selectize
          // input without a text cursor.
          dh.unlisten();
          // Defer focus and dropdown-open until the modal animation is complete.
          $('#multiselect-modal').one('shown.bs.modal', () => {
            const input = document.querySelector('#multiselect-text .selectize-input input');
            const sz    = document.querySelector('#multiselect-text .multiselect')?.selectize;
            if (!input) return;
            // Step 1: give the input keyboard focus so the text cursor appears.
            // openOnFocus:false in the Selectize config means onFocus will NOT
            // call open(), so no onDropdownOpen animation fires on this focus()
            // call and focus remains stable.
            input.focus();
            // Step 2: open the dropdown after a brief delay, once all HOT/Bootstrap
            // rAF cycles triggered by finishEditing above have fully settled.
            // sz.open() internally calls self.focus() (a no-op if already focused)
            // then opens the dropdown cleanly — no focus contention at this point.
            if (sz) {
              setTimeout(() => {
                if (document.querySelector('[id="multiselect-modal"].show') && !sz.isOpen) {
                  sz.open();
                }
              }, 100);
            }
          });
          // Re-activate HOT keyboard handling when the modal is dismissed for
          // any reason (OK, Escape, or clicking outside).
          $('#multiselect-modal').one('hidden.bs.modal', () => {
            dh.listen();
          });
        }
    });
  }

  fillColumn(colname, value) {
    const fieldYCoordinates = this.getFieldYCoordinates();

    // console.log(
    //   colname,
    //   value,
    //   fieldYCoordinates,
    //   this.getFieldNameMap(fields),
    //   this.getFieldTitleMap(fields)
    // );

    // ENSURE colname hasn't been tampered with (the autocomplete allows
    // other text)
    if (colname in fieldYCoordinates) {
      let changes = [];
      for (let row = 0; row < this.hot.countRows(); row++) {
        // .countSourceRows()??
        if (!this.hot.isEmptyRow(row)) {
          let col = fieldYCoordinates[colname];
          if (this.hot.getDataAtCell(row, col) !== value) {
            changes.push([row, col, value]);
          }
        }
      }
      if (changes.length > 0) {
        this.hot.setDataAtCell(changes);
        this.render();
      }
    }
  }

  /**
   * Get an HTML string that describes a field, its examples etc. for display
   * in column header.
   * @param {Object} field Any object under `children` in TABLE.
   * @return {String} HTML string describing field.
   */
  getComment(field) {
    let slot_dict = this.getCommentDict(field);
    const applyTitle = this.context?.schemaEditor
      ? (s) => this.context.applyDhTermsToTitle(s)
      : (s) => s;

    let ret = '';

    // NOTE: shares internationalization with sidebar
    // Should probably abstract the HTML into its own component template
    if (this.columnHelpEntries.includes('column')) {
      ret += `<p><strong data-i18n="help-sidebar__column">${i18next.t(
        'help-sidebar__column'
      )}</strong>: ${applyTitle(slot_dict.title)}<br><span class="coding_name">(${slot_dict.name})</span></p>`;
    }

    // Requires markup treatment of URLS.
    const slot_uri = this.renderSemanticID(field.slot_uri);
    if (field.slot_uri && this.columnHelpEntries.includes('slot_uri')) {
      ret += `<p><strong data-i18n="help-sidebar__column">${i18next.t(
        'help-semantic_uri'
      )}</strong>: ${slot_uri}</p>`;
    }

    if (slot_dict.description && this.columnHelpEntries.includes('description')) {
      ret += `<p><strong data-i18n="help-sidebar__description">${i18next.t(
        'help-sidebar__description'
      )}</strong>: ${slot_dict.description}</p>`;
    }

    if (slot_dict.unit && this.columnHelpEntries.includes('unit')) {
      ret += `<p><strong data-i18n="help-sidebar__unit">${i18next.t(
        'help-sidebar__unit'
      )}</strong>: ${slot_dict.unit}</p>`;
    }

    if (slot_dict.guidance && this.columnHelpEntries.includes('guidance')) {
      ret += `<p><strong data-i18n="help-sidebar__guidance">${i18next.t(
        'help-sidebar__guidance'
      )}</strong>: ${slot_dict.guidance}</p>`;
    }

    if (slot_dict.examples && this.columnHelpEntries.includes('examples')) {
      ret += `<p><strong data-i18n="help-sidebar__examples">${i18next.t(
        'help-sidebar__examples'
      )}</strong>: </p>${slot_dict.examples}`;
    }

    if (slot_dict.sources && this.columnHelpEntries.includes('menus')) {
      ret += `<p><strong data-i18n="help-sidebar__menus">${i18next.t(
        'help-sidebar__menus'
      )}</strong>: </p>${slot_dict.sources}`;
    }

    return renderContent(ret);
  }

  getCommentDict(field) {
    /* ENUMERATIONS AREN'T GETTING TRANSLATED?
     */
    let guide = {
      title: field.title,
      name: field.name,
      slot_uri: field.slot_uri,
      description: urlToClickableAnchor(
        field.description && this.context?.applyDhTerms
          ? this.context.applyDhTerms(field.description)
          : field.description
      ) || '',
      unit: getUnitDescription(field),
      guidance: '',
      examples: '',
      sources: '',
      menus: '',
    };

    let guidance = [];
    if (field.comments && field.comments.length > 0) {
      const applyTerms = this.context?.applyDhTerms?.bind(this.context) ?? (s => s);
      const comments = Array.isArray(field.comments) ? field.comments : [field.comments];
      guidance = guidance.concat(comments.map(c => applyTerms(c)));
    }
    if (field.pattern) {
      guidance.push(
        i18next.t('reference_guide_msg_pattern_regex') + '<br>' + field.pattern
      );
    }
    if (field.structured_pattern) {
      guidance.push(
        i18next.t('reference_guide_msg_pattern_hint') +
          ' ' +
          field.structured_pattern.syntax
      );
    }
    const { minimum_value, maximum_value } = getNumericConstraints(field, this.schema);
    const hasMinValue = minimum_value != null;
    const hasMaxValue = maximum_value != null;
    if (hasMinValue || hasMaxValue) {
      let paragraph = i18next.t('reference_guide_msg_value_comparison') + ' ';
      if (hasMinValue && hasMaxValue) {
        paragraph +=
          i18next.t('reference_guide_msg_value_comparison_btwn_1') +
          ` ${minimum_value} ` +
          i18next.t('reference_guide_msg_value_comparison_btwn_2') +
          ` ${maximum_value} ` +
          i18next.t('reference_guide_msg_value_comparison_btwn_3');
      } else if (hasMinValue) {
        paragraph +=
          i18next.t('reference_guide_msg_value_comparison_gte') +
          ` ${minimum_value}.`;
      } else if (hasMaxValue) {
        paragraph +=
          i18next.t('reference_guide_msg_value_comparison_lte') +
          ` ${maximum_value}.`;
      }
      guidance.push(paragraph);
    }
    if (field.identifier) {
      guidance.push(i18next.t('reference_guide_msg_unique_record'));
    }
    if (field.sources && field.sources.length) {
      let menus = [];
      for (const item of field.sources) {
        menus.push(
          '<a href="#' + item + '" target="Reference">' + item + '</a>'
        );
      }
      guide.menus = '<ul><li>' + menus.join('</li><li>') + '</li></ul>';
      guide.sources =
        '<ul><li>' + field.sources.join('</li><li>') + '</li></ul>';
    }
    if (field.multivalued) {
      guidance.push(i18next.t('reference_guide_msg_more_than_one_selection'));
    }

    guide.guidance = guidance
      .map(function (paragraph) {
        return paragraph + '<br>';
      })
      .join('\n');

    // Makes full URIs that aren't in markup into <a href>
    if (guide.guidance) 
      guide.guidance = urlToClickableAnchor(guide.guidance);

    if (field.examples && field.examples.length) {
      let examples = [];
      let first_item = true;
      for (const [, item] of Object.entries(field.examples)) {
        if (item.description && item.description.length > 0) {
          if (first_item === true) {
            examples.push(i18next.t(item.description) + ':\n<ul>');
            first_item = false;
          } else {
            examples += '</ul>' + i18next.t(item.description) + ':\n<ul>';
          }
        }

        if (first_item === true) {
          first_item = false;
          examples += '<ul><li>' + i18next.t(item.value) + '</li>';
        } else {
          examples += '<li>' + i18next.t(item.value) + '</li>';
        }
      }
      guide.examples = examples + '</ul>';
    }

    return guide;
  }

  /**
   * Used in /web/templates/ script export.js files
   * Get grid data without trailing blank rows.
   * @return {Array<Array<String>>} Grid data without trailing blank rows.
  */
  getTrimmedData() {
    const rowStart = 0;
    const rowEnd = this.hot.countRows() - this.hot.countEmptyRows(true) - 1;
    const colStart = 0;
    const colEnd = this.hot.countCols() - 1;
    return this.hot.getData(rowStart, colStart, rowEnd, colEnd);
  }


  /**
   * Used in /web/templates/ script export.js files
   * Modifies exportHeaders map of fields so that each field contains an array
   * of one or more source fields by name that are used to compose it.
   * This code works on exportHeaders as either a Map or an array of
   * [['field_name',[fields],...]
   * @param {Array} exportHeaders See `export.js`.
   * @param {Array<Object>} fields array of all source fields.
   * @param {String} prefix export column prefix
   */
  getHeaderMap(exportHeaders, fields, prefix) {
    var headerMap = {};
    if (exportHeaders instanceof Map) {
      exportHeaders.forEach((headerIndex, headerValue) => {
        headerMap[headerValue] = headerIndex;
      });
    } else {
      // Array version: handles case where two columns have same name
      for (const [headerIndex, headerItem] of exportHeaders.entries()) {
        // Set mapping only for first instance of name. Access to
        // subsequent identical fields is handled in export.js loop.
        if (!(headerItem[0] in headerMap)) {
          headerMap[headerItem[0]] = headerIndex;
        }
      }
    }

    let field_message = [];
    let field_export_message = [];

    for (const [, field] of fields.entries()) {
      if (field.exportField && prefix in field.exportField) {
        for (const target of field.exportField[prefix]) {
          if ('field' in target) {
            var sources;
            if (exportHeaders instanceof Map) {
              if (target.field in headerMap) {
                field_export_message.push(target.field);
              } else {
                if (!exportHeaders.has(target.field)) {
                  field_message.push(target.field);
                  // Issue: all template driven exportHeader fields are showing AFTER export.js mentioned ones.
                  headerMap[target.field] = exportHeaders.length;
                  exportHeaders.set(target.field, []);
                }
              }
              let sources = exportHeaders.get(target.field);
              if (!sources) {
                console.warn('Malformed export.js exportHeader field:', target.field);
              }
              // If given field isn't already mapped, add it.
              if (sources.indexOf(field.name) == -1) {
                sources.push(field.name);
              }
              exportHeaders.set(target.field, sources);
            } else {
              // Save to array
              if (target.field in headerMap) {
                field_export_message.push(target.field);
              } else {
                // Add field to exportHeaders
                // Issue: can this handle many-to-one mapping?
                field_message.push(target.field);
                headerMap[target.field] = exportHeaders.length;
                exportHeaders.push([target.field, []]);
              }
              sources = exportHeaders[headerMap[target.field]][1];
              // As above
              if (sources.indexOf(field.name) == -1) {
                sources.push(field.name);
              }
              exportHeaders[headerMap[target.field]][1] = sources;
            }
          }
        }
      }
    }
    // This will output a list of fields added to exportHeaders by way of
    // template specification which haven't been included in export.js
    //if (field_message)
    //  console.log('Export fields added by template:', field_message)
    //if (field_export_message)
    //  console.log('Export fields stated in export.js):', field_export_message)
  }

  /**
   * This provides an export field composed of one or more more input
   * fields, separated by a ';' delimiter if not null.
   * nullOptionsDict allows conversion of "Missing" etc. metadata options to
   * target export system's version of these.
   * @param {String} headerName is field name of target export field
   * @param {Object} sourceRow
   * @param {Array<Object>} sourcetitles array of all source fields.
   * @param {Object} titleMap
   * @param {String} delimiter to separate multi-source field values with
   * @param {String} prefix of export format
   * @param {Map} nullOptionsMap conversion of Missing etc. to export db equivalent.
   * @returm {String} Concatenated string of values.
   */
  getMappedField(
    headerName,
    sourceRow,
    sourcetitles,
    sourceFields,
    titleMap,
    delimiter,
    prefix,
    nullOptionsMap = null,
    skipNull = false
  ) {
    const self = this;
    const mappedCell = [];
    for (const title of sourcetitles) {
      let mappedCellVal = sourceRow[titleMap[title]];
      if (!mappedCellVal) continue;
      mappedCellVal = mappedCellVal.trim();
      if (mappedCellVal.length === 0) continue;
      if (nullOptionsMap && nullOptionsMap.has(mappedCellVal)) {
        mappedCellVal = nullOptionsMap.get(mappedCellVal);
      }
      if (skipNull === true && (!mappedCellVal || mappedCellVal.length === 0)) {
        continue;
      }

      let field = sourceFields[titleMap[title]];

      // if sources exist, fetch transformed Value
      if (field.sources) {
        if (field.multivalued === true) {
          // Map list of internally-delimited choices
          for (let cellVal of mappedCellVal.split(MULTIVALUED_DELIMITER)) {
            mappedCell.push(
              self.getTransformedField(
                headerName,
                cellVal.trim(),
                field,
                prefix
              )
            );
          }
        } else {
          // Map single choice
          mappedCell.push(
            self.getTransformedField(headerName, mappedCellVal, field, prefix)
          );
        }
      } else {
        // No mapping.
        mappedCell.push(mappedCellVal);
      }
    }

    return mappedCell.join(delimiter);
  }

  /**
   * Given a table row, output a value based on the following conditional:
   * ```
   * if (value in headerNameToCheck == valToMatch) {
   *   return value in headerNameToOutput;
   * } else {
   *   return "";
   * }
   * ```
   * TODO is there any need for additional complexities in getMappedField?
   *   i.e., transforming field
   * @param {string} headerNameToCheck Field name of user-inputted vals to check
   * against `valToMatch`.
   * @param {string} valToMatch Value to match user-inputted vals against during
   * conditional.
   * @param {string} headerNameToOutput Field name of user-inputted vals to
   * return if conditional is satisfied.
   * @param {string[]} inputRow Table row.
   * @param {Object<string, number>} sourceFieldNameMap `getFieldNameMap` return
   * val.
   * @return {string} `valToMatch` if condition is satisfied; empty str
   * otherwise.
   * 
   * USED IN GRDI EXPORT
   */
  getIfThenField(
    headerNameToCheck,
    valToMatch,
    headerNameToOutput,
    inputRow,
    sourceFieldNameMap
  ) {
    const valToCheck = inputRow[sourceFieldNameMap[headerNameToCheck]];
    const valToOutput = inputRow[sourceFieldNameMap[headerNameToOutput]];
    return valToCheck === valToMatch ? valToOutput : '';
  }

  /**
   * Given a table row, find the intersection of user-inputted values in
   * `headerNameToCheck` and vals in `matchedValsSet`.
   * @param {string} headerNameToCheck Field name of user-inputted vals to
   * intersect against `matchedValsSet`.
   * @param {Set<string>} matchedValsSet Set of values that user-inputted vals
   * are intersected against.
   * @param {string[]} inputRow Table row.
   * @param {Object<string, number>} sourceFieldNameMap `getFieldNameMap` return
   * val.
   * @return {string} Intersection of user-inputted values in
   * `headerNameToCheck` and vals in `matchedValsSet`.
   * 
   * USED IN GRDI EXPORT
   */
  getMatchedValsField(
    headerNameToCheck,
    matchedValsSet,
    inputRow,
    sourceFieldNameMap
  ) {
    const valsToCheckStr = inputRow[sourceFieldNameMap[headerNameToCheck]];
    if (!valsToCheckStr) return '';

    const valsToCheckArray = valsToCheckStr.split(MULTIVALUED_DELIMITER).map(v => v.trim());
    const valsToOutputArray = valsToCheckArray.filter((e) =>
      matchedValsSet.has(e)
    );
    return valsToOutputArray.join(MULTIVALUED_DELIMITER);
  }

  /**
   * Given a table row, and an ordered collection of field names, return the
   * first non-null field val.
   * @param {string[]} headerNamesToCheck Field names of user-inputted vals to
   * check for non-null vals, in 0-indexed order.
   * @param {string[]} inputRow Table row.
   * @param {Object<string, number>} sourceFieldNameMap `getFieldNameMap` return
   * val.
   * @return {string} First non-null val in `headerNamesToCheck`.
   * 
   * USED 1ce in GRDI EXPORT
   */
  getFirstNonNullField(headerNamesToCheck, inputRow, sourceFieldNameMap) {
    const nullValsSet = new Set(
      Object.keys(this.schema.enums.NullValueMenu.permissible_values).concat([
        '',
        null,
      ])
    );
    const valsToCheck = headerNamesToCheck.map((headerName) => {
      const valToCheck = inputRow[sourceFieldNameMap[headerName]];
      // TODO trim because copy pasting from excel == '\r\n'; wider issue?
      return typeof valToCheck === 'string' ? valToCheck.trim() : valToCheck;
    });
    const firstNonNullVal = valsToCheck.find((e) => !nullValsSet.has(e));
    return firstNonNullVal ? firstNonNullVal : '';
  }

  /**
   * Some enumeration values get mapped over to export format values.
   *
   * @param {String} headerName column to export to.
   * @param {String} value to be exported.
   * @param {Array<String>} field to examine for mappings.
   * @param {String} prefix of export format to access in .exportField dictionary.
   */
  getTransformedField(headerName, value, field, prefix) {
    const self = this;
    if (field.sources) {
      // iterate thru and will return the first match found in field.sources
      for (const source_index in field.sources) {
        const term =
          self.schema.enums[field.sources[source_index]].permissible_values[
            value
          ];
        // Looking for term.exportField['GRDI'] for example:
        if (term && term.exportField && prefix in term.exportField) {
          // Here mapping involves a value substitution
          // Note possible [target field]:[value] twist
          for (let mapping of term.exportField[prefix]) {
            // Usually there's just one target field, but one can map a
            // source field to more than one target.
            if (!mapping.field) {
              return mapping.value;
            }
            if (mapping.field === headerName) {
              return mapping.value;
            }
          }
        }
      }
    }
    return value;
  }

  /**
   * Return first and last items of a delimited string
   * @param {String} value A string of values separated by delimiter.
   * @param {String} delimiter A character which is a delimiter
   * @return {String} A string of at most 2 values.
   */
  concatFirstLastField(value, delimiter) {
    if (value.indexOf(delimiter) !== -1) {
      let fields = value.split(delimiter);
      return fields[0] + ':' + fields[fields.length - 1];
    }
    return value;
  }

  /**
   * If given value is a null value, normalize its capitalization
   * @param {String} value to check.
   * @param {Object} nullOptionsMap dictionary of null values.
   * @return {String} value
   */
  fixNullOptionCase(value, nullOptionsMap) {
    if (value) {
      const valuelc = value.toLowerCase();
      if (nullOptionsMap.has(valuelc)) {
        const value2 = nullOptionsMap.get(valuelc);
        if (value != value2) value = value2;
      }
    }
    return value;
  }

  /**
   *
   * From field_rules.js
   *
   */

  /**
   * fieldChangeRules() is triggered when user changes a value on a cell,
   * before that change is committed.
   *
   * IMPORTANT: Value of cell user is changing is in change[3], not in
   * this.hot.getDataAtCell(row, col) - the getDataAtCell() is old value.
   *
   * Iterate through rules set up for named columns
   * Like matrixFieldChangeRules but this is triggered by a single change
   * by a user edit on a field cell. This creates complexity for fields that
   * work together, e.g. either of first two fields of
   * [field][field unit][field bin] could have been focus of change.
   * Code would be simpler if we could just pass data row reference to
   * binChangeTest() but instead we have to construct matrix[row] ={cols ...}
   *
   * @param {Array} change array [row, col, ? , value]
   * @param {Object} fields See `data.js`.
   * @param {Array} triggered_changes array BY REFERENCE. One or more changes is
   *                appended to this.
   */
  fieldChangeRules(change, fields, triggered_changes) {
    const row = change[0];
    const col = change[1];
    const field = fields[col];
    //console.log("fieldChangeRules", change, triggered_changes)

    if (!field) {
      console.log("Cut and paste action, no field yet?", change, col);
      return;
    }

    // Test field against capitalization change.
    if (field.capitalize && change[3] && change[3].length > 0) {
      change[3] = changeCase(change[3], field);
    }

    // Rules that require a particular column following and/or preceeding
    // current one.
    if (fields.length > col + 1) {
      // We're prepping a SPARSE ARRAY here for binChangeTest()
      // Its a string because currently
      let matrix = [];
      matrix[row] = {}; // Essential for creating sparse array.
      let matrixRow = matrix[row];
      matrixRow[col] = change[3]; // prime changed value

      const prevName = col > 0 ? fields[col - 1].name : null;
      const nextName = fields.length > col + 1 ? fields[col + 1].name : null;

      // On [field] where next field is [field unit]
      if (nextName === field.name + '_unit') {
        if (field.datatype === 'xsd:date') {
          // Transform ISO 8601 date to bin year / month granularity.
          // This literally resets day or month to /01/ value based on
          // granularity, for information accuracy or obfuscation purposes.
          // "day" granularity is taken care of by regular date validation.
          // Don't attempt to reformat x/y/z dates here.
          const dateGranularity = this.hot
            .getDataAtCell(row, col + 1)
            .split(' ')[0];
          // previously had to block x/y/z with change[3].indexOf('/') === -1 &&
          // ISSUE: not multilingual?
          if (dateGranularity === 'year' || dateGranularity === 'month') {
            change[3] = this.setDateChange(dateGranularity, change[3]);
          }
          return;
        }

        // Match <field> [field]_unit [field]_bin
        const nextNextName =
          fields.length > col + 2 ? fields[col + 2].name : null;
        if (nextNextName === field.name + '_bin') {
          matrixRow[col + 1] = this.hot.getDataAtCell(row, col + 1); //prime unit
          matrixRow[col + 2] = this.hot.getDataAtCell(row, col + 2); //prime bin
          this.binChangeTest(matrix, col, fields, 2, triggered_changes);
          return;
        }
      }

      // On [field] here, where next column is "[field]_bin".
      if (nextName === field.name + '_bin') {
        matrixRow[col + 1] = this.hot.getDataAtCell(row, col + 1); //prime bin
        this.binChangeTest(matrix, col, fields, 1, triggered_changes);
        return;
      }

      // On "[field] unit" here, where next column is [field]_bin.
      if (field.name === prevName + '_unit') {
        if (prevName + '_bin' === nextName) {
          // trigger reevaluation of bin from field
          matrixRow[col - 1] = this.hot.getDataAtCell(row, col - 1);
          matrixRow[col] = change[3];
          this.binChangeTest(matrix, col - 1, fields, 2, triggered_changes);
          return;
        }

        // Match previous field as date field
        // A change from month to year or day to month/year triggers new
        // date value
        if (
          fields[col - 1].datatype === 'xsd:date' &&
          (change[3] === 'year' || change[3] === 'month')
        ) {
          let dateString = this.hot.getDataAtCell(row, col - 1);
          // If there is a date entered, adjust it
          // previously had to block x/y/z with  && dateString.indexOf('/') === -1
          if (dateString) {
            dateString = this.setDateChange(change[3], dateString);
            matrixRow[col - 1] = dateString;
            triggered_changes.push([row, col - 1, undefined, dateString]);
          }
          return;
        }
      }
    }

    if (typeof field.onChange === 'function') {
      field.onChange(change, fields, triggered_changes);
    }
  }

  /**
   * Modify matrix data for grid according to specified rules.
   * This is useful when calling `hot.loadData`, as cell changes from said
   * method are not recognized by `afterChange`.
   * @param {Array<Array<String>>} matrix Data meant for grid.
   * @return {Array<Array<String>>} Modified matrix.
   */
  matrixFieldChangeRules(matrix) {
    Object.entries(this.slots).forEach((field, col) => {
      // Convert string boolean values to native JS booleans for xsd:boolean
      // checkbox cells. Fields that also have vocabulary sources (e.g. NullValueField)
      // remain key-value-list and store string values instead.
      if (this.slots[col].datatype === 'xsd:boolean' && !this.slots[col].sources) {
        for (let row = 0; row < matrix.length; row++) {
          const val = matrix[row][col];
          if (val === null || val === undefined || val === '') continue;
          if (typeof val === 'string') {
            const lower = val.toLowerCase();
            if (lower === 'true' || lower === '1') matrix[row][col] = true;
            else if (lower === 'false' || lower === '0') matrix[row][col] = false;
          }
        }
      }

      // Test field against capitalization change.
      if (field.capitalize) {
        for (let row = 0; row < matrix.length; row++) {
          if (!matrix[row][col]) continue;
          matrix[row][col] = changeCase(matrix[row][col], field);
        }
      }

      var triggered_changes = [];

      // Rules that require a column or two following current one.
      if (this.slots.length > col + 1) {
        const nexttitle = this.slots[col + 1].name;

        // Rule: for any <x>[x bin] pattern of field names,
        // find and set appropriate bin selection.
        if (nexttitle === field.name + '_bin') {
          this.binChangeTest(matrix, col, this.slots, 1, triggered_changes);
        }
        // Rule: for any [x], [x unit], [x bin] series of slots
        else if (nexttitle === field.name + '_unit') {
          if (this.slots[col].datatype === 'xsd:date') {
            //Validate
            for (let row = 0; row < matrix.length; row++) {
              if (!matrix[row][col]) continue;
              const dateGranularity = matrix[row][col + 1].split(' ')[0];
              if (dateGranularity === 'year' || dateGranularity === 'month') {
                matrix[row][col] = this.setDateChange(
                  dateGranularity,
                  matrix[row][col]
                );
              }
            }
          }
          //
          else if (this.fieldUnitBinTest(this.slots, col)) {
            // 2 specifies bin offset
            // matrix operations have 0 for binOffset
            this.binChangeTest(matrix, col, this.slots, 2, triggered_changes);
          }
        }
      }

      // Do triggered changes:
      for (const change of triggered_changes) {
        matrix[change[0]][change[1]] = change[3];
      }
    });
    return matrix;
  }

  /**
   * Test to see if col's field is followed by [field unit],[field bin] fields
   * @param {Object} fields See `data.js`.
   * @param {Integer} column of numeric field.
   */
  fieldUnitBinTest(fields, col) {
    return (
      fields.length > col + 2 &&
      fields[col + 1].name == fields[col].name + '_unit' &&
      fields[col + 2].name == fields[col].name + '_bin'
    );
  }

  /**
  * Adjust given dateString date to match year or month granularity given by
  * dateGranularity parameter. If month unit required but not supplied, then
  * a yyyy-__-01 will be supplied to indicate that month needs attention.
  *
  * @param {String} dateGranularity, either 'year' or 'month'
  * @param {String} ISO 8601 date string or leading part, possibly just YYYY or
             YYYY-MM
  * @return {String} ISO 8601 date string.
  */
  setDateChange(dateGranularity, dateString, dateBlank = '__') {
    var dateParts = dateString.split('-');
    // Incomming date may have nothing in it.
    if (dateParts[0].length > 0) {
      switch (dateGranularity) {
        case 'year':
          dateParts[1] = '01';
          dateParts[2] = '01';
          break;
        case 'month':
          if (!dateParts[1]) dateParts[1] = dateBlank; //by default triggers date validation error
          dateParts[2] = '01';
          break;
        default:
        // do nothing
      }
    }
    // Update changed value (note "change" object overrides triggered_changes)
    return dateParts.join('-');
  }

  /**
   * Test [field],[field bin] or [field],[field unit],[field bin] combinations
   * to see if bin update needed.  Outputs any changes required into
   * triggered_changes array.
   * @param {Array<Array<String>>} matrix of data row(s) to test.
   * @param {Integer} col column of numeric field.
   * @param {Object} fields See `data.js`.
   * @param {Integer} binOffset column of bin field.
   * @param {Array} triggered_changes array of change which is appended to changes.
   */
  binChangeTest(matrix, col, fields, binOffset, triggered_changes) {
    for (let row in matrix) {
      // NOTE: row is string!  Adding offsets requires parseInt(row)
      const hotRowPtr = parseInt(row); // + rowOffset;
      const hotRowBinCol = parseInt(col) + binOffset;
      const hotRowNextCol = parseInt(col) + 1;
      const value = matrix[row][col];

      // For IMPORT, this is only run on fields that have a value.
      // Note matrix pass cell by reference so its content can be changed.
      if (value && value.length > 0) {
        // Do parseFloat rather than parseInt to accomodate fractional bins.
        let number = parseFloat(value);

        var selection = '';
        if (number >= 0) {
          // Here we have the 3 field call, with units sandwitched in the middle
          if (binOffset === 2) {
            const unit = matrix[row][hotRowNextCol];
            // Host age unit is interpreted by default to be year.
            // If user selects month, value is converted into years for binning.
            // Future solution won't hardcode month / year assumption
            // ENGLISH ONLY: value might be suffixed with ontology id.
            if (unit) {
              if (unit.split(' ', 1)[0] === 'month') {
                number = number / 12;
              }
            }
          }
          // .flatVocabulary is an array of string bin ranges e.g. "10 - 19"
          // if (typeof fields[hotRowBinCol].flatVocabulary !== 'undefined') {
          for (const number_range of fields[hotRowBinCol].flatVocabulary) {
            // ParseInt just looks at first part of number
            if (number >= parseFloat(number_range)) {
              selection = number_range;
              continue;
            }
            break;
          }
          // }
        } else {
          // Integer/date field is a textual value, possibly a metadata 'Missing'
          // etc. If bin field has a value, leave it unchanged; but if it doesn't
          // then populate bin with input field metadata status too.
          const matrixRow = matrix[hotRowPtr];
          const bin_value =
            typeof matrixRow !== 'undefined' ? matrixRow[hotRowBinCol] : null;
          selection = bin_value; // Default value is itself.

          const bin_values = fields[hotRowBinCol].flatVocabulary;
          if (value in bin_values && (!bin_value || bin_value === '')) {
            selection = value;
          }
          // If a unit field exists, then set that to metadata too.
          if (binOffset == 2) {
            const unit_value =
              typeof matrix[hotRowPtr] !== 'undefined'
                ? matrix[hotRowPtr][hotRowNextCol]
                : null;
            const unit_values = fields[col + 1].flatVocabulary;
            if (value in unit_values && (!unit_value || unit_value === '')) {
              triggered_changes.push([
                hotRowPtr,
                hotRowNextCol,
                undefined,
                value,
              ]);
            }
          }
        }
        triggered_changes.push([hotRowPtr, hotRowBinCol, undefined, selection]);
      }
    }
  }

  /**
   *
   * From validation.js
   *
   */

  /**
   * Get a collection of all invalid cells in the grid.
   * @return {Object<Number, Object<Number, String>>} Object with invalid rows as
   *     keys, and objects containing the invalid cells for the row, along with a
   *     message explaining why, as values. e.g,
   *     `{0: {0: 'Required cells cannot be empty'}}`
   */
  getInvalidCells(data) {
    // Each Row needs to be mapped to visible row OR REMOVED?
    const errors = this.validator.validate(data, this.slot_names);
    // In robot mode, visual row 0 holds ROBOT directive strings, not data.
    // Delete any errors on it so the row is never flagged as invalid.
    if (this._application === 'robot') delete errors[0];
    return errors;
    /*
     * ISSUE is that validate is on raw data, but we want errors reported on 
     * visual rows that user can navigate to in their current requested view.
     * HOWEVER toVisualRow() doesn't take into account hidden rows or sorting it appears.
     * So we should probably revise validator.validate to go backwards from visual to raw data?

    const errors = this.validator.validate(data, this.slot_names);
    let visual_errors = {};
    for (const key in errors) {
      let new_index = this.hot.toVisualRow(parseInt(key));
      if (new_index)
        visual_errors[new_index] = errors[key];
    };
    console.log("errors", errors, visual_errors);
    return visual_errors;
    */
  }

  /**
   * Cleans up some data[row][column] values silently
   * xsd:token normalized to have whitespace removed.
   */
  doPreValidationRepairs(data) {
    return new Promise((resolve) => {
      const cellChanges = [];
      const whitespace_minimized_re = new RegExp(/\s+/, 'g');
      let fullVersion =
        VERSION_TEXT +
        ', ' +
        this.template_name +
        ' v' +
        (this.sections.annotations
          ? this.sections.annotations.version
          : this.schema.version);

      for (let row = 0; row < data.length; row++) {
        if (rowIsEmpty(data[row])) {
          continue;
        }
        for (let col = 0; col < data[row].length; col++) {
          let cellVal = data[row][col];
          const field = this.slots[col];
          const datatype = field.datatype;

          // Coerce array-valued cells to semicolon-delimited strings for
          // non-multivalued fields (e.g. data saved when a field was multivalued
          // but the current schema defines it as a single-value field).
          if (Array.isArray(cellVal) && field.multivalued !== true) {
            cellVal = cellVal
              .filter((v) => v != null && v !== '')
              .map((v) => String(v).trim())
              .join(MULTIVALUED_DELIMITER);
            data[row][col] = cellVal;
            cellChanges.push([row, col, cellVal, 'prevalidation']);
          }

          // Normalise string booleans to JS booleans for checkbox cells only.
          // Skip fields with vocabulary sources (e.g. NullValueField); those
          // remain as strings handled by validateValAgainstVocab below.
          if (datatype === 'xsd:boolean' && !field.sources && typeof cellVal === 'string' && cellVal !== '') {
            const lower = cellVal.toLowerCase();
            let canonical = null;
            if (lower === 'true' || lower === '1') canonical = true;
            else if (lower === 'false' || lower === '0') canonical = false;
            if (canonical !== null) {
              cellVal = canonical;
              data[row][col] = cellVal;
              cellChanges.push([row, col, canonical, 'prevalidation']);
            }
          }

          if (cellVal && datatype === 'xsd:token' && typeof cellVal === 'string') {
            // console.log("valdation", cellVal)
            const minimized = cellVal
              .replace(whitespace_minimized_re, ' ')
              .trim();
            // Update cellVal in advance of validateVal(s) below
            if (minimized !== cellVal) {
              cellVal = minimized;
              data[row][col] = cellVal;
              cellChanges.push([row, col, minimized, 'prevalidation']);
            }
          }

          if (datatype === 'Provenance') {
            checkProvenance(cellChanges, fullVersion, cellVal, row, col);
          }
          // Clean up capitalization and spacing.  This applies to both single
          // and multivalued
          else if (field.flatVocabulary) {
            if (field.multivalued === true) {
              let [, update] = validateValsAgainstVocab(cellVal, field);
              if (!update) {
                // Inefficient 2nd check: problem is cellVal containing only
                // caps or non-trimmed items doesn't trigger quiet update
                const update_val = formatMultivaluedValue(
                  parseMultivaluedValue(cellVal)
                );
                if (cellVal != update_val) update = update_val;
              }
              if (update) {
                data[row][col] = update;
                cellChanges.push([row, col, update, 'prevalidation']);
              }
            } else {
              const [, update] = validateValAgainstVocab(cellVal, field);
              if (update) {
                data[row][col] = update;
                cellChanges.push([row, col, update, 'prevalidation']);
              }
            }
          }
        }
      }
      if (cellChanges.length) {
        // Update HOT source data directly to avoid setDataAtCell's internal
        // rendering machinery (done/getCell callbacks), which crashes for HOT
        // instances in hidden tabs whose viewport calculator has never been
        // initialized. getSourceData() returns the internal reference, so
        // modifying it updates HOT's state without triggering rendering hooks.
        const sourceData = this.hot.getSourceData();
        for (const [vRow, col, val] of cellChanges) {
          const pRow = this.hot.toPhysicalRow(vRow);
          if (pRow !== null && sourceData[pRow]) {
            sourceData[pRow][col] = val;
          }
        }
        this.hot.render();
      }
      resolve();
    });
  }

  /**
   * Test a given date against an upper or lower range, if any.
   * @param {Date} date to be compared.
   * @param {Object} field that contains min and max limits.
   * @return {Boolean} validity of field.
   */
  testDateRange(aDate, field, columnIndex, row, TODAY) {
    const self = this;
    var jsDate = new Date(aDate);

    const comparison = [field.minimum_value, field.maximum_value];

    for (const ptr in comparison) {
      let c_items = comparison[ptr];
      if (c_items) {
        // Delimited list allows for test against date AND other fields.
        for (let c_item of c_items.split(';')) {
          if (c_item !== '') {
            // Signals lookup expressions:
            if (c_item[0] === '{') {
              if (c_item === '{today}') {
                if (itemCompare(jsDate, TODAY, ptr)) return false;
              } else {
                let field = c_item.substr(1, c_item.length - 2);
                let col = columnIndex[field];
                let lookup_item = self.hot.getDataAtCell(row, col);
                if (lookup_item !== '') {
                  if (itemCompare(jsDate, new Date(lookup_item), ptr)) {
                    return false;
                  }
                }
              }
            } else {
              // Assumes this is just a constant date string.
              if (itemCompare(jsDate, new Date(c_item), ptr)) return false;
            }
          }
        }
      }
    }

    return true;
  }

}

export default DataHarmonizer;
