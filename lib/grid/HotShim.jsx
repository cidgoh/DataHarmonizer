import React from 'react';
import { createRoot } from 'react-dom/client';
import { GridModel } from './GridModel.js';
import { PagedModel } from './PagedModel.js';
import { makeColumn, matchCondition, cellItems, itemLabel } from './columns.js';
import DHGrid from './DHGrid.jsx';

/**
 * HotShim: the part of the Handsontable API that DataHarmonizer and Schema
 * Builder call, backed by GridModel and rendered by the React DHGrid component.
 *
 *   const hot = new HotShim(rootElement, settings);   // was: new Handsontable(root, settings)
 *
 * Row numbers. Handsontable speaks two kinds of row number: physical (the
 * record's place in the data) and visual (its place on screen, where sorting,
 * moved rows and filters change the order; hidden rows keep their place).
 *
 *  - rowIndexing: 'visual' (what DataHarmonizer 2 uses) follows Handsontable:
 *    getDataAtCell, setDataAtCell, selectCell, getSelected, getCellMeta,
 *    alter, the hiddenRows plugin and the row arguments of hooks are visual;
 *    getSourceDataAtCell, setSourceDataAtCell, getSourceDataAtRow and cells()
 *    are physical; toPhysicalRow and toVisualRow convert.
 *  - rowIndexing: 'physical' (the default, and the grid prototype's mode) uses
 *    physical rows everywhere, so code never has to convert.
 *
 * Inside, the grid always works in physical rows; only this class converts.
 */

/** Hooks whose arguments carry row numbers, and which argument positions. */
const ROW_ARGS = {
  afterSelection: [0, 2],
  afterSelectionEnd: [0, 2],
  afterRenderer: [1],
  afterBeginEditing: [0],
  afterEditorClose: [0],
  afterCreateRow: [0],
};

const isHookName = (k) => /^(before|after)[A-Z]/.test(k);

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
      rowIndexing: 'physical',
      multivaluedDelimiter: ';', // how a multivalued cell's items are stored
    };
    this.isDestroyed = false;
    this.model = new GridModel();
    this.selection = null;
    this.version = 0;
    this.listeners = new Set();
    this.settingsHooks = {};
    this.scrollRequest = null;
    this._wrappers = new WeakMap(); // hook fn -> Map(name -> wrapped fn)
    this._cellMeta = new WeakMap(); // row array -> Map(col -> stored meta)
    this._props = null; // column data props, when rows are objects
    this._objects = null; // the source objects, in object-row mode
    this._filterConds = [];
    this._suspend = 0;
    this.unsubscribeModel = this.model.subscribe(() => this.bump());
    // The grid draws into a box of its own inside rootElement, so a grid that
    // replaces an earlier one on the same element (DataHarmonizer destroys
    // and remakes its grid when a schema loads) is not wiped out when the
    // earlier one finishes unmounting.
    this._mount = rootElement.ownerDocument.createElement('div');
    this._mount.className = 'dhg-mount';
    rootElement.appendChild(this._mount);
    this.reactRoot = createRoot(this._mount);
    if (settings.rowIndexing) this.settings.rowIndexing = settings.rowIndexing;
    this.updateSettings(settings);
    this.reactRoot.render(<DHGrid hot={this} />);
  }

  get _vis() {
    return this.settings.rowIndexing === 'visual';
  }

  /* ---------- internal store for React ---------- */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  bump() {
    if (this._suspend > 0) {
      this._pendingBump = true;
      return;
    }
    // Handsontable's beforeRender: just before the view draws. A hook that
    // changes data or hidden rows here is drawn in the same pass.
    if (!this._inBeforeRender && this.model.hooks.beforeRender?.length) {
      this._inBeforeRender = true;
      try {
        this.model.runHooks('beforeRender', true);
      } finally {
        this._inBeforeRender = false;
      }
    }
    this.version++;
    for (const fn of this.listeners) fn();
  }
  takeScrollRequest() {
    const r = this.scrollRequest;
    this.scrollRequest = null;
    return r;
  }

  /* ---------- row number conversion ---------- */

  /** Physical row -> visual row (physical mode: unchanged). Rows past the end count on from the end. */
  _toV(p) {
    if (!this._vis || p === null || p === undefined || p < 0 || !this.model.fullIndex) return p;
    const rows = this.model.rows.length;
    if (p >= rows) return this.model.fullView().length + (p - rows);
    const v = this.model.fullIndex()[p];
    return v < 0 ? null : v;
  }
  /** Visual row -> physical row (physical mode: unchanged). */
  _toP(v) {
    if (!this._vis || v === null || v === undefined || v < 0 || !this.model.fullView) return v;
    const fv = this.model.fullView();
    if (v < fv.length) return fv[v];
    return this.model.rows.length + (v - fv.length);
  }
  toPhysicalRow(visualRow) {
    if (this._vis) {
      const fv = this.model.fullView();
      return visualRow >= 0 && visualRow < fv.length ? fv[visualRow] : null;
    }
    return this.model.view()[visualRow] ?? null;
  }
  toVisualRow(physicalRow) {
    if (this._vis) {
      if (physicalRow === null || physicalRow === undefined || physicalRow < 0 || physicalRow >= this.model.rows.length) return null;
      return this._toV(physicalRow);
    }
    const i = this.model.viewIndex()[physicalRow];
    return i === undefined || i < 0 ? null : i;
  }
  toPhysicalColumn(c) {
    return c;
  }
  toVisualColumn(c) {
    return c;
  }

  /* ---------- object rows (columns with data: 'prop') ---------- */
  propToCol(prop) {
    if (typeof prop === 'number') return prop;
    const i = this._props ? this._props.indexOf(prop) : -1;
    return i >= 0 ? i : prop;
  }
  colToProp(col) {
    return this._props?.[col] ?? col;
  }
  _chOut(ch) {
    return [this._toV(ch[0]), this.colToProp(ch[1]), ch[2], ch[3]];
  }
  _chIn(ch) {
    return [this._toP(ch[0]), this.propToCol(ch[1]), ch[2], ch[3]];
  }

  /* ---------- settings ---------- */
  updateSettings(s = {}) {
    const m = this.model;
    // Hooks given in settings replace the previous settings hook of the same name,
    // as in Handsontable; hooks added with addHook() stay.
    for (const name of Object.keys(s)) {
      if (!isHookName(name)) continue;
      if (this.settingsHooks[name]) this.removeHook(name, this.settingsHooks[name]);
      this.settingsHooks[name] = null;
      if (typeof s[name] === 'function') {
        const fn = s[name].bind(this); // Handsontable calls settings hooks with this = instance
        this.addHook(name, fn);
        this.settingsHooks[name] = fn;
      }
    }
    const rest = Object.fromEntries(Object.entries(s).filter(([k]) => !isHookName(k)));
    Object.assign(this.settings, rest);
    if ('fixedColumnsStart' in s) this.settings.fixedColumnsLeft = s.fixedColumnsStart;

    if ('columns' in s) {
      const cols = s.columns || [];
      const props = cols.map((c) => c?.data);
      this._props = cols.length && props.every((p) => typeof p === 'string') ? props : null;
      m.columns = cols.map((c, i) => makeColumn(c, i, this.settings));
      for (const row of m.rows) while (row.length < m.columns.length) row.push(null);
    }
    if ('minSpareRows' in s) m.minSpareRows = s.minSpareRows;
    if ('minRows' in s) m.minRows = s.minRows;
    if (Array.isArray(s.hiddenColumns?.columns)) m.hiddenCols = new Set(s.hiddenColumns.columns);
    if (Array.isArray(s.hiddenRows?.rows)) m.hiddenRows = new Set(s.hiddenRows.rows.map((v) => this._toP(v)));
    if ('data' in s) this.loadData(s.data);
    else {
      m.ensureSpareRows();
      m.notify();
    }
  }

  /**
   * Switch the grid to a paged row source (see PagedModel), or back to local
   * rows with setDataSource(null). Hooks, columns and hidden columns carry over.
   * Paged mode uses physical rows.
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

  /* ---------- data in and out ---------- */
  loadData(data) {
    this.selection = null;
    let rows = data || [];
    if (this._props) {
      // Object rows: the grid works on arrays; writes go back to the objects.
      this._objects = rows;
      rows = rows.map((o) => this._props.map((p) => o?.[p] ?? null));
      this.model.onCellWrite = (r, c, v) => {
        const o = this._objects?.[r];
        if (o && this._props[c] !== undefined) o[this._props[c]] = v;
      };
    } else {
      this._objects = null;
      this.model.onCellWrite = null;
    }
    this.model.batch(() => {
      this.model.load(rows);
      // Like Handsontable, loading data clears the sort (hidden rows are cleared by load()).
      if (this._vis && this.model.sortKeys?.length) this.model.setSortKeys([]);
    });
    this.model.runHooks('afterLoadData', data, false);
  }
  /** Handsontable's updateData: new data, same settings. */
  updateData(data) {
    this.loadData(data);
  }
  getDataAtCell(row, col) {
    return this.model.get(this._toP(row), this.propToCol(col));
  }
  getDataAtRowProp(row, prop) {
    return this.getDataAtCell(row, prop);
  }
  getDataAtRow(row) {
    return this.model.getRow(this._toP(row));
  }
  getDataAtCol(col) {
    return this._rowOrder().map((p) => this.model.get(p, col));
  }
  getSourceData() {
    if (this._objects) return this._objects;
    return this.model.rows.map((r) => [...r]);
  }
  getSourceDataAtCell(row, col) {
    return this.model.get(row, this.propToCol(col));
  }
  /** The source row: its object in object-row mode, else a copy of its values. Physical row. */
  getSourceDataAtRow(row) {
    if (this._objects) return this._objects[row];
    const r = this.model.rows[row];
    return r ? [...r] : undefined;
  }
  /** Physical rows in visual order (all rows in physical mode). */
  _rowOrder() {
    return this._vis ? this.model.fullView() : this.model.rows.map((_, i) => i);
  }
  getData(r1, c1 = 0, r2, c2 = this.countCols() - 1) {
    const order = this._rowOrder();
    if (r1 === undefined) {
      r1 = 0;
      r2 = order.length - 1;
    }
    if (r2 === undefined) r2 = order.length - 1;
    const out = [];
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      const p = order[r];
      out.push((p === undefined ? [] : this.model.getRow(p)).slice(Math.min(c1, c2), Math.max(c1, c2) + 1));
    }
    return out;
  }
  /** Physical changes, as the grid makes them: [[row, col, value], ...] */
  _setCells(changes, source = 'edit') {
    return this.model.setCells(changes, source);
  }
  /** setDataAtCell(row, col, value, source) or setDataAtCell([[row, col, value], ...], source) */
  setDataAtCell(rowOrChanges, colOrSource, value, source) {
    if (Array.isArray(rowOrChanges)) {
      return this._setCells(rowOrChanges.map((ch) => [this._toP(ch[0]), this.propToCol(ch[1]), ch[2]]), colOrSource || 'edit');
    }
    return this._setCells([[this._toP(rowOrChanges), this.propToCol(colOrSource), value]], source || 'edit');
  }
  setDataAtRowProp(row, prop, value, source) {
    return this.setDataAtCell(row, prop, value, source);
  }
  /** Writes without running beforeChange/afterChange and without undo, like Handsontable. Physical rows. */
  setSourceDataAtCell(rowOrChanges, col, value) {
    const changes = Array.isArray(rowOrChanges) ? rowOrChanges : [[rowOrChanges, col, value]];
    this.model.setCells(
      changes.map((ch) => [ch[0], this.propToCol(ch[1]), ch[2]]),
      'setSourceDataAtCell',
      { hooks: false, record: false }
    );
  }
  /** Visual rows: all rows except filtered ones (hidden rows count). */
  countRows() {
    return this._vis ? this.model.fullView().length : this.model.rows.length;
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
  countRenderedRows() {
    return this.model.view().length;
  }
  countEmptyRows(ending = false) {
    if (!this._vis) return this.model.countEmptyRows(ending);
    const order = this.model.fullView();
    let n = 0;
    for (let i = order.length - 1; i >= 0; i--) {
      if (this.model.isEmptyRow(order[i])) n++;
      else if (ending) break;
    }
    return n;
  }
  isEmptyRow(row) {
    return this.model.isEmptyRow(this._toP(row));
  }
  /** Empty the table's values (Handsontable's clear()). */
  clear() {
    const changes = [];
    this.model.rows.forEach((r, i) => r.forEach((v, c) => v !== null && changes.push([i, c, null])));
    if (changes.length) this.model.setCells(changes, 'edit');
  }

  /** alter('insert_row_above' | 'insert_row_below' | 'remove_row', index | [[index, amount], ...], amount) */
  alter(action, index, amount = 1, source) {
    const m = this.model;
    const end = this.countRows();
    if (action === 'insert_row_above' || action === 'insert_row') {
      const v = index ?? end;
      m.insertRows(v >= end ? m.rows.length : this._toP(v), amount);
    } else if (action === 'insert_row_below') {
      const v = index === undefined || index === null ? end - 1 : index;
      m.insertRows(v >= end - 1 ? m.rows.length : this._toP(v) + 1, amount);
    } else if (action === 'remove_row') {
      const pairs = Array.isArray(index) ? index : [[index, amount]];
      const rows = [];
      for (const [i, n = 1] of pairs) for (let k = 0; k < n; k++) rows.push(this._toP(i + k));
      const first = Math.min(...pairs.map((p) => p[0]));
      this._removeRows(rows, this._vis ? first : undefined, source);
    } else {
      console.warn('HotShim.alter: unsupported action', action);
    }
  }
  /** Remove physical rows; `visualIndex` is what the row hooks report in visual mode. */
  _removeRows(physRows, visualIndex, source) {
    const rows = physRows.filter((r) => r !== null && r !== undefined && r >= 0);
    if (!rows.length) return;
    this._removeInfo = {
      index: visualIndex ?? Math.min(...rows.map((r) => this._toV(r))),
      amount: rows.length,
      source,
    };
    try {
      this.model.removeRows(rows);
    } finally {
      this._removeInfo = null;
    }
  }

  batch(fn) {
    return this.model.batch(fn);
  }
  batchRender(fn) {
    return this.batch(fn);
  }
  batchExecution(fn) {
    return this.batch(fn);
  }
  /** Hold redraws until resumeExecution(), as Handsontable does. */
  suspendExecution() {
    this.model.beginBatch();
    this._suspend++;
  }
  resumeExecution() {
    if (this._suspend > 0) this._suspend--;
    this.model.endBatch();
    if (!this._suspend && this._pendingBump) {
      this._pendingBump = false;
      this.bump();
    }
  }
  suspendRender() {
    this.suspendExecution();
  }
  resumeRender() {
    this.resumeExecution();
  }
  undo() {
    const done = this.model.undo();
    if (done) this.model.runHooks('afterUndo', null);
    return done;
  }
  redo() {
    const done = this.model.redo();
    if (done) this.model.runHooks('afterRedo', null);
    return done;
  }
  render() {
    this.model.notify();
  }
  refreshDimensions() {
    this.bump();
  }

  /* ---------- hooks ---------- */

  /**
   * In visual mode a hook is wrapped so it sees visual rows (and column props
   * in object-row mode); the grid fires hooks with physical rows.
   *
   * beforeChange / afterChange are always wrapped even when _props is null at
   * registration time: _props may be set later in the same updateSettings call
   * (columns are processed after hooks).  The wrapper bodies read _props and
   * _vis dynamically, so they translate correctly once columns are configured.
   */
  _wrap(name, fn) {
    if (!this._vis && !this._props
        && name !== 'beforeChange' && name !== 'afterChange') return fn;
    let byName = this._wrappers.get(fn);
    if (!byName) this._wrappers.set(fn, (byName = new Map()));
    if (byName.has(name)) return byName.get(name);
    const shim = this;
    let w = fn;
    if (name === 'beforeChange') {
      w = function (changes, source) {
        if (!changes) return fn.call(shim, changes, source);
        const vis = changes.map((ch) => ch && shim._chOut(ch));
        const r = fn.call(shim, vis, source);
        for (let i = 0; i < vis.length; i++) changes[i] = vis[i] ? shim._chIn(vis[i]) : null;
        return r;
      };
    } else if (name === 'afterChange') {
      w = function (changes, source) {
        return fn.call(shim, changes ? changes.map((ch) => ch && shim._chOut(ch)) : changes, source);
      };
    } else if ((name === 'beforeRemoveRow' || name === 'afterRemoveRow') && shim._vis) {
      w = function (physDesc) {
        const info = shim._removeInfo || {};
        const asc = [...physDesc].sort((a, b) => a - b);
        const index = info.index ?? asc[0];
        return fn.call(shim, index, info.amount ?? asc.length, asc, info.source);
      };
    } else if ((name === 'beforeOnCellMouseDown' || name === 'afterOnCellMouseDown' || name === 'afterOnCellMouseUp') && shim._vis) {
      w = function (event, coords, td, controller) {
        const c = coords && coords.row >= 0 ? { row: shim._toV(coords.row), col: coords.col } : coords;
        return fn.call(shim, event, c, td, controller);
      };
    } else if (ROW_ARGS[name] && shim._vis) {
      const at = ROW_ARGS[name];
      w = function (...args) {
        for (const i of at) if (typeof args[i] === 'number' && args[i] >= 0) args[i] = shim._toV(args[i]);
        return fn.apply(shim, args);
      };
    }
    byName.set(name, w);
    return w;
  }
  addHook(name, fn) {
    this.model.addHook(name, this._wrap(name, fn));
  }
  addHookOnce(name, fn) {
    this.model.addHook(name, this._wrap(name, fn), true);
  }
  removeHook(name, fn) {
    const w = this._wrappers.get(fn)?.get(name);
    this.model.removeHook(name, w || fn);
  }
  hasHook(name) {
    return !!this.model.hooks[name]?.length;
  }
  /** Runs hooks with arguments as given (no conversion). */
  runHooks(name, ...args) {
    return this.model.runHooks(name, ...args);
  }

  /**
   * Run a key or mouse hook with a native event, and report whether a hook
   * stopped it. Handsontable code calls event.stopImmediatePropagation() to
   * stop the grid's own handling; that is noticed here.
   */
  _runEventHook(name, event, ...rest) {
    if (!event || !this.model.hooks[name]?.length) return false;
    let stopped = false;
    const orig = event.stopImmediatePropagation;
    const patch = function () {
      stopped = true;
      return orig?.call(this);
    };
    let patched = false;
    try {
      event.stopImmediatePropagation = patch;
      patched = event.stopImmediatePropagation === patch;
    } catch {
      /* read-only on some event objects */
    }
    if (!patched) {
      try {
        Object.defineProperty(event, 'stopImmediatePropagation', { value: patch, configurable: true });
        patched = true;
      } catch {
        /* give up: the hook's return value still counts */
      }
    }
    let r;
    try {
      r = this.model.runHooks(name, event, ...rest);
    } finally {
      if (patched) delete event.stopImmediatePropagation;
    }
    return stopped || r === false;
  }

  /* ---------- cell meta ---------- */

  /**
   * getCellMeta(visualRow, col): the column's settings, then what the cells()
   * setting returns for the cell (it is called with the physical row, as in
   * Handsontable 15), then anything stored with setCellMeta.
   */
  /** A column's settings (Handsontable's getColumnMeta). */
  getColumnMeta(col) {
    const c = this.propToCol(col);
    return { ...(this.settings.columns?.[c] || {}), col: c, visualCol: c, physicalCol: c, prop: this.colToProp(c), instance: this };
  }
  getCellMeta(row, col) {
    return this._meta(this._toP(row), this.propToCol(col));
  }
  _meta(p, col) {
    const colSettings = this.settings.columns?.[col] || {};
    const meta = {
      ...colSettings,
      row: this._toV(p),
      col,
      visualRow: this._toV(p),
      visualCol: col,
      physicalRow: p,
      physicalCol: col,
      prop: this.colToProp(col),
      instance: this,
    };
    if (colSettings.readOnly === undefined && this.settings.readOnly) meta.readOnly = true;
    if (typeof this.settings.cells === 'function') {
      const extra = this.settings.cells.call(meta, p, col, meta.prop);
      if (extra && typeof extra === 'object') Object.assign(meta, extra);
    }
    const stored = this._storedMeta(p, col, false);
    if (stored) Object.assign(meta, stored);
    return meta;
  }
  _storedMeta(p, col, create) {
    const rowArr = this.model.rows[p];
    if (!rowArr) return null;
    let byCol = this._cellMeta.get(rowArr);
    if (!byCol) {
      if (!create) return null;
      this._cellMeta.set(rowArr, (byCol = new Map()));
    }
    let m = byCol.get(col);
    if (!m && create) byCol.set(col, (m = {}));
    return m || null;
  }
  setCellMeta(row, col, key, value) {
    const m = this._storedMeta(this._toP(row), col, true);
    if (m) m[key] = value;
  }
  setCellMetaObject(row, col, obj) {
    const m = this._storedMeta(this._toP(row), col, true);
    if (m) Object.assign(m, obj);
  }
  removeCellMeta(row, col, key) {
    const m = this._storedMeta(this._toP(row), col, false);
    if (m) delete m[key];
  }
  /** What the grid needs per drawn cell: readOnly, extra classes, renderer. Physical row. */
  _cellInfo(p, col) {
    const column = this.model.columns[col];
    if (typeof this.settings.cells !== 'function' && !this._cellMeta.has(this.model.rows[p])) {
      return {
        readOnly: !!(column?.readOnly ?? this.settings.readOnly),
        className: column?.className || '',
        renderer: typeof column?.renderer === 'function' ? column.renderer : null,
      };
    }
    const m = this._meta(p, col);
    return { readOnly: !!m.readOnly, className: m.className || '', renderer: typeof m.renderer === 'function' ? m.renderer : null, meta: m };
  }
  _isReadOnly(p, col) {
    return this._cellInfo(p, col).readOnly;
  }

  /* ---------- selection ---------- */

  /** Internal: physical {row, col} anchor and focus. */
  setSelection(anchor, focus = anchor) {
    const prev = this.selection;
    this.selection = { anchor, focus };
    this.bump();
    if (!prev || prev.anchor.row !== anchor.row || prev.anchor.col !== anchor.col || prev.focus.row !== focus.row || prev.focus.col !== focus.col) {
      this.model.runHooks('afterSelection', anchor.row, anchor.col, focus.row, focus.col, { value: false }, 0);
      this.model.runHooks('afterSelectionEnd', anchor.row, anchor.col, focus.row, focus.col, 0);
    }
  }
  selectCell(row, col, row2 = row, col2 = col, scrollToCell = true) {
    if (row === null || row === undefined) return false;
    if (typeof col === 'string') col = this.propToCol(col);
    if (typeof col2 === 'string') col2 = this.propToCol(col2);
    if (typeof col !== 'number' || col < 0) col = 0;
    if (typeof col2 !== 'number' || col2 < 0) col2 = col;
    const p = this._toP(row);
    const p2 = this._toP(row2 ?? row);
    if (p === null || p === undefined || p >= this.model.rows.length) return false;
    this.setSelection({ row: p, col }, { row: p2 ?? p, col: col2 });
    if (scrollToCell) this._scrollTo(p2 ?? p, col2);
    return true;
  }
  /** Several ranges [[row, col, row2, col2], ...]; this grid keeps the first. */
  selectCells(ranges, scrollToCell = true) {
    const r = ranges?.[0];
    if (!r) return false;
    return Array.isArray(r) ? this.selectCell(r[0], r[1], r[2], r[3], scrollToCell) : this.selectCell(r.row, r.col, r.row2 ?? r.row, r.col2 ?? r.col, scrollToCell);
  }
  /** Select whole columns, all shown rows. */
  selectColumns(c1, c2 = c1) {
    const v = this.model.view();
    if (!v.length) return false;
    this.setSelection({ row: v[0], col: c1 }, { row: v[v.length - 1], col: c2 });
    this._scrollTo(undefined, c1);
    return true;
  }
  selectRows(r1, r2 = r1) {
    return this.selectCell(r1, 0, r2, this.model.colCount - 1);
  }
  selectAll() {
    const v = this.model.view();
    if (v.length) this.setSelection({ row: v[0], col: 0 }, { row: v[v.length - 1], col: this.model.colCount - 1 });
  }
  deselectCell() {
    this.selection = null;
    this.bump();
    this.model.runHooks('afterDeselect');
  }
  /** [[row, col, row2, col2]]: visual rows in visual mode. */
  getSelected() {
    const s = this.selection;
    if (!s) return undefined;
    return [[this._toV(s.anchor.row), s.anchor.col, this._toV(s.focus.row), s.focus.col]];
  }
  getSelectedLast() {
    return this.getSelected()?.[0];
  }
  getSelectedRange() {
    const s = this.getSelected();
    if (!s) return undefined;
    const [r1, c1, r2, c2] = s[0];
    return [{ from: { row: r1, col: c1 }, to: { row: r2, col: c2 }, highlight: { row: r2, col: c2 } }];
  }
  getSelectedRangeLast() {
    return this.getSelectedRange()?.[0];
  }
  /**
   * scrollViewportTo(row, col, snapToBottom, snapToRight), or
   * scrollViewportTo({row, col, verticalSnap, horizontalSnap, behavior}) as in
   * Handsontable 15; visual rows in visual mode. Snaps: 'top' | 'bottom' and
   * 'start' | 'end', plus 'center' on either. Without a snap the grid scrolls
   * only as far as needed. behavior: 'smooth' animates the scroll.
   */
  scrollViewportTo(row, col, snapToBottom, snapToRight) {
    const opts = {};
    if (row && typeof row === 'object') {
      const o = row;
      ({ row, col } = o);
      if (o.verticalSnap) opts.vertical = o.verticalSnap;
      if (o.horizontalSnap) opts.horizontal = o.horizontalSnap;
      if (o.behavior) opts.behavior = o.behavior;
    } else {
      if (snapToBottom) opts.vertical = 'bottom';
      if (snapToRight) opts.horizontal = 'end';
    }
    if (row === undefined || row === null) return this._scrollTo(undefined, col, opts);
    return this._scrollTo(this._toP(row), col, opts);
  }
  /**
   * Bring a cell into view (visual row in visual mode). align: 'auto' (default)
   * centers the row and the column when either is not fully shown and leaves
   * a direction alone when the cell is already shown that way; 'center' always
   * centers the row and centers the column when it is not fully shown;
   * 'nearest' scrolls only as far as needed. smooth: animate the scroll,
   * sideways and up or down together. Frozen columns never scroll sideways.
   */
  scrollToCell(row, col, { align = 'auto', smooth = false } = {}) {
    if (typeof col === 'string') col = this.propToCol(col);
    const p = row === undefined || row === null ? undefined : this._toP(row);
    return this._scrollTo(p, col, alignOpts(align, smooth));
  }
  _scrollTo(physRow, col, opts = {}) {
    this.scrollRequest = { row: physRow, col, opts };
    // Scroll now when the grid is drawn, so code that reads the scroll
    // position straight afterwards sees the new one; the request is made
    // again after the next draw, for rows or columns that were just revealed.
    this._scrollCell?.(physRow, col, opts);
    this.bump();
    return true;
  }
  listen() {}
  unlisten() {}
  isListening() {
    return this.rootElement.contains(this.rootDocument.activeElement);
  }

  /* ---------- cell geometry, for things drawn outside the grid ---------- */

  /** The <td> of a cell (visual row in visual mode), or null when it is not drawn. */
  getCell(row, col) {
    return this._td(this._toP(row), col);
  }
  _td(p, col) {
    return this.rootElement.querySelector(`tr[data-r="${p}"] > td[data-c="${col}"]`);
  }
  /** Inverse of getCell: {row, col} of a <td>, or null. */
  getCoords(td) {
    const c = td?.closest?.('td[data-c]');
    if (!c) return null;
    return { row: this._toV(Number(c.parentNode.dataset.r)), col: Number(c.dataset.c) };
  }

  /**
   * The open editor, or null. Like Handsontable's getActiveEditor() it gives
   * row, col, TD and isOpened(); getBoxes() adds the screen rectangles the
   * editor covers: the cell plus any multi-line box or menu opened beside it.
   */
  getActiveEditor() {
    const e = this._editing;
    if (!e) return null;
    const td = this._td(e.row, e.col);
    const doc = this.rootDocument;
    return {
      row: this._toV(e.row),
      col: e.col,
      TD: td,
      TEXTAREA: null,
      isOpened: () => true,
      // Handsontable's finishEditing(restoreOriginalValue): here it closes the
      // editor without saving, which is what DataHarmonizer uses it for.
      finishEditing: () => this._closeEditor?.(),
      close: () => this._closeEditor?.(),
      getBoxes: () => [td, ...doc.querySelectorAll('.dhg-longtext, .dhg-dropdown')].filter(Boolean).map((el) => el.getBoundingClientRect()),
    };
  }
  /** Handsontable's editor manager: openEditor() edits the selected cell. */
  _getEditorManager() {
    return {
      openEditor: () => {
        const s = this.selection;
        if (s && this._openEditor) this._openEditor(s.focus.row, s.focus.col);
      },
      closeEditor: () => this._closeEditor?.(),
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
  /** Width in pixels of the frozen columns and row header (Handsontable's left clone). */
  getFrozenWidth() {
    const vp = this.getViewportRect();
    return vp ? vp.frozenRight - vp.left : 0;
  }
  /** The scrolling element (what Handsontable code reached as .wtHolder). */
  getScrollElement() {
    return this.rootElement.querySelector('.dhg-scroll');
  }

  /** Drawn rows lying wholly inside the viewport, as visual rows. */
  _fullyVisibleRows() {
    const vp = this.getViewportRect();
    if (!vp) return [];
    const out = [];
    for (const tr of this.rootElement.querySelectorAll('tbody tr[data-r]')) {
      const b = tr.getBoundingClientRect();
      if (b.top >= vp.top - 0.5 && b.bottom <= vp.bottom + 0.5) out.push(Number(tr.dataset.r));
    }
    return out.map((p) => this._toV(p)).sort((a, b) => a - b);
  }
  _fullyVisibleCols() {
    const vp = this.getViewportRect();
    const tr = this.rootElement.querySelector('tbody tr[data-r]') || this.rootElement.querySelector('thead tr:last-child');
    if (!vp || !tr) return [];
    const out = [];
    for (const td of tr.querySelectorAll(':scope > [data-c]')) {
      const b = td.getBoundingClientRect();
      const left = td.classList.contains('dhg-frozen') ? vp.left : vp.frozenRight;
      if (b.left >= left - 0.5 && b.right <= vp.right + 0.5) out.push(Number(td.dataset.c));
    }
    return out.sort((a, b) => a - b);
  }
  /** Width in pixels that shows every visible column, with room for a vertical scrollbar. */
  getContentWidth() {
    return this._contentWidth ?? null;
  }
  getFirstFullyVisibleRow() {
    return this._fullyVisibleRows()[0] ?? null;
  }
  getLastFullyVisibleRow() {
    return this._fullyVisibleRows().at(-1) ?? null;
  }
  getFirstFullyVisibleColumn() {
    return this._fullyVisibleCols()[0] ?? null;
  }
  getLastFullyVisibleColumn() {
    return this._fullyVisibleCols().at(-1) ?? null;
  }

  /* ---------- plugins ---------- */
  getPlugin(name) {
    const m = this.model;
    const shim = this;
    const toP = (rows) => (rows || []).map((v) => shim._toP(v)).filter((r) => r !== null && r !== undefined);
    const toV = (rows) => rows.map((p) => shim._toV(p)).filter((v) => v !== null && v !== undefined);
    switch (name) {
      case 'hiddenRows':
        // Visual rows in visual mode, as in Handsontable 15.
        return {
          enabled: true,
          isEnabled: () => true,
          hideRows: (rows) => m.hideRows(toP(rows)),
          showRows: (rows) => m.showRows(toP(rows)),
          hideRow: (...rows) => m.hideRows(toP(rows)),
          showRow: (...rows) => m.showRows(toP(rows)),
          getHiddenRows: () => toV([...m.hiddenRows].filter((p) => !m.filteredRows?.has(p))).sort((a, b) => a - b),
          isHidden: (row) => m.hiddenRows.has(shim._toP(row)),
          setHiddenRows: (rows) => m.setHiddenRows(toP(rows)), // new: replace in one step
        };
      case 'hiddenColumns':
        return {
          enabled: true,
          isEnabled: () => true,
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
          enabled: true,
          isEnabled: () => true,
          /** sort({column, sortOrder}) or sort([{column, sortOrder}, ...]); no argument clears. */
          sort: (cfg) => {
            const list = (Array.isArray(cfg) ? cfg : cfg ? [cfg] : []).filter((c) => c && c.column !== undefined && c.column !== null);
            const factory = shim.settings.multiColumnSorting?.compareFunctionFactory || shim.settings.columnSorting?.compareFunctionFactory;
            const keys = list.map((c) => {
              const order = c.sortOrder === 'desc' ? 'desc' : 'asc';
              const key = { col: shim.propToCol(c.column), dir: order === 'desc' ? -1 : 1 };
              if (typeof factory === 'function') key.compare = factory(order, { col: key.col, prop: shim.colToProp(key.col) });
              return key;
            });
            m.setSortKeys(keys);
            m.runHooks('afterColumnSort', [], list);
          },
          clearSort: () => m.setSortKeys([]),
          getSortConfig: (column) => {
            const all = (m.sortKeys || []).map((k) => ({ column: k.col, sortOrder: k.dir === 1 ? 'asc' : 'desc' }));
            return column === undefined ? all : all.find((k) => k.column === column);
          },
          isSorted: () => !!m.sort,
        };
      case 'manualRowMove':
        return {
          enabled: true,
          isEnabled: () => true,
          moveRow: (row, finalIndex) => shim._moveRows([row], finalIndex),
          moveRows: (rows, finalIndex) => shim._moveRows(rows, finalIndex),
        };
      case 'UndoRedo':
      case 'undoRedo':
        return {
          enabled: true,
          isEnabled: () => true,
          undo: () => shim.undo(),
          redo: () => shim.redo(),
          isUndoAvailable: () => m.undoStack.length > 0,
          isRedoAvailable: () => m.redoStack.length > 0,
          clear: () => {
            m.undoStack = [];
            m.redoStack = [];
          },
        };
      case 'search':
        // Handsontable's search plugin, done on the raw rows. In visual mode
        // query() results carry visual rows, as Handsontable's do. next() and
        // previous() step through what is shown, in on-screen order. In paged
        // mode query() returns a Promise.
        return {
          isEnabled: () => true,
          query: (q, callback, queryMethod) => {
            const res = m.search(q, { match: queryMethod });
            if (!Array.isArray(res)) return res;
            const out = shim._vis ? res.map((r) => ({ ...r, row: shim._toV(r.row) })) : res;
            if (typeof callback === 'function') for (const r of out) callback(shim, r.row, r.col, r.data, true);
            return out;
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
        // Handsontable's filters plugin. Conditions are on a column ('eq',
        // 'neq', 'empty', 'not_empty', 'begins_with', 'ends_with', 'contains',
        // 'not_contains', and 'by_value' with a list of stored values) or a
        // function of the row. A row must pass every condition. Rows that fail
        // are left out of the visual rows, like Handsontable's trimmed rows;
        // hidden rows are separate. The header filter menu (a column with
        // `filter: true`) reads and writes these same conditions, so clearing
        // them in code clears the menu too. In paged mode the column conditions
        // go to the source, so a database answers them as a WHERE clause (a
        // Promise is returned).
        const arg = (v) => (Array.isArray(v) ? v[0] : v);
        const colOf = (c) => m.columns[c];
        const passes = (r, conds) =>
          conds.every(({ colOrFn, op, value }) => {
            if (typeof colOrFn === 'function') return colOrFn(shim._toV(r));
            return matchCondition(colOf(colOrFn), m.get(r, colOrFn), op, value);
          });
        const plugin = {
          enabled: true,
          isEnabled: () => shim.settings.filters !== false,
          clearConditions: (column) => {
            shim._filterConds = column === undefined ? [] : shim._filterConds.filter((c) => c.colOrFn !== column);
          },
          addCondition: (colOrFn, op, value, operation = 'conjunction') => {
            let v = arg(value);
            if (op === 'by_value') v = new Set((v || []).map((x) => (x === null || x === undefined ? '' : String(x))));
            shim._filterConds.push({ colOrFn, op, value: v, args: value, operation });
          },
          removeConditions: (column) => {
            shim._filterConds = shim._filterConds.filter((c) => c.colOrFn !== column);
          },
          getConditions: () => shim._filterConds.map((c) => ({ ...c })),
          exportConditions: () => {
            const byCol = new Map();
            for (const c of shim._filterConds) {
              if (typeof c.colOrFn === 'function') continue;
              if (!byCol.has(c.colOrFn)) byCol.set(c.colOrFn, { column: c.colOrFn, operation: c.operation, conditions: [] });
              byCol.get(c.colOrFn).conditions.push({ name: c.op, args: Array.isArray(c.args) ? c.args : [c.args] });
            }
            return [...byCol.values()];
          },
          filter: () => {
            const conds = shim._filterConds;
            if (m.runHooks('beforeFilter', plugin.exportConditions()) === false) return;
            if (m.source) {
              const plain = conds.filter((c) => typeof c.colOrFn !== 'function');
              if (plain.length !== conds.length) console.warn('HotShim filters: in paged mode only column conditions are sent to the source');
              const sent = plain.map((c) => ({ col: c.colOrFn, op: c.op, value: c.value instanceof Set ? [...c.value] : c.value ?? null }));
              const done = m.setFilter(sent);
              return Promise.resolve(done).then(() => m.runHooks('afterFilter', plugin.exportConditions()));
            }
            // A function condition gets the row's visual number from before filtering.
            if (m.setFilteredRows) m.setFilteredRows([]);
            const out = conds.length ? m.rows.map((_, r) => r).filter((r) => !passes(r, conds)) : [];
            if (m.setFilteredRows) m.setFilteredRows(out);
            else m.setHiddenRows(out);
            m.runHooks('afterFilter', plugin.exportConditions());
          },

          /* ---- what the header filter menu uses ---- */

          /** Is the column's filter menu turned on (column setting `filter: true`)? */
          hasMenu: (column) => shim.settings.filters !== false && !!colOf(column)?.filter,
          /** Does the column have a condition now? */
          isFiltered: (column) => shim._filterConds.some((c) => c.colOrFn === column),
          /** The column's condition and value list as the menu shows them. */
          getColumnFilter: (column) => {
            const mine = shim._filterConds.filter((c) => c.colOrFn === column);
            const cond = mine.find((c) => c.op !== 'by_value');
            const byValue = mine.find((c) => c.op === 'by_value');
            return {
              op: cond ? cond.op : 'none',
              value: cond && cond.value !== null && cond.value !== undefined ? String(cond.value) : '',
              values: byValue ? [...byValue.value] : null,
            };
          },
          /** Replace the column's conditions and filter again. `values` null keeps every value. */
          setColumnFilter: (column, { op = 'none', value = '', values = null } = {}) => {
            plugin.removeConditions(column);
            if (op && op !== 'none') plugin.addCondition(column, op, [value]);
            if (values) plugin.addCondition(column, 'by_value', [values]);
            return plugin.filter();
          },
          /**
           * The column's stored items with their labels and counts, over the rows
           * that the other columns' conditions keep (as Handsontable's
           * filter_by_value list does). '' stands for empty cells. In paged mode
           * this asks the source's optional distinct(); without one it is null.
           */
          valueList: (column) => {
            const col = colOf(column);
            const others = shim._filterConds.filter((c) => c.colOrFn !== column);
            const finish = (pairs) =>
              pairs
                .map(([key, count]) => ({ key, label: itemLabel(col, key), count }))
                .sort((a, b) => (a.key === '') - (b.key === '') || a.label.localeCompare(b.label, undefined, { numeric: true }));
            if (m.source) {
              if (!m.source.distinct) return null;
              const filter = others
                .filter((c) => typeof c.colOrFn !== 'function')
                .map((c) => ({ col: c.colOrFn, op: c.op, value: c.value instanceof Set ? [...c.value] : c.value ?? null }));
              return m.source.distinct(column, { filter: filter.length ? filter : null }).then((list) =>
                finish(list.map(({ value, count }) => [value === null || value === undefined ? '' : String(value), count]))
              );
            }
            const counts = new Map();
            for (let r = 0; r < m.rows.length; r++) {
              if (others.length && !passes(r, others)) continue;
              const items = cellItems(col, m.get(r, column));
              if (!items.length) items.push('');
              for (const it of new Set(items)) counts.set(it, (counts.get(it) || 0) + 1);
            }
            return finish([...counts]);
          },
          /** Open the column's filter menu, as a click on its header button does. */
          openMenu: (column) => shim._openFilterMenu?.(column),
        };
        return plugin;
      }
      case 'contextMenu':
      case 'dropdownMenu':
        return { enabled: true, isEnabled: () => true, close: () => shim._closeMenu?.() };
      default:
        return { enabled: false, isEnabled: () => false };
    }
  }

  /**
   * Move rows by hand (dragging row headers). `rows` (visual, or physical with
   * {physical: true}) go, in order, to visual position `finalIndex`, counted
   * after the moved rows are taken out. Fires beforeRowMove (return false to
   * cancel) and afterRowMove with visual rows, as Handsontable's manualRowMove.
   */
  _moveRows(rows, finalIndex, { physical = false } = {}) {
    const phys = physical ? rows : rows.map((v) => this._toP(v));
    const vis = phys.map((p) => this._toV(p));
    const count = this.countRows();
    const dropIndex = finalIndex;
    const movePossible = finalIndex >= 0 && finalIndex + phys.length <= count;
    if (this.model.runHooks('beforeRowMove', vis, finalIndex, dropIndex, movePossible) === false || !movePossible) return false;
    const order = this.model.fullView();
    const moving = new Set(phys);
    const rest = order.filter((r) => !moving.has(r));
    const target = rest[finalIndex];
    const at = target === undefined ? order.length : order.indexOf(target);
    const { changed } = this.model.moveRows(phys, at);
    this.model.runHooks('afterRowMove', vis, finalIndex, dropIndex, movePossible, changed);
    return true;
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
   *   align and smooth: how the cell is brought into view, as scrollToCell
   *   takes them (default: centered when it is off screen, no animation).
   * Validation uses this with the validator's invalid cells.
   */
  stepThrough(list, dir, { byColumn = false, from, scope = 'shown', align = 'auto', smooth = false } = {}) {
    const at = from ?? this.selection?.focus ?? null;
    const hit = this.model.cellStep(list, at, dir, { byColumn, scope });
    if (!hit) return hit;
    if (scope === 'all') {
      this.model.batch(() => {
        if (this.model.hiddenRows.has(hit.row)) this.model.showRows([hit.row]);
        if (this.model.hiddenCols.has(hit.col)) this.model.showColumns([hit.col]);
      });
    }
    this.setSelection({ row: hit.row, col: hit.col });
    this._scrollTo(hit.row, hit.col, alignOpts(align, smooth));
    return hit;
  }

  /** Physical rows holding data: 'shown' (not hidden, on-screen order) or 'all' records. */
  rowsIn(scope = 'shown') {
    return this.model.rowsIn(scope);
  }

  /* ---------- headers ---------- */
  getColHeader(col, level) {
    const rows = this.settings.nestedHeaders;
    let last;
    if (rows) last = rows[level === undefined || level < 0 ? rows.length - 1 : level];
    else if (Array.isArray(this.settings.colHeaders)) last = this.settings.colHeaders;
    else if (typeof this.settings.colHeaders === 'function') last = this.model.columns.map((c, i) => this.settings.colHeaders(i));
    else last = this.model.columns.map((c) => c.title ?? c.name);
    const labels = (last || []).map((h) => (typeof h === 'object' && h ? h.label : h));
    return col === undefined ? labels : labels[col];
  }
  getColWidth(col) {
    return this._widths?.[col] ?? this.model.columns[col]?.width ?? this.settings.colWidths ?? 200;
  }

  /* ---------- context menu ---------- */

  /**
   * Items for the right-click menu: [{key, name, disabled} | {separator}].
   * Takes Handsontable's array form (keys or objects) and object form
   * ({items: {key: {name, callback, hidden, disabled} | '---------'}}).
   */
  contextMenuItems() {
    const cm = this.settings.contextMenu;
    if (cm === false || cm === null) return [];
    const call = (f) => (typeof f === 'function' ? f.call(this) : f);
    const norm = (key, it) => {
      if (it === '---------' || (typeof it === 'object' && it?.name === '---------')) return { key, separator: true };
      if (typeof it === 'string') return DEFAULT_MENU.find((d) => d.key === it) || { key: it, name: it };
      const d = DEFAULT_MENU.find((x) => x.key === key) || {};
      return { ...d, ...it, key };
    };
    let items;
    if (Array.isArray(cm)) items = cm.map((it) => (typeof it === 'string' ? norm(it, it) : norm(it.key, it)));
    else if (cm && typeof cm === 'object' && cm.items) items = Object.entries(cm.items).map(([k, it]) => norm(k, it));
    else items = DEFAULT_MENU;
    items = items.filter((it) => it.separator || !call(it.hidden));
    const out = items.map((it) => (it.separator ? it : { ...it, name: call(it.name) ?? it.key, disabled: !!call(it.disabled) }));
    // No separators at the ends or twice in a row.
    return out.filter((it, i, a) => !it.separator || (i > 0 && i < a.length - 1 && !a[i - 1].separator));
  }
  runContextMenu(item) {
    if (item.separator || item.disabled) return;
    const sel = this.selection;
    if (!sel) return;
    const r1 = this._toV(sel.anchor.row);
    const r2 = this._toV(sel.focus.row);
    const [c1, c2] = [sel.anchor.col, sel.focus.col];
    const selection = [{ start: { row: Math.min(r1, r2), col: Math.min(c1, c2) }, end: { row: Math.max(r1, r2), col: Math.max(c1, c2) } }];
    if (typeof item.callback === 'function') {
      item.callback.call(this, item.key, selection, null);
      return;
    }
    // Default actions work on the selected rows as shown (they may not be contiguous records when sorted).
    const view = this.model.view();
    const pos = this.model.viewIndex();
    const a = pos[sel.anchor.row];
    const b = pos[sel.focus.row];
    const shown = view.slice(Math.min(a, b), Math.max(a, b) + 1);
    if (item.key === 'row_above') this.model.insertRows(Math.min(...shown), 1);
    else if (item.key === 'row_below') this.model.insertRows(Math.max(...shown) + 1, 1);
    else if (item.key === 'remove_row') {
      this.selection = null;
      this._removeRows(shown, this._vis ? Math.min(r1, r2) : undefined, 'ContextMenu.removeRow');
    }
  }

  destroy() {
    // Unmount after the current React task so destroy() can be called from inside a hook.
    // Its box leaves the page at once, so a grid made next on the same element
    // is the only one there.
    if (this.isDestroyed) return;
    const root = this.reactRoot;
    this.listeners.clear();
    this.isDestroyed = true;
    this._mount.remove();
    setTimeout(() => root.unmount(), 0);
  }
}

/**
 * Handsontable.renderers.TextRenderer, for column renderer functions
 * renderer(hot, td, row, col, prop, value, cellProperties): writes the text
 * into the grid's cell.
 */
HotShim.renderers = {
  TextRenderer(hot, td, row, col, prop, value) {
    if (!td) return;
    const text = value === null || value === undefined ? '' : String(value);
    const el = td.querySelector?.('.dhg-text');
    if (el) el.textContent = text;
    // Write into a bare cell only: never over the grid's own editor or checkbox.
    else if (!td.querySelector?.('.dhg-editor, .dhg-check')) td.textContent = text;
  },
};
HotShim.renderers.textRenderer = HotShim.renderers.TextRenderer;

/** scrollToCell's align and smooth as the grid's scroll options. */
function alignOpts(align, smooth) {
  const behavior = smooth ? 'smooth' : 'auto';
  if (align === 'center') return { vertical: 'center', horizontal: 'auto', behavior };
  if (align === 'nearest') return { vertical: 'nearest', horizontal: 'nearest', behavior };
  return { vertical: 'auto', horizontal: 'auto', behavior };
}
