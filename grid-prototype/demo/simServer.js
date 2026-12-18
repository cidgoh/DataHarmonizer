import { matchCondition, cellItems } from '../../lib/grid/columns.js';

/**
 * A simulated database server for the demo: N records of one class, made up on
 * demand from each record's number, so a million rows cost no memory until
 * they are read. It answers the PagedModel source interface with a delay, the
 * way an HTTP API in front of a database would:
 *   count({ sort, filter }), fetch(start, end, { sort, filter }), save(changes),
 *   key(row), search({ query, sort, filter, cols, limit }), distinct(col, { filter })
 * Edits are kept in an overlay by record key. Sorting builds an ORDER BY-style
 * index once per sort, and a filter (a WHERE clause from the column filter
 * menus or a parent key) builds the list of matching records once per sort and
 * filter; both are reused.
 */
export function makeSimServer({ columns, slots, total = 1_000_000, latency = 120, sample = [] }) {
  const edits = new Map(); // key -> Map(col -> value)
  const sortCache = new Map(); // "col:dir" -> Int32Array of record numbers
  const filterCache = new Map(); // sort + filter -> Int32Array of matching record numbers, in order
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const pad = (n, w) => String(n).padStart(w, '0');
  const hash = (a, b) => {
    let h = (a * 2654435761) ^ (b * 40503);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
  };
  const day0 = Date.UTC(2015, 0, 1);

  const keyOf = (i) => `SIM-${pad(i + 1, 7)}`;
  const renamed = new Map(); // current key -> original key, for records whose key was edited
  const original = (key) => renamed.get(key) ?? key;
  /** True if some record other than `orig` has this key now (a database's UNIQUE constraint). */
  function keyTaken(value, orig) {
    if (renamed.has(value)) return renamed.get(value) !== orig;
    const m = /^SIM-(\d{7})$/.exec(value);
    if (!m) return false;
    const i = Number(m[1]) - 1;
    return i >= 0 && i < total && value !== orig && !edits.get(value)?.has(0);
  }

  /** One cell of record i, as stored (picklists hold the value, not the label). */
  function cell(i, c) {
    const over = edits.get(keyOf(i));
    if (over?.has(c)) return over.get(c);
    if (c === 0) return keyOf(i);
    const col = columns[c];
    const h = hash(i, c);
    if (col.source?.length && !col.multivalued) {
      return h % 4 === 0 ? null : col.source[h % col.source.length]._id; // most picklists filled
    }
    if (col.type === 'dh.date') {
      const d = new Date(day0 + (h % 3650) * 86400000);
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
    }
    const dt = slots[c]?.datatype;
    if (dt === 'xsd:integer') return String(h % 120);
    if (dt === 'xsd:decimal') return ((h % 10000) / 100).toFixed(2);
    return sample.length ? (sample[i % sample.length][c] ?? null) : null;
  }

  const makeRecord = (i) => columns.map((_, c) => cell(i, c));

  function sortText(i, col) {
    const v = cell(i, col);
    if (v === null || v === undefined || v === '') return null;
    const c = columns[col];
    return c.labelOf ? c.labelOf(v) : String(v);
  }

  function order(sort) {
    if (!sort) return null;
    const id = `${sort.col}:${sort.dir}`;
    if (sortCache.has(id)) return sortCache.get(id);
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const text = new Array(total);
    const distinct = new Set();
    for (let i = 0; i < total; i++) {
      text[i] = sortText(i, sort.col);
      if (text[i] !== null) distinct.add(text[i]);
    }
    const rankOf = new Map([...distinct].sort(collator.compare).map((t, k) => [t, k]));
    const rank = new Int32Array(total);
    for (let i = 0; i < total; i++) rank[i] = text[i] === null ? -1 : rankOf.get(text[i]);
    const idx = new Int32Array(total);
    for (let i = 0; i < total; i++) idx[i] = i;
    idx.sort((a, b) => {
      const ka = rank[a];
      const kb = rank[b];
      if (ka === kb) return a - b;
      if (ka < 0) return 1; // empty values last
      if (kb < 0) return -1;
      return sort.dir * (ka - kb);
    });
    sortCache.set(id, idx);
    return idx;
  }

  const isEmpty = (v) => v === null || v === undefined || v === '';
  const multiCols = new Set(columns.map((c, i) => (c.multivalued || c.type === 'autocomplete' ? i : -1)));
  const multi = { editor: 'multi' };
  // A database would compare stored values only; so does this server.
  const matches = (i, { col, op = 'eq', value }) => {
    const v = cell(i, col);
    if (op === 'eq' && value !== null) return v === value || (!isEmpty(v) && String(v).toLowerCase() === String(value).toLowerCase());
    return matchCondition(multiCols.has(col) ? multi : null, v, op, value);
  };

  /** Record numbers in position order for this sort and filter, or null for 0..total-1. */
  function positions(sort, filter) {
    const idx = order(sort);
    if (!filter?.length) return idx;
    const id = JSON.stringify([sort ?? null, filter]);
    if (filterCache.has(id)) return filterCache.get(id);
    const out = [];
    for (let p = 0; p < total; p++) {
      const i = idx ? idx[p] : p;
      if (filter.every((f) => matches(i, f))) out.push(i);
    }
    const arr = Int32Array.from(out);
    filterCache.set(id, arr);
    return arr;
  }
  const size = (sort, filter) => (filter?.length ? positions(sort, filter).length : total);

  return {
    total,
    stats: { fetches: 0, rowsSent: 0, saves: 0 },
    key: (row) => row[0],
    async count({ sort, filter } = {}) {
      await wait(latency);
      return size(sort, filter); // builds the index now, as a database would plan the query
    },
    async fetch(start, end, { sort, filter } = {}) {
      await wait(latency);
      const idx = positions(sort, filter);
      const rows = [];
      for (let p = start; p < end; p++) rows.push(makeRecord(idx ? idx[p] : p));
      this.stats.fetches++;
      this.stats.rowsSent += rows.length;
      return rows;
    },
    /** A column's stored values and how many matching records hold each (SELECT DISTINCT … GROUP BY). */
    async distinct(col, { filter } = {}) {
      await wait(latency);
      const idx = positions(null, filter);
      const n = size(null, filter);
      const counts = new Map();
      for (let p = 0; p < n; p++) {
        const items = cellItems(multiCols.has(col) ? multi : null, cell(idx ? idx[p] : p, col));
        if (!items.length) items.push('');
        for (const it of new Set(items)) counts.set(it, (counts.get(it) || 0) + 1);
      }
      return [...counts].map(([value, count]) => ({ value, count }));
    },
    /** Matches in the current order, stopping at `limit` (a database would use an index). */
    async search({ query, sort, filter, cols, limit = 1000 }) {
      await wait(latency);
      this.stats.searches = (this.stats.searches || 0) + 1;
      const needle = String(query).toLowerCase();
      const idx = positions(sort, filter);
      const n = size(sort, filter);
      const hits = [];
      const memo = cols.map(() => new Map()); // a database would use a text index instead
      const test = (k, c, v) => {
        let hit = memo[k].get(v);
        if (hit === undefined) {
          const shown = columns[c].labelOf ? columns[c].labelOf(v) : null;
          hit = String(v).toLowerCase().includes(needle) || (!!shown && shown.toLowerCase().includes(needle));
          if (memo[k].size < 100000) memo[k].set(v, hit);
        }
        return hit;
      };
      for (let p = 0; p < n; p++) {
        const i = idx ? idx[p] : p;
        for (let k = 0; k < cols.length; k++) {
          const c = cols[k];
          const v = cell(i, c);
          if (v === null || v === undefined || v === '') continue;
          if (test(k, c, v)) {
            if (hits.length === limit) return { hits, more: true };
            hits.push({ pos: p, col: c, key: keyOf(i), data: v });
          }
        }
      }
      return { hits, more: false };
    },
    async save(changes) {
      await wait(latency);
      // The key column is unique: refuse the whole save, as a database transaction would.
      for (const { key, col, value } of changes) {
        if (col === 0 && (value === null || value === '' || keyTaken(value, original(key)))) {
          throw new Error(value ? `duplicate key ${value}` : 'the key cannot be empty');
        }
      }
      for (const { key, col, value } of changes) {
        const orig = original(key);
        if (!edits.has(orig)) edits.set(orig, new Map());
        edits.get(orig).set(col, value);
        if (col === 0) {
          renamed.delete(key);
          if (value !== orig) renamed.set(value, orig);
        }
      }
      // An edit can change sort order; a real server would do the same.
      for (const id of [...sortCache.keys()]) if (changes.some((ch) => id.startsWith(ch.col + ':'))) sortCache.delete(id);
      filterCache.clear(); // an edit can move a record in or out of a filter
      this.stats.saves++;
    },
  };
}
