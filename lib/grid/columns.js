/**
 * Column definitions for the grid, built from the same `columns` settings
 * DataHarmonizer passes to Handsontable (type 'key-value-list' | 'autocomplete'
 * | 'dh.date' | 'dh.datetime' | 'dh.time', source [{_id, label, depth}]).
 */

export const MULTIVALUED_DELIMITER = ';';

export function splitMulti(value) {
  if (value === null || value === undefined || value === '') return [];
  return String(value)
    .split(MULTIVALUED_DELIMITER)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function joinMulti(values) {
  return values.length ? values.join(MULTIVALUED_DELIMITER + ' ') : null;
}

/* ---- tiny date-fns style formatter for the tokens DataHarmonizer uses ---- */

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function formatDate(d, fmt) {
  const h12 = d.getHours() % 12 || 12;
  return fmt.replace(/yyyy|MM|dd|HH|hh|mm|ss|aa/g, (t) =>
    ({
      yyyy: pad(d.getFullYear(), 4),
      MM: pad(d.getMonth() + 1),
      dd: pad(d.getDate()),
      HH: pad(d.getHours()),
      hh: pad(h12),
      mm: pad(d.getMinutes()),
      ss: pad(d.getSeconds()),
      aa: d.getHours() < 12 ? 'AM' : 'PM',
    })[t]
  );
}

/** Parse a string written in `fmt`; returns a Date or null. */
export function parseDate(str, fmt) {
  if (!str) return null;
  const parts = [];
  const re = fmt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/yyyy|MM|dd|HH|hh|mm|ss|aa/g, (t) => {
    parts.push(t);
    return t === 'aa' ? '([AaPp][Mm])' : t === 'yyyy' ? '(\\d{4})' : '(\\d{1,2})';
  });
  const m = new RegExp('^' + re + '$').exec(String(str).trim());
  if (!m) return null;
  const v = { yyyy: 1970, MM: 1, dd: 1, HH: 0, hh: null, mm: 0, ss: 0, aa: null };
  parts.forEach((p, i) => (v[p] = p === 'aa' ? m[i + 1].toUpperCase() : Number(m[i + 1])));
  let hours = v.HH;
  if (v.hh !== null) hours = (v.hh % 12) + (v.aa === 'PM' ? 12 : 0);
  const d = new Date(v.yyyy, v.MM - 1, v.dd, hours, v.mm, v.ss);
  if (d.getMonth() !== v.MM - 1 || d.getDate() !== v.dd) return null; // 2023-02-31
  return d;
}

/* Native <input> value formats */
export const NATIVE = {
  date: { type: 'date', fmt: 'yyyy-MM-dd' },
  datetime: { type: 'datetime-local', fmt: null }, // 'yyyy-MM-ddTHH:mm', built in toNative
  time: { type: 'time', fmt: 'HH:mm' },
};

export function toNative(value, kind, fmt) {
  const d = parseDate(value, fmt);
  if (!d) return '';
  if (kind === 'datetime') return formatDate(d, 'yyyy-MM-dd') + 'T' + formatDate(d, 'HH:mm');
  return formatDate(d, NATIVE[kind].fmt);
}

export function fromNative(nativeValue, kind, fmt) {
  if (!nativeValue) return null;
  let d;
  if (kind === 'date') d = parseDate(nativeValue, 'yyyy-MM-dd');
  else if (kind === 'time') d = parseDate(nativeValue, 'HH:mm');
  else {
    const [date, time] = nativeValue.split('T');
    d = parseDate(`${date} ${time}`, 'yyyy-MM-dd HH:mm');
  }
  return d ? formatDate(d, fmt) : null;
}

/** LinkML/XSD number types: these keep the one-line editor. */
const NUMERIC = new Set(['xsd:integer', 'xsd:int', 'xsd:long', 'xsd:short', 'xsd:decimal', 'xsd:float', 'xsd:double', 'xsd:nonNegativeInteger', 'xsd:positiveInteger', 'xsd:nonPositiveInteger', 'xsd:negativeInteger', 'xsd:unsignedInt', 'integer', 'decimal', 'float', 'double']);

/**
 * Normalise one Handsontable-style column setting into a grid column.
 * Keeps everything DataHarmonizer put on it, adds editor kind and label lookup.
 */
export function makeColumn(col, index, defaults = {}) {
  const out = { ...col, index };
  const source = Array.isArray(col.source) ? col.source : null;
  if (source) {
    // Menu name headings (isGroupHeader) are shown in the list but are not choices.
    const choices = source.filter((o) => !o.isGroupHeader);
    const byId = new Map(choices.map((o) => [o._id, o]));
    const byLabel = new Map(choices.map((o) => [String(o.label).toLowerCase(), o]));
    out.optionById = byId;
    // Accept either the stored value or its label (case-insensitive) when pasting/typing.
    out.resolve = (text) => {
      if (text === null || text === undefined || text === '') return null;
      const t = String(text).trim();
      if (byId.has(t)) return t;
      const hit = byLabel.get(t.toLowerCase());
      return hit ? hit._id : t; // unknown text is kept; DataHarmonizer's validator flags it
    };
  }
  if (col.type === 'dh.date' || col.type === 'dh.datetime' || col.type === 'dh.time') {
    out.editor = col.type.slice(3); // date | datetime | time
    out.format =
      col.flatpickrConfig?.dateFormat ||
      { date: defaults.dateFormat, datetime: defaults.datetimeFormat, time: defaults.timeFormat }[out.editor];
  } else if (source && (col.type === 'autocomplete' || col.multivalued)) {
    out.editor = 'multi';
  } else if (source) {
    out.editor = 'select';
  } else if (col.type === 'numeric' || NUMERIC.has(col.datatype) || col.type === 'text') {
    out.editor = 'text'; // one-line box for numbers, or when asked for
  } else {
    out.editor = 'longtext'; // free text: multi-line box
  }
  if (source) {
    if (out.editor === 'multi') {
      out.labelOf = (v) =>
        splitMulti(v)
          .map((x) => byIdLabel(out, x))
          .join(MULTIVALUED_DELIMITER + ' ');
    } else {
      out.labelOf = (v) => byIdLabel(out, v);
    }
  }
  return out;
}

function byIdLabel(col, v) {
  if (v === null || v === undefined) return '';
  return col.optionById.get(v)?.label ?? String(v);
}

export function displayValue(col, v) {
  if (v === null || v === undefined) return '';
  return col.labelOf ? col.labelOf(v) : String(v);
}
