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
    this.hiddenCols = new Set();
    this.sort = null; // {col, dir: 1 | -1}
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
    if (structural) this._view = null;
    if (this.batchDepth > 0) {
      this.pendingNotify = true;
      return;
    }
    this._version = (this._version || 0) + 1;
    for (const fn of this.listeners) fn();
  }

  batch(fn) {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.pendingNotify) {
        this.pendingNotify = false;
        this.notify();
      }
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
      applied.push([r, c, old, v]);
    }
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
    for (let i = 0; i < this.rows.length; i++) {
      if (del.has(i)) continue;
      if (this.hiddenRows.has(i)) hidden.add(rows.length);
      rows.push(this.rows[i]);
    }
    this.rows = rows;
    this.hiddenRows = hidden;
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
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return false;
    this.redoStack.push(op);
    if (op.type === 'cells') {
      for (const [r, c, old] of op.changes) if (this.rows[r]) this.rows[r][c] = old;
      this.notify(false);
      this.runHooks('afterChange', op.changes.map(([r, c, o, n]) => [r, c, n, o]), 'UndoRedo.undo');
    } else if (op.type === 'insert') {
      this.rows.splice(op.at, op.amount);
      this.hiddenRows = shiftSet(this.hiddenRows, op.at + op.amount, -op.amount);
      this.notify();
    } else if (op.type === 'remove') {
      this.restoreRows(op.removed);
      this.notify();
    }
    return true;
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return false;
    if (op.type === 'cells') {
      for (const [r, c, , v] of op.changes) if (this.rows[r]) this.rows[r][c] = v;
      this.undoStack.push(op);
      this.notify(false);
      this.runHooks('afterChange', op.changes, 'UndoRedo.redo');
    } else if (op.type === 'insert') {
      this.insertRows(op.at, op.amount, { record: false });
      this.undoStack.push(op);
    } else if (op.type === 'remove') {
      this.removeRows(op.removed.map((x) => x.at), { record: false });
      this.undoStack.push(op);
    }
    return true;
  }

  /* ---------------- view ---------------- */

  hideRows(indexes) {
    for (const i of indexes) this.hiddenRows.add(i);
    this.notify();
  }

  showRows(indexes) {
    for (const i of indexes) this.hiddenRows.delete(i);
    this.notify();
  }

  /** Replace the hidden set in one step (avoids show-all-then-hide flicker). */
  setHiddenRows(indexes) {
    this.hiddenRows = new Set(indexes);
    this.notify();
  }

  hideColumns(indexes) {
    for (const i of indexes) this.hiddenCols.add(i);
    this.notify();
  }

  showColumns(indexes) {
    for (const i of indexes) this.hiddenCols.delete(i);
    this.notify();
  }

  setSort(col, dir) {
    this.sort = col === null || col === undefined ? null : { col, dir };
    this.notify();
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
    let v = [];
    for (let i = 0; i < this.rows.length; i++) if (!this.hiddenRows.has(i)) v.push(i);
    if (this.sort) {
      const { col, dir } = this.sort;
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      // Work out each row's sort text once, rank the distinct texts with the
      // collator, then sort rows by integer rank (picklists have few texts).
      const filled = [];
      const blank = [];
      const text = new Array(this.rows.length);
      const distinct = new Set();
      for (const r of v) {
        if (this.isEmptyRow(r)) blank.push(r);
        else {
          filled.push(r);
          const k = this.sortKey(r, col);
          if (k !== null) {
            text[r] = String(k);
            distinct.add(text[r]);
          }
        }
      }
      const order = [...distinct].sort(collator.compare);
      const rankOf = new Map(order.map((t, i) => [t, i]));
      const rank = new Int32Array(this.rows.length).fill(-1);
      for (const r of filled) if (text[r] !== undefined) rank[r] = rankOf.get(text[r]);
      filled.sort((a, b) => {
        const ka = rank[a];
        const kb = rank[b];
        if (ka === kb) return a - b;
        if (ka < 0) return 1; // empty cells last in either direction
        if (kb < 0) return -1;
        return dir * (ka - kb);
      });
      v = filled.concat(blank);
    }
    this._view = v;
    return v;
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
