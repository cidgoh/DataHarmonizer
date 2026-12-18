import HotShim from '../../lib/grid/HotShim.jsx';
import { makeValidator, validateRows } from './validator.js';
import { attachValidationTip } from './validationTip.js';
import '../../lib/grid/grid.css';
import './demo.css';
import influenza from './influenza.json';
import { makeSimServer } from './simServer.js';

/*
 * Demo: one DataHarmonizer class (Influenza) in one tab.
 * The settings below are built the same way DataHarmonizer.createHot() builds
 * them (getColumns(), getNestedHeaders(), afterRenderer, beforeChange...), and
 * the grid is created with `new HotShim(root, settings)` in place of
 * `new Handsontable(root, settings)`.
 */

const slots = [...influenza.slots];
const sections = influenza.sections.map((s) => ({ ...s, children: [...s.children] }));

// The Influenza class has no datetime or time slot, so two demo slots show those pickers.
slots.push(
  { name: 'demo_received_datetime', title: 'received date-time (demo)', section_title: 'Prototype extras', datatype: 'xsd:dateTime', sources: [], options: [], description: 'Demo only: shows the date-time picker.' },
  { name: 'demo_received_time', title: 'received time (demo)', section_title: 'Prototype extras', datatype: 'xsd:time', sources: [], options: [], description: 'Demo only: shows the time picker.' }
);
sections.push({ title: 'Prototype extras', children: ['demo_received_datetime', 'demo_received_time'] });

const settingsFormats = { dateFormat: 'yyyy-MM-dd', datetimeFormat: 'yyyy-MM-dd hh:mm aa', timeFormat: 'hh:mm aa' };

/* --- same as DataHarmonizer.updateSources(): a slot with several menus gets each
       menu's name as a heading that cannot be picked, above that menu's choices --- */
function updateSources(field) {
  const multi = field.sources.length > 1;
  const out = [];
  for (const menu of field.sources) {
    if (multi) out.push({ _id: '\x00' + menu, value: '\x00' + menu, label: influenza.menus?.[menu] || menu, depth: 0, optgroup: menu, isGroupHeader: true });
    for (const o of field.options) if (o.menu === menu) out.push({ ...o, optgroup: menu });
  }
  return out;
}

/* --- same shape as DataHarmonizer.getColumns() --- */
function getColumns() {
  return slots.map((field) => {
    const col = { name: field.name, datatype: field.datatype, required: field.required, recommended: field.recommended, description: field.description };
    col.source = null;
    if (field.sources?.length) {
      col.source = updateSources(field); // [{_id, label, depth}] as updateSources() makes
      col.type = field.multivalued ? 'autocomplete' : 'key-value-list';
      col.multivalued = field.multivalued;
    }
    if (field.datatype === 'xsd:date') {
      col.type = 'dh.date';
      col.flatpickrConfig = { dateFormat: settingsFormats.dateFormat, enableTime: false };
    } else if (field.datatype === 'xsd:dateTime') {
      col.type = 'dh.datetime';
      col.flatpickrConfig = { dateFormat: settingsFormats.datetimeFormat };
    } else if (field.datatype === 'xsd:time') {
      col.type = 'dh.time';
      col.flatpickrConfig = { dateFormat: settingsFormats.timeFormat };
    }
    // The header filter menu is off unless a column turns it on. In this demo
    // the picklist columns have it; DataHarmonizer can set it from the schema.
    if (col.source) col.filter = true;
    return col;
  });
}

/* --- same shape as DataHarmonizer.getNestedHeaders() --- */
function getNestedHeaders() {
  const rows = [[], []];
  const byName = new Map(slots.map((s) => [s.name, s]));
  for (const parent of sections) {
    rows[0].push({ label: `<h5>${parent.title}</h5>`, colspan: parent.children.length });
    for (const name of parent.children) {
      const child = byName.get(name);
      const required = child.required ? ' required' : '';
      const recommended = child.recommended ? ' recommended' : '';
      rows[1].push(`<div class="secondary-header-text${required}${recommended}">${child.title}</div>`);
    }
  }
  return rows;
}

/* --- validation: an outside function, as DataHarmonizer's Validator is (demo/validator.js).
       It reads the rows in scope and fills invalid_cells[row][col] by record row;
       the grid only colours those cells and steps through them like search hits. --- */
let invalid_cells = {};
let errorCells = []; // [{row, col, message}], physical rows
let validateScope = 'shown';
let validateRow = null;
function validate(hot, scope = validateScope) {
  validateScope = scope;
  validateRow ||= makeValidator(slots, hot.model.columns);
  const { invalid, cells } = validateRows(hot.rowsIn(scope), (r) => hot.getDataAtRow(r), validateRow);
  invalid_cells = invalid;
  errorCells = cells;
  lastErr = null;
  hot.render();
  showErrCount();
  updateTip?.();
  return Object.keys(invalid_cells).length;
}
let lastErr = null;
function showErrCount() {
  const el = document.getElementById('errcount');
  if (!el) return;
  const scope = $('vscope').value;
  const order = hot.model.cellOrder(errorCells, { byColumn: $('bycol').checked, scope });
  const hiddenNow = errorCells.length - hot.model.cellOrder(errorCells, { byColumn: $('bycol').checked }).length;
  if (!errorCells.length) {
    el.textContent = Object.keys(invalid_cells).length || lastValidated ? 'no problems' : '';
  } else {
    el.textContent = `${lastErr && lastErr.total === order.length ? lastErr.index + 1 + ' of ' : ''}${order.length.toLocaleString()} problem${order.length === 1 ? '' : 's'}` + (hiddenNow > 0 && scope === 'all' ? ` · ${hiddenNow.toLocaleString()} in hidden rows or columns` : '');
  }
  $('preverr').disabled = $('nexterr').disabled = order.length === 0;
}
let lastValidated = false;
let updateTip = null; // set once the grid exists

/* --- slot help, like DataHarmonizer.getComment() and #field-description-modal --- */
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
function getComment(field) {
  const parts = [];
  parts.push(`<p><b>Slot:</b> <code>${esc(field.name)}</code>` +
    (field.required ? '<span class="help-tag required">required</span>' : '') +
    (field.recommended ? '<span class="help-tag recommended">recommended</span>' : '') +
    (field.multivalued ? '<span class="help-tag">multiple values</span>' : '') + '</p>');
  if (field.description) parts.push(`<p><b>Description:</b> ${esc(field.description)}</p>`);
  if (field.comments?.length) parts.push(`<p><b>Guidance:</b> ${field.comments.map(esc).join('<br>')}</p>`);
  if (field.examples?.length) parts.push(`<p><b>Examples:</b> ${field.examples.map((e) => esc(e.value ?? e)).join(', ')}</p>`);
  if (field.datatype) parts.push(`<p><b>Value type:</b> <code>${esc(field.datatype)}</code></p>`);
  if (field.sources?.length) {
    // Menu names only: large menus belong in DataHarmonizer's Help > Reference guide, shown on demand.
    parts.push(`<p><b>Menu${field.sources.length > 1 ? 's' : ''}:</b> ${field.sources.map((m) => `<code>${esc(m)}</code>`).join(', ')}</p>`);
  }
  return parts.join('');
}
function showHelp(field) {
  const dlg = document.getElementById('help');
  document.getElementById('help-title').textContent = field.title || field.name;
  document.getElementById('help-body').innerHTML = getComment(field);
  if (!dlg.open) dlg.showModal();
}
document.getElementById('help-close').onclick = () => document.getElementById('help').close();
document.getElementById('help').addEventListener('click', (e) => {
  if (e.target.id === 'help') e.target.close(); // click on the backdrop
});

/* --- build the grid --- */
const log = document.getElementById('log');
const logLine = (t) => {
  const li = document.createElement('li');
  li.textContent = t;
  log.prepend(li);
  while (log.children.length > 40) log.lastChild.remove();
};

const hot = new HotShim(document.getElementById('grid'), {
  ...settingsFormats,
  data: influenza.data,
  nestedHeaders: getNestedHeaders(),
  columns: getColumns(),
  rowHeaders: true,
  fixedColumnsLeft: 1,
  colWidths: 180,
  minRows: 30,
  minSpareRows: 20,
  height: '100%',
  hiddenColumns: { columns: [] },
  hiddenRows: { rows: [] },
  contextMenu: ['row_above', 'row_below', 'remove_row'],
  beforeChange(changes, source) {
    // DataHarmonizer does key checks here and may cancel; this demo refuses
    // duplicate specimen IDs the same way (return false).
    if (this.model.source) return; // paged mode: the server enforces unique keys
    for (const ch of changes) {
      if (ch && ch[1] === 0 && ch[3]) {
        for (let r = 0; r < this.countRows(); r++) {
          if (r !== ch[0] && this.getDataAtCell(r, 0) === ch[3]) {
            logLine(`beforeChange (${source}) cancelled: duplicate specimen ID "${ch[3]}" on record ${r + 1}`);
            return false;
          }
        }
      }
    }
  },
  afterSaveRefused(changes, err) {
    logLine(`server refused the edit (${err.message}); ${changes.length} cell(s) put back`);
  },
  afterChange(changes, source) {
    if (!changes) return;
    logLine(`afterChange (${source}): ${changes.length} cell(s), first = record ${changes[0][0] + 1}, ${slots[changes[0][1]].name}: ${JSON.stringify(changes[0][2])} → ${JSON.stringify(changes[0][3])}`);
    if (lastValidated) validate(this);
  },
  afterSelection(row, col) {
    const slot = slots[col];
    const v = this.getDataAtCell(row, col);
    const column = this.model.columns[col];
    const label = column.labelOf ? column.labelOf(v) : v;
    document.getElementById('status').innerHTML =
      `<b>${slot.title}</b> <code>${slot.name}</code> · record ${row + 1} · stored value: <code>${v ?? ''}</code>` +
      (column.labelOf && label !== v ? ` · shown as: <code>${label}</code>` : '') +
      (invalid_cells[row]?.[col] ? ` · <span class="err">${invalid_cells[row][col]}</span>` : '');
  },
  afterGetColHeader(col, TH, level) {
    // Copied from DataHarmonizer.createHot(): tag the slot header cell.
    if (level !== 1 || col < 0) return;
    TH.classList.add('secondary-header-cell');
    const field = slots[col];
    if (field.title) TH.setAttribute('data-ref', field.title);
    if (field.recommended) TH.classList.add('recommended');
    else if (field.required) TH.classList.add('required');
  },
  afterOnCellMouseDown(event, coords) {
    // A click on a column title (row -1) opens the slot's help.
    if (coords.row === -1 && coords.col > -1) showHelp(slots[coords.col]);
  },
  afterRenderer(TD, row, col) {
    // Copied from DataHarmonizer.createHot()
    if (invalid_cells[row] && invalid_cells[row][col] !== undefined) {
      TD.classList.add(invalid_cells[row][col] === 'This field is required' ? 'empty-invalid-cell' : 'invalid-cell');
      TD.title = invalid_cells[row][col];
    } else TD.removeAttribute('title');
  },
});
window.hot = hot; // for poking at it from the console

/* --- toolbar --- */
const $ = (id) => document.getElementById(id);
const counts = () => {
  const m = hot.model;
  if (m.source) {
    const st = m.source.stats;
    $('counts').textContent =
      m.status === 'counting'
        ? 'server is sorting…'
        : `${m.total.toLocaleString()} records on the server · ${m.pages.size} pages in memory (${m.pageSize} rows each) · ${st.fetches} page requests · ${m.saving ? 'saving…' : st.saves + ' saves'}`;
    return;
  }
  const n = hot.countRows() - hot.countEmptyRows();
  $('counts').textContent = `${n} records · ${hot.countVisibleRows()} rows shown · ${hot.countCols() - hot.getPlugin('hiddenColumns').getHiddenColumns().length} of ${hot.countCols()} columns`;
};
hot.subscribe(counts);
counts();
hot.addHook('afterFilter', (conds) =>
  logLine(conds.length ? `filtered on ${conds.map((c) => slots[c.column].name).join(', ')}: ${hot.countVisibleRows().toLocaleString()} rows shown` : 'filters cleared')
);

$('validate').onclick = () => {
  const scope = $('vscope').value;
  const t0 = performance.now();
  lastValidated = true;
  const n = validate(hot, scope);
  logLine(`validate (${scope === 'all' ? 'all records' : 'shown rows'}): ${n} record(s), ${errorCells.length} cell(s) with problems (${Math.round(performance.now() - t0)} ms)`);
};
// < and > step through the problems with the same code as search's < and >.
// With "all records", a problem in a hidden row or column is revealed first.
const stepErr = (dir) => {
  lastErr = hot.stepThrough(errorCells, dir, { byColumn: $('bycol').checked, scope: $('vscope').value, smooth: $('smooth').checked });
  showErrCount();
};
$('nexterr').onclick = () => stepErr(1);
$('preverr').onclick = () => stepErr(-1);
$('vscope').onchange = () => {
  lastErr = null;
  if (lastValidated) validate(hot, $('vscope').value);
};

$('big').onclick = () => {
  const base = influenza.data;
  const rows = [];
  for (let i = 0; i < 5000; i++) {
    const r = [...base[i % base.length]];
    r[0] = `prov_flu_${String(i + 1).padStart(5, '0')}`;
    rows.push(r);
  }
  const t0 = performance.now();
  invalid_cells = {};
  updateTip?.();
  errorCells = [];
  lastValidated = false;
  hot.loadData(rows);
  requestAnimationFrame(() => logLine(`loaded 5,000 records × ${slots.length} columns in ${Math.round(performance.now() - t0)} ms`));
};
$('sample').onclick = () => {
  invalid_cells = {};
  updateTip?.();
  errorCells = [];
  lastValidated = false;
  hot.loadData(influenza.data);
};

// Row visibility, as DataHarmonizer.changeRowVisibility() does it, but in one step.
$('rows').onchange = async (e) => {
  const mode = e.target.value;
  if (hot.model.source) {
    // Paged mode: only "all rows" applies here (validation is not run on the server).
    if (mode === 'all' && hot.model.filter) {
      const filters = hot.getPlugin('filters');
      filters.clearConditions();
      await filters.filter();
      logLine(`server: showing all ${hot.model.total.toLocaleString()} records`);
      if ($('search').value.trim()) runSearch();
    }
    return;
  }
  const all = [...Array(hot.countSourceRows()).keys()];
  const empty = all.filter((r) => hot.isEmptyRow(r));
  const invalid = new Set(Object.keys(invalid_cells).map(Number));
  let hidden = [];
  if (mode === 'valid') hidden = [...invalid, ...empty];
  if (mode === 'invalid') hidden = all.filter((r) => !invalid.has(r));
  hot.getPlugin('hiddenRows').setHiddenRows(hidden);
};

// Like AppContext.crudFilterByForeignKey(): show only rows whose key matches the focused row.
// Local rows: hide the others, as DataHarmonizer does. Simulated server: the same
// condition goes to the server through the filters plugin, as a WHERE clause.
$('bykey').onclick = async () => {
  const sel = hot.getSelectedLast();
  if (!sel) return logLine('select a cell first');
  const [row, col] = sel;
  const value = hot.getDataAtCell(row, col);
  const label = hot.model.columns[col]?.labelOf?.(value) ?? value;
  if (hot.model.source) {
    const filters = hot.getPlugin('filters');
    filters.clearConditions();
    filters.addCondition(col, 'eq', [value]);
    const t0 = performance.now();
    await filters.filter();
    $('rows').value = 'key';
    hot.selectCell(0, col);
    logLine(`server: showing records where ${slots[col].name} = ${JSON.stringify(label)} (${hot.model.total.toLocaleString()} of 1,000,000, ${Math.round(performance.now() - t0)} ms)`);
    if ($('search').value.trim()) runSearch();
    return;
  }
  const hidden = [...Array(hot.countSourceRows()).keys()].filter((r) => hot.getDataAtCell(r, col) !== value);
  hot.getPlugin('hiddenRows').setHiddenRows(hidden);
  $('rows').value = 'key';
  logLine(`showing rows where ${slots[col].name} = ${JSON.stringify(label)} (${hot.countVisibleRows()} rows)`);
};

// Column visibility, as DataHarmonizer._updateVisibility() does it, but sections
// can be combined: a column shows when it passes the kind (all, required, or
// required and recommended) and belongs to one of the ticked sections (no
// ticks means every section). The first column always shows.
const sectionBoxes = $('sectionboxes');
for (const s of sections) {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = s.title;
  label.append(box, ' ' + s.title);
  sectionBoxes.append(label);
}
function columnChoice() {
  const kind = document.querySelector('input[name="colkind"]:checked').value;
  const ticked = [...sectionBoxes.querySelectorAll('input:checked')].map((b) => b.value);
  return { kind, ticked };
}
function applyColumns() {
  const { kind, ticked } = columnChoice();
  const inSection = new Set(ticked);
  const show = (f, i) =>
    i === 0 ||
    ((kind === 'all' || f.required || (kind === 'recommended' && f.recommended)) && (!ticked.length || inSection.has(f.section_title)));
  const plugin = hot.getPlugin('hiddenColumns');
  plugin.showColumns(plugin.getHiddenColumns());
  plugin.hideColumns(slots.map((f, i) => (show(f, i) ? -1 : i)).filter((i) => i >= 0));
  const kindText = { all: 'All columns', required: 'Required', recommended: 'Required and recommended' }[kind];
  $('colssummary').textContent =
    !ticked.length ? kindText : `${kind === 'all' ? '' : kindText + ', '}${ticked.length === 1 ? ticked[0] : ticked.length + ' sections'}`;
}
function resetColumnChoice() {
  document.querySelector('input[name="colkind"][value="all"]').checked = true;
  sectionBoxes.querySelectorAll('input').forEach((b) => (b.checked = false));
  $('colssummary').textContent = 'All columns';
}
$('colsmenu').addEventListener('change', applyColumns);
$('allsections').onclick = () => {
  sectionBoxes.querySelectorAll('input').forEach((b) => (b.checked = false));
  applyColumns();
};
document.addEventListener('mousedown', (e) => {
  if (!$('colsmenu').contains(e.target)) $('colsmenu').open = false;
});

$('undo').onclick = () => hot.undo();
$('redo').onclick = () => hot.redo();
$('unsort').onclick = () => hot.getPlugin('columnSorting').clearSort();

/* --- search: matches on the raw rows, < and > step through what is shown --- */
const searchPlugin = () => hot.getPlugin('search');
let lastHit = null;
function showHitCount() {
  const m = hot.model;
  const q = $('search').value.trim();
  if (!q) {
    $('hitcount').textContent = '';
    $('prevhit').disabled = $('nexthit').disabled = true;
    return;
  }
  if (m.searching) {
    $('hitcount').textContent = 'searching…';
    return;
  }
  const all = m.searchResults();
  const shown = m.searchOrder({ byColumn: $('bycol').checked });
  const hidden = all.length - shown.length;
  const more = m.searchCapped ? '+' : '';
  let text = shown.length ? `${lastHit && lastHit.total === shown.length ? lastHit.index + 1 + ' of ' : ''}${shown.length.toLocaleString()}${more} match${shown.length === 1 && !more ? '' : 'es'}` : 'no matches';
  if (hidden > 0) text += ` · ${hidden.toLocaleString()} in hidden rows or columns`;
  $('hitcount').textContent = text;
  $('prevhit').disabled = $('nexthit').disabled = shown.length === 0;
}
let searchTimer = null;
function runSearch() {
  const q = $('search').value;
  lastHit = null;
  const res = searchPlugin().query(q);
  const t0 = performance.now();
  Promise.resolve(res).then((list) => {
    if (q.trim()) logLine(`search "${q.trim()}": ${list.length.toLocaleString()}${hot.model.searchCapped ? '+' : ''} matching cells in ${searchPlugin().rows().length.toLocaleString()} records (${Math.round(performance.now() - t0)} ms)`);
    showHitCount();
  });
  showHitCount();
}
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, hot.model.source ? 400 : 150);
});
const step = (dir) => {
  const opts = { byColumn: $('bycol').checked, smooth: $('smooth').checked };
  lastHit = dir > 0 ? searchPlugin().next(opts) : searchPlugin().previous(opts);
  showHitCount();
};
$('search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  clearTimeout(searchTimer);
  if (searchPlugin().getQuery() !== $('search').value.trim()) runSearch();
  step(e.shiftKey ? -1 : 1);
});
$('nexthit').onclick = () => step(1);
$('prevhit').onclick = () => step(-1);
$('bycol').onchange = () => {
  lastHit = null;
  showHitCount();
};
hot.subscribe(showHitCount);
hot.subscribe(showErrCount);
// The selected cell's problem, shown just below it (or above when there is no room).
updateTip = attachValidationTip(hot, (row, col) => invalid_cells[row]?.[col]);

const slotList = $('slotlist');
for (const s of slots) slotList.append(new Option(s.title, s.title));
$('jumpto').onchange = (e) => {
  const name = e.target.value.trim().toLowerCase();
  if (!name) return;
  const i = slots.findIndex((s) => s.name === name || s.title.toLowerCase() === name) >= 0
    ? slots.findIndex((s) => s.name === name || s.title.toLowerCase() === name)
    : slots.findIndex((s) => s.title.toLowerCase().includes(name));
  if (i < 0) return logLine(`no slot matches "${name}"`);
  const plugin = hot.getPlugin('hiddenColumns');
  if (plugin.isHidden(i)) {
    plugin.showColumns(plugin.getHiddenColumns()); // as DataHarmonizer.scrollTo() does
    resetColumnChoice();
  }
  hot.selectCell(hot.getSelectedLast()?.[0] ?? 0, i);
  e.target.value = '';
};

// Paged mode: the grid reads a simulated million-record server page by page.
const localOnly = ['validate', 'vscope', 'preverr', 'nexterr', 'sample', 'big'];
const localRowModes = ['valid', 'invalid'];
$('server').onclick = async () => {
  if (hot.model.source) {
    await hot.setDataSource(null);
    invalid_cells = {};
    updateTip?.();
    errorCells = [];
    lastValidated = false;
    hot.loadData(influenza.data);
    $('server').textContent = 'Connect simulated server (1,000,000 records)';
    localOnly.forEach((id) => ($(id).disabled = false));
    localRowModes.forEach((v) => ($('rows').querySelector(`option[value="${v}"]`).disabled = false));
    $('rows').value = 'all';
    logLine('back to local rows');
    if ($('search').value.trim()) runSearch();
    return;
  }
  invalid_cells = {};
  updateTip?.();
  errorCells = [];
  lastValidated = false;
  const server = makeSimServer({ columns: hot.model.columns, slots, total: 1_000_000, latency: 150, sample: influenza.data });
  localOnly.forEach((id) => ($(id).disabled = true));
  localRowModes.forEach((v) => ($('rows').querySelector(`option[value="${v}"]`).disabled = true));
  $('rows').value = 'all';
  $('server').textContent = 'Back to local rows';
  const t0 = performance.now();
  await hot.setDataSource(server, { pageSize: 200, maxPages: 50 });
  logLine(`connected: ${server.total.toLocaleString()} records, first screen in ${Math.round(performance.now() - t0)} ms (150 ms simulated network delay per request)`);
  if ($('search').value.trim()) runSearch();
};
