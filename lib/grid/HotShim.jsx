import React from 'react';
import { createRoot } from 'react-dom/client';
import { GridModel } from './GridModel.js';
import { PagedModel } from './PagedModel.js';
import { makeColumn } from './columns.js';
import DHGrid from './DHGrid.jsx';

/**
 * HotShim: the subset of the Handsontable API that DataHarmonizer calls,
 * backed by GridModel and rendered by the React DHGrid component.
 *
 *   const hot = new HotShim(rootElement, settings);   // was: new Handsontable(root, settings)
 *
 * One deliberate difference: every row index in and out is a PHYSICAL (record)
 * index. DataHarmonizer already treats rows that way (it never converts with
 * toPhysicalRow), so with sorting or hidden rows its code keeps working,
 * where Handsontable would silently mix visual and physical rows.
 */

const HOOK_NAMES = [
  'beforeChange',
  'afterChange',
  'afterSelection',
  'afterDeselect',
  'beforeKeyDown',
  'afterBeginEditing',
  'afterGetColHeader',
  'afterOnCellMouseDown',
  'afterRenderer',
  'afterCreateRow',
  'beforeRemoveRow',
  'afterRemoveRow',
  'afterLoadData',
  'afterSaveRefused', // paged mode only: the source refused an edit, which was put back
  'afterScrollVertically',
  'afterScrollHorizontally',
  'afterEditorClose', // not in Handsontable: an editor closed, saved or not
];

const DEFAULT_MENU = [
  { key: 'row_above', name: 'Insert row above' },
  { key: 'row_below', name: 'Insert row below' },
  { key: 'remove_row', name: 'Remove row(s)' },
];

export default class HotShim {
  constructor(rootElement, settings = {}) {
    this.rootElement = rootElement;
    this.rootDocument = rootElement.ownerDocument;
    this.rootWindow = this.rootDocument.defaultView;
    this.settings = {
      rowHeaders: true,
      colHeaders: true,
      fixedColumnsLeft: 0,
      minSpareRows: 0,
      minRows: 0,
      colWidths: 200,
      height: '75vh',
      contextMenu: true,
      dateFormat: 'yyyy-MM-dd',
      datetimeFormat: 'yyyy-MM-dd hh:mm aa',
      timeFormat: 'hh:mm aa',
    };
    this.model = new GridModel();
    this.selection = null;
    this.version = 0;
    this.listeners = new Set();
    this.settingsHooks = {};
    this.scrollRequest = null;
    this.unsubscribeModel = this.model.subscribe(() => this.bump());
    this.reactRoot = createRoot(rootElement);
    this.updateSettings(settings);
    this.reactRoot.render(<DHGrid hot={this} />);
  }

  /* ---------- internal store for React ---------- */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  bump() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
  takeScrollRequest() {
    const r = this.scrollRequest;
    this.scrollRequest = null;
    return r;
  }

  /* ---------- settings ---------- */
  updateSettings(s = {}) {
    const m = this.model;
    // Hooks given in settings replace the previous settings hook of the same name,
    // as in Handsontable; hooks added with addHook() stay.
    for (const name of HOOK_NAMES) {
      if (name in s) {
        if (this.settingsHooks[name]) m.removeHook(name, this.settingsHooks[name]);
        this.settingsHooks[name] = null;
        if (typeof s[name] === 'function') {
          const fn = s[name].bind(this); // Handsontable calls settings hooks with this = instance
          m.addHook(name, fn);
          this.settingsHooks[name] = fn;
        }
      }
    }
    const rest = Object.fromEntries(Object.entries(s).filter(([k]) => !HOOK_NAMES.includes(k)));
    Object.assign(this.settings, rest);

    if ('columns' in s) {
      m.columns = (s.columns || []).map((c, i) => makeColumn(c, i, this.settings));
      for (const row of m.rows) while (row.length < m.columns.length) row.push(null);
    }
    if ('minSpareRows' in s) m.minSpareRows = s.minSpareRows;
    if ('minRows' in s) m.minRows = s.minRows;
    if (s.hiddenColumns?.columns) m.hiddenCols = new Set(s.hiddenColumns.columns);
    if (s.hiddenRows?.rows) m.hiddenRows = new Set(s.hiddenRows.rows);
    if ('data' in s) this.loadData(s.data);
    else {
      m.ensureSpareRows();
      m.notify();
    }
  }

  /**
   * Switch the grid to a paged row source (see PagedModel), or back to local
   * rows with setDataSource(null). Hooks, columns and hidden columns carry over.
   */
  setDataSource(source, { pageSize = 200, maxPages = 50 } = {}) {
    const old = this.model;
    const m = source
      ? new PagedModel({ columns: old.columns, source, pageSize, maxPages })
      : new GridModel({ columns: old.columns, minSpareRows: old.minSpareRows, minRows: old.minRows });
    m.hooks = old.hooks;
    m.hiddenCols = old.hiddenCols;
    this.unsubscribeModel();
    this.model = m;
    this.unsubscribeModel = m.subscribe(() => this.bump());
    this.selection = null;
    if (source) return m.refresh();
    m.ensureSpareRows();
    m.notify();
    return Promise.resolve();
  }

  getSettings() {
    return this.settings;
  }

  /* ---------- data in/out (physical rows) ---------- */
  loadData(data) {
    this.selection = null;
    this.model.load(data || []);
    this.model.runHooks('afterLoadData', data, false);
  }
  getDataAtCell(row, col) {
    return this.model.get(row, col);
  }
  getDataAtRow(row) {
    return this.model.getRow(row);
  }
  getSourceData() {
    return this.model.rows.map((r) => [...r]);
  }
  getSourceDataAtCell(row, col) {
    return this.model.get(row, col);
  }
  getData(r1 = 0, c1 = 0, r2 = this.countRows() - 1, c2 = this.countCols() - 1) {
    const out = [];
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      out.push(this.model.getRow(r).slice(Math.min(c1, c2), Math.max(c1, c2) + 1));
    }
    return out;
  }
  /** setDataAtCell(row, col, value, source) or setDataAtCell([[row, col, value], ...], source) */
  setDataAtCell(rowOrChanges, colOrSource, value, source) {
    if (Array.isArray(rowOrChanges)) {
      return this.model.setCells(rowOrChanges.map((ch) => [ch[0], ch[1], ch[2]]), colOrSource || 'edit');
    }
    return this.model.setCells([[rowOrChanges, colOrSource, value]], source || 'edit');
  }
  /** Writes without running beforeChange/afterChange and without undo, like Handsontable. */
  setSourceDataAtCell(rowOrChanges, col, value) {
    const changes = Array.isArray(rowOrChanges) ? rowOrChanges : [[rowOrChanges, col, value]];
    this.model.setCells(changes.map((ch) => [ch[0], ch[1], ch[2]]), 'setSourceDataAtCell', { hooks: false, record: false });
  }
  countRows() {
    return this.model.rows.length;
  }
  countSourceRows() {
    return this.model.rows.length;
  }
  countCols() {
    return this.model.colCount;
  }
  countVisibleRows() {
    return this.model.view().length;
  }
  countEmptyRows(ending = false) {
    return this.model.countEmptyRows(ending);
  }
  isEmptyRow(row) {
    return this.model.isEmptyRow(row);
  }

  /** alter('insert_row_above' | 'insert_row_below' | 'remove_row', index | [[index, amount], ...], amount) */
  alter(action, index, amount = 1) {
    const m = this.model;
    if (action === 'insert_row_above' || action === 'insert_row') {
      m.insertRows(index ?? m.rows.length, amount);
    } else if (action === 'insert_row_below') {
      m.insertRows(index === undefined || index === null ? m.rows.length : index + 1, amount);
    } else if (action === 'remove_row') {
      const pairs = Array.isArray(index) ? index : [[index, amount]];
      const rows = [];
      for (const [i, n = 1] of pairs) for (let k = 0; k < n; k++) rows.push(i + k);
      m.removeRows(rows);
    } else {
      console.warn('HotShim.alter: unsupported action', action);
    }
  }

  batch(fn) {
    return this.model.batch(fn);
  }
  batchRender(fn) {
    return this.model.batch(fn);
  }
  undo() {
    return this.model.undo();
  }
  redo() {
    return this.model.redo();
  }
  render() {
    this.bump();
  }

  /* ---------- hooks ---------- */
  addHook(name, fn) {
    this.model.addHook(name, fn);
  }
  addHookOnce(name, fn) {
    this.model.addHook(name, fn, true);
  }
  removeHook(name, fn) {
    this.model.removeHook(name, fn);
  }
  runHooks(name, ...args) {
    return this.model.runHooks(name, ...args);
  }

  /* ---------- selection (physical rows) ---------- */
  setSelection(anchor, focus = anchor) {
    const prev = this.selection;
    this.selection = { anchor, focus };
    this.bump();
    if (!prev || prev.anchor.row !== anchor.row || prev.anchor.col !== anchor.col || prev.focus.row !== focus.row || prev.focus.col !== focus.col) {
      this.model.runHooks('afterSelection', anchor.row, anchor.col, focus.row, focus.col, { value: false }, 0);
    }
  }
  selectCell(row, col, row2 = row, col2 = col, scrollToCell = true) {
    this.setSelection({ row, col }, { row: row2, col: col2 });
    if (scrollToCell) this.scrollViewportTo(row2, col2);
    return true;
  }
  deselectCell() {
    this.selection = null;
    this.bump();
    this.model.runHooks('afterDeselect');
  }
  /** [[row, col, row2, col2]] in physical rows, as DataHarmonizer reads it. */
  getSelected() {
    const s = this.selection;
    return s ? [[s.anchor.row, s.anchor.col, s.focus.row, s.focus.col]] : undefined;
  }
  getSelectedLast() {
    return this.getSelected()?.[0];
  }
  scrollViewportTo(row, col) {
    this.scrollRequest = { row, col };
    this.bump();
    return true;
  }
  listen() {}
  unlisten() {}

  /* ---------- cell geometry, for things drawn outside the grid ---------- */

  /** The <td> of a cell (physical row), or null when it is not rendered (scrolled away or hidden). */
  getCell(row, col) {
    return this.rootElement.querySelector(`tr[data-r="${row}"] > td[data-c="${col}"]`);
  }

  /**
   * The open editor, or null. Like Handsontable's getActiveEditor() it gives
   * row, col and isOpened(); getBoxes() adds the screen rectangles the editor
   * covers: the cell plus any multi-line box or menu opened beside it.
   */
  getActiveEditor() {
    const e = this._editing;
    if (!e) return null;
    const td = this.getCell(e.row, e.col);
    const doc = this.rootDocument;
    return {
      row: e.row,
      col: e.col,
      isOpened: () => true,
      getBoxes: () => [td, ...doc.querySelectorAll('.dhg-longtext, .dhg-dropdown')].filter(Boolean).map((el) => el.getBoundingClientRect()),
    };
  }

  /**
   * Where body cells can be seen on screen: below the column header, inside
   * the scrolling area (scrollbars excluded), right of any frozen columns.
   * Client coordinates, as getBoundingClientRect() gives.
   */
  getViewportRect() {
    const el = this.rootElement.querySelector('.dhg-scroll');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const head = el.querySelector('thead');
    const top = head ? head.getBoundingClientRect().bottom : r.top;
    const tr = el.querySelector('tbody tr[data-r]');
    const frozen = tr ? [...tr.querySelectorAll(':scope > .dhg-frozen, :scope > .dhg-rowhead')] : [];
    const frozenRight = frozen.reduce((m, td) => Math.max(m, td.getBoundingClientRect().right), r.left);
    return { top, bottom: r.top + el.clientTop + el.clientHeight, left: r.left + el.clientLeft, right: r.left + el.clientLeft + el.clientWidth, frozenRight };
  }

  /* ---------- view <-> physical, for code that wants display positions ---------- */
  toPhysicalRow(visualRow) {
    return this.model.view()[visualRow] ?? null;
  }
  toVisualRow(physicalRow) {
    const i = this.model.viewIndex()[physicalRow];
    return i === undefined || i < 0 ? null : i;
  }

  /* ---------- plugins ---------- */
  getPlugin(name) {
    const m = this.model;
    const shim = this;
    switch (name) {
      case 'hiddenRows':
        return {
          hideRows: (rows) => m.hideRows(rows),
          showRows: (rows) => m.showRows(rows),
          hideRow: (...rows) => m.hideRows(rows),
          showRow: (...rows) => m.showRows(rows),
          getHiddenRows: () => [...m.hiddenRows].sort((a, b) => a - b),
          isHidden: (row) => m.hiddenRows.has(row),
          setHiddenRows: (rows) => m.setHiddenRows(rows), // new: replace in one step
        };
      case 'hiddenColumns':
        return {
          hideColumns: (cols) => m.hideColumns(cols),
          showColumns: (cols) => m.showColumns(cols),
          hideColumn: (...cols) => m.hideColumns(cols),
          showColumn: (...cols) => m.showColumns(cols),
          getHiddenColumns: () => [...m.hiddenCols].sort((a, b) => a - b),
          isHidden: (col) => m.hiddenCols.has(col),
        };
      case 'columnSorting':
      case 'multiColumnSorting':
        return {
          sort: (cfg) => {
            const c = Array.isArray(cfg) ? cfg[0] : cfg;
            return m.setSort(c?.column ?? null, c?.sortOrder === 'desc' ? -1 : 1);
          },
          clearSort: () => m.setSort(null),
          getSortConfig: () => (m.sort ? [{ column: m.sort.col, sortOrder: m.sort.dir === 1 ? 'asc' : 'desc' }] : []),
          isSorted: () => !!m.sort,
        };
      case 'search':
        // Handsontable's search plugin, done on the raw rows. Rows in results
        // are physical (record) rows, like every row number in this adapter,
        // and include hidden rows; next() and previous() step through what is
        // shown, in on-screen order. In paged mode query() returns a Promise.
        return {
          isEnabled: () => true,
          query: (q, callback, queryMethod) => {
            const res = m.search(q, { match: queryMethod });
            if (typeof callback === 'function' && Array.isArray(res)) for (const r of res) callback(shim, r.row, r.col, r.data, true);
            return res;
          },
          clear: () => m.clearSearch(),
          getQuery: () => m._search?.query ?? '',
          results: () => m.searchResults(),
          rows: () => m.searchRows(),
          shown: (opts) => m.searchOrder(opts),
          next: (opts) => shim.searchStep(1, opts),
          previous: (opts) => shim.searchStep(-1, opts),
        };
      case 'filters': {
        // Handsontable's filters plugin, 'eq' conditions only. With local rows
        // it hides the rows that fail (DataHarmonizer only uses filters in
        // filterAll/filterAllEmpty, which have no callers). In paged mode it
        // becomes the source's filter, so a database answers it as a WHERE
        // clause; that is how "show rows matching a key" works on a server.
        // Returns a Promise in paged mode.
        let conds = [];
        const arg = (v) => (Array.isArray(v) ? v[0] : v);
        return {
          clearConditions: () => (conds = []),
          addCondition: (colOrFn, op, value) => conds.push({ colOrFn, op, value: arg(value) }),
          getConditions: () => conds.map((c) => ({ ...c })),
          filter: () => {
            if (m.source) {
              const plain = conds.filter((c) => typeof c.colOrFn !== 'function' && c.op === 'eq');
              if (plain.length !== conds.length) console.warn('HotShim filters: in paged mode only eq conditions on a column are sent to the source');
              return m.setFilter(plain.map((c) => ({ col: c.colOrFn, value: c.value })));
            }
            const keep = (r) =>
              conds.every(({ colOrFn, op, value }) =>
                typeof colOrFn === 'function' ? colOrFn(r) : op === 'eq' ? m.get(r, colOrFn) === value : true
              );
            m.setHiddenRows(m.rows.map((_, r) => r).filter((r) => !keep(r)));
          },
        };
      }
      default:
        console.warn('HotShim.getPlugin: no plugin', name);
        return { isEnabled: () => false };
    }
  }

  /** Select and scroll to the next (1) or previous (-1) match from the selected cell. */
  searchStep(dir, opts = {}) {
    return this.stepThrough(this.model.searchResults(), dir, opts);
  }

  /**
   * Step through any list of raw cells [{row, col, ...}] (physical rows), the
   * way search's < and > do: select and scroll to the next (dir 1) or previous
   * (dir -1) cell after the selected one, in on-screen order.
   * Options: byColumn (step down columns), from (start cell), scope:
   *   'shown' (default) only cells in rows and columns that are not hidden;
   *   'all'   every cell; a cell in a hidden row or column is revealed
   *           (that row or column is shown) before it is selected.
   * Validation uses this with the validator's invalid cells.
   */
  stepThrough(list, dir, { byColumn = false, from, scope = 'shown' } = {}) {
    const at = from ?? this.selection?.focus ?? null;
    const hit = this.model.cellStep(list, at, dir, { byColumn, scope });
    if (!hit) return hit;
    if (scope === 'all') {
      this.model.batch(() => {
        if (this.model.hiddenRows.has(hit.row)) this.model.showRows([hit.row]);
        if (this.model.hiddenCols.has(hit.col)) this.model.showColumns([hit.col]);
      });
    }
    this.selectCell(hit.row, hit.col);
    return hit;
  }

  /** Physical rows holding data: 'shown' (not hidden, on-screen order) or 'all' records. */
  rowsIn(scope = 'shown') {
    return this.model.rowsIn(scope);
  }

  /* ---------- headers ---------- */
  getColHeader(col) {
    const rows = this.settings.nestedHeaders;
    const last = rows ? rows[rows.length - 1] : this.model.columns.map((c) => c.title ?? c.name);
    const labels = last.map((h) => (typeof h === 'object' && h ? h.label : h));
    return col === undefined ? labels : labels[col];
  }

  /* ---------- context menu ---------- */
  contextMenuItems() {
    const cm = this.settings.contextMenu;
    if (cm === false) return [];
    if (Array.isArray(cm)) return cm.map((it) => (typeof it === 'string' ? DEFAULT_MENU.find((d) => d.key === it) || { key: it, name: it } : it)).filter((it) => !(typeof it.hidden === 'function' ? it.hidden.call(this) : it.hidden));
    return DEFAULT_MENU;
  }
  runContextMenu(item) {
    const sel = this.getSelected();
    if (!sel) return;
    const [r1, c1, r2, c2] = sel[0];
    const selection = [{ start: { row: Math.min(r1, r2), col: Math.min(c1, c2) }, end: { row: Math.max(r1, r2), col: Math.max(c1, c2) } }];
    if (typeof item.callback === 'function') {
      item.callback.call(this, item.key, selection, null);
      return;
    }
    // Default actions work on the selected rows as shown (they may not be contiguous records when sorted).
    const view = this.model.view();
    const a = this.toVisualRow(r1);
    const b = this.toVisualRow(r2);
    const shown = view.slice(Math.min(a, b), Math.max(a, b) + 1);
    if (item.key === 'row_above') this.model.insertRows(Math.min(...shown), 1);
    else if (item.key === 'row_below') this.model.insertRows(Math.max(...shown) + 1, 1);
    else if (item.key === 'remove_row') {
      this.selection = null;
      this.model.removeRows(shown);
    }
  }

  destroy() {
    // Unmount after the current React task so destroy() can be called from inside a hook.
    const root = this.reactRoot;
    this.listeners.clear();
    setTimeout(() => root.unmount(), 0);
  }
}

