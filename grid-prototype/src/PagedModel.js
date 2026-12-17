import { GridModel } from './GridModel.js';

/**
 * PagedModel: the grid's data model over a remote or very large row source.
 *
 * The grid only ever reads the rows on screen, so the model does not need
 * every row in memory. It knows the row count, fetches pages of rows as the
 * user scrolls near them, keeps a limited number of pages, and sends edits
 * back to the source. Scrolling stays smooth: rows that have not arrived yet
 * show as empty and fill in when their page lands.
 *
 * A source is any object with:
 *   count({ sort, filter })         -> Promise<number>
 *   fetch(start, end, { sort, filter }) -> Promise<row arrays for positions start..end-1>
 *   save(changes)                   -> Promise, changes = [{ key, col, value, old }]
 *   key(row)                        -> the record's primary key (default: column 0)
 *   search({ query, sort, filter, cols, limit }) (optional)
 *                                   -> Promise<{ hits: [{ pos, col, key, data }], more }>
 *                                      matches in the current order, at most `limit`
 *
 * In this mode a "physical row" is the row's position in the source's current
 * order. Sorting is done by the source (a database's ORDER BY). Hiding rows
 * becomes a source-side filter (a WHERE clause): `filter` is null or a list of
 * { col, value } conditions, all of which a record must meet, where a null
 * value matches an empty cell. Edits are tied to records by key, not by
 * position.
 */
export class PagedModel extends GridModel {
  constructor({ columns = [], source, pageSize = 200, maxPages = 50 } = {}) {
    super({ columns });
    this.source = source;
    this.pageSize = pageSize;
    this.maxPages = maxPages;
    this.pages = new Map(); // page number -> last use time
    this.loading = new Set();
    this.generation = 0; // bumps on each refresh, so late pages from an old query are dropped
    this.total = 0;
    this.status = 'idle';
    this.saving = 0;
    this.filter = null;
  }

  /**
   * Show only records whose cells equal the given values, e.g. a child table's
   * rows for one parent key (DataHarmonizer's crudFilterByForeignKey()).
   * null or [] shows every record again.
   */
  setFilter(conditions) {
    this.filter = conditions?.length ? conditions.map(({ col, value }) => ({ col, value: value ?? null })) : null;
    return this.refresh();
  }

  /** Read the row count again and drop every cached page (after a sort or filter change). */
  async refresh() {
    const gen = ++this.generation;
    this.status = 'counting';
    this.notify(false);
    const total = await this.source.count({ sort: this.sort, filter: this.filter });
    if (gen !== this.generation) return;
    this.total = total;
    this.rows = new Array(total);
    this.pages.clear();
    this.loading.clear();
    this.status = 'ready';
    this.notify();
    // Positions change with the order, so ask the source for the matches again.
    if (this._search?.query) this.runSearch();
  }

  /* ---------- search, done by the source ---------- */

  search(query, { match, allColumns = false, limit = 1000 } = {}) {
    const q = String(query ?? '').trim();
    this._search = { query: q, match, allColumns, limit };
    this._searchHits = null;
    if (!q) {
      this.notify(false);
      return Promise.resolve([]);
    }
    return this.runSearch();
  }

  runSearch() {
    const s = this._search;
    if (!this.source.search) {
      console.warn('PagedModel: this source has no search()');
      return Promise.resolve([]);
    }
    const gen = this.generation;
    const ticket = (this._searchTicket = (this._searchTicket || 0) + 1);
    this.searching = true;
    this.notify(false);
    const cols = s.allColumns ? [...Array(this.colCount).keys()] : this.visibleColumns();
    return this.source.search({ query: s.query, sort: this.sort, filter: this.filter, cols, limit: s.limit }).then(({ hits, more }) => {
      if (gen !== this.generation || ticket !== this._searchTicket || s !== this._search) return this.searchResults();
      const n = this.colCount;
      const list = hits.map((h) => ({ row: h.pos, col: h.col, data: h.data, key: h.key }));
      this._searchHits = { list, set: new Map(list.map((e) => [e.row * n + e.col, e])), sorted: true, more: !!more };
      this.searching = false;
      this.notify(false);
      return list;
    });
  }

  /** Server results; if they were dropped (columns shown or hidden), ask again. */
  searchResults() {
    if (!this._search?.query) return [];
    if (!this._searchHits) {
      if (!this.searching) this.runSearch();
      return [];
    }
    return super.searchResults();
  }

  /** True when the source stopped at its limit, so more matches exist further on. */
  get searchCapped() {
    return !!this._searchHits?.more;
  }

  ensureSpareRows() {} // no blank rows are added to a remote table
  countEmptyRows() {
    return 0;
  }
  isEmptyRow(row) {
    const r = this.rows[row];
    return !!r && r.every((v) => v === null || v === undefined || v === '');
  }

  get(row, col) {
    const r = this.rows[row];
    if (!r) {
      this.request(row);
      return null;
    }
    this.pages.set(Math.floor(row / this.pageSize), Date.now());
    return r[col] ?? null;
  }

  getRow(row) {
    const r = this.rows[row];
    if (!r) this.request(row);
    return r ? [...r] : new Array(this.colCount).fill(null);
  }

  isLoaded(row) {
    return !!this.rows[row];
  }

  request(row) {
    if (row < 0 || row >= this.total) return;
    const page = Math.floor(row / this.pageSize);
    if (this.pages.has(page) || this.loading.has(page)) return;
    this.loading.add(page);
    const gen = this.generation;
    const start = page * this.pageSize;
    const end = Math.min(this.total, start + this.pageSize);
    // Fetch after the current render, so a fast scroll asks only for pages it stops on.
    Promise.resolve()
      .then(() => this.source.fetch(start, end, { sort: this.sort, filter: this.filter }))
      .then((rows) => {
        if (gen !== this.generation) return;
        this.loading.delete(page);
        rows.forEach((r, i) => (this.rows[start + i] = r));
        this.pages.set(page, Date.now());
        this.evict();
        this.notify(false);
      })
      .catch((err) => {
        this.loading.delete(page);
        console.error('page fetch failed', start, end, err);
      });
  }

  /** Keep at most maxPages pages, dropping the least recently used ones. */
  evict() {
    if (this.pages.size <= this.maxPages) return;
    const byAge = [...this.pages.entries()].sort((a, b) => a[1] - b[1]);
    for (const [page] of byAge.slice(0, this.pages.size - this.maxPages)) {
      const start = page * this.pageSize;
      const end = Math.min(this.total, start + this.pageSize);
      for (let i = start; i < end; i++) this.rows[i] = undefined;
      this.pages.delete(page);
    }
  }

  view() {
    if (this._view && this._view.length === this.total) return this._view;
    // Positions 0..total-1: the source already applied sort and filter.
    const v = new Int32Array(this.total);
    for (let i = 0; i < v.length; i++) v[i] = i;
    this._view = v;
    return v;
  }

  setSort(col, dir) {
    this.sort = col === null || col === undefined ? null : { col, dir };
    return this.refresh();
  }

  /** Edits apply locally at once, then go to the source by record key. */
  setCells(input, source = 'edit', opts = {}) {
    const loaded = input.filter(([r]) => this.rows[r]);
    const before = loaded.map(([r, c]) => [r, c, this.rows[r][c], this.keyOf(r)]);
    const changed = super.setCells(loaded, source, opts);
    if (changed) {
      this.push(
        before
          .filter(([r, c, old]) => this.rows[r][c] !== old)
          .map(([r, c, old, key]) => ({ key, col: c, value: this.rows[r][c], old }))
      );
    }
    return changed;
  }

  /** Undo and redo of cell edits are sent to the source too. */
  undo() {
    const op = this.undoStack.at(-1);
    const keys = op?.type === 'cells' ? op.changes.map(([r]) => this.keyOf(r)) : null;
    const done = super.undo();
    if (done && keys) this.push(op.changes.map(([r, c, oldV, newV], i) => ({ key: keys[i], col: c, value: oldV, old: newV })));
    return done;
  }

  redo() {
    const op = this.redoStack.at(-1);
    const keys = op?.type === 'cells' ? op.changes.map(([r]) => this.keyOf(r)) : null;
    const done = super.redo();
    if (done && keys) this.push(op.changes.map(([r, c, oldV, newV], i) => ({ key: keys[i], col: c, value: newV, old: oldV })));
    return done;
  }

  keyOf(r) {
    const row = this.rows[r];
    if (!row) return undefined;
    return this.source.key ? this.source.key(row) : row[0];
  }

  push(changes) {
    if (!changes.length) return;
    this.saving++;
    this.source
      .save(changes)
      .catch((err) => console.error('save failed', err))
      .finally(() => {
        this.saving--;
        this.notify(false);
      });
  }

  insertRows() {
    console.warn('PagedModel: inserting rows goes through the source in a later version');
  }
  removeRows() {
    console.warn('PagedModel: removing rows goes through the source in a later version');
  }
}
