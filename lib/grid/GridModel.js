/**
 * GridModel: the data side of the grid, with no DOM and no React.
 *
 * Two layers, kept separate on purpose:
 *   raw rows  - this.rows, an array of arrays. A row's index here is its record
 *               index ("physical row"). Every public method takes and returns
 *               physical row indexes, so DataHarmonizer code never has to
 *               translate between visual and physical rows.
 *   view      - this.view(), a derived array of physical indexes: rows that are
 *               not hidden, in the current sort order. Only the renderer and
 *               keyboard navigation use view positions.
 *
 * Hiding rows, sorting and hiding columns never touch raw data.
 */

const isEmpty = (v) => v === null || v === undefined || v === '';

export class GridModel {
  constructor({ columns = [], data = [], minSpareRows = 0, minRows = 0 } = {}) {
    this.columns = columns; // [{name, title, type, options, ...}]
    this.minSpareRows = minSpareRows;
    this.minRows = minRows;
    this.hiddenRows = new Set();
    this.filteredRows = new Set(); // rows a filter leaves out (Handsontable's trimmed rows)
    this.hiddenCols = new Set();
    this.sort = null; // first sort key {col, dir: 1 | -1}, or null
    this.sortKeys = []; // every sort key, in order (multi-column sort)
    this.manualOrder = null; // physical rows in a dragged order, when rows were moved by hand
    this.hooks = {}; // name -> [fn]
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.batchDepth = 0;
    this.pendingNotify = false;
    this._view = null;
    this.load(data);
  }

  /* ---------------- events ---------------- */

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Tell the view something changed. structural=false (cell edits) keeps the
   * current row order, so a sorted grid does not re-sort, and rows do not jump,
   * while someone is typing; a later sort, hide or row change re-derives it.
   */
  notify(structural = true) {
    if (structural) {
      this._view = null;
      this._fullView = null;
    }
    this._version = (this._version || 0) + 1;
    if (this.batchDepth > 0) {
      this.pendingNotify = true;
      return;
    }
    for (const fn of this.listeners) fn();
  }

  batch(fn) {
    this.beginBatch();
    try {
      return fn();
    } finally {
      this.endBatch();
    }
  }

  /** Hold change notices until the matching endBatch() (Handsontable's suspendExecution). */
  beginBatch() {
    this.batchDepth++;
  }

  endBatch() {
    if (this.batchDepth > 0) this.batchDepth--;
    if (this.batchDepth === 0 && this.pendingNotify) {
      this.pendingNotify = false;
      this.notify();
    }
  }

  addHook(name, fn, once = false) {
    (this.hooks[name] ||= []).push(once ? Object.assign(fn, { _once: true }) : fn);
  }

  removeHook(name, fn) {
    this.hooks[name] = (this.hooks[name] || []).filter((f) => f !== fn);
  }

  /** Runs hooks in order; a hook returning false stops the chain and the result is false. */
  runHooks(name, ...args) {
    const list = this.hooks[name];
    if (!list || list.length === 0) return undefined;
    let result;
    for (const fn of [...list]) {
      if (fn._once) this.removeHook(name, fn);
      const r = fn(...args);
      if (r === false) return false;
      if (r !== undefined) result = r;
    }
    return result;
  }

  /* ---------------- data ---------------- */

  get colCount() {
    return this.columns.length;
  }

  blankRow() {
    return new Array(this.colCount).fill(null);
  }

  /**
   * Like Handsontable, keep the caller's row arrays rather than copying them,
   * so a million-row table is held once in memory. Rows of the wrong shape are
   * padded or rebuilt; undefined and '' become null.
   */
  load(data) {
    const n = this.colCount;
    this.rows = (data || []).map((r) => {
      if (!Array.isArray(r)) r = [];
      if (r.length !== n) r = Array.from({ length: n }, (_, c) => r[c]);
      for (let c = 0; c < n; c++) if (r[c] === undefined || r[c] === '') r[c] = null;
      return r;
    });
    this.hiddenRows.clear();
    this.filteredRows = new Set();
    this.manualOrder = null;
    this._searchHits = null;
    this.undoStack = [];
    this.redoStack = [];
    this.ensureSpareRows();
    this.notify();
  }

  get(row, col) {
    return this.rows[row]?.[col] ?? null;
  }

  getRow(row) {
    return this.rows[row] ? [...this.rows[row]] : [];
  }

  isEmptyRow(row) {
    const r = this.rows[row];
    return !r || r.every(isEmpty);
  }

  /** Empty rows; with ending=true only the trailing run of empty rows. */
  countEmptyRows(ending = false) {
    let n = 0;
    for (let r = this.rows.length - 1; r >= 0; r--) {
      if (this.isEmptyRow(r)) n++;
      else if (ending) break;
    }
    return n;
  }

  ensureSpareRows() {
    const trailing = this.countEmptyRows(true);
    let add = Math.max(0, this.minSpareRows - trailing);
    add = Math.max(add, this.minRows - this.rows.length);
    for (let i = 0; i < add; i++) this.rows.push(this.blankRow());
  }

  /**
   * Apply changes [[row, col, value], ...] through the hook pipeline.
   * beforeChange(changes, source) sees Handsontable-shaped entries
   * [row, col, oldValue, newValue]; it may edit newValue, null out an entry to
   * drop it, push extra entries, or return false to cancel everything.
   * Returns true if anything was applied.
   */
  setCells(input, source = 'edit', { record = true, hooks = true } = {}) {
    let changes = input.map(([r, c, v]) => [r, c, this.get(r, c), v === '' || v === undefined ? null : v]);
    if (hooks && this.runHooks('beforeChange', changes, source) === false) return false;
    changes = changes.filter(Boolean);
    // Rows created by a paste past the end
    let maxRow = -1;
    for (const ch of changes) if (ch[0] > maxRow) maxRow = ch[0];
    const before = this.rows.length;
    while (this.rows.length <= maxRow) this.rows.push(this.blankRow());
    if (changes.length === 0) return false;
    const applied = [];
    for (const ch of changes) {
      const [r, c, , v] = ch;
      const old = this.get(r, c);
      ch[2] = old;
      if (old === v) continue;
      this.rows[r][c] = v;
      this.onCellWrite?.(r, c, v);
      applied.push([r, c, old, v]);
    }
    this.patchSearch(applied);
    if (record && applied.length) {
      this.undoStack.push({ type: 'cells', changes: applied });
      this.redoStack = [];
    }
    this.ensureSpareRows();
    this.notify(this.rows.length !== before);
    // Like Handsontable, afterChange fires for every accepted change, even when
    // the value did not differ (DataHarmonizer awaits it after batch repairs).
    if (hooks) this.runHooks('afterChange', changes, source);
    return applied.length > 0;
  }

  /** Insert `amount` blank rows before physical index `at`. */
  insertRows(at, amount = 1, { record = true } = {}) {
    at = Math.max(0, Math.min(at, this.rows.length));
    const blanks = Array.from({ length: amount }, () => this.blankRow());
    this.rows.splice(at, 0, ...blanks);
    this.hiddenRows = shiftSet(this.hiddenRows, at, amount);
    this.filteredRows = shiftSet(this.filteredRows, at, amount);
    this.manualOrder = null;
    this._searchHits = null;
    if (record) {
      this.undoStack.push({ type: 'insert', at, amount });
      this.redoStack = [];
    }
    this.notify();
    this.runHooks('afterCreateRow', at, amount);
  }

  /** Remove the given physical rows (any order), in one pass over the table. */
  removeRows(indexes, { record = true } = {}) {
    const sorted = [...new Set(indexes)].filter((i) => i >= 0 && i < this.rows.length).sort((a, b) => b - a);
    if (sorted.length === 0) return;
    if (this.runHooks('beforeRemoveRow', sorted) === false) return;
    const del = new Set(sorted);
    const removed = sorted.map((i) => ({ at: i, row: this.rows[i], hidden: this.hiddenRows.has(i) }));
    const rows = [];
    const hidden = new Set();
    const filtered = new Set();
    for (let i = 0; i < this.rows.length; i++) {
      if (del.has(i)) continue;
      if (this.hiddenRows.has(i)) hidden.add(rows.length);
      if (this.filteredRows.has(i)) filtered.add(rows.length);
      rows.push(this.rows[i]);
    }
    this.rows = rows;
    this.hiddenRows = hidden;
    this.filteredRows = filtered;
    this.manualOrder = null;
    this._searchHits = null;
    if (record) {
      this.undoStack.push({ type: 'remove', removed });
      this.redoStack = [];
    }
    this.ensureSpareRows();
    this.notify();
    this.runHooks('afterRemoveRow', sorted);
  }

  /** Put removed rows back at their old physical indexes (ascending merge). */
  restoreRows(removed) {
    const back = [...removed].sort((a, b) => a.at - b.at);
    const rows = [];
    const hidden = new Set();
    let k = 0;
    let i = 0;
    while (i < this.rows.length || k < back.length) {
      if (k < back.length && back[k].at === rows.length) {
        if (back[k].hidden) hidden.add(rows.length);
        rows.push(back[k++].row);
      } else if (i < this.rows.length) {
        if (this.hiddenRows.has(i)) hidden.add(rows.length);
        rows.push(this.rows[i++]);
      } else {
        // Trailing spare rows were trimmed meanwhile: append the rest.
        if (back[k].hidden) hidden.add(rows.length);
        rows.push(back[k++].row);
      }
    }
    this.rows = rows;
    this.hiddenRows = hidden;
    this.filteredRows = new Set();
    this.manualOrder = null;
    this._searchHits = null;
  }

  /**
   * Undo and redo of cell edits go through beforeChange, like Handsontable
   * (source 'UndoRedo.undo' or 'UndoRedo.redo'), so DataHarmonizer's key and
   * repair checks see them. Returning false refuses the step and leaves both
   * stacks as they were; an entry the hook nulls out is skipped, and a value it
   * edits is what gets written.
   */
  undo() {
    const op = this.undoStack.at(-1);
    if (!op) return false;
    if (op.type === 'cells') {
      const changes = this.stepCells(op.changes.map(([r, c, o, n]) => [r, c, n, o]), 'UndoRedo.undo');
      if (!changes) return false;
      this.undoStack.pop();
      this.redoStack.push(op);
      this.runHooks('afterChange', changes, 'UndoRedo.undo');
      return true;
    }
    this.undoStack.pop();
    this.redoStack.push(op);
    if (op.type === 'insert') {
      this.rows.splice(op.at, op.amount);
      this.hiddenRows = shiftSet(this.hiddenRows, op.at + op.amount, -op.amount);
      this.filteredRows = shiftSet(this.filteredRows, op.at + op.amount, -op.amount);
      this.manualOrder = null;
      this._searchHits = null;
      this.notify();
    } else if (op.type === 'remove') {
      this.restoreRows(op.removed);
      this.notify();
    }
    return true;
  }

  redo() {
    const op = this.redoStack.at(-1);
    if (!op) return false;
    if (op.type === 'cells') {
      const changes = this.stepCells(op.changes.map((ch) => [...ch]), 'UndoRedo.redo');
      if (!changes) return false;
      this.redoStack.pop();
      this.undoStack.push(op);
      this.runHooks('afterChange', changes, 'UndoRedo.redo');
      return true;
    }
    this.redoStack.pop();
    if (op.type === 'insert') {
      this.insertRows(op.at, op.amount, { record: false });
      this.undoStack.push(op);
    } else if (op.type === 'remove') {
      this.removeRows(op.removed.map((x) => x.at), { record: false });
      this.undoStack.push(op);
    }
    return true;
  }

  /** Write an undo or redo step after beforeChange; null if the hook refused it. */
  stepCells(changes, source) {
    for (const ch of changes) ch[2] = this.rows[ch[0]] ? this.rows[ch[0]][ch[1]] ?? null : null;
    if (this.runHooks('beforeChange', changes, source) === false) return null;
    const kept = changes.filter(Boolean);
    for (const [r, c, , v] of kept) {
      if (!this.rows[r]) continue;
      this.rows[r][c] = v;
      this.onCellWrite?.(r, c, v);
    }
    this.patchSearch(kept);
    this.notify(false);
    return kept;
  }

  /* ---------------- view ---------------- */

  /** Leave rows out of view and out of row positions (a filter); [] or null brings all back. */
  setFilteredRows(indexes) {
    this.filteredRows = new Set(indexes || []);
    this.notify();
  }

  // Hiding or showing rows that already are so changes nothing and tells no one,
  // so a hook that re-applies hidden rows after every render cannot loop.
  hideRows(indexes) {
    const n = this.hiddenRows.size;
    for (const i of indexes) if (i !== null && i !== undefined && i >= 0) this.hiddenRows.add(i);
    if (this.hiddenRows.size !== n) this.notify();
  }

  showRows(indexes) {
    const n = this.hiddenRows.size;
    for (const i of indexes) this.hiddenRows.delete(i);
    if (this.hiddenRows.size !== n) this.notify();
  }

  /** Replace the hidden set in one step (avoids show-all-then-hide flicker). */
  setHiddenRows(indexes) {
    this.hiddenRows = new Set(indexes);
    this.notify();
  }

  hideColumns(indexes) {
    for (const i of indexes) this.hiddenCols.add(i);
    if (!this._search?.allColumns) this._searchHits = null;
    this.notify();
  }

  showColumns(indexes) {
    for (const i of indexes) this.hiddenCols.delete(i);
    if (!this._search?.allColumns) this._searchHits = null;
    this.notify();
  }

  setSort(col, dir) {
    this.setSortKeys(col === null || col === undefined ? [] : [{ col, dir }]);
  }

  /** Sort by several columns: [{col, dir}], the first deciding most. [] clears. */
  setSortKeys(keys) {
    this.sortKeys = (keys || [])
      .filter((k) => k && k.col !== null && k.col !== undefined)
      .map((k) => ({ col: k.col, dir: k.dir === -1 ? -1 : 1, ...(k.compare && { compare: k.compare }) }));
    this.sort = this.sortKeys[0] || null;
    this.manualOrder = null;
    this.notify();
  }

  /**
   * Move rows by hand: `rows` (physical) go, in the order given, to `at`, a
   * position in the current full order (hidden rows included). The new order
   * replaces any sort until the next sort or reload.
   */
  moveRows(rows, at) {
    const order = [...this.fullView()];
    const moving = new Set(rows);
    const before = order.slice(0, at).filter((r) => !moving.has(r));
    const after = order.slice(at).filter((r) => !moving.has(r));
    const next = [...before, ...rows, ...after];
    const changed = next.some((r, i) => r !== order[i]);
    this.sortKeys = [];
    this.sort = null;
    this.manualOrder = next;
    this.notify();
    return { changed, finalIndex: before.length };
  }

  /** Text used for sorting: picklist label if the column has options. */
  sortKey(row, col) {
    const v = this.get(row, col);
    if (isEmpty(v)) return null;
    const column = this.columns[col];
    if (column?.labelOf) return column.labelOf(v);
    return v;
  }

  /** Physical indexes of visible rows in display order. Cached until the next change. */
  view() {
    if (this._view) return this._view;
    const v = [];
    const out = this.filteredRows;
    for (let i = 0; i < this.rows.length; i++) if (!this.hiddenRows.has(i) && !out.has(i)) v.push(i);
    this._view = this.orderRows(v);
    return this._view;
  }

  /**
   * Every physical row, hidden ones included, in the order they would have on
   * screen if nothing were hidden. Lets a list of raw-row cells (validation
   * errors, search hits) be stepped through in on-screen order, hidden rows
   * taking their place among the shown ones.
   */
  fullView() {
    if (!this.hiddenRows.size) return this.view();
    if (this._fullView) return this._fullView;
    const all = [];
    for (let i = 0; i < this.rows.length; i++) if (!this.filteredRows.has(i)) all.push(i);
    this._fullView = this.orderRows(all);
    return this._fullView;
  }

  /** Position of each physical row in fullView(). */
  fullIndex() {
    const v = this.fullView();
    if (this._fullIndex && this._fullIndexOf === v) return this._fullIndex;
    const idx = new Int32Array(this.rows.length).fill(-1);
    for (let i = 0; i < v.length; i++) idx[v[i]] = i;
    this._fullIndex = idx;
    this._fullIndexOf = v;
    return idx;
  }

  /** Sort the given physical rows as the view would (no-op when unsorted). */
  orderRows(v) {
    if (this.manualOrder) {
      const pos = new Int32Array(this.rows.length).fill(0x7fffffff);
      this.manualOrder.forEach((r, i) => {
        if (r < pos.length) pos[r] = i;
      });
      return [...v].sort((a, b) => pos[a] - pos[b] || a - b);
    }
    const keys = this.sortKeys.length ? this.sortKeys : this.sort ? [this.sort] : [];
    if (!keys.length) return v;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    // Work out each row's sort text once per key, rank the distinct texts with
    // the collator, then sort rows by integer ranks (picklists have few texts).
    const filled = [];
    const blank = [];
    for (const r of v) (this.isEmptyRow(r) ? blank : filled).push(r);
    const ranks = keys.map(({ col, compare }) => {
      if (compare) {
        // A caller's comparator (Handsontable's compareFunctionFactory): it sees
        // stored values, empties included, and already applies the direction.
        const distinct = new Map();
        for (const r of filled) {
          const v = this.get(r, col);
          if (!distinct.has(v)) distinct.set(v, distinct.size);
        }
        const order = [...distinct.keys()].sort(compare);
        const rankOf = new Map(order.map((t, i) => [t, i]));
        const rank = new Int32Array(this.rows.length).fill(-1);
        for (const r of filled) rank[r] = rankOf.get(this.get(r, col));
        return rank;
      }
      const text = new Array(this.rows.length);
      const distinct = new Set();
      for (const r of filled) {
        const k = this.sortKey(r, col);
        if (k !== null) {
          text[r] = String(k);
          distinct.add(text[r]);
        }
      }
      const order = [...distinct].sort(collator.compare);
      const rankOf = new Map(order.map((t, i) => [t, i]));
      const rank = new Int32Array(this.rows.length).fill(-1);
      for (const r of filled) if (text[r] !== undefined) rank[r] = rankOf.get(text[r]);
      return rank;
    });
    filled.sort((a, b) => {
      for (let i = 0; i < keys.length; i++) {
        const ka = ranks[i][a];
        const kb = ranks[i][b];
        if (ka === kb) continue;
        if (keys[i].compare) return ka - kb;
        if (ka < 0) return 1; // empty cells last in either direction
        if (kb < 0) return -1;
        return keys[i].dir * (ka - kb);
      }
      return a - b;
    });
    return filled.concat(blank);
  }

  /** Position of each physical row in the view, or -1 when hidden. Cached with the view. */
  viewIndex() {
    const v = this.view();
    if (this._viewIndex && this._viewIndexOf === v) return this._viewIndex;
    const idx = new Int32Array(this.rows.length).fill(-1);
    for (let i = 0; i < v.length; i++) idx[v[i]] = i;
    this._viewIndex = idx;
    this._viewIndexOf = v;
    return idx;
  }

  /* ---------------- search ---------------- */

  /**
   * Search the raw rows. Returns [{row, col, data}] with physical (record) row
   * numbers in record order, hidden rows included, as Handsontable's search
   * plugin does. A cell matches when its shown label or its stored value
   * contains the query, ignoring case. `match(query, text)` can replace that.
   * Only visible columns are searched unless `allColumns` is set, so results
   * never point at a column the user cannot see.
   */
  search(query, { match, allColumns = false } = {}) {
    const q = String(query ?? '').trim();
    this._search = { query: q, match, allColumns };
    this._searchHits = null;
    this.notify(false);
    return this.searchResults();
  }

  clearSearch() {
    this._search = null;
    this._searchHits = null;
    this.notify(false);
  }

  /** Current results. Kept up to date on edits; searched again after row or column changes. */
  searchResults() {
    const s = this._search;
    if (!s || !s.query) return [];
    if (this._searchHits) {
      if (!this._searchHits.sorted) {
        this._searchHits.list.sort((a, b) => a.row - b.row || a.col - b.col);
        this._searchHits.sorted = true;
      }
      return this._searchHits.list;
    }
    const test = this.cellTest();
    const cols = s.allColumns ? [...Array(this.colCount).keys()] : this.visibleColumns();
    const list = [];
    const set = new Map(); // row * colCount + col -> result entry
    const n = this.colCount;
    for (let r = 0; r < this.rows.length; r++) {
      const row = this.rows[r];
      if (!row) continue;
      for (const c of cols) {
        const v = row[c];
        if (v === null || v === undefined || v === '') continue;
        if (test(c, v)) {
          const e = { row: r, col: c, data: v };
          list.push(e);
          set.set(r * n + c, e);
        }
      }
    }
    this._searchHits = { list, set, sorted: true };
    return list;
  }

  /**
   * test(col, value) for one cell. Values repeat a lot in a column (picklist
   * codes, dates, numbers), so each distinct value is tested once per column.
   */
  cellTest() {
    const test = this.searchTest();
    const memos = new Map();
    const MAX = 100000;
    return (c, v) => {
      let memo = memos.get(c);
      if (!memo) memos.set(c, (memo = new Map()));
      let hit = memo.get(v);
      if (hit === undefined) {
        const column = this.columns[c];
        const shown = column?.labelOf ? column.labelOf(v) : null;
        hit = test(String(v)) || (!!shown && shown !== v && test(String(shown)));
        if (memo.size < MAX) memo.set(v, hit);
      }
      return hit;
    };
  }

  searchTest() {
    const s = this._search;
    const needle = s.query.toLowerCase();
    return s.match ? (t) => s.match(s.query, t) : (t) => t.toLowerCase().includes(needle);
  }

  /** Keep results current after cell edits without searching the whole table again. */
  patchSearch(changes) {
    const h = this._searchHits;
    if (!h || !this._search?.query || !changes.length) return;
    const n = this.colCount;
    const test = this.cellTest();
    const gone = new Set();
    for (const [r, c] of changes) {
      if (!this._search.allColumns && this.hiddenCols.has(c)) continue;
      const k = r * n + c;
      const v = this.rows[r]?.[c];
      const hit = v !== null && v !== undefined && v !== '' && test(c, v);
      const e = h.set.get(k);
      if (hit && e) e.data = this.rows[r][c];
      else if (hit) {
        const ne = { row: r, col: c, data: this.rows[r][c] };
        h.set.set(k, ne);
        h.list.push(ne);
        h.sorted = false;
      } else if (e) {
        h.set.delete(k);
        gone.add(e);
      }
    }
    if (gone.size) h.list = h.list.filter((e) => !gone.has(e));
  }

  isSearchHit(row, col) {
    if (!this._search?.query) return false;
    this.searchResults();
    return !!this._searchHits?.set.has(row * this.colCount + col);
  }

  /** Raw (record) rows that have at least one match, ascending. */
  searchRows() {
    const out = [];
    let last = -1;
    for (const h of this.searchResults()) if (h.row !== last) out.push((last = h.row));
    return out;
  }

  /**
   * The matches a user can step through: rows not hidden, in on-screen order,
   * row by row, or column by column when byColumn is set (DH's "Validate &
   * search by column" option). Recomputed after a sort or hide.
   * scope 'all' keeps matches in hidden rows and columns too (see cellOrder).
   */
  searchOrder(opts = {}) {
    return this.cellOrder(this.searchResults(), opts);
  }

  /** Next (dir 1) or previous (dir -1) search match after `from`; see cellStep. */
  searchStep(from, dir = 1, opts = {}) {
    return this.cellStep(this.searchResults(), from, dir, opts);
  }

  /* ---------------- stepping through any list of raw cells ---------------- */

  /**
   * Put a list of raw cells [{row, col, ...}] (physical rows, as search
   * results and validation errors are) in on-screen order.
   * scope 'shown' (default): only cells in rows and columns not hidden.
   * scope 'all': every cell; hidden rows sit where they would be if shown,
   * so a caller can step to them and reveal them (HotShim.stepThrough).
   * Cached per list, scope, byColumn and view version.
   */
  cellOrder(list, { byColumn = false, scope = 'shown' } = {}) {
    const all = scope === 'all';
    const cacheKey = `${this._version}|${byColumn}|${scope}`;
    this._orders ||= new WeakMap();
    const hit = this._orders.get(list);
    if (hit?.key === cacheKey) return hit.order;
    const { rowPos, colPos } = this.positions(all);
    const shown = all ? list.filter((h) => rowPos[h.row] >= 0) : list.filter((h) => rowPos[h.row] >= 0 && colPos[h.col] >= 0);
    shown.sort(byColumn
      ? (a, b) => colPos[a.col] - colPos[b.col] || rowPos[a.row] - rowPos[b.row]
      : (a, b) => rowPos[a.row] - rowPos[b.row] || colPos[a.col] - colPos[b.col]);
    this._orders.set(list, { key: cacheKey, order: shown });
    return shown;
  }

  /** Row and column positions used for ordering; scope all counts hidden ones. */
  positions(all) {
    const rowPos = all ? this.fullIndex() : this.viewIndex();
    const colPos = new Int32Array(this.colCount).fill(-1);
    (all ? [...Array(this.colCount).keys()] : this.visibleColumns()).forEach((c, i) => (colPos[c] = i));
    return { rowPos, colPos };
  }

  /**
   * Next (dir 1) or previous (dir -1) cell of `list` after the cell `from`
   * in on-screen order, wrapping round. `from` need not be in the list.
   * Returns {row, col, ..., index, total} or null when the list is empty.
   * Options as cellOrder.
   */
  cellStep(list, from, dir = 1, opts = {}) {
    const order = this.cellOrder(list, opts);
    if (!order.length) return null;
    let i;
    if (!from || from.row === null || from.row === undefined) i = dir > 0 ? 0 : order.length - 1;
    else {
      const { rowPos, colPos } = this.positions(opts.scope === 'all');
      const key = opts.byColumn ? (h) => [colPos[h.col] ?? -1, rowPos[h.row]] : (h) => [rowPos[h.row], colPos[h.col] ?? -1];
      const [a0, a1] = key(from);
      const cmp = (h) => {
        const [b0, b1] = key(h);
        return b0 - a0 || b1 - a1;
      };
      if (dir > 0) {
        i = order.findIndex((h) => cmp(h) > 0);
        if (i < 0) i = 0;
      } else {
        i = order.findLastIndex((h) => cmp(h) < 0);
        if (i < 0) i = order.length - 1;
      }
    }
    return { ...order[i], index: i, total: order.length };
  }

  /**
   * Physical rows that hold data, for a validator or exporter to read.
   * scope 'shown': rows not hidden, in on-screen order (the whole view, not
   * just the rendered window). scope 'all': every record in record order.
   */
  rowsIn(scope = 'shown') {
    const out = [];
    if (scope === 'all') {
      for (let r = 0; r < this.rows.length; r++) if (!this.isEmptyRow(r)) out.push(r);
    } else {
      for (const r of this.view()) if (!this.isEmptyRow(r)) out.push(r);
    }
    return out;
  }

  visibleColumns() {
    const out = [];
    for (let c = 0; c < this.colCount; c++) if (!this.hiddenCols.has(c)) out.push(c);
    return out;
  }
}

/** Shift every index >= from by delta. */
function shiftSet(set, from, delta) {
  const out = new Set();
  for (const i of set) out.add(i >= from ? i + delta : i);
  return out;
}

export { isEmpty };
