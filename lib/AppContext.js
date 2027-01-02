import $ from 'jquery';

import { DataHarmonizer } from '.';
import { dhAlert, dhConfirm } from './utils/dialog';
import { generateRobotOfn, writeOwlFile } from './utils/robot';
import { Template, getTemplatePathInScope, findBestLocaleMatch } from '../lib/utils/templates';

import { wait, isEmpty, getAnnotationValue } from '../lib/utils/general';
import { addRangeForeignKeys } from '../lib/utils/foreignKeys';
import { addScopeSlot } from '../lib/utils/scopeKeys';
import { createDataHarmonizerContainer, createDataHarmonizerTab } from '../web';
import { getExportFormats, menu as schemaMenu } from 'schemas';
// Native replacement for lodash/range — avoids bundling the entire 545K lodash package.
const arrayRange = (start, stop) => Array.from({ length: stop - start }, (_, i) => i + start);
import { deepMerge } from '../lib/utils/objects';
import i18next from 'i18next';

import {SchemaEditor} from './SchemaEditor';

class AppConfig {
  constructor(template_path = null) {
    this.rootUrl = window.location.host;
    this.template_path = template_path;
  }
}

// DH terminology dictionary.
// Text containing {{class}}, {{slot}}, … placeholders is rendered using the
// active mode.  Will eventually move to a separate file next to translations.json.
const DH_TERMS = {
  // User-friendly labels (default, non-expert mode)
  // Keys that are SchemaEditor class names (Schema, Class, SlotGroup, …) map to
  // DH-friendly display labels; these are looked up by class name at render time.
  // Keys that are prose tokens (slot, 'schema slot', 'slot group', …) are resolved
  // via applyDhTerms() wherever {{token}} placeholders appear in strings.
  //
  // Naming conventions for keys:
  //   • No dot notation  — use 'schema slots'  not 'schema.slots'
  //   • No underscores   — use 'slot group'     not 'slot_group' / 'Slot_group'
  //   • Space-separated words and standard capitalisation only
  default: {
    annotation:           'annotation',
    attribute:            'attribute',
    attributes:           'attributes',
    'attribute slot':     'custom field',
    Class:                'Table',
    class:                'table',
    'class attributes':   'custom fields',
    'class attribute':    'custom field',
    'class slot':         'derived field',
    'class slot usage':   'table field',
    classes:              'tables',
    enum:                 'picklist',
    Enum:                 'Picklist',
    enumeration:          'picklist',
    enumerations:         'picklists',
    EnumSource:           'Picklist config',
    enums:                'picklists',
    Extension:            'Extension',
    'permissible value':  'picklist choice',
    'permissible values': 'picklist choices',
    PermissibleValue:     'Picklist choices',
    rule:                 'rule',
    Rule:                 'Rule',
    schema:               'schema',
    Schema:               'Schema',
    schemas:              'schemas',
    'schema slot':        'schema field',
    'schema slots':       'schema fields',
    Section:              'Section',
    Setting:              'Setting',
    slot:                 'field',
    'class slot(s)':      'field(s)',
    Slot:                 'Field',
    'slot group':         'section',
    'Slot group':         'Field section',
    'slot groups':        'sections',
    'Slot name':          'Field ID',
    slots:                'fields',
    'unique key':         'table key',
    UniqueKey:            'Table key',
    // Possessive forms (straight apostrophe U+0027)
    "class's":            "table's",
    "slot's":             "field's",
    // Schema Builder column-header title translations (whole-title direct lookup)
    // Keys are the canonical LinkML-phrased titles stored in schema.yaml;
    // values are the common-language display strings for this mode.
    'Class ID':           'Table ID',
    'Section name':       'Section name',
    'Slot ID':            'Field ID',
    'Enum ID':            'Picklist ID',
    'Root Class':         'Root Table',
    'Unique key slots':   'Unique key fields',
    'On class':           'On table',
    'On slot':            'On field',
    // ClassSlot secondary panel label
    ClassSlot:            'Table fields',
    // PermissibleValue column titles (DH-friendly names)
    'Code':               'Text',
    'Parent code':        'Is a',
    // Slot lower-panel filter label and "show all" option
    'Filter by:':         'Filter by:',
    'Show all classes':   'Show all tables',
    // Translation filter-select option text
    'Classes':            'Tables',
    'Enumerations':       'Picklists',
    'Schema slots library': 'Schema fields library',
    'Class slots and attributes': 'Table fields and custom fields',
  },
  // Literal LinkML names (shown when "Use LinkML terminology" is checked)
  linkml: {
    annotation:           'annotation',
    attribute:            'attribute',
    attributes:           'attributes',
    'attribute slot':     'attribute slot',
    Class:                'Class',
    class:                'class',
    'class attributes':   'class.attributes',
    'class attribute':    'class attribute',
    'class slot':         'class slot',
    'class slot usage':   'class.slot_usage',
    classes:              'classes',
    enum:                 'enum',
    Enum:                 'Enum',
    enumeration:          'enumeration',
    enumerations:         'enumerations',
    EnumSource:           'Enum source',
    enums:                'enums',
    Extension:            'Extension',
    'permissible value':  'permissible value',
    'permissible values': 'permissible values',
    PermissibleValue:     'Permissible values',
    rule:                 'rule',
    Rule:                 'Rule',
    schema:               'schema',
    Schema:               'Schema',
    schemas:              'schemas',
    'schema slot':        'schema slot',
    'schema slots':       'schema.slots',
    Section:              'Slot group',
    Setting:              'Setting',
    slot:                 'slot',
    'class slot(s)':      'class slot(s)',
    Slot:                 'Slot',
    'slot group':         'slot group',
    'Slot group':         'Slot group',
    'slot groups':        'slot groups',
    'Slot name':          'Slot name',
    slots:                'slots',
    'unique key':         'unique key',
    UniqueKey:            'Unique key',
    // Possessive forms (straight apostrophe U+0027)
    "class's":            "class's",
    "slot's":             "slot's",
    // Schema Builder column-header title translations (whole-title direct lookup)
    // In LinkML mode these are identity mappings except for Section-related
    // titles where "Section" maps to the canonical LinkML "Slot group" term.
    'Class ID':           'Class ID',
    'Section name':       'Slot group name',
    'Slot ID':            'Slot ID',
    'Enum ID':            'Enum ID',
    'Root Class':         'Root Class',
    'Unique key slots':   'Unique key slots',
    'On class':           'On class',
    'On slot':            'On slot',
    'Semantic URI':       'Meaning',
    // ClassSlot secondary panel label (identity in LinkML mode)
    ClassSlot:            'Class Slots & Attributes',
    // PermissibleValue column titles (identity in LinkML mode)
    'Code':               'Code',
    'Parent code':        'Parent code',
    // Slot lower-panel filter label and "show all" option (identity in LinkML mode)
    'Filter by:':         'Filter by:',
    'Show all classes':   'Show all classes',
    // Translation filter-select option text (identity in LinkML mode)
    'Classes':            'Classes',
    'Enumerations':       'Enumerations',
    'Schema slots library': 'Schema slots library',
    'Class slots and attributes': 'Class slots and attributes',
  },
};

export default class AppContext {
  dhs = {};
  current_data_harmonizer_name = null;
  currentSelection = null;
  template = null;
  export_formats = {};
  field_settings = {};
  dependent_rows = new Map();
  use_linkml_terms = false;


  constructor(appConfig = new AppConfig(getTemplatePathInScope())) {
    this.appConfig = appConfig;
    $('#data-harmonizer-tabs').on('dhTabChange', () => {
      //if (this.getCurrentDataHarmonizer() !== class_name) {
        //this.tabChange(class_name);
      //}
    });
  }

  getSchemaRef() {return this.template?.default?.schema}

  async tabChange(class_name) {
    console.info(`Tab change: ${this.getCurrentDataHarmonizer().template_name} -> ${class_name}`);
    if (this.getCurrentDataHarmonizer() !== class_name) {
      this.setCurrentDataHarmonizer(class_name);
      let dh = this.getCurrentDataHarmonizer();
      // Ensure every DH has a visibility-state record (lazy init).
      dh._visState ??= { colMode: 'all', sections: [], rowMode: 'all' };

      // Refresh SchemaClassMenu when entering the Table (Class) tab so the
      // is_a dropdown always reflects the currently-selected schema.  The
      // schema-scoped menus are updated by a setTimeout in the Schema tab's
      // afterSelection hook, but tab navigation can outrace that callback;
      // refreshing here ensures the source is always current on entry.
      if (class_name === 'Class' && this.schemaEditor) {
        this.schemaEditor.refreshMenus(['SchemaClassMenu']);
      }
      // Swap in this tab's pre-built section menu and restore toolbar state.
      this.toolbar.applySectionMenu(dh);
      this.toolbar._restoreVisibilityUI(dh);
      // Hide any floating validation tooltip left over from the previous tab.
      const bar = document.getElementById('validation-status-bar');
      if (bar) bar.style.display = 'none';

      // ── Show/hide the Field order section in the Display dropdown ──────
      // Only meaningful on the Field / Slot tab; hidden on all other tabs.
      $('#slot_type_optgroup').toggle(class_name === 'Slot');

      // Update next-error button to reflect the incoming tab's validation state
      // without clearing it — validation results persist across tab switches.
      if (Object.keys(dh.invalid_cells).length > 0) {
        $('#next-error-button').show();
        $('#no-error-button').hide();
      } else {
        $('#next-error-button').hide();
        $('#no-error-button').hide();
      }
      this.refreshTabDisplay();

      // Restore the scroll position this tab had when the user last left it.
      // Runs in a fresh task so it fires after HOT's own post-render scroll
      // adjustments (triggered by the tab-pane display:none → block transition).
      if (dh._scrollState) {
        const { scrollLeft, scrollTop } = dh._scrollState;
        setTimeout(() => {
          const wt = dh.hot.rootElement?.querySelector('.dhg-scroll');
          if (wt) {
            wt.scrollLeft = scrollLeft;
            wt.scrollTop  = scrollTop;
          }
        }, 0);
      }
    }

  };

  selectedTableRow(class_name) {
    const tab = this.dhs[class_name];
    return tab?.hot.getSelected()?.[0]?.[0] ?? -1; // -1 = undefined
  }

  /**
   * Accessed by both a tabChange() and by changes to the Display dropdown menu
   */
  refreshTabDisplay() {

    let dh = this.getCurrentDataHarmonizer();
    if (!dh) return;
    let class_name = dh.template_name;

    // Display menu: read the checked radio for main type.
    let report_type = $('input[name="display-main-type"]:checked').val() ?? '';

    //console.log("REFRESHTABDISPLAY", class_name, this.schemaEditor, report_type)

    // Show Display menu and breadcrumb only when the current class has inter-table
    // relations (parent FK slots or child tables).  A standalone class with neither
    // has no use for "Record(s) by selected key" filtering or a hierarchy path.
    const classRel = this.relations?.[class_name];
    const hasRelations = !!classRel
      && (Object.keys(classRel.parent || {}).length > 0
          || Object.keys(classRel.child || {}).length > 0);
    $("#record-hierarchy-div").toggle(hasRelations);

    // Record hierarchy cookie crumbs: shown in "Records by key" mode (full trail)
    // and in "All records" mode when the current tab has FK parent(s), so the
    // user can see what parent context will be written to any inserted rows.
    const hasParents = Object.keys(classRel?.parent ?? {}).length > 0;
    $('#record-hierarchy').toggle(report_type === '' || (report_type === 'all' && hasParents));

    // A Display menu item  which is only shown with Schema Builder interface
    // if user is on Slot tab.
    //$('#slot_report_type, #slot_report_type_option')
    //  .toggle(this.schemaEditor !== undefined && class_name === 'Slot');

    // Save, deselect, and then set cursor, Otherwise selected cell gets
    // set to same column but first row after filter!!!
    /*
    let cursor = dh.hot.getSelected();
    dh.hot.deselectCell(); 
    */

    // For 'all' mode: save the active tab's selection by physical row (sort-stable).
    // The case 'all' loop (filtersPlugin.filter, scrollViewportTo, render) can
    // inadvertently reset HOT's visual cursor to (0,0).  We capture the physical
    // row now and re-select the correct visual row after sorting completes below.
    const _activeSel = dh.hot.getSelected();
    const _activeVisRow = _activeSel?.[0]?.[0] ?? -1;
    const activePhysRow = _activeVisRow >= 0 ? dh.hot.toPhysicalRow(_activeVisRow) : -1;
    const activeCol = _activeSel?.[0]?.[1] ?? 0;

    // Schema editor SCHEMA tab should never be filtered.
    // ONLY DEPENDENT TABS/TABLES SHOULD BE FILTERED.
    // OR MORE SIMPLY WHEN FILTERING WE ALWAYS PRESERVE FOCUSED NODE
    // - BUT WE DON'T WANT EVENT TRIGGERED
    switch (report_type) {
      case 'all': {
        // Snapshot inactive tabs' HOT selection state before the show-all loop.
        // Operations like scrollViewportTo / filtersPlugin.filter / render on
        // inactive HOT instances can inadvertently select cell (0,0) even when
        // the user never clicked that tab.  We restore the prior state after the
        // loop so switching to "All records" does not silently change the cursor.
        const inactiveSels = new Map();
        for (const [name, tabDh] of Object.entries(this.dhs)) {
          if (tabDh !== dh) {
            inactiveSels.set(name, tabDh.hot.getSelected() ?? null);
          }
        }

        this.tabFilter(dh, {}); // gets rid of any filters
        // Clear column filters and hidden-row state on all tabs.
        for (const tab_dh of Object.values(this.dhs)) {
          const filtersPlugin = tab_dh.hot.getPlugin('filters');
          if (filtersPlugin.isEnabled()) {
            filtersPlugin.clearConditions();
            filtersPlugin.filter();
          }
          tab_dh.changeRowVisibility('show-all-rows-dropdown-item');
        }

        // Restore inactive tabs' selection state.  Three outcomes per tab:
        // • Row unchanged — no-op.
        // • Had a selection that moved — put it back.
        // • Had no selection but loop auto-selected (0,0) — deselect.
        for (const [name, priorSel] of inactiveSels) {
          const tabDh = this.dhs[name];
          const curSel = tabDh.hot.getSelected() ?? null;
          const curRow = curSel?.[0]?.[0] ?? -1;
          const priorRow = priorSel?.[0]?.[0] ?? -1;
          if (curRow !== priorRow) {
            if (priorRow >= 0) {
              const [r, c, r2, c2] = priorSel[0];
              tabDh.hot.selectCell(r, Math.max(0, c), r2, Math.max(0, c2), false);
            } else {
              tabDh.hot.deselectCell();
            }
          }
        }

        // Enable every dependent tab so the user can freely browse all tables.
        for (const dep_name of Object.keys(this.dhs)) {
          if (this.dependent_rows.has(dep_name)) {
            const domId = Object.keys(this.dhs).indexOf(dep_name);
            $('#tab-data-harmonizer-grid-' + domId)
              .removeClass('disabled')
              .parent().removeClass('disabled');
          }
        }
        break;
      }

      /* Unused at moment
      // The following Display > menu is specific to the Field / Slots display
      case 'slot':
        //this.slotTypeFilter(dh, ['slot']);   
        //dh.hot.getPlugin('multiColumnSorting').sort() ; //{ column: 3, sortOrder: 'asc' }
        break;

      // A class attribute" object has all the same fields as a class slot. 
      // Hence they are all in the same report.
      case 'attribute': 
        this.slotTypeFilter(dh, ['attribute']);
        break;
      */

      // Show all rows for the currently selected schema, without filtering by
      // class.  On the Field (Slot) tab this lets users browse all fields
      // across every table in one schema; for other tabs whose only FK is
      // schema_id this behaves the same as "by key".
      case 'schema': {
        const baseVals = this.dependent_rows.get(class_name)?.fkey_vals ?? {};
        const schemaOnlyVals = 'schema_id' in baseVals
          ? { schema_id: baseVals.schema_id }
          : {};
        this.tabFilter(dh, schemaOnlyVals);
        if (class_name === 'Slot' && schemaOnlyVals.schema_id) {
          this._showMatchingBaseSlots(dh, schemaOnlyVals);
        }
        break;
      }

      // Records by selected key case
      case '':
      default: {
        // Re-apply tab enabled/disabled state from the existing dependent_rows
        // data (set by afterSelectionEnd / afterChange events).
        // Do NOT recalculate from root here: a full root recalculation would
        // cascade with only FK-chain values (no user-selected intermediate keys)
        // and would always disable 3rd-level tabs like AMRTest even when the
        // user has a valid GRDIIsolate row selected.
        if (this.dependent_rows.size > 0) {
          const rootClassName = Object.keys(this.dhs)[0];
          const classDependents = this.relations[rootClassName]?.dependents;
          if (classDependents) {
            for (const [dep_name] of classDependents.entries()) {
              this.setDHTabStatus(dep_name);
            }
          }
          this.crudUpdateRecordPath();
        }

        let fkey_vals = this.dependent_rows.get(class_name)?.fkey_vals ?? {};
        // Some reports should show all class's entries if none selected in Class (Table) tab.

        if (this.schemaEditor !== undefined) {
          // ClassSlot relaxes the class_id FK when no Class row is selected —
          // the class filter dropdown drives ClassSlot visibility independently.
          // Slot (schema-level) has no class_id column so this is never needed there.
          if (dh.template_name === 'ClassSlot' && this.selectedTableRow('Class') < 0) {
            delete fkey_vals['class_id'];
          }
        }

        // Skip tabFilter for root tabs with no FK constraints (e.g. Schema).
        // Calling it with empty key_vals triggers an unnecessary filter+render
        // cycle that resets the horizontal scroll position.
        if (Object.keys(fkey_vals).length > 0) {
          this.tabFilter(dh, fkey_vals); // filter by selected keys.
        }
        // Special: on the Slot tab, also un-hide base-slot ('slot') rows that
        // share the selected schema_id and a slot.name with any slot_usage/attribute
        // row that passed the key filter.  This lets users compare class-level
        // overrides alongside the schema-level slot definitions they inherit from.
        if (class_name === 'Slot' && fkey_vals.schema_id) {
          this._showMatchingBaseSlots(dh, fkey_vals);
        }
      }
    }

    /*
    // DON'T RESTORE CURSOR UNTIL WE KNOW THAT IT IS POINTING TO SAME KEY AS BEFORE FILTER?
    // Refreshes dependent record list.
    if (cursor) {
      // Adding custom event type to selectCell() call, but so far not using this.
      cursor[0].push('afterFiltering'); 
      // Now this may not select row related to original selection after filter?
      // Suggests converting cursor into unique_key fields, for reselection.
      dh.hot.selectCell(...cursor[0], '');
      // Note this will cause a "double event" of selecting same cell twice.

    }
    */

    //columnsorting cannot be disabled. If it is, below code will error.
    const columnSorting = dh.hot.getPlugin('multiColumnSorting');
    // Unable to get original multiColumnSorting.initConfig via
    // columnSorting.getSortConfig() ?!!!!
    // WARNING - this clears out initialConfig TOO?!?!
    //columnSorting.clearSort(); // Reset sort so filter matches raw fields
    // On the Schema Builder's Field (Slot) tab, pick the sort config that matches
    // the "Order by" radio selection; elsewhere use the tab's default.
    let sortConfig = dh.defaultMultiColumnSortConfig;
    if (this.schemaEditor !== undefined && dh.template_name === 'Slot') {
      const orderBy = $('input[name="slot-order-type"]:checked').val() ?? 'rank';
      sortConfig = orderBy === 'label' ? dh.slotSortByLabel : dh.slotSortByTableRank;
    }
    columnSorting.sort(sortConfig); // possibly null

    dh.render();  // Otherwise cells() implements meta and class stuff that isn't reflected

    // Apply concise view (hide FK columns) when enabled.
    this.toolbar?._applyConciseView(dh);

    // Restore cursor after tabFilter / sort may have reset it to (0,0).
    // Applies to all display modes: filtersPlugin.filter() + resumeExecution()
    // inside tabFilter reset HOT's selection regardless of report_type.
    // The physical row captured before filtering is sort-stable, so toVisualRow()
    // gives the correct position after any sort applied inside tabFilter.
    // Skip restore if the row is now hidden by the key filter (filtered out).
    if (activePhysRow >= 0) {
      const newVisRow = dh.hot.toVisualRow(activePhysRow);
      const hiddenRows = new Set(dh.hot.getPlugin('hiddenRows').getHiddenRows());
      if (newVisRow != null && newVisRow >= 0 && !hiddenRows.has(newVisRow)) {
        const curVisRow = dh.hot.getSelected()?.[0]?.[0] ?? -1;
        if (curVisRow !== newVisRow) {
          dh.hot.selectCell(newVisRow, activeCol, newVisRow, activeCol, false);
        }
      }
    } else if (report_type === 'all' && (dh.hot.getSelected()?.length ?? 0) > 0) {
      // 'All records' mode only: clear any spurious (0,0) auto-selection that
      // the show-all loop may have placed on a tab that had no prior selection.
      dh.hot.deselectCell();
    }

    // In "Records by selected key" mode: if filtering leaves exactly one
    // non-empty row visible and it is not already selected, auto-select it.
    // This propagates FK key values into dependent_rows so other tabs filter
    // correctly without requiring the user to manually click the row.
    if (report_type === '') {
      const hiddenPlugin = dh.hot.getPlugin('hiddenRows');
      const hiddenSet = new Set(hiddenPlugin.getHiddenRows());
      const visibleNonEmpty = [];
      for (let vr = 0; vr < dh.hot.countRows(); vr++) {
        if (hiddenSet.has(vr)) continue;
        if (!dh.hot.isEmptyRow(dh.hot.toPhysicalRow(vr))) visibleNonEmpty.push(vr);
      }
      if (visibleNonEmpty.length === 1 && dh.current_selection[0] !== visibleNonEmpty[0]) {
        dh.hot.selectCell(visibleNonEmpty[0], 0);
      }
    }

  }


  /**
   * After tabFilter has run on the Slot tab, additionally un-hide any base-slot
   * ('slot_type' = 'slot') rows whose schema_id matches the selected schema and
   * whose slot.name appears in at least one slot_usage/attribute row that
   * survived the key filter.  This lets users see the schema-level slot
   * definition alongside the class-level overrides (slot_usage rows) that
   * reference it, without losing the class-scoped filter.
   *
   * hiddenRowsPlugin.getHiddenRows() returns physical row indices.
   * showRows() expects visual row indices.
   */
  _showMatchingBaseSlots(dh, fkey_vals) {
    // If the slot-type filter is active and excludes 'slot', schema-slot rows
    // are being force-hidden by the Slot tab's afterRender hook; skip showing them.
    if (dh._slotTypeFilter && !dh._slotTypeFilter.has('slot')) return;
    const hiddenRowsPlugin = dh.hot.getPlugin('hiddenRows');
    // getHiddenRows() converts internally-stored physical indices to VISUAL
    // before returning (see hiddenRows.js line 332-334), so the result is a
    // set of visual row indices.
    const hiddenVisualRows = new Set(hiddenRowsPlugin.getHiddenRows());

    // Collect slot names from currently-visible slot_usage / attribute rows.
    const shownNames = new Set();
    for (let physRow = 0; physRow < dh.hot.countSourceRows(); physRow++) {
      const visualRow = dh.hot.toVisualRow(physRow);
      if (hiddenVisualRows.has(visualRow)) continue; // skip hidden rows
      const slot_type = dh.hot.getSourceDataAtCell(physRow, dh.slot_type_column);
      if (slot_type === 'slot_usage' || slot_type === 'attribute') {
        const name = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column);
        if (name) shownNames.add(name);
      }
    }
    if (shownNames.size === 0) return;

    // Un-hide 'slot' rows that match both the schema_id and the collected names.
    const schemaId = fkey_vals.schema_id;
    const toUnhide = [];
    for (let physRow = 0; physRow < dh.hot.countSourceRows(); physRow++) {
      const visualRow = dh.hot.toVisualRow(physRow);
      if (!hiddenVisualRows.has(visualRow)) continue; // already visible
      if (dh.hot.getSourceDataAtCell(physRow, dh.slot_type_column) !== 'slot') continue;
      if (dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column) !== schemaId) continue;
      const name = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column);
      if (!shownNames.has(name)) continue;
      toUnhide.push(visualRow); // showRows expects visual indices
    }

    if (toUnhide.length > 0) {
      hiddenRowsPlugin.showRows(toUnhide);
    }
  }

  // Using hiddenrowsplugin because filters plugin has unpredictable results
  // in terms of rendering, and in conjunction with sorting
  tabFilter(dh, key_vals) {
    dh.hot.suspendExecution(); // One redraw at resumeExecution(); see lib/grid/README.md.
    // Clear and re-apply Filters plugin conditions.  clearConditions() alone
    // removes the conditions from the queue but does NOT update the internal
    // RowIndexMapper that toVisualRow() reads.  filterAll() hides rows via the
    // Filters plugin ("no match" condition + filter()); until filter() is called
    // again after clearConditions(), toVisualRow() returns null for every row,
    // making hiddenRowsPlugin.showRows() a no-op and leaving the table empty.
    let filtersPlugin = dh.hot.getPlugin('filters');
    filtersPlugin.clearConditions();
    // filter() updates the RowIndexMapper synchronously even inside
    // suspendExecution (only the DOM render is deferred), so toVisualRow()
    // returns correct indices for the showRows/hideRows calls below.
    filtersPlugin.filter();

    const hiddenRowsPlugin = dh.hot.getPlugin('hiddenRows');
    var hidden = [];
    var shown = [];

    for (let row = 0; row < dh.hot.countSourceRows(); row++) {
      let found = true;
      Object.entries(key_vals).forEach(([key_name, value]) => {
        // null means "match any" — the corresponding parent has no selection so
        // do not use this FK to restrict visibility (same semantics as
        // crudFindAllRowsByKeyVals which also skips null entries).
        if (value === null) return;
        let column = dh.slot_name_to_column[key_name];
        // Use getSourceDataAtCell so the loop index is a physical row index,
        // matching the physical-to-visual conversion done below before the
        // showRows/hideRows calls.  getDataAtCell takes visual indices which
        // diverge from physical once sorting is applied.
        if (dh.hot.getSourceDataAtCell(row, column) !== value)
          found = false;
      })
      if (found)
        shown.push(row);
      else
        hidden.push(row)
    }

    // HOT 15: showRows/hideRows take VISUAL (not physical) row indices.
    // After multiColumnSorting is applied, physical ≠ visual, so we must
    // convert before passing to the plugin.
    hiddenRowsPlugin.showRows(shown.map(r => dh.hot.toVisualRow(r)));
    hiddenRowsPlugin.hideRows(hidden.map(r => dh.hot.toVisualRow(r)));
    dh.hot.resumeExecution();
    dh.render(); // Otherwise chunks of old html left with old visible rows
  };


  /*
   * Return initialized, rendered dataHarmonizer instances rendered in order
   * of their appearance as classes in schema. If a template name (class name)
   * is provided, only include that one and any dependent tables in its schema.
   * Each class has one or more slots (attributes) which each contain a
   * foreign_key which determines parent-child relationships.
   *
   * Uses this.relations to construct list of main DH class and its dependant
   * classes.
   *
   * Processing each class into DataHarmonizer tables:
   * - One DH instance per class: this.dhs[template_name]
   *   - In rendered DH view, filter its table rows by the foreign key slots
   *     featured in that class.
   * - Navigation: One tab per DH instance.
   */
  async reload(template_path, locale = null, forced_schema = null) {
    this.clearInterface();

    this.appConfig = new AppConfig(template_path);

    // No template available (empty-menu deployment): leave the interface
    // blank so the user can load a template via "... from file".
    if (!template_path) {
      this.template = null;
      this.export_formats = {};
      this.dhs = {};
      return this;
    }

    const [schema_path, template_name] =
      this.appConfig.template_path.split('/');


    this.template = await Template.create(schema_path, { forced_schema });
    // A locale the schema has no translation for shows the default schema
    // (the interface language still changes) instead of failing the reload.
    if (locale !== null && !findBestLocaleMatch(this.template.locales, [locale])) {
      console.warn(`Schema has no ${locale} translation; showing its default text.`);
      locale = null;
    }
    if (locale !== null) {
      this.template.updateLocale(locale);
    }

    // Empty case will occur when template_path doesn't correspond to a built template
    // export.js may also hold a `javascript` section: functions that a class
    // annotation `javascript: <function name>` runs when that class's tab is
    // created (see createDataHarmonizers).  They are not export formats.
    // A schema opened from a file or the Schema Builder has no template folder
    // of its own; when the menu lists a template with the same schema id, that
    // template's export.js is used.
    const exportFolder = forced_schema
      ? Object.values(schemaMenu ?? {}).find(
        (m) => m?.folder && forced_schema.id && m.id === forced_schema.id)?.folder
      : schema_path;
    const { javascript: schemaScripts = {}, ...exportFormats } = exportFolder
      ? ((await getExportFormats(exportFolder)) ?? {})
      : {};
    this.export_formats = exportFormats;
    this.schema_scripts = schemaScripts;

    // Disable export if no export.js content
    $('#export-to-dropdown-item').toggleClass("disabled", isEmpty(this.export_formats));

    const schema =
      locale !== null
        ? this.template.localized.schema
        : this.template.default.schema;

    // Inject programmatically-defined classes (e.g. SchemaSlot) before FK
    // relations are computed so they participate in the dependency graph.
    // DH_LinkML leaves schema_id out of its tables; Schema Editor holds
    // several schemas' rows side by side, so add it back here, first in each
    // table's keys (lib/utils/scopeKeys.js).
    if (schema.name === 'DH_LinkML') {
      addScopeSlot(schema, SchemaEditor.SCHEMA_SCOPE);
      if (schema !== this.template.default.schema)
        addScopeSlot(this.template.default.schema, SchemaEditor.SCHEMA_SCOPE);
      SchemaEditor.injectDynamicClasses(schema);
    }

    // Slots-only schema fallback: if the schema has no classes (or only the
    // reserved Container / dh_interface classes) but does have a non-empty
    // schema.slots dictionary, synthesize a 'SlotLibrary' class whose
    // attributes are the top-level slot definitions.  This lets schemas that
    // define a shared slot vocabulary without any class be opened in DH for
    // demonstration / browsing purposes.  The existing Container-synthesis
    // block below then wraps it automatically.
    {
      const existingReal = Object.keys(schema.classes || {}).filter(
        (n) => n !== 'Container' && n !== 'dh_interface'
      );
      const schemaSlotEntries = Object.entries(schema.slots || {});
      if (existingReal.length === 0 && schemaSlotEntries.length > 0) {
        schema.classes = schema.classes || {};
        const attributes = {};
        schemaSlotEntries.forEach(([name, slotDef]) => {
          attributes[name] = Object.assign({ name }, slotDef);
        });
        schema.classes['SlotLibrary'] = {
          name:       'SlotLibrary',
          title:      'Slot Library',
          attributes,
        };
      }
    }

    // Single-class schema fallback: if the schema has no tree_root markers,
    // no dh_interface, and no Container class, but exactly one real class,
    // synthesize a Container class so that JSON export works correctly.
    if (!('Container' in (schema.classes || {}))) {
      const realClasses = Object.entries(schema.classes || {}).filter(
        ([n, cls]) =>
          n !== 'dh_interface' &&
          !getAnnotationValue(cls.annotations, 'tree_root') &&
          cls.tree_root !== true &&
          cls.is_a !== 'dh_interface'
      );
      if (realClasses.length === 1) {
        const singleClass = realClasses[0][0];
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
      } else if (realClasses.length > 1 && schema.name !== 'DH_LinkML') {
        // Multi-class schema with no tree_root/FK markers: synthesize a Container
        // that lists every class so JSON export and 'all tables' mode both work.
        const containerAttrs = {};
        realClasses.forEach(([cls], i) => {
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
      }
    }

    // After all synthesis attempts: if there are still no real classes, the
    // schema lacks enough structure to build a table view.  Alert the user
    // using the active DH terminology (plain-language or LinkML) and the
    // active i18n locale.
    {
      const loadableClasses = Object.keys(schema.classes || {}).filter(
        (n) => n !== 'Container' && n !== 'dh_interface'
      );
      if (loadableClasses.length === 0) {
        const terms = this.getDhTermVars();
        dhAlert(
          i18next.t('schema-no-loadable-content', {
            schema_name: schema.name || 'unnamed',
            schema:       terms.schema,
            schema_slots: terms['schema slots'],
            class:        terms.class,
            slots:        terms.slots,
            defaultValue:
              `The "${schema.name || 'unnamed'}" ${terms.schema} doesn't have enough information to construct a table view.\n\n` +
              `A ${terms.schema} needs ${terms['schema slots']}, or at least one ${terms.class} with ${terms.slots}.`,
          })
        );
      }
    }

    // .relations is a 2 pass construction. 1st pass, create parent/child
    // relations. 2nd pass: create a carefully organized MAP
    // {[class_name]: dh...} which functions can process in left-to-right order
    // to account for cascading actions on primary/foreign key relations.
    // A slot whose range is another table's class links to that class's
    // identifier (LinkML's relational form). Write those links as the
    // foreign_key annotations the rest of DH reads.
    addRangeForeignKeys(schema);
    if (schema !== this.template.default.schema)
      addRangeForeignKeys(this.template.default.schema);
    this.relations = this.crudGetRelations(schema);
    for (const class_name in schema.classes) {
      if (class_name != 'Container' && class_name != 'dh_interface') {
        this.relations[class_name].dependents =
          this.crudGetDependents(class_name);
      }
    }

    // LinkML allows classes, slots and enums to omit the redundant `name`
    // field (the dict key already serves as the name).  Downstream code relies
    // on .name being present on every object, so backfill from the dict key
    // wherever it is missing.
    Object.entries(schema.classes || {}).forEach(([key, obj]) => {
      if (!obj.name) obj.name = key;
    });
    Object.entries(schema.slots || {}).forEach(([key, obj]) => {
      if (!obj.name) obj.name = key;
    });

    // Validate enum inherits references. Any parent enum named in an
    // `inherits` attribute that is absent from the loaded schema is collected
    // and reported in a single consolidated dialog so schema authors can catch
    // missing enumerations during the testing cycle.
    {
      const missing = [];
      Object.entries(schema.enums || {}).forEach(([enum_key, enum_obj]) => {
        if (enum_obj.inherits) {
          const inherits_list = Array.isArray(enum_obj.inherits)
            ? enum_obj.inherits
            : [enum_obj.inherits];
          inherits_list.forEach(parent_name => {
            if (!schema.enums[parent_name]) {
              missing.push({ child: enum_key, parent: parent_name });
            }
          });
        }
      });
      if (missing.length) {
        const rows = missing
          .map(m => `<li><b>${m.child}</b> inherits from missing enum <b>${m.parent}</b></li>`)
          .join('');
        await dhAlert(
          `<p>The following <code>inherits</code> references could not be resolved because ` +
          `the parent enumeration is not present in the loaded schema. ` +
          `Permissible values from these parents will be absent.</p><ul>${rows}</ul>`,
          { title: 'Unresolved Enum Inheritance', html: true }
        );
      }
    }

    // For all schemas, implement menu inheritance if any. Inheritance assembles
    // .inherits[enum1 name, enum2 name, ... , this enum], merging each in order
    // such that permissible value labels, descriptions and mappings can be
    // overwritten.  See https://linkml.io/linkml-model/latest/docs/inherits/
    Object.entries(schema.enums || {}).forEach(([enum_key, enum_obj]) => {
      if (!enum_obj.name) enum_obj.name = enum_key;

      // Normalise a bare `permissible_values:` (parsed as null by YAML) to an
      // empty object so every downstream path can treat it as an iterable dict.
      if (!enum_obj.permissible_values) enum_obj.permissible_values = {};

      if (enum_obj.inherits) {
        const values = {};
        const inherits_list = Array.isArray(enum_obj.inherits)
          ? enum_obj.inherits
          : [enum_obj.inherits];
        inherits_list.forEach(inherit_enum_name => {
          const parent = schema.enums[inherit_enum_name];
          if (parent?.permissible_values) {
            Object.assign(values, parent.permissible_values);
          }
        });
        // Order is important here - given enum_obj must be last.
        enum_obj.permissible_values = {...values, ...enum_obj.permissible_values};
      }

      // Backfill .text (the permissible value code) from the dict key.
      // Standard LinkML schemas omit this DH extension; YAML also parses
      // bare entries like `Combustion:` as null rather than an object.
      if (enum_obj.permissible_values) {
        for (const [pv_key, pv] of Object.entries(enum_obj.permissible_values)) {
          if (pv === null || pv === undefined || typeof pv !== 'object') {
            // Bare keys parse as null; string values (e.g. `B: Brahma`) are
            // also non-objects. Normalise to an object, preserving any string
            // as the title.
            enum_obj.permissible_values[pv_key] = {
              text: pv_key,
              ...(typeof pv === 'string' && pv && { title: pv }),
            };
          } else if (typeof pv.text !== 'string') {
            // yaml parses unquoted numeric values (e.g. `text: 6.02` or `text: 1`)
            // as JS numbers rather than strings.  Coerce to string; fall back
            // to the dict key when the value is absent/empty.
            pv.text = (pv.text != null && pv.text !== '') ? String(pv.text) : pv_key;
          }
        }

        // Ensure every is_a and mixins parent referenced by a permissible value
        // exists in this enum. When enum inheritance failed (parent enum not
        // loaded) the parent entries will be missing; create minimal stub
        // entries so the hierarchy tree can still be built correctly.
        for (const pv of Object.values(enum_obj.permissible_values)) {
          const parents = [pv.is_a, ...(Array.isArray(pv.mixins) ? pv.mixins : [])];
          for (const parent_key of parents) {
            if (parent_key && !(parent_key in enum_obj.permissible_values)) {
              enum_obj.permissible_values[parent_key] = { text: parent_key };
            }
          }
        }
      }
    });

    this.dhs = this.makeDHsFromRelations(schema, template_name);

    // this.currentDataHarmonizer is now set.
    // Use crudCalculateDependentKeys (not just crudGetDependentRows) so that
    // setDHTabStatus() is also called and tabs are correctly enabled/disabled
    // from the start — without requiring a user cell-click to trigger it.
    this.crudCalculateDependentKeys(this.current_data_harmonizer_name);

    // Ensure dynamic Enums are added so picklist source / range references are
    // detected and pulldown/multiselect menus are crafted; and validation works
    this.schemaEditor?.initMenus();

    this.schemaEditor?.refreshMenus(); // requires classes Class, Enum to be built.

    this.refreshTabDisplay();

    return this;
  }

  /**
   * Creates Data Harmonizers from the schema tree.
   * FUTURE: Make this a 2 pass thing.  First pass creates every dataharmonizer
   * data structure; 2nd pass initializes the grid part.
   * This has HTML construction going on inside it.  This should be separated 
   * out into a rendering function.
   * 
   * @param {Object} schema_tree - The schema tree from which to create Data Harmonizers.
   * @returns {Object} An object mapping the class names to their respective Data Harmonizer objects.
   */
  makeDHsFromRelations(schema, template_name) {
    let data_harmonizers = {}; // Tacitly ordered attribute object

    // If using DH_LinkML schema, this is the Schema Builder schema!
    this.schemaEditor = schema.name === 'DH_LinkML' ? new SchemaEditor(schema, this) : null;

    // Schema-level list_delimiter annotation (LinkML official).  When present
    // it controls the multivalued delimiter for every tab in this schema,
    // overriding the data-file sniffing that would otherwise run on load.
    const schemaListDelimiter = getAnnotationValue(schema.annotations, 'list_delimiter') ?? null;

    // Schema-level application annotation. First item in semicolon-delimited
    // list is the active application mode (e.g. 'robot').
    const schemaApplicationRaw = getAnnotationValue(schema.annotations, 'application') ?? null;
    const schemaApplication = schemaApplicationRaw
      ? String(schemaApplicationRaw).split(';').map(a => a.trim()).filter(Boolean)[0] ?? null
      : null;


    // 'Container' mode: template_name is 'Container'.
    // Loads the primary class (first Container attribute) + its FK descendants
    // (with normal FK child-tab behaviour) + any remaining Container attribute
    // ranges that are not in that FK hierarchy as independent "free-agent" tabs.
    const isContainer =
      template_name === 'Container' &&
      'Container' in (schema.classes || {});

    // For Container mode, track which classes are FK children of the primary class
    // so is_child can be set correctly in the forEach below.
    const fkChildClasses = new Set();

    // Build ordered list of [class_name, class_obj] entries to display as tabs.
    let classesToLoad;
    if (isContainer) {
      // Container attribute ranges in rank order.
      const containerRanges = Object.entries(schema.classes.Container.attributes || {})
        .sort(([, a], [, b]) => (a.rank || 0) - (b.rank || 0))
        .map(([, attr]) => attr.range)
        .filter(r => r && r in schema.classes);

      const primaryClass = containerRanges[0];

      if (primaryClass) {
        // Collect all transitive FK descendants of the primary class.
        this.relations?.[primaryClass]?.dependents?.forEach((_, depName) => {
          fkChildClasses.add(depName);
        });

        // Free agents: Container ranges not in the FK hierarchy.
        const freeAgents = containerRanges.filter(
          r => r !== primaryClass && !fkChildClasses.has(r)
        );

        // Order: primary → FK descendants (topological order) → free agents.
        const fkDescendants = Array.from(
          this.relations?.[primaryClass]?.dependents?.keys() ?? []
        ).filter(r => r in schema.classes);

        classesToLoad = [
          [primaryClass, schema.classes[primaryClass]],
          ...fkDescendants.map(r => [r, schema.classes[r]]),
          ...freeAgents.map(r => [r, schema.classes[r]]),
        ];
      } else {
        classesToLoad = [];
      }
    } else {
      classesToLoad = Object.entries(schema.classes)
        .filter(
          ([class_name]) =>
            class_name == template_name ||
            this.relations?.[template_name]?.dependents?.has(class_name)
        );
    }

    classesToLoad
      .forEach((obj, index) => {
        if (obj.length > 0) {
          const [class_name, class_obj] = obj;
          // Move createDataHarmonizerTab() to HTML utilities, and move prep there.
          // Tooltip lists any parents of this class whose keys must be satisfied.
          // In Container mode FK descendants of the primary class are children;
          // primary class and free-agent classes are independent top-level tabs.
          const is_child = isContainer
            ? fkChildClasses.has(class_name)
            : !(class_name == template_name);
          let tooltip = Object.keys(this.relations[class_name]?.parent ?? {})
            .map((parent_name) => schema.classes[parent_name].title || schema.classes[parent_name].name)
            .join(', ');
          if (tooltip.length) {
            tooltip = `<span data-i18n="tooltip-require-selection">${i18next.t('tooltip-require-selection')}</span>: ${tooltip}`; //Requires key selection from x, y, ...
          }
          const dhId = `data-harmonizer-grid-${index}`;
          // Look up the DH-friendly label by class name; fall back to title or name.
          const raw_title = class_obj.title || class_name;
          const _tabTerms = this.getDhTermVars();
          const tab_label = _tabTerms[class_name] ?? raw_title;
          const dhTab = createDataHarmonizerTab(dhId, tab_label, class_name, tooltip, index === 0);
          // Store class_name (stable) so the LinkML-terms toggle can re-look-up the label.
          dhTab.setAttribute('data-label-template', class_name);

          // Future: Change createDataHarmonizerTab() to return jquery dom element id?
          dhTab.addEventListener('click', (event) => {
            // Disabled tabs must not trigger a tab change.
            if (event.srcElement.classList.contains("disabled"))
              return false;

            // Snapshot the scroll position of the tab we are leaving.
            // Must happen on click (before Bootstrap transitions the pane away).
            const leavingDh = this.getCurrentDataHarmonizer();
            if (leavingDh) {
              const wt = leavingDh.hot.rootElement?.querySelector('.dhg-scroll');
              leavingDh._scrollState = {
                scrollLeft: wt?.scrollLeft ?? 0,
                scrollTop:  wt?.scrollTop  ?? 0,
              };
            }
          });

          // Bootstrap fires shown.bs.tab on the newly-active tab link after the
          // pane is fully visible (display:block, transition complete). Running
          // tabChange() here guarantees HOT's container has correct dimensions
          // before render() is called — no arbitrary setTimeout delay needed.
          // A double click on a tab opens the help for the tab itself (its
          // title, coding name, description and comments), as a click on a
          // column title does for a column.
          $(dhTab).on('dblclick', (event) => {
            event.preventDefault();
            const tabDh = this.dhs[class_name];
            if (!tabDh) return;
            $('#field-description-text').html(tabDh.getTabHelp(dhTab.textContent.trim()));
            $('#field-description-modal').modal('show');
          });

          $(dhTab).on('shown.bs.tab', () => {
            // (self-ref enum is maintained incrementally; no deferred rebuild needed)
            this.tabChange(class_name);
          });

          // Each selected DataHarmonizer is rendered here.
          // NOTE: this may be running twice?.
          // in 1-M, different DataHarmonizers have fewer rows to start with
          // Child tables are displayed differently so override the default
          // HoT settings.
          const dhSubroot = createDataHarmonizerContainer(dhId, index === 0);
          const handsOnDH = new DataHarmonizer(dhSubroot, this, {
            loadingScreenRoot: document.body,
            template_name: class_name,
            schema: schema, // assign during constructor so validator can init on it.
            hot_override_settings: {
              minRows: is_child ? 0 : 10,
              minSpareRows: 0,
              //minHeight: '200px', // nonsensical if no rows exist
              height: '100%',
              // TODO: Workaround, possibly due to too small section column on child tables
              // colWidths: is_child ? 256 : undefined,
              colWidths: 200,
            },
          });
          //Object.assign(dh, handsOnDH);
          handsOnDH.validator.useTargetClass(class_name);
          handsOnDH['template'] = schema.classes[class_name];
          data_harmonizers[class_name] = handsOnDH;
          // Propagate schema-level list_delimiter to this DH instance.
          // _schemaDelimiter is the stable source; _saveDelimiter is kept in
          // sync with it immediately so saves work correctly even before any
          // data file is loaded.
          // _saveDelimiter is the file-format delimiter for round-tripping.
          // Always set it explicitly so the save path never falls through to
          // MULTIVALUED_DELIMITER (which is now '|', the internal representation).
          if (schemaListDelimiter) {
            handsOnDH._schemaDelimiter = schemaListDelimiter;
            handsOnDH._saveDelimiter   = schemaListDelimiter;
            console.log(`[list_delimiter] class="${class_name}" _schemaDelimiter="${handsOnDH._schemaDelimiter}" _saveDelimiter="${handsOnDH._saveDelimiter}"`);
          } else {
            // No schema-level list_delimiter: default file format uses ';'.
            handsOnDH._saveDelimiter = ';';
          }
          if (schemaApplication) {
            handsOnDH._application = schemaApplication;
          }
          // Set up the data structure (.template,.slots,.slot_names etc
          // based on LinkML class
          this.useTemplate(handsOnDH, class_name);

          handsOnDH.createHot(); // Instance without data.
          // Set up self-referential enum for robot application mode.
          // Must run after createHot() (needs this.hot) and useTemplate() (needs this.slots).
          handsOnDH._setupSelfRefEnum();
          // Robot mode: seed the directive row for all tabs on schema load.
          if (handsOnDH._application === 'robot') {
            handsOnDH._ensureRobotRow();
          }

          // A class annotation `javascript: <function name>` runs that function
          // from the template's export.js `javascript` section once the tab
          // exists, so a schema can add controls of its own to its tab (e.g.
          // FoodOn_templates' Refresh button on Compiled Organism) without core code.
          const scriptName = getAnnotationValue(schema.classes[class_name]?.annotations, 'javascript');
          const schemaScript = scriptName ? this.schema_scripts?.[scriptName] : null;
          if (typeof schemaScript === 'function') {
            try {
              schemaScript(handsOnDH, {
                context: this,
                tab: dhTab.parentElement,
                dialogs: { dhAlert, dhConfirm },
                robot: { generateRobotOfn, writeOwlFile },
              });
            } catch (err) {
              console.error(`Class ${class_name} javascript "${scriptName}" failed:`, err);
            }
          } else if (scriptName) {
            console.warn(`Class ${class_name} names javascript "${scriptName}", which its export.js does not have.`);
          }

          // FUTURE: try reorganization to separate dh from all .context 
          // schema/template data/functions

          // If this class_name is a range of a Container attribute,
          // then create an easy reference to container name
          if (class_name != 'Container' && 'Container' in schema.classes) {
            // Use the dict key (attribute_name) not attribute.name — they must match
            // the keys used in getContainerData / saveTabularDataFile.
            let found_name = Object.entries(schema.classes.Container.attributes)
              .find(([, v]) => v.range && v.range === class_name)?.[0];
            if (found_name)
              handsOnDH.container_name = found_name;
          }
          //console.log("CONTAINER LOOKUP", handsOnDH.container_name);

          if (is_child) {
            /* Initialization of each child table is to hide all rows until
             * parent primary key record is selected as a foreign key index.
             * Note: user cut and paste of records doesn't change content of
             * read-only fields, thankfully.
             **/
            handsOnDH.filterAll(handsOnDH); // Hides rows.
            this.crudMakeForeignKeysReadOnly(handsOnDH, class_name);
          }
          // Top level class, so make it active.  In normal mode there is only
          // one; in Container mode activate only the primary tab (index === 0).
          else if (!isContainer || index === 0) {
            this.setCurrentDataHarmonizer(class_name);
          }
        }
      });
    return data_harmonizers;
  }

  /**
   * Revise user interface elements to match template content
   *
   * @param {String} template_name: name of template within current schema
   */
  useTemplate(dh, template_name) {
    dh.template_name = template_name;
    dh.sections = []; // This will hold template's new data including table sections.

    const sectionIndex = new Map();

    // A class has slots list used just to include Schema slots, and a slot_usage dict which provides extended attributes to the schema slots. But both these are "compiled" by either tabular_to_json.py or linkml.py SchemaView() call into the class's attributes dictionary.
    const raw_attributes = this.template.default.schema.classes[dh.template_name]?.attributes ?? {};
    //console.log("Attributes(", template_name,")", raw_attributes);

    // Attributes need to be organized by slot group, and then rank within those slot groups, before processing below.

    // NMDC created slots having same name as slot_groups, and giving each a rank, to control ordering.

    /* Need to determine order of slot_usage items, in order to sort attributes in same order.
     * 1st guess of order comes by first encounter in attributes.  Slot_usage doesn't necessarily
     * mention order of every slot.  However it does indicate tailoring content such as ordering
     * to given class.
     * Mixins get wovent into attribute slots, e.g.
     *  "mixins": [
     *  "DhMultiviewCommonColumnsMixin",
     *  "SampIdNewTermsMixin"
     * ], 
     */

    let sections = {};
    let count = 0;
    for (let name in raw_attributes) {
      let slot_group = raw_attributes[name].slot_group;
      if (!slot_group) {
        slot_group = 'Field'; //Make a default slot_group to gather any unnamed ones.
        raw_attributes[name].slot_group = slot_group;
      }
      if (!sections[slot_group]) {
        // Templates can declare a slot_group as a slot in order to control ranking
        // May want to qualify this as NMDC did with slot "is_a":"dh_section"
        // ISSUE: a spec can mention a slot_group as a Title of a slot!
        if (this.template.default.schema.slots[slot_group]?.rank) {
          
          sections[slot_group] = this.template.default.schema.slots[slot_group].rank;
        }
        else {
          // OTHERWISE First encountered slot_group gets priority
          count ++;
          sections[slot_group] = count;
        }
      }
    }

    const attributes = Object.fromEntries(Object.entries(raw_attributes).sort((a, b) => sections[a[1].slot_group] - sections[b[1].slot_group] || a[1].rank - b[1].rank));

    // For class-scoped locale translations (slot_usage and attribute fields),
    // we detect translated fields by comparing the locale-merged schema against
    // the default (English) schema: any text field whose value CHANGED is a
    // locale translation, so we apply it as the highest-priority overlay.
    // This avoids accidentally overwriting a global slot's French title with
    // the English class-attribute title (which would happen if we blindly
    // deepMerged the full locale-merged class attribute).
    const LOCALE_TEXT_FIELDS = ['title', 'description', 'comments', 'examples'];
    // comments and examples are lists, and the locale-merged schema holds
    // copies of them, so compare by content: a copied English list is not a
    // translation and must not hide the slot's translated one.
    const sameLocaleText = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    const current_cls = this.template.current.schema.classes?.[dh.template_name];
    const default_cls = this.template.default.schema.classes?.[dh.template_name];

    for (let name in attributes) {
      //console.log("SLOT", name, attributes[name], this.template.current.schema.slots[name])
      /** ISSUE: tabular_to_schema.py is not compiling locale fields into class attributes. It
       * only implements SchemaView() inheritance. So deepMerge goes and gets Schema level
       * slot definition which has locale stuff in it.
       * FUTURE: simplify to just language overlay.
       */

      let slot = deepMerge(
        attributes[name],
        this.template.current.schema.slots[name]
      );

      // Apply class-scoped locale translations as the highest-priority overlay.
      // slot_usage fields: fr.classes.[class].slot_usage.[name].[col]
      // attribute fields:  fr.classes.[class].attributes.[name].[col]
      // Both paths are checked; attribute locale takes precedence if both are set.
      const su_curr = current_cls?.slot_usage?.[name];
      const su_def  = default_cls?.slot_usage?.[name];
      if (su_curr) {
        for (const f of LOCALE_TEXT_FIELDS) {
          if (su_curr[f] != null && !sameLocaleText(su_curr[f], su_def?.[f])) slot[f] = su_curr[f];
        }
      }
      const at_curr = current_cls?.attributes?.[name];
      const at_def  = default_cls?.attributes?.[name];
      if (at_curr) {
        for (const f of LOCALE_TEXT_FIELDS) {
          if (at_curr[f] != null && !sameLocaleText(at_curr[f], at_def?.[f])) slot[f] = at_curr[f];
        }
      }

      //let slot = attributes[name];
      let section_title = null;

      if ('slot_group' in slot) {
        // We have a slot positioned within a section (or hierarchy)
        section_title = slot.slot_group;
      } else {
        if ('is_a' in slot) {
          section_title = slot.is_a;
        } else {
          section_title = 'Field';
          console.warn("Template slot doesn't have section: ", name);
        }
      }

      if (!sectionIndex.has(section_title)) {
        sectionIndex.set(section_title, sectionIndex.size);
        let section_parts = {
          title: section_title,
          children: [],
        };
        const section = this.template.current.schema['slots'][section_title];
        if (section) {
          Object.assign(section_parts, section);
        }
        dh.sections.push(section_parts);
      }

      let section = dh.sections[sectionIndex.get(section_title)];
      let new_slot = Object.assign(structuredClone(slot), { section_title }); // shallow copy

      // Some specs don't add plain english title, so fill that with name
      // for display.
      if (!('title' in new_slot)) {
        new_slot.title = new_slot.name;
      }

      /** Grid columns have a "cell type" which may trigger datepicker
       * or boolean editing controls and date/numeric etc. validation.  The 
       * basic default datatype is "text", but date, time, select, dropdown, 
       * checkbox etc are options, but we have only implemented some of them.  
       * See lib/grid/README.md (Cell types and editors)
       */
      new_slot.datatype = null;

      /** 
       * For LinkML we have a default slot type of xsd:string, but 
       * xsd:token, which strips whitespace before or after text, and strips
       * extra space within text.  xsd:string allows whitespace anywhere.
       *
       * A LinkML slot can have multiple values in its range. Each value can
       * be a fundamental LinkML data type, a Class, or an Enum reference.
       * See https://linkml.io/linkml/schemas/slots.html#ranges
       * We hold each vetted range in range_array, and  
      */
      let range_array = [];

      // Range expressed as logic on given array: / all_of / any_of /  exactly_one_of / none_of
      for (let range_type of ['all_of','any_of','exactly_one_of','none_of']) {
        if (range_type in new_slot) {
          for (let item of new_slot[range_type]) {
            if (
              item.range in this.template.default.schema.enums ||
              item.range in this.template.default.schema.types ||
              item.range in this.template.default.schema.classes // Possibility of collisions here w enums and types.          
            ) {
              range_array.push(item.range);
            }
          }
        }
      }

      // Idea is that schema slot will only have range XOR any_of etc. construct, not both.
      if (range_array.length == 0)
        range_array.push(new_slot.range);

      // Parse slot's range(s)
      for (let range of range_array) {
        if (range === undefined) {
          console.warn(`ERROR: Template ${template_name} slot ${new_slot.name} has no range.`);
          continue;
        }

        // Here range is a datatype
        if (range in this.template.default.schema.types) {

          /* LinkML typically translates "string" to "uri":"xsd:string" 
           * but this is problematic because that allows newlines which
           * break spreadsheet saving of items in tsv/csv format. Use
           * xsd:token to block newlines and tabs, and clean out leading 
           * and trailing whitespace. 
           * Note: xsd:normalizedString allows lead and trailing whitespace.
           */
          switch (range) {
            case 'token':
            case 'WhitespaceMinimizedString': 
            // WhitespaceMinimizedString is Dataharmonizer's obsoletable term for xs:token
              new_slot.datatype = 'xsd:token';
              break;
            case 'string':
              new_slot.datatype = 'string';
              break;
            case 'Provenance':
              new_slot.datatype = 'Provenance';
              break;
            default:
              new_slot.datatype = this.template.default.schema.types[range].uri;
              // e.g. 'time' and 'datetime' -> xsd:dateTime'; 'date' -> xsd:date
          }
          continue;
        } 

        // If range is an enumeration ...
        if (range in this.template.current.schema.enums) {
          new_slot.sources??= [];
          new_slot.sources.push(range);
          continue;
        }

        // If range is a class ... ???
        if (range in this.template.current.schema.classes) {
          continue;
        }
          
        /* FUTURE: LinkML model for quantity value, along lines of 
         * https://schema.org/QuantitativeValue, e.g. xsd:decimal + unit
         * PROBLEM: There are a variety of quantity values specified, some
         * allowing units which would need to go in a second column unless
         * validated as text within column.
        */

        console.warn(`ERROR: Template "${template_name}" slot "${new_slot.name}" range "${range}" is not recognized as a data type, Class or Enum.`);
      }

      if (new_slot.sources?.length > 0) {
        // sets slots flatVocabulary etc. based on sources enums.
          this.setSlotRangeLookup(new_slot);
      }

      // Provide default datatype if no other selected
      if (!new_slot.datatype) {
        new_slot.datatype = 'xsd:token';
      }

      // new_field.todos is used to store some date tests that haven't been
      // implemented as rules yet.
      if (new_slot.datatype == 'xsd:date' && new_slot.todos) {
        // Have to feed any min/max date comparison back into min max value fields
        for (const test of new_slot.todos) {
          if (test.substr(0, 2) == '>=') {
            new_slot.minimum_value = test.substr(2);
          }
          if (test.substr(0, 2) == '<=') {
            new_slot.maximum_value = test.substr(2);
          }
        }
      }

      /* Older DH enables mappings of one template field to one or more 
        export format fields
        */
      this.setExportField(new_slot, true);

      /* https://linkml.io/linkml-model/docs/structured_pattern/
       https://github.com/linkml/linkml/issues/674
       Look up its parts in "settings", and assemble a regular 
       expression for them to compile into "pattern" attribute. 
       This augments basic datatype validation
          structured_pattern:
              syntax: "{float} {unit.length}"
              interpolated: true   ## all {...}s are replaced using settings
              partial_match: false
      */
      if ('structured_pattern' in new_slot) {
        switch (new_slot.structured_pattern.syntax) {
          case '{UPPER_CASE}':
          case '{lower_case}':
          case '{Title_Case}':
            new_slot.capitalize = true;
        }
        // TO DO: Do conversion here into pattern attribute.
      }

      // pattern is supposed to be exlusive to string_serialization
      if (slot.pattern?.length) {
        // Trap invalid regex
        // Issue with NMDC MIxS "current land use" slot pattern: "[ ....(all sorts of things) ]" syntax.
        try {
          new_slot.pattern = new RegExp(slot.pattern);
        } catch (err) {
          console.warn(
            `TEMPLATE ERROR: Check the regular expression syntax for "${new_slot.name}".`
          );
          console.error(err);
          // Allow anything until regex fixed.
          new_slot.pattern = new RegExp(/.*/);
        }
      }
      if (this.field_settings[name]) {
        Object.assign(new_slot, this.field_settings[name]);
      }

      if (slot.annotations) {
        new_slot.annotations = slot.annotations;
      }

      section.children.push(new_slot);
    } // End slot processing loop

    this.setDHSlotLookups(dh);

  };

  /** A set of lookup functions is compiled for each DH template / class.
   */
  setDHSlotLookups(dh) {

    // Sections and their children are sorted by .rank parameter if available
    dh.sections.sort((a, b) => a.rank - b.rank);

    // Sort kids in each section by rank given in LinkML class's slot_usage.
    for (let ptr in this.sections) {
      dh.sections[ptr]['children'].sort((a, b) => a.rank - b.rank);
    }

    // LOOKUP FUNCTIONS (as arrays)
    // Array of slot objects, with each index being a column in the grid.
    dh.slots = dh.sections.map((section) => section.children).flat(1);

    // LOOKUP: column # to name
    dh.slot_names = dh.slots.map((slot) => slot.name);
    // LOOKUP: column # to title
    dh.slot_titles = dh.slots.map((slot) => slot.title);
    
    // LOOKUP: slot name to column #
    // Note of course that duplicate names yield farthest name index.
    dh.slot_name_to_column = {};
    Object.entries(dh.slots).forEach(
      ([index, slot]) => (dh.slot_name_to_column[slot.name] = parseInt(index))
    );

    // LOOKUP: slot title to column #
    dh.slot_title_to_column = {};
    Object.entries(dh.slots).forEach(
      ([index, slot]) => (dh.slot_title_to_column[slot.title] = parseInt(index))
    );
  }

  /** Compile a slot's enumeration lookup (used in single and multivalued
   * pulldowns)
   *
   * Special case: if slot_name == "range" and template name = "Slot" then
   * loaded templates are parts of the schema editor and we need this slot
   * to provide a menu (enumeration) of all possible ranges that LinkML 
   * would allow, namely, the list of loaded Types, Classes, and 
   * Enumerations. For now, Types are the ones uploaded with the schema, 
   * later they will be editable.  Classes and Enumerations come directly
   * from the loaded Class and Enum tabs.  As new items are added
   * or removed from Class and Enum tabs, this schema_editor schema's 
   * "range" slot's .sources and permissible_values object and related
   * objects must be refreshed.
   */
  setSlotRangeLookup(slot) {
    const warnings = [];

    for (let range of slot.sources) {
      const raw_pv = this.template.current.schema.enums[range]?.permissible_values;
      if (!raw_pv) continue;

      // Validate every entry: a bare YAML key (null value) or a duplicate key
      // resolved to null by the YAML parser produces a null entry whose .text
      // is not a string, which would crash downstream code.
      // Numeric-looking keys/values (e.g. `1:` or `text: 6.02`) are parsed
      // by YAML as JS numbers; the reload() backfill coerces these to strings
      // before this point, but as a last-resort safety net we coerce here too.
      // Truly null entries (duplicate YAML keys collapse to null) are skipped
      // and reported to the user.
      const badKeys = [];
      const numericKeys = [];
      const permissible_values = {};
      for (const [key, pv] of Object.entries(raw_pv)) {
        if (!pv) {
          badKeys.push(key);
        } else if (typeof pv.text !== 'string') {
          // Last-resort coercion for numeric pv.text that survived the backfill.
          pv.text = (pv.text != null && pv.text !== '') ? String(pv.text) : key;
          if (typeof pv.text === 'string') {
            numericKeys.push(key);
            permissible_values[key] = pv;
          } else {
            badKeys.push(key);
          }
        } else {
          permissible_values[key] = pv;
        }
      }
      if (numericKeys.length) {
        warnings.push(
          `  Enumeration "${range}" had numeric text values auto-coerced to strings: ` +
          `${numericKeys.map(k => `"${k}"`).join(', ')}. ` +
          `Quote numeric keys/values in YAML (e.g. '6.02': or text: '6.02') to prevent this.`
        );
      }
      if (badKeys.length) {
        warnings.push(
          `  Enumeration "${range}" skipped null entries: ${badKeys.map(k => `"${k}"`).join(', ')} ` +
          `(likely caused by duplicate YAML keys).`
        );
      }

      slot.permissible_values??= {}; // Assigns new object only if undefined.
      slot.permissible_values[range] = permissible_values;

      // For convenience, precalculates flat list of permissible values for use
      // in getContainerData.
      slot.merged_permissible_values??= {};
      Object.assign(slot.merged_permissible_values, permissible_values);

      // This calculates for each categorical slot range in schema.yaml a
      // flat list of allowed values (indented to represent hierarchy)
      slot.flatVocabulary??= [];
      const flatVocab = this.stringifyNestedVocabulary(permissible_values);
      slot.flatVocabulary.push(...flatVocab);

      // Lowercase version used for easy lookup/validation in case where
      // provider data might not have the capitalization right.
      slot.flatVocabularyLCase??= [];
      slot.flatVocabularyLCase.push(
        ...flatVocab.map((val) => val.trim().toLowerCase())
      );
    }

    if (warnings.length) {
      const msg =
        'Schema configuration issue — permissible value problems detected ' +
        '(numeric YAML keys/values must be quoted; duplicate YAML keys collapse ' +
        'to null and are skipped):\n\n' +
        warnings.join('\n');
      console.warn(msg);
      dhAlert(msg);
    }
  }

  /**
  * Recursively flatten vocabulary into an array of strings, with each
   * string's level of depth in the vocabulary being indicated by leading
   * spaces.
   * FUTURE possible functionality:
   * Both validation and display of picklist item becomes conditional on
   * other picklist item if "depends on" indicated in picklist item/branch.
   * @param {Object} vocabulary See `vocabulary` fields in SCHEMA.
   * @return {Array<String>} Flattened vocabulary.
   */
  stringifyNestedVocabulary(vocab_list) {
    let ret = [];
    for (const pointer in vocab_list) {
      let choice = vocab_list[pointer];
      if (!choice || typeof choice.text !== 'string') continue; // skip invalid entries
      this.setExportField(choice, false); // Move elsewhere?
      ret.push(choice.text);
    }
    return ret;
  }

  setExportField(field, as_field) {
    if (field.exact_mappings) {
      field.exportField = {};
      for (let item of field.exact_mappings) {
        let ptr = item.indexOf(':');
        if (ptr != -1) {
          const prefix = item.substr(0, ptr);
          if (!(prefix in field.exportField)) {
            field.exportField[prefix] = [];
          }

          const mappings = item.substr(ptr + 1);
          for (let mapping of mappings.split(';')) {
            mapping = mapping.trim();
            const conversion = {};
            //A colon alone means to map value to empty string
            if (mapping == ':') {
              conversion.value = '';
            }
            //colon with contents = field & value
            else {
              mapping = decodeURIComponent(mapping);
              if (mapping.indexOf(':') != -1) {
                const binding = mapping.split(':');
                binding[0] = binding[0].trim();
                binding[1] = binding[1].trim();
                if (binding[0] > '') {
                  conversion.field = binding[0];
                }
                if (binding[1] > '') {
                  conversion.value = binding[1];
                }
              }
              //No colon means its just field or value
              else if (as_field == true) {
                conversion.field = mapping;
              } else {
                conversion.value = mapping;
              }
            }
            field.exportField[prefix].push(conversion);
          }
        }
      }
    }
  }

  /**
   * Run void function behind loading screen.
   * Adds function to end of call queue. Does not handle functions with return
   * vals, unless the return value is a promise. Even then, it only waits for the
   * promise to resolve, and does not actually do anything with the value
   * returned from the promise.
   * @param {function} fn - Void function to run.
   * @param {Array} [args=[]] - Arguments for function to run.
   */
  async runBehindLoadingScreen(fn, args = []) {
    await $('#loading-screen').show('fast', 'swing');
    await wait(200); // Enough of a visual cue that something is happening
    if (args.length) {
      await fn.apply(this, args);
    } else {
      await fn.apply(this);
    }
    await $('#loading-screen').hide();
    return;
  }

  getTemplateName() {
    return this.appConfig.template_path?.split('/')[1] ?? null;
  }

  setCurrentDataHarmonizer(data_harmonizer_name) {
    this.current_data_harmonizer_name = data_harmonizer_name;
  }

  getCurrentDataHarmonizer() {
    return this.dhs[this.current_data_harmonizer_name];
  }

  /**
   * Returns the DH that the search field and navigation buttons should operate
   * on.  When the user has clicked a cell in a secondary (lower-panel) HOT the
   * SchemaEditor sets `currentSearchDH` to that DH instance; otherwise returns
   * the normal primary tab DH.
   */
  getSearchTargetDH() {
    return this.schemaEditor?.currentSearchDH ?? this.getCurrentDataHarmonizer();
  }

  getSchema() {
    return this.template.current.schema;
  }

  clearContext() {
    this.schema_tree = {};
    this.dhs = {};
    this.current_data_harmonizer_name = null;
    this.currentSelection = null;
  }

  clearInterface() {
    document.querySelector('#data-harmonizer-tabs').innerHTML = '';

    const pattern = 'data-harmonizer-grid-'; // sub elements
    const matchingElements = document.querySelectorAll(`[id^="${pattern}"]`);

    // Loop through the NodeList and remove each element
    matchingElements.forEach((element) => {
      element.parentNode.removeChild(element);
      element.remove();
    });
  }

  /**************************** CRUD RELATED METHODS *************************/
  /**
   * General behaviour
   *
   * WRT rows with keys pointing to foreign keys, a user:
   * - Can't input directly into foreign key cells.
   * - Can delete a row with foreign key(s)
   * - Can add a new row only if foreign key(s) table(s) are
   *   focused on key fields that have values.
   *
   * WRT rows which are foreign keys to other tables, a user:
   * - Can update or delete a key field which then cascades to
   *   other child table(s). This might trigger violation of unique_keys!
   *
   * Note: user cut and paste of records doesn't change read-only
   * fields.
   */

  /**
   * Establish an easy bidirectional lookup between schema classes that have
   * foreign keys. Usually one table will have 1 or n slots keyed to one other
   * table's slots.  Sometimes a table may have two slots keyed to respective
   * other tables.  
   * 
   * (Whether a table forces the combination of its foreign key slot values 
   * to be unique or not is a separate validation question controlled by a 
   * classes' unique_keys and slot's "identifier" attributes.)
   *
   * Assumes slot.attribute.annotations.foreign_key is formatted as [class_name].[slot_name]
   * INPUT

    "attributes": {
      "sample_collector_sample_id": {
        "name": "sample_collector_sample_id",
        "annotations": {
          "required": {
            "tag": "required",
            "value": true
          },
          "foreign_key": {
            "tag": "foreign_key",
            "value": "GRDISample.sample_collector_sample_id"
          }
        },
        "range": "GRDISample",

   * Paraphrased example OUTPUT 

    relations.[class_name]: {
      parent:  {[foreign_class]: {[slot_name]: [foreign_slot_name]...}...},
      child:   {[dependent_class]: {[slot_name]: dependent_slot_name...}...},
      dependent_slots: {[slot_name]: { [dependent_class]: dependent_slot_name}...}},
      target_slots: {[foreign_slot_name]: {[class_name]: slot_name}};
      unique_key_slots: {[slot_name]: {[unique_key_name]:true, ... }

      // Added on 
      dependents: {[dependent_name]:[dependent dh],...},
    }

  */
  crudGetRelations(schema) {
    let relations = {};

    // First pass establishes basic attributes so 2nd pass references to 
    // .parent or .child don't matter, i.e. classes can be processed in
    // any order.
    Object.entries(schema.classes).forEach(([class_name]) => {
      if (class_name != 'Container' && class_name != 'dh_interface') {
        relations[class_name] = {
          parent: {},
          child: {},
          dependent_slots: {},
          foreign_key_count: 0,
          target_slots: {},
          unique_key_slots: {}
        };
      }
    });

    Object.entries(schema.classes).forEach(([class_name, class_obj]) => {
      if (class_name != 'Container' && class_name != 'dh_interface') {

        Object.entries(class_obj.attributes ?? {}).forEach(
          ([slot_name, attribute]) => {
            const fk = getAnnotationValue(attribute.annotations, 'foreign_key');
            if (fk) {
              let foreign_class, foreign_slot_name;
              let key = fk;
              // FIRST, TRY GETTING PARENT CLASS VIA foreign class with dot prefix:
              if (key.includes('.'))
                [foreign_class, foreign_slot_name] = key.split('.', 2);
              // ALTERNATELY (UNTESTED) USE range of slot having reference to a class:
              // NOTE: this doesn't handle multiple classes in range.
              else if (attribute.range in schema.classes) {
                foreign_slot_name = key;
                foreign_class = attribute.range;
              } else {
                console.log(`Class ${class_name} has slot ${slot_name} and foreign key ${fk} but no target class information in key or slot range.`);
                return;
              }

              relations[class_name].parent[foreign_class] ??= {};
              relations[class_name].parent[foreign_class][slot_name] = foreign_slot_name;

              // And dependent slots within this class via other's foreign keys
              // Only one dependent can depend on a slot. 
              relations[class_name].dependent_slots[slot_name] = {
                foreign_class: foreign_class,
                foreign_slot: foreign_slot_name
              };

              // And reverse relations: this is another table's child (dependent), its slot -> this slot.
              relations[foreign_class].child[class_name] ??= {};
              relations[foreign_class].child[class_name][foreign_slot_name] = slot_name;

              // And list of local slots that connect to targets of dependent slot foreign keys.
              // Another table's target slot_name is this table's slot.
              // Note: more than one foreign key can point to target slot. 
              relations[foreign_class].target_slots[foreign_slot_name] ??= {};
              relations[foreign_class].target_slots[foreign_slot_name][class_name] = slot_name;
            }
          }
        );

        // Also check globally-defined slots referenced in class_obj.slots.
        // SchemaEditor classes list shared slots (e.g. schema_id) this way;
        // their foreign_key annotations live on schema.slots[slot_name], not
        // on class_obj.attributes.
        (class_obj.slots ?? []).forEach(slot_name => {
          const globalSlot = schema.slots?.[slot_name];
          const fk = getAnnotationValue(globalSlot?.annotations, 'foreign_key');
          if (fk) {
            let foreign_class, foreign_slot_name;
            const key = fk;
            if (key.includes('.'))
              [foreign_class, foreign_slot_name] = key.split('.', 2);
            else if (globalSlot.range in schema.classes) {
              foreign_slot_name = key;
              foreign_class = globalSlot.range;
            } else {
              console.log(`Class ${class_name} has slot ${slot_name} and foreign key ${key} but no target class information in key or slot range.`);
              return;
            }
            relations[class_name].parent[foreign_class] ??= {};
            relations[class_name].parent[foreign_class][slot_name] = foreign_slot_name;
            relations[class_name].dependent_slots[slot_name] = {
              foreign_class, foreign_slot: foreign_slot_name
            };
            relations[foreign_class].child[class_name] ??= {};
            relations[foreign_class].child[class_name][foreign_slot_name] = slot_name;
            relations[foreign_class].target_slots[foreign_slot_name] ??= {};
            relations[foreign_class].target_slots[foreign_slot_name][class_name] = slot_name;
          }
        });

        relations[class_name].foreign_key_count = Object.keys(relations[class_name].dependent_slots).length;

        // Now do unique keys in class_obj which might not be mentioned in
        // foreign_class relationships.
        Object.entries(class_obj.unique_keys ?? {}).forEach(
          ([key_name, key_obj]) => {
            for (const slot_name of key_obj.unique_key_slots) {
              relations[class_name].unique_key_slots[slot_name] = key_name;
            }
          }
        );


      }
    });
    return relations;
  }

  crudGetParents(template_name) {
    return this.relations[template_name]?.parent;
  }

  crudGetChildren(template_name) {
    return this.relations[template_name]?.child;
  }

  /** Retrieves ORDERED DICT of tables that ultimately have given template as
   * a foreign key, IN ORDER.  Whether to enact cascading visibility, update or
   * deletion events, this provides the order in which to trigger changes.
   * Issue is that intermediate tables need to be checked in order due to
   * dependencies by foreign keys. If a table depended on an intermediate that
   * hadn't been refreshed, we'd get a wrong display.
   * Using Map to ensure order.
   * 
   * FUTURE: There may be a situation where a dependent is appendend onto the
   * stack as a child of some parent, but another class earlier in stack also
   * depends on it.  That earlier class should be moved to be after freshly
   * appended one?!
   * 
   * @param {String} class_names initial value
   * @param {Array} class_names array of relations
   * @return {Object} class_names where each descendent class_name is mentioned.
   */
  crudGetDependents(class_name, ptr = -1, stack = new Map()) {
    if (ptr == stack.length) {
      return stack;
    }
    const children = this.crudGetChildren(class_name);
    if (isEmpty(children)) {
      return stack; // catches undefined case
    }
    // Add each child to end of stack.
    let next_name = '';
    for (const dependent_name in children) {
      if (next_name == '') 
        next_name = dependent_name;
      stack.set(dependent_name, true);
    }
    return this.crudGetDependents(next_name, ptr + 1, stack);
  }

  /**
   * In Display section (top of page), show cookiecrumb path from root to current
   * template that user has made a selection in. A complexity is that a 
   * class's keys may be composed of slots from have two (or more) separate
   * parents, each with parent(s) etc.
   * 
   */
  crudUpdateRecordPath() {
    const dh = this.getCurrentDataHarmonizer();
    if (!dh) return;
    const schema = this.template.current.schema;
    const terms  = this.getDhTermVars(); // look up display labels by class name
    const current_template_name = dh.template_name;
    let class_name = current_template_name; // current tab
    let hierarchy_text = [];
    let stack = [class_name];
    let done = {};
    while (stack.length >0) {
      class_name = stack.pop(); // pop class_name
      if (class_name in done)
        continue;
      const raw_title = schema.classes[class_name]?.title || class_name;
      const class_label = terms[class_name] ?? raw_title;
      const dependent = this.dependent_rows.get(class_name);

      // Push parents first so the walk always climbs to root (Schema) even when
      // this tab has no selection and will be skipped from the breadcrumb.
      const parents = Object.keys(this.relations[class_name]?.parent ?? {});
      if (!isEmpty(parents))
        stack.push(...parents);

      // Skip schema-hierarchy ancestors that aren't active DH tabs.
      if (!dependent) continue;

      let key_string = '';
      let tooltip = '';
      // Skip this class in the breadcrumb when no row is selected (deselected after deletion).
      if (dependent.has_selection === false) continue;
      Object.entries(dependent.key_vals).reverse().forEach(([key, value]) => {
        if (!(key in dependent.fkey_vals)) {
          if (value === null)
            value = '_';
          key_string = value + (key_string ? ', ' : '') + key_string;
          tooltip = key + (tooltip ? ', ' : '') + tooltip;
        }
      });
      let tooltip_text = `<span class="tooltipytext">${tooltip} </span>`;
      done[class_name] = `<span class="tooltipy"><b>${class_label}:</b>&nbsp;${key_string}${tooltip_text}</span> `;
    }
    //Need to assemble hierarchy text in same order as dhs order.
    for (class_name in this.template.default.schema.classes) {
      if (class_name in done)
      hierarchy_text.push(done[class_name]);
    }
    // In "Records by selected schema" mode show only the first (root) crumb.
    const _report_type = $('input[name="display-main-type"]:checked').val() ?? '';
    const _display = _report_type === 'schema' ? hierarchy_text.slice(0, 1) : hierarchy_text;
    $("#record-hierarchy").html(_display.join('&nbsp;/&nbsp;'));
  }

  crudCalculateDependentKeys(class_name) {
    // When switching schemas, deselect all dependent tabs BEFORE computing the
    // cascade.  Without this, crudGetDependentRows reads the stale HOT selection
    // from the Class/Slot tabs (e.g. CanCOGeNCovid19) and folds it into key_vals,
    // causing the breadcrumb and row-filter to reference a class that belongs to
    // the previous schema.
    if (class_name === 'Schema') {
      for (const dh of Object.values(this.dhs)) {
        if (dh.template_name !== 'Schema') {
          dh.hot.deselectCell();
        }
      }
    }

    this.crudGetDependentRows(class_name);
    this.crudUpdateRecordPath();
    if (!this.relations[class_name]) return;
    let class_dependents = this.relations[class_name].dependents;

    // Switching to a different Schema row changes the entire data context for
    // every tab.  Any previously applied row-visibility filter (show valid /
    // show invalid) is stale for the new schema, so reset all tabs to
    // "show all rows" and clear the stored rowMode so the Display dropdown
    // buttons reflect the correct state when the user navigates to each tab.
    // Also remove any red validation-error tab styling — it belonged to the
    // previous schema's data and is no longer meaningful.
    if (class_name === 'Schema') {
      for (const dh of Object.values(this.dhs)) {
        // The Schema tab is the root selector — its row-visibility state is not
        // schema-specific, so skip changeRowVisibility (which calls scrollViewportTo)
        // to avoid resetting the user's horizontal scroll position on row click.
        if (dh.template_name !== 'Schema') {
          dh.changeRowVisibility('show-all-rows-dropdown-item');
          if (dh._visState) dh._visState.rowMode = 'all';
        }
        $(`#tab-bar-${dh.template_name} > a`).removeClass('tab-has-errors');
      }
    }

    for (let [dependent_name] of class_dependents.entries()) {
      this.setDHTabStatus(dependent_name);
    };

    // The Translation tab is not part of the FK dependency tree, so
    // setDHTabStatus never touches it.  Mirror the same enable/disable
    // behaviour as Class, Slot, Enum, and Annotation here.
    if (class_name === 'Schema') {
      this.schemaEditor?._refreshTranslationTab();
      this.schemaEditor?.formTab?.refresh();
    }
  };

  /* For given class, refresh view of all dependent tables that have a direct
   * or indirect foreign key relationship to given class.
   * Performance might show up as an issue later if lots of long dependent
   * tables to re-render.
   */
    /*
  crudFilterDependentViews(class_name) {

    // This recalculates rows to show.  
    let class_dependents = this.relations[class_name].dependents;
    let log_processed_dhs=[];
    for (let [dependent_name] of class_dependents.entries()) {
      let dependent_report = this.dependent_rows.get(dependent_name);
      this.setDHTabStatus(dependent_name);
      if (dependent_name != class_name) { // No need to redo class/ tab that user is currently on
        let dh = this.dhs[dependent_name];
        dh.filterByKeys(dh, dependent_name, dependent_report.fkey_vals);
        //this.crudFilterDependentRows(dependent_name, dependent_report);
      }
    };

    //console.log('crudFilterDependentViews',class_name,' > ', log_processed_dhs);

    this.crudUpdateRecordPath();
  }
    */
  /* For given class name (template), show only rows that conform to that
   * class's foreign key-value constraints.
   * (Could make a touch more efficient by skipping if we can tell that a
   * given table's foreign key values haven't changed.)
   * POSSIBLE ISSUE: if given class table has one parent table where no
   * primary key selection has been made!
   */
  crudFilterDependentRows(class_name, dependent_report) {
    dhAlert("this shouldn't be running");
    const dh = this.dhs[class_name];
    const hotInstance = dh?.hot;
    // This can happen when one DH is rendered but not other dependents yet.
    if (!hotInstance) return;

    // Changing shown rows means we should get rid of any existing selections.
    // And not assume user has clicked on anything.
    hotInstance.deselectCell();
    dh.current_selection = [null,null,null,null];

    // this class's foreign keys if any, are partially or fully satisfied.
    if (dependent_report.fkey_status > 0) {

      hotInstance.suspendExecution(); // See lib/grid/README.md (Batching: suspendExecution)

      const hiddenRowsPlugin = hotInstance.getPlugin('hiddenRows');

      // Ensure all rows are visible
      const oldHiddenRows = hiddenRowsPlugin.getHiddenRows();

      // arrayRange() makes [0, ... n]
      let rowsToHide = arrayRange(0, hotInstance.countSourceRows());
      rowsToHide = rowsToHide.filter((row) => !dependent_report.rows?.includes(row));

      // Make more efficient using Set() difference comparison?
      //if (rowsToHide != oldHiddenRows) {
      //Future: make more efficient by switching state of show/hide deltas?
      hiddenRowsPlugin.showRows(oldHiddenRows);
      hiddenRowsPlugin.hideRows(rowsToHide); // Hide the calculated rows

      hotInstance.resumeExecution();
    }

  }

  /** Activates/deactivates tab based on satisfaction of table's foreign keys.
   * fkey_status > 0 means parent table(s) slots used as keys by this table
   * are filled in so we can show content for this table, so activate tab.
   * Otherwise tab is deactivated.
   */
  setDHTabStatus(class_name) {
    // Never disable tabs when "Display: All records" is active.
    if ($('input[name="display-main-type"]:checked').val() === 'all') return;
    // Presumes dependent_rows has been updated:
    const domId = Object.keys(this.dhs).indexOf(class_name);
    const state = this.dependent_rows.get(class_name).fkey_status;
    // Disable when state < 2: state 0 = no FK satisfied, state 1 = partial
    // (some FKs met, some not — e.g. schema_id known but class_id unknown).
    // Enable when state 2 (no FKs) or 3 (all FKs satisfied).
    // Exception: in Schema Builder the Slot (Field) tab contains schema-level rows
    // that have no class_id; ClassSlot (class-scoped fields) is a secondary DH
    // disconnected from Class tab selection.  Both should be enabled as soon as
    // schema_id is known (state >= 1 = at least one FK satisfied).
    const slotTabException = this.schemaEditor !== undefined &&
      (class_name === 'Slot' || class_name === 'ClassSlot');
    // Exception: in Schema Builder the UniqueKey (Table Key) tab is only meaningful
    // once a schema is selected AND the Class tab has at least one class for it.
    // We don't require the user to select a specific class first — just that classes
    // exist — so enable as soon as schema_id is known and Class rows are present.
    const uniqueKeyTabException = this.schemaEditor !== undefined && class_name === 'UniqueKey';
    let disabled;
    if (uniqueKeyTabException) {
      if (state < 1) {
        disabled = true; // no schema selected yet
      } else {
        const classDh     = this.dhs['Class'];
        const schemaId    = this.dependent_rows.get('UniqueKey')?.fkey_vals?.schema_id;
        const schemaIdCol = classDh?.slot_name_to_column?.['schema_id'];
        const hasClasses  = schemaId && schemaIdCol !== undefined && classDh?.hot &&
          classDh.hot.getSourceData().some(row => row[schemaIdCol] === schemaId);
        disabled = !hasClasses;
      }
    } else {
      disabled = slotTabException ? state < 1 : state < 2;
    }
    $('#tab-data-harmonizer-grid-' + domId)
      .toggleClass('disabled', disabled)
      .parent().toggleClass('disabled', disabled);
  }

  /** 
   * Returns a count and row #s and slot keys of each dependent table's records
   * that are connected to particular foreign key(s) in root [class_name] table 
   * WHERE:
   *
   * 1) Dependent's primary key is held in one or more root/parent tables.
   * Function records which keys were changed so that subsequent delete or update
   * work can be done.
   *
   * crudGetDependentChanges is a 2 pass call.  First pass does search through
   * dependents list, mapping each to either:
   *    a) [primary_key: {slot: {value, change:}, ...}, count:], when matching
   *        primary key is found
   *    b) null in case where no primary key matched.
   *
   * Final step executes given action on dependent_rowsping.
   *
   *    a) Update is simpler case where only cascading update of changed root
   *       table slot(s) is needed.
   *    b) Delete is
   *
   * Assume more than one field/slot in root table can be changed. The change can be:
   * 1) a change in key that percolates down as far as the changed slots in key
   * reach.
   * 2) a deletion of records containing that changed key.
   *  - AND all dependent recordsentail a change in key,
   * affected by a change or deletion of their direct or indirect relation
   * to class_name's primary keys. This amounts to the same thing as finding
   * all dependent records that have some dependence on the given class_name
   * - but this is determined from the dependent's parent/foreign_keys
   * perspective.
   *
   * CASE 2: Shift from incomplete foreign key to complete one:
   * - This doesn't necessitate any action except say for a refresh
   *   of dependent table in case where we allow dependent to have 
   *   "loose cannon" foreign key references.
   * ISSUE IS THIS WOULD HAVE TO CASCADE KEY SENSITIVITY.
   * WHERE DOES KEY SENSITIVITY RESPONSIBILITY END?
   * 
   * TO DO: If dependent depends on more than one parent does this affect our
   * returned affected list?  Assuming not for now.
   * The delete or update in root table is row specific and happens in calling
   * routine via user confirmation.
   * Note: this report is done regardless of visibility of rows/columns to user.
   * 
   * Builds a list of dependents that have root-related records
   *  dependent_rows: {
   *    [dependent_name]: {
   *      slots: {} // just like start_name, these are values of all slots that other tables depend on.
   *      [parent]: {
   *        fkey_vals: {[slot_name]: value, ... },
   *        key_vals: {[slot_name]: value, ... },
   *        fkey_status: 0-2,
   *        changed_slots: {[slot_name]: value, ... },
   *        count: [# records in dependent matching this combo],
   *        rows: [row # of affected row, ...]
   *    }
   *  }
   *
   * For a given DH table, 1st user-selected row is used to get values for all non-foreign key and target slots.
   * 
   * @param {String} start_name name of root table to begin looking for cascading effect of foreign key changes. 
   * @param {String} class_name name of class (DataHarmonizer instance) to start from.
   * @param {Boolean} skipable: yes = don't do deep dive if no keys have changed for class name. Only for update case.
   * @param {Object} changes dictionary pertaining to a particular dh row's slots.
   * @return {Object} this.dependent_rows updated table of given start_name class's foreign and other keys and their current and changed values
   */
  crudGetDependentRows(start_name, _skippable=false, changes = {}, _forBroadCount=false) {
    // Changes only apply to start_name class; all dependents should "see" them
    // only via dependent_rows foreign key values.
    let [key_vals, fkey_vals, fkey_status] = 
      this.crudGetDependentKeyVals(start_name, changes);

    // Changes may include any key slots (not just foreign keys), but other
    // slots are ignored.
    let changed_keys = Object.fromEntries(Object.entries(key_vals)
      .filter(([slot_name]) => Object.prototype.hasOwnProperty.call(changes, slot_name))
      .map(([slot_name]) => ([slot_name, changes[slot_name].value]))
    );

    this.dependent_rows.set(start_name, {
      fkey_vals: fkey_vals,
      fkey_status: fkey_status,
      key_vals: key_vals,
      key_changed_vals: changed_keys,
      has_selection: this.dhs[start_name]?.hot.getSelected() != null,
    });

    // For each dependent
    this.relations[start_name]?.dependents?.keys().forEach((class_name) => {
      // fkey_vals: built purely from the ancestor cascade chain (FK slots only).
      // Used for this tab's own row filter (tabFilter) so it shows all rows that
      // belong to the selected ancestor — e.g. all Tables for Schema B.
      // key_vals: fkey_vals plus the currently-selected row's own unique-key
      // values, so deeper dependents can be correctly enabled/filtered even when
      // the cascade starts from a distant ancestor.
      let fkey_vals = {};
      let fkey_status;
      let found_fkey = false;

      if (this.relations[class_name].foreign_key_count === 0) {
        fkey_status = 2; // no FKs — satisfied
      } else {
        fkey_status = 3; // assume satisfied until a null FK is found
        for (let [slot_name, slot_link] of Object.entries(this.relations[class_name].dependent_slots)) {
          let parent_dep = this.dependent_rows.get(slot_link.foreign_class);
          let foreign_value = null;
          if (parent_dep) {
            foreign_value = parent_dep.key_vals[slot_link.foreign_slot] ?? null;
            // Normal display (not skippable): '' means "no parent selected" →
            // treat as null so the search matches any child row.
            // getChangeReport (skippable): '' is the literal current key value
            // of the row being edited — keep it so the search finds only rows
            // whose FK equals '' (i.e. none), preventing a false cascade warning
            // when a brand-new, still-unnamed row is being given its first key.
            if (foreign_value === '' && !_skippable) foreign_value = null;
          }
          fkey_vals[slot_name] = foreign_value;
          if (foreign_value !== null) {
            found_fkey = true;
          } else {
            fkey_status = 0;
          }
        }
        if (fkey_status === 0 && found_fkey) fkey_status = 1; // partial
      }

      // key_vals for cascade: FK-chain values plus the currently-selected row's
      // own unique-key / target-slot values (if a selection exists in this tab).
      // Including the selected row's primary key values ensures deeper dependents
      // (e.g. Table Section) are correctly enabled when the cascade starts from
      // an ancestor (e.g. Schema) without losing the Table B selection.
      // Only non-FK slots are added here; FK slots are already set via fkey_vals.
      //
      // Skipped when called from getChangeReport (_skippable=true): in that
      // context we need the broadest possible search (null FK = match any) so
      // we don't miss records in sibling tables, and we avoid narrowing the
      // cascade to only the currently-selected intermediate row.
      let key_vals = {...fkey_vals};
      const _cascadeDh  = this.dhs[class_name];
      const _cascadeSel = _cascadeDh?.hot.getSelected();
      if (_cascadeSel && !_skippable && !_forBroadCount) {
        const _cascadeRow   = _cascadeSel[0][0];
        const _cascadeSlots = Object.keys({
          ...this.relations[class_name].unique_key_slots,
          ...this.relations[class_name].target_slots,
        });
        for (const _slot of _cascadeSlots) {
          if (!(_slot in fkey_vals)) {
            key_vals[_slot] = this.crudGetDHCellValue(_cascadeDh, _slot, _cascadeRow);
          }
        }
      }

      let dependent_rows_obj = {
        fkey_vals: fkey_vals,
        fkey_status: fkey_status,
        key_vals: key_vals,
        key_changed_vals: {},
        has_selection: _cascadeSel != null,
      };

      let changed_dep_keys = {};

      Object.entries(this.relations[class_name].dependent_slots)
        .forEach(([slot_name, key_mapping]) => {
          // E.g. key_mapping.foreign_class = "Slot"
          let foreign_class = this.dependent_rows.get(key_mapping.foreign_class);
          if (!foreign_class) {
            console.log("WARNING: ",class_name, slot_name, "dependency on", key_mapping.foreign_class, "but that class hasn't been processed yet.  REORDER?")
          }
          else {
            //console.log("DEPENDENT slots for", class_name, slot_name, key_mapping, foreign_class, this.dependent_rows)
            const parent_changes = foreign_class['key_changed_vals'];
            // For all dependents, changes if any come from parent table(s).
            // Parent field names are different though - via relations!
            let parent_slot_name = key_mapping.foreign_slot;
            if (Object.prototype.hasOwnProperty.call(parent_changes, parent_slot_name)) {
              changed_dep_keys[slot_name] = parent_changes[parent_slot_name];
            }
          }
        })
      dependent_rows_obj['key_changed_vals'] = changed_dep_keys;

      //if (changes && slot_name in key_vals) {
      //    changed_key_vals[slot_name] = changes[slot_name].value;
      //}
      /* The skippable situation at any level, true case used only for update
      // situation. As done in getChangeReport() we need to test if key_status 
      // = 0, i.e. no foreign key satisfied. If so we shouldn't be so emptiness of
      // the list of foreign keys target slots ^ changed_slots

      if (skippable && key_status == 0)
        return
      */

      if (fkey_status > 0) {
        // In getChangeReport (_skippable=true): if any FK slot is null AND the
        // corresponding parent's key_changed_vals contains that FK's foreign_slot,
        // the parent row is brand-new (its key is being set for the first time) —
        // no existing child records can reference a null/empty key.  Skip the
        // count to prevent a false-positive cascade warning (e.g. naming a new
        // picklist PB must not find the existing choices of picklist PA).
        const skipSearch = _skippable && Object.entries(this.relations[class_name].dependent_slots).some(
          ([slot_name, slot_link]) => {
            if (fkey_vals[slot_name] !== null) return false;
            const parent = this.dependent_rows.get(slot_link.foreign_class);
            return parent && (slot_link.foreign_slot in parent.key_changed_vals);
          }
        );
        if (!skipSearch) {
          // Exclude null FK values from the search: a null value means the
          // corresponding parent has no selection, so treat it as "match any".
          // This ensures multi-FK tables (Slot, SlotGroup, UniqueKey, EnumValue)
          // are included in the cascade report even when only the top-level
          // ancestor (e.g. Schema) is selected.
          let search_vals = Object.fromEntries(
            Object.entries(fkey_vals).filter(([, v]) => v !== null)
          );
          let rows = this.crudFindAllRowsByKeyVals(class_name, search_vals);
          if (rows.length) {
            dependent_rows_obj['count'] = rows.length;
            dependent_rows_obj['rows'] = rows;
          }
        }
      }

      this.dependent_rows.set(class_name, dependent_rows_obj);

    })

  }

  /**
   * Function to get a class_name's unique and targeted slots and their values. 
   *  1) Get slots that need to be filled to satisfy
   *    - this table's foreign keys
   *    - dependent table foreign keys. (queried for)
   *  2) Get values for those slots from table(s) that class_name depends on,
   *  or from root class user selection, or from query
   * 
   * fkey_status (relative to parents, not dependents): 
   *  0: full foreign key not satisfied
   *  1: foreign key partly satified...
   *  2: no foreign keys (ergo, satisfied)
   *  3: foreign keys satisfied,
   *  
   * OLD:
   *  1: no foreign keys (ergo, satisfied)
   *  2: foreign keys satisfied, 
   * 
   * // Not implemented: remaining unique key slots unsatisfied
   * // 3: foreign keys satisfied, no other unique key slots.
   * // 4: all foreign + other unique key slots satisfied.
   * 
   * @param {String} class_name to return key_vals dictionary for
   * @param {Object} dependent_rows dictionary of dependents to get values from
   * @param {Object} changes in root (holds current vs new slot values)
   * @return {Object} key_vals by slot_name of existing key values
   * @return {Object} changed_key_vals by slot_name of key values that are changing (and need to be updated)
   * @return {Boolean} key_status = integer
   */
  crudGetDependentKeyVals(class_name, _changes) {
    const class_dh = this.dhs[class_name];
    let fkey_vals = {};
    let key_vals = {};
    let fkey_status = 3; // Assume fks satisfied

    if (class_dh) { // FUTURE: avoid this case altogether.

      // Container and dh_interface are excluded from this.relations; guard
      // against any other class that may end up in dhs without a relations entry.
      if (!this.relations[class_name]) {
        return [key_vals, fkey_vals, fkey_status];
      }

      // Get value for each slot that has a foreign key pointing to another table
      let dependent_slots = this.relations[class_name].dependent_slots;

      // If no foreign keys, then key satisfied
      if (this.relations[class_name].foreign_key_count === 0) {
        fkey_status = 2;
      }
      else {
        // Here one or more foreign (dependent) key slots exist.
        let found_fkey = false;
        for (let [slot_name, slot_link] of Object.entries(dependent_slots)) {
          let dependent_f_rows = this.dependent_rows.get(slot_link.foreign_class);
          if (!dependent_f_rows) {
            console.log(`No dependent foreign row links for ${class_name}:${slot_name} slot on dependent slots: `, dependent_slots);
            break;
          }
          // If foreign table fkey_status == 0 then user shouldn't be seeing
          // any of its records, and so this dependent table should be hidden
          // too.
          if (dependent_f_rows.fkey_status == 0) {
            fkey_status = 0;
            break; // Exit loop, final fkey_status set.
          }

          let foreign_slots = dependent_f_rows.key_vals;
          let foreign_value = foreign_slots[slot_link.foreign_slot];
          if (foreign_value === undefined || foreign_value == '') {
            foreign_value = null;
          }
          fkey_vals[slot_name] = foreign_value;
          key_vals[slot_name] = foreign_value;

          if (fkey_vals[slot_name] === null) {
            fkey_status = 0;
          }
          else {
            found_fkey = true;
          }
        }
        // Signal partially complete fkey.
        if (fkey_status === 0 && found_fkey)
          fkey_status = 1;
      }

      // Here a field/slot is under user control rather than a foreign_key, so
      // get value from table's focused selection.  Merges unique_key_slot & 
      // target_slot list for lookup of values (i.e. no overwrites).
      let search_slots = Object.keys(Object.assign({},
        this.relations[class_name].unique_key_slots,
        this.relations[class_name].target_slots
      ));
      for (let slot_name of search_slots) {
        if (!(slot_name in dependent_slots)) { // FK slot already inherited.
          // When _changes includes this key slot, use its pre-change (old) value so
          // that the cascade search finds records linked to the OLD key.  This is
          // necessary because HOT moves the selection to the clicked row BEFORE
          // firing beforeChange for the just-edited row — so hot.getSelected() would
          // return the wrong row (e.g. the already-selected GRDI row instead of the
          // newly-edited empty row 3), causing false cascade warnings.
          if (_changes && Object.prototype.hasOwnProperty.call(_changes, slot_name)) {
            key_vals[slot_name] = _changes[slot_name].old_value ?? null;
          } else {
            const class_row = class_dh.hot.getSelected()?.[0]?.[0]; //1st row in selection range.
            key_vals[slot_name] = this.crudGetDHCellValue(class_dh, slot_name, class_row);
          }
        }
      }

    };

    return [key_vals, fkey_vals, fkey_status];
  }

  crudGetDHCellValue(dh, slot_name, row) {
    if (row == null) return null;
    const col = dh.slot_name_to_column[slot_name];
    return dh.hot.getDataAtCell(row, col);
  }

  /**
   * Used in dh.addRows(). Locate each foreign key and fetch its focused value,
   * and copy into new records below.
   * If missing key value(s) encountered, prompt user to focus appropriate
   * tab(s) row and try again. This requires that every parent be synchronized
   * with its parent, etc.  
   *
   * OUTPUT:
   * @param {Object} required_selections: Dictionary of [slot_name]:[value].
   * @param {String} errors: If user hasn't made a row selection in one of the parent foreign key, this is returned in a report.
   */
  crudGetForeignKeyValues(class_foreign_keys) {
    let required_selections = {};
    let errors = '';
    Object.entries(class_foreign_keys).forEach(([parent_name, parent]) => {
      Object.entries(parent).forEach(([slot_name, foreign_slot_name]) => {
        const value = this.crudGetSelectedTableSlotValue(
          parent_name,
          foreign_slot_name
        );
        if (value == null) {
          const dh = this.dhs[parent_name];
          const parent_title = this.template.current.schema.classes[parent_name].title;
          const foreign_slot_title = dh.slots[dh.slot_name_to_column[foreign_slot_name]].title;
          errors += `\n- ${parent_title}.${foreign_slot_title}: _____`;
        } else {
          required_selections[slot_name] = {
            value: value,
            parent: parent_name,
            slot: foreign_slot_name,
          };
        }
      });
    });
    return [required_selections, errors];
  }

  /**
   * Get value of given class's slot where user has focused on.  If no focus,
   * return null indicating so.
   * @param {string} class_name
   * @param {string} slot_name  
   * @return {String} value of class slot at focused row, or null
   */
  crudGetSelectedTableSlotValue(class_name, slot_name) {
    const dh = this.dhs[class_name];
    // getSelected() returns array with each row being a selection range
    // e.g. [[startRow, startCol, endRow, endCol],...].
    const selected = dh.hot.getSelected();
    if (selected) {
      const row = selected[0][0]; // Get first selection's row.
      const col = dh.slot_name_to_column[slot_name];
      const value = dh.hot.getDataAtCell(row, col);
      if (value && value.length > 0) return value;
    }
    return null; // DH doesn't return null for cell, so this flags no selection.
  }

  /* Looks for 2nd instance of row containing keyVals, returns that row or
   * null if not found.  PROBABLY NOT USEFUL since our work on changing or
   * adding unique_key fields tests for keys BEFORE user change, i.e. just
   * finding one existing key is enough to halt operation.

  crudFindDuplicate(dh, keyVals) {
    let found_row = this.crudFindRowByKeyVals(dh, keyVals);
    // Looking for another record besides parent being deleted.
    if (found_row === false)
      return false;
    return this.crudFindRowByKeyVals(dh, keyVals, found_row + 1);
  }
  */

  /**
   * Delete rows from a DH tab by physical (source) row index.
   * Copies the source data, removes the specified rows, and bulk-reloads the
   * table via hot.loadData().  This approach works on all rows regardless of
   * whether they are currently hidden by the tab filter.
   * Note: loadData() resets hidden-row plugin state; re-apply tabFilter if needed.
   *
   * @param {String} class_name  DH tab name
   * @param {Array}  physical_rows  Array of physical (source) row indices to delete
   */
  crudDeleteRowsByPhysical(class_name, physical_rows) {
    const dh = this.dhs[class_name];
    if (!dh || !physical_rows.length) return;
    const rowSet = new Set(physical_rows);
    const newData = dh.hot.getSourceData().filter((_, idx) => !rowSet.has(idx));
    dh.hot.loadData(newData);
  }

  /**
   * Search for key_vals combo in given dh grid.
   * @param {Object} dh DataHarmonizer instance
   * @param {Object} key_vals a dictionary of slots and their values
   * @return {Array} of rows, if any, each being an integer.
   */
  crudFindAllRowsByKeyVals(class_name, key_vals) {
    const dh = this.dhs[class_name];
    let rows = []; 
    let row = this.crudFindRowByKeyVals(dh, key_vals);
    while (row !== false) {
      rows.push(row);
      row = this.crudFindRowByKeyVals(dh, key_vals, row+1);
    }
    return rows;
  }

  /** Looks for row (starting from 0 by default) containing given key_vals.
   * returns null if not found.
   * FUTURE, allow value to be an array of permitted values.
   * ISSUE: This isn't using indexes on tables, so not very efficient.
   * @param {Object} dh Dataharmonizer instance
   * @param {Object} keyv_als slot & value combination to search for.
   * @param {Integer} row to start search after.
   * @return {Integer} row that key_vals were found on - OR false if none found.
   */
  crudFindRowByKeyVals(dh, key_vals, row = 0) {
    const total_rows = dh.hot.countSourceRows();
    while (row < total_rows) {
      if ( // .every() causes return on first break with row
        Object.entries(key_vals).every(([slot_name, value]) => {
          // Use getSourceDataAtCell (physical row index) to search all rows,
          // including those hidden by the tab filter.
          const col_value = dh.hot.getSourceDataAtCell(row, dh.slot_name_to_column[slot_name]);
          return value == col_value;
        })
      ) {
        break;
      }
      row++;
    }
    if (row == total_rows)
      // Nothing found.
      row = false;

    return row;
  }

  // All foreign key fields in a table must be read-only. Their contents are
  // controlled by dependent CRUD create and update actions.
  crudMakeForeignKeysReadOnly(dh, class_name) {
    Object.entries(this.crudGetParents(class_name)).forEach(
      ([, parent]) => {
        Object.entries(parent).forEach(([slot_name]) => {
            let col = dh.slot_name_to_column[slot_name];
            if (dh.slots[col].required) {
              dh.updateColumnSettings(col, { readOnly: true });
          }
        });
      }
    );
  }

  /** Determine if given dh row has a COMPLETE given unique_key.  This includes
   * a key which might have previously empty slot value(s) that now have changed
   * user-entered value(s).  Also determine if that key is CHANGED as a result
   * of user input.
   * 
   * Called once in dh.beforeChange()
   *
   * @param {Object} dh instance
   * @param {Integer} row
   * @param {String} key_name to examine
   * @param {Object} changes for a row with slot_name as key.
   * @param {Object} dictionary of slots and their new values.
   * @return {Boolean} found boolean true if complete keyVals
   * @return {Object} keyVals set of slots and their values from template or change
   * @return {String} change_log report of changed slot values
   */
  crudHasCompleteUniqueKey(dh, row, key_name, changes) {
    const key_obj = dh.template.unique_keys[key_name];
    let keyVals = {};
    let change_log = '';
    let changed = false;
    let complete = Object.entries(key_obj.unique_key_slots)
      // If every slot has a value, then the whole key is complete.
      .every(([, slot_name]) => {
        // Key has a changed value (incl. null?), so update it.
        if (slot_name in changes) {
          changed = true; // signals that a change has been made to key.
          let change = changes[slot_name];
          change_log += `* [${slot_name}] change to "${change.value}"\n`;
          keyVals[slot_name] = change.value;
          // If slot is now empty due to change, return false, i.e. incomplete.
          return !!change.value;
        }
        // Not a changed slot.
        let col = dh.slot_name_to_column[slot_name];
        let value = dh.hot.getDataAtCell(row, col);
        keyVals[key_name] = value;
        return !!value;
      });
    return [complete, changed, keyVals, change_log];
  }

  /**
   * Returns the active DH terminology variables (class, slot, …).
   * Driven by `this.use_linkml_terms`.
   * @returns {Object} key→display-string mapping for the current mode.
   */
  getDhTermVars() {
    return DH_TERMS[this.use_linkml_terms ? 'linkml' : 'default'];
  }

  /**
   * Replaces {{...}} term placeholders in `text` using the active terminology
   * dictionary.  Placeholders not in the dictionary are left unchanged.
   * Use this wherever SchemaEditor UI text contains {{class}}, {{slot}}, etc.
   * @param {string} text
   * @returns {string}
   */
  applyDhTerms(text) {
    const terms = this.getDhTermVars();
    // [^}]+ matches keys that may contain spaces, dots, or underscores (e.g. "schema.slots")
    return text.replace(/\{\{([^}]+)\}\}/g, (m, k) => (k in terms ? terms[k] : m));
  }

  /**
   * Translates a column/field title by exact whole-string lookup in the active
   * terminology dictionary.  Intended for HOT column headers and column-help
   * popups where the schema.yaml title is the canonical LinkML form and must
   * be rendered in the currently-active display language.
   *
   * Unlike applyDhTerms (which resolves {{...}} placeholders), this method
   * matches the full title string as a dictionary key and returns the mapped
   * value, or the original text if no mapping is found.
   *
   * @param {string} text  The canonical title from schema.yaml.
   * @returns {string}
   */
  applyDhTermsToTitle(text) {
    if (!text) return text;
    const terms = this.getDhTermVars();
    return terms[text] ?? text;
  }
}
