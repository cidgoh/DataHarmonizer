/**
 * A simulated database server for the demo: N records of one class, made up on
 * demand from each record's number, so a million rows cost no memory until
 * they are read. It answers the PagedModel source interface with a delay, the
 * way an HTTP API in front of a database would:
 *   count({ sort }), fetch(start, end, { sort }), save(changes), key(row)
 * Edits are kept in an overlay by record key. Sorting builds an ORDER BY-style
 * index once per sort and reuses it.
 */
export function makeSimServer({ columns, slots, total = 1_000_000, latency = 120, sample = [] }) {
  const edits = new Map(); // key -> Map(col -> value)
  const sortCache = new Map(); // "col:dir" -> Int32Array of record numbers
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

  return {
    total,
    stats: { fetches: 0, rowsSent: 0, saves: 0 },
    key: (row) => row[0],
    async count({ sort } = {}) {
      await wait(latency);
      order(sort); // build the index now, as a database would plan the query
      return total;
    },
    async fetch(start, end, { sort } = {}) {
      await wait(latency);
      const idx = order(sort);
      const rows = [];
      for (let p = start; p < end; p++) rows.push(makeRecord(idx ? idx[p] : p));
      this.stats.fetches++;
      this.stats.rowsSent += rows.length;
      return rows;
    },
    /** Matches in the current order, stopping at `limit` (a database would use an index). */
    async search({ query, sort, cols, limit = 1000 }) {
      await wait(latency);
      this.stats.searches = (this.stats.searches || 0) + 1;
      const needle = String(query).toLowerCase();
      const idx = order(sort);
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
      for (let p = 0; p < total; p++) {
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
      for (const { key, col, value } of changes) {
        if (!edits.has(key)) edits.set(key, new Map());
        edits.get(key).set(col, value);
      }
      // An edit can change sort order; a real server would do the same.
      for (const id of [...sortCache.keys()]) if (changes.some((ch) => id.startsWith(ch.col + ':'))) sortCache.delete(id);
      this.stats.saves++;
    },
  };
}
