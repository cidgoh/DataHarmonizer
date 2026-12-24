import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import FilterMenu from './FilterMenu.jsx';
import { EDITORS } from './editors.jsx';
import { displayValue, splitMulti, joinMulti, makeColumn } from './columns.js';

/** A cell whose cells() meta gives its own menu (source) edits with that menu. */
function editorColumn(col, meta, settings) {
  if (!Array.isArray(meta?.source) || meta.source === col.source) return col;
  return makeColumn({ ...col, source: meta.source }, col.index, settings);
}
import { parseTSV, toTSV } from './clipboard.js';

const ROW_H = 24;
const HEAD_H = [30, 26]; // section row, slot row
const ROW_HEADER_W = 52;
const SCROLLBAR_ROOM = 20;
const OVERSCAN = 8;
// Browsers cap an element's height (Firefox near 17.9 million px). Past this the
// scrollbar is scaled: one scroll pixel moves more than one pixel of rows.
const MAX_SCROLL_PX = 15_000_000;

/**
 * The view. Everything it shows comes from `hot` (the HotShim): hot.model for
 * data, hot.settings for columns/headers, hot.selection for the selection.
 * All row numbers here are physical (record) indexes; hot converts to
 * Handsontable's visual rows for outside code when asked to.
 */
export default function DHGrid({ hot }) {
  const model = hot.model;
  // Re-render on any model change or shim change (selection, settings, scroll requests).
  const version = useSyncExternalStore(
    useCallback((cb) => hot.subscribe(cb), [hot]),
    () => hot.version
  );

  const settings = hot.settings;
  const columns = model.columns;
  const view = model.view();
  const visCols = model.visibleColumns();
  // Physical row -> view position, as a typed array (cheap for a million rows).
  const viewPos = useMemo(() => {
    const pos = hot.model.viewIndex();
    return { get: (r) => (r >= 0 && r < pos.length && pos[r] >= 0 ? pos[r] : undefined) };
  }, [view]);
  const colPos = useMemo(() => new Map(visCols.map((c, i) => [c, i])), [visCols]);

  const scrollRef = useRef(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0, height: 600 });
  const scrollPosRef = useRef({ top: 0, left: 0 });
  const [editing, setEditingState] = useState(null); // {row, col, initial}
  // The open editor, readable at once: committing moves focus back to the grid,
  // which blurs the editor's input, and its onBlur must not save a second time
  // (with its stale text) before React has re-rendered.
  const editingRef = useRef(null);
  const setEditing = (e) => {
    editingRef.current = e;
    hot._editing = e; // getActiveEditor() sees it at once, before React re-renders
    setEditingState(e);
  };
  const [menu, setMenu] = useState(null); // {x, y}
  const [filterMenu, setFilterMenu] = useState(null); // {col, anchor: header cell's rect}
  const [widths, setWidths] = useState({});
  const dragRef = useRef(null);

  const colWidth = (c) =>
    widths[c] ?? columns[c]?.width ?? (Array.isArray(settings.colWidths) ? settings.colWidths[c] : settings.colWidths) ?? 200;
  hot._widths = widths;
  const frozenCount = settings.fixedColumnsLeft ?? 0;
  const frozen = visCols.filter((c) => c < frozenCount);
  const frozenLeft = useMemo(() => {
    const m = new Map();
    let x = settings.rowHeaders === false ? 0 : ROW_HEADER_W;
    for (const c of frozen) {
      m.set(c, x);
      x += colWidth(c);
    }
    m.set('end', x);
    return m;
  }, [frozen.join(','), widths, settings.colWidths]);
  const totalWidth =
    (settings.rowHeaders === false ? 0 : ROW_HEADER_W) + visCols.reduce((s, c) => s + colWidth(c), 0);
  const headTotal = (settings.nestedHeaders?.length > 1 ? HEAD_H[0] : 0) + HEAD_H[1];
  // Width the grid needs to show every column: room for a vertical scrollbar
  // and the border on top of the columns. A page that sizes the grid's element
  // with width: fit-content (as Handsontable allowed) gets this width.
  const contentWidth = totalWidth + SCROLLBAR_ROOM;
  hot._contentWidth = contentWidth;

  /* ---------- virtual window ---------- */
  const bodyH = Math.max(ROW_H, scroll.height - headTotal);
  const fullH = view.length * ROW_H;
  const spaceH = Math.min(fullH, MAX_SCROLL_PX);
  // Row pixels per scroll pixel (1 unless the table is taller than the cap).
  const ratio = fullH > MAX_SCROLL_PX ? (fullH - bodyH) / (MAX_SCROLL_PX - bodyH) : 1;
  const contentTop = scroll.top * ratio;
  const first = Math.max(0, Math.floor(contentTop / ROW_H) - OVERSCAN);
  const last = Math.min(view.length, Math.ceil((contentTop + scroll.height) / ROW_H) + OVERSCAN);
  const windowRows = Array.from(view.slice(first, last));
  const topSpace = Math.max(0, Math.round(scroll.top - (contentTop - first * ROW_H)));
  const bottomSpace = Math.max(0, spaceH - topSpace - (last - first) * ROW_H);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, height: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ---------- selection helpers (physical row/col in, view space for ranges) ---------- */
  const sel = hot.selection; // {anchor:{row,col}, focus:{row,col}} or null
  const range = useMemo(() => {
    if (!sel) return null;
    const r1 = viewPos.get(sel.anchor.row) ?? 0;
    const r2 = viewPos.get(sel.focus.row) ?? r1;
    const c1 = colPos.get(sel.anchor.col) ?? 0;
    const c2 = colPos.get(sel.focus.col) ?? c1;
    return { top: Math.min(r1, r2), bottom: Math.max(r1, r2), left: Math.min(c1, c2), right: Math.max(c1, c2) };
  }, [sel, viewPos, colPos]);
  const inRange = (vr, vc) =>
    range && vr >= range.top && vr <= range.bottom && vc >= range.left && vc <= range.right;

  const select = (anchor, focus = anchor, { scrollTo = true } = {}) => {
    hot.setSelection(anchor, focus);
    if (scrollTo) ensureVisible(focus.row, focus.col);
  };

  /**
   * Scroll so a cell shows. vertical: 'nearest' (default: move only as far as
   * needed), 'auto' (center the row when it is not fully shown), 'center',
   * 'top', 'bottom' or 'none'; horizontal the same with 'start' and 'end'.
   * behavior 'smooth' animates both directions together. Reads the model
   * afresh, so it works straight after rows or columns are shown or hidden.
   */
  const scrollCell = (row, col, { vertical = 'nearest', horizontal = 'nearest', behavior = 'auto' } = {}) => {
    const el = scrollRef.current;
    if (!el) return;
    let top = el.scrollTop;
    let left = el.scrollLeft;
    const pos = row === undefined || row === null ? null : hot.model.viewIndex();
    const vr = pos && row >= 0 && row < pos.length ? pos[row] : -1;
    if (vr >= 0 && vertical !== 'none') {
      const full = hot.model.view().length * ROW_H;
      const viewH = Math.max(ROW_H, el.clientHeight - headTotal);
      const r = full > MAX_SCROLL_PX ? (full - viewH) / (MAX_SCROLL_PX - viewH) : 1;
      const y = vr * ROW_H;
      const shown = el.scrollTop * r;
      const inView = y >= shown - 0.5 && y + ROW_H <= shown + viewH + 0.5;
      let mode = vertical;
      if (mode === 'auto') mode = inView ? null : 'center';
      else if (mode === 'nearest') mode = inView ? null : y < shown ? 'top' : 'bottom';
      let want = null;
      if (mode === 'top') want = y;
      else if (mode === 'bottom') want = y + ROW_H - viewH;
      else if (mode === 'center') want = y + ROW_H / 2 - viewH / 2;
      if (want !== null) top = Math.round(Math.max(0, Math.min(full - viewH, want)) / r);
    }
    const cols = hot.model.visibleColumns();
    if (col !== undefined && col !== null && col >= frozenCount && cols.includes(col) && horizontal !== 'none') {
      const head = settings.rowHeaders === false ? 0 : ROW_HEADER_W;
      let x = head;
      let fEnd = head;
      for (const c of cols) {
        if (c === col) break;
        x += colWidth(c);
        if (c < frozenCount) fEnd += colWidth(c);
      }
      const w = colWidth(col);
      const avail = el.clientWidth - fEnd;
      const total = cols.reduce((s, c) => s + colWidth(c), head);
      const inView = x >= el.scrollLeft + fEnd - 0.5 && x + w <= el.scrollLeft + el.clientWidth + 0.5;
      let mode = horizontal;
      if (mode === 'auto') mode = inView ? null : 'center';
      else if (mode === 'nearest') mode = inView ? null : x < el.scrollLeft + fEnd ? 'start' : 'end';
      if (mode && w >= avail) mode = 'start'; // too wide to center: show its left edge
      let want = null;
      if (mode === 'start') want = x - fEnd;
      else if (mode === 'end') want = x + w - el.clientWidth;
      else if (mode === 'center') want = x + w / 2 - fEnd - avail / 2;
      if (want !== null) left = Math.round(Math.max(0, Math.min(total - el.clientWidth, want)));
    }
    if (top === el.scrollTop && left === el.scrollLeft) return;
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') el.scrollTo({ top, left, behavior: 'smooth' });
    else {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  };
  hot._scrollCell = scrollCell;
  hot._resetWidths = () => setWidths({});
  const ensureVisible = (row, col) => scrollCell(row, col);

  // Scroll requests from hot.scrollViewportTo() / selectCell(), made again
  // once the grid has drawn any rows or columns they revealed.
  useLayoutEffect(() => {
    const req = hot.takeScrollRequest();
    if (req) scrollCell(req.row, req.col, req.opts);
  }, [version]);

  const moveFocus = (dr, dc, extend = false) => {
    if (!sel || view.length === 0) return;
    const vr = Math.max(0, Math.min(view.length - 1, (viewPos.get(sel.focus.row) ?? 0) + dr));
    const vc = Math.max(0, Math.min(visCols.length - 1, (colPos.get(sel.focus.col) ?? 0) + dc));
    const focus = { row: view[vr], col: visCols[vc] };
    select(extend ? sel.anchor : focus, focus);
  };

  /** Cells of the current range as [[row, col], ...] per view row. */
  const rangeCells = () => {
    if (!range) return [];
    const out = [];
    for (let vr = range.top; vr <= range.bottom; vr++) {
      const line = [];
      for (let vc = range.left; vc <= range.right; vc++) line.push([view[vr], visCols[vc]]);
      out.push(line);
    }
    return out;
  };

  /* ---------- editing ---------- */
  // Let the adapter report the open editor (getActiveEditor), and tell
  // outside code (such as a validation message) when an editor closes.
  const lastEditRef = useRef(null);
  useEffect(() => {
    hot._editing = editing;
    const was = lastEditRef.current;
    lastEditRef.current = editing;
    if (was && !editing) hot.model.runHooks('afterEditorClose', was.row, was.col);
  }, [editing]);

  const startEdit = (row, col, initial = null) => {
    if (hot._isReadOnly(row, col)) return;
    if (columns[col]?.editor === 'checkbox') {
      if (initial === null || initial === ' ') toggleCheck(row, col);
      return;
    }
    if (editingRef.current && editingRef.current.row === row && editingRef.current.col === col) return;
    // An outside editor (DataHarmonizer's selectize multi-select) may take over;
    // it gets the row as outside code numbers rows (visual in visual mode).
    if (hot.settings.externalEditor?.(hot._toV(row), col)) return;
    setEditing({ row, col, initial });
    hot.model.runHooks('afterBeginEditing', row, col);
  };
  const toggleCheck = (row, col) => {
    const c = columns[col];
    hot._setCells([[row, col, c.isChecked(model.get(row, col)) ? c.unchecked : c.checked]], 'edit');
  };
  // Handsontable's editor manager opens and closes editors through these.
  hot._openEditor = (row, col) => startEdit(row, col);
  hot._closeEditor = () => editingRef.current && cancel();

  const commit = (value, move) => {
    if (!editingRef.current) return;
    const { row, col } = editingRef.current;
    setEditing(null);
    // Enter on an untouched cell is no edit. Values loaded from a file can be
    // numbers or booleans while the editor gives text, so compare as text:
    // a stored 0 and a typed "0" are the same value.
    const old = model.get(row, col);
    const plain = (v) => v === null || v === undefined || typeof v !== 'object';
    const unchanged = plain(old) && plain(value) && String(old ?? '') === String(value ?? '');
    if (!unchanged) hot._setCells([[row, col, value]], 'edit');
    if (move) moveFocus(...{ down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1] }[move]);
    scrollRef.current?.focus({ preventScroll: true });
  };
  const cancel = () => {
    setEditing(null);
    scrollRef.current?.focus({ preventScroll: true });
  };

  const clearRange = (source = 'edit') => {
    const changes = rangeCells()
      .flat()
      .filter(([r, c]) => !hot._isReadOnly(r, c))
      .map(([r, c]) => [r, c, columns[c]?.editor === 'checkbox' ? columns[c].unchecked : null]);
    if (changes.length) hot._setCells(changes, source);
  };

  /* ---------- keyboard ---------- */
  const onKeyDown = (e) => {
    if (editing) return;
    // Handsontable hooks get the native event and may stop it with stopImmediatePropagation().
    if (hot._runEventHook('beforeKeyDown', e.nativeEvent) || e.defaultPrevented || e.nativeEvent.defaultPrevented) {
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && k.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? hot.redo() : hot.undo();
      return;
    }
    if (mod && k.toLowerCase() === 'y') {
      e.preventDefault();
      hot.redo();
      return;
    }
    if (mod && k.toLowerCase() === 'a') {
      e.preventDefault();
      if (view.length) select({ row: view[0], col: visCols[0] }, { row: view.at(-1), col: visCols.at(-1) }, { scrollTo: false });
      return;
    }
    if (!sel) return;
    const moves = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] };
    if (moves[k]) {
      e.preventDefault();
      const [dr, dc] = moves[k];
      const jump = mod ? 1e9 : 1;
      moveFocus(dr * jump, dc * jump, e.shiftKey);
    } else if (k === 'PageDown' || k === 'PageUp') {
      e.preventDefault();
      const n = Math.floor((scrollRef.current.clientHeight - headTotal) / ROW_H);
      moveFocus(k === 'PageDown' ? n : -n, 0, e.shiftKey);
    } else if (k === 'Home' || k === 'End') {
      e.preventDefault();
      moveFocus(mod ? (k === 'Home' ? -1e9 : 1e9) : 0, k === 'Home' ? -1e9 : 1e9, e.shiftKey);
    } else if (k === 'Tab') {
      e.preventDefault();
      moveFocus(0, e.shiftKey ? -1 : 1);
    } else if (k === 'Enter' || k === 'F2') {
      e.preventDefault();
      startEdit(sel.focus.row, sel.focus.col);
    } else if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault();
      clearRange();
    } else if (k.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      startEdit(sel.focus.row, sel.focus.col, k);
    }
  };

  /* ---------- clipboard: Excel/Sheets compatible TSV ---------- */
  useEffect(() => {
    const el = scrollRef.current;
    const active = () => document.activeElement === el && !editing;
    const onCopy = (e, cut = false) => {
      if (!active() || !range) return;
      const lines = rangeCells().map((line) => line.map(([r, c]) => displayValue(columns[c], model.get(r, c))));
      e.clipboardData.setData('text/plain', toTSV(lines));
      e.preventDefault();
      if (cut) clearRange('CopyPaste.cut');
    };
    const onPaste = (e) => {
      if (!active() || !sel) return;
      e.preventDefault();
      const grid = parseTSV(e.clipboardData.getData('text/plain'));
      if (!grid.length) return;
      const startV = range.top;
      const startC = range.left;
      // Paste into visible rows in display order; extra lines become new rows at the end.
      let extraRow = model.rows.length;
      const changes = [];
      grid.forEach((line, i) => {
        const vr = startV + i;
        const row = vr < view.length ? view[vr] : extraRow++;
        line.forEach((text, j) => {
          const col = visCols[startC + j];
          if (col === undefined || (row < model.rows.length && hot._isReadOnly(row, col))) return;
          changes.push([row, col, resolveText(columns[col], text)]);
        });
      });
      hot._setCells(changes, 'CopyPaste.paste');
      const lastRow = changes.at(-1)?.[0];
      if (lastRow !== undefined)
        select({ row: view[startV] ?? lastRow, col: visCols[startC] }, { row: lastRow, col: changes.at(-1)[1] }, { scrollTo: false });
    };
    const copy = (e) => onCopy(e);
    const cut = (e) => onCopy(e, true);
    document.addEventListener('copy', copy);
    document.addEventListener('cut', cut);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', copy);
      document.removeEventListener('cut', cut);
      document.removeEventListener('paste', onPaste);
    };
  });

  /* ---------- mouse ---------- */
  // A click on the cell that is already the only selected one starts editing it.
  const clickEditRef = useRef(null);
  const onCellMouseDown = (e, row, col) => {
    if (hot._runEventHook('beforeOnCellMouseDown', e.nativeEvent, { row, col }, e.currentTarget)) return;
    if (e.button === 2 && inRange(viewPos.get(row), colPos.get(col))) return; // keep range for the menu
    clickEditRef.current =
      e.button === 0 && !e.shiftKey && !editing && sel &&
      sel.anchor.row === row && sel.anchor.col === col && sel.focus.row === row && sel.focus.col === col
        ? { row, col }
        : null;
    // Clicking elsewhere while editing: moving focus below blurs the editor, which saves it.
    if (e.shiftKey && sel) select(sel.anchor, { row, col }, { scrollTo: false });
    else select({ row, col }, { row, col }, { scrollTo: false });
    dragRef.current = { selecting: true };
    scrollRef.current.focus({ preventScroll: true });
    hot.model.runHooks('afterOnCellMouseDown', e.nativeEvent, { row, col }, e.currentTarget);
  };
  const onCellMouseEnter = (row, col) => {
    if (dragRef.current?.selecting && sel) select(sel.anchor, { row, col }, { scrollTo: false });
  };
  useEffect(() => {
    const up = () => (dragRef.current = null);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  // A click on a row header selects the row. With manualRowMove on, dragging a
  // header of the selected rows moves them; a line shows where they will go.
  const [rowDrop, setRowDrop] = useState(null); // view position the dragged rows go before
  const onRowHeaderMouseDown = (e, row) => {
    if (e.button !== 0) return;
    const vr = viewPos.get(row);
    const whole = sel && sel.anchor.col === visCols[0] && sel.focus.col === visCols.at(-1);
    const inSel = whole && range && vr >= range.top && vr <= range.bottom;
    if (!(inSel && settings.manualRowMove && !e.shiftKey)) {
      const anchor = e.shiftKey && sel ? sel.anchor : { row, col: visCols[0] };
      select(anchor, { row, col: visCols.at(-1) }, { scrollTo: false });
    }
    scrollRef.current.focus({ preventScroll: true });
    if (!settings.manualRowMove) return;
    const moving = inSel ? view.slice(range.top, range.bottom + 1) : [row];
    const y0 = e.clientY;
    let started = false;
    let target = null;
    const posAt = (y) => {
      const body = bodyRef.current?.getBoundingClientRect();
      if (!body) return null;
      const contentY = y - body.top + 0; // tbody top already includes the top spacer row
      return Math.max(0, Math.min(view.length, Math.round(contentY / ROW_H)));
    };
    const move = (ev) => {
      if (!started && Math.abs(ev.clientY - y0) < 5) return;
      started = true;
      target = posAt(ev.clientY);
      setRowDrop(target);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setRowDrop(null);
      if (!started || target === null) return;
      const set = new Set(moving);
      // The shown row the moved rows go before (skipping moved rows), placed among all rows.
      let k = target;
      while (k < view.length && set.has(view[k])) k++;
      const before = k < view.length ? view[k] : undefined;
      const rest = model.fullView().filter((r) => !set.has(r));
      const finalIndex = before === undefined ? rest.length : rest.indexOf(before);
      hot._moveRows(moving, finalIndex, { physical: true });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const startResize = (e, col) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = colWidth(col);
    let w1 = w0;
    const move = (ev) => {
      w1 = Math.max(40, w0 + ev.clientX - x0);
      setWidths((w) => ({ ...w, [col]: w1 }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (w1 !== w0) hot.model.runHooks('afterColumnResize', w1, col, false);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // A click on a column title selects the column (afterSelection, as in
  // Handsontable) and fires afterOnCellMouseDown with row -1, so the page can
  // show the slot's help. Sorting has its own button in the header.
  const onColHeaderClick = (e, col) => {
    if (e.target.closest('.dhg-resize, .dhg-sort, .dhg-filter')) return;
    // A hook may stop the column selection (DataHarmonizer opens the column's
    // help this way and keeps the selected row).
    if (hot._runEventHook('beforeOnCellMouseDown', e.nativeEvent, { row: -1, col }, e.currentTarget)) {
      hot.model.runHooks('afterOnCellMouseDown', e.nativeEvent, { row: -1, col }, e.currentTarget);
      return;
    }
    const vis = model.view();
    if (vis.length) {
      const anchor = e.shiftKey && sel ? sel.anchor : { row: vis[0], col };
      select(anchor, { row: vis[vis.length - 1], col }, { scrollTo: false });
    }
    scrollRef.current?.focus({ preventScroll: true });
    hot.model.runHooks('afterOnCellMouseDown', e.nativeEvent, { row: -1, col }, e.currentTarget);
  };

  const filters = hot.getPlugin('filters');
  const openFilterMenu = (col) => {
    if (!filters.hasMenu(col)) return false;
    const th = headRef.current?.querySelector(`th.dhg-colhead[data-c="${col}"]`);
    if (!th) return false;
    const r = th.getBoundingClientRect();
    setFilterMenu({ col, anchor: { left: r.left, bottom: r.bottom } });
    return true;
  };
  hot._openFilterMenu = openFilterMenu;

  const toggleSort = (col) => {
    if (settings.columnSorting === false) return;
    const s = model.sort;
    const sorting = hot.getPlugin('multiColumnSorting');
    if (!s || s.col !== col) sorting.sort({ column: col, sortOrder: 'asc' });
    else if (s.dir === 1) sorting.sort({ column: col, sortOrder: 'desc' });
    else sorting.sort();
  };

  /* ---------- Handsontable-compatible render hooks ---------- */
  const bodyRef = useRef(null);
  const headRef = useRef(null);
  useLayoutEffect(() => {
    const hooks = hot.model.hooks;
    if (bodyRef.current) {
      const after = hooks.afterRenderer?.length;
      for (const td of bodyRef.current.querySelectorAll('td[data-c]')) {
        const row = Number(td.parentNode.dataset.r);
        const c = Number(td.dataset.c);
        const fn = td.dataset.fn === '1' ? hot._cellInfo(row, c) : null;
        if (!after && !fn) continue;
        // The open editor owns its cell: a renderer writing into it would
        // remove the editor from under React.
        if (td.querySelector(':scope > .dhg-editor')) continue;
        td.className = td.dataset.base;
        const value = model.get(row, c);
        // Column renderer functions: renderer(hot, td, row, col, prop, value, cellProperties).
        if (fn?.renderer) fn.renderer(hot, td, hot._toV(row), c, hot.colToProp(c), value, fn.meta || hot._meta(row, c));
        if (after) hot.model.runHooks('afterRenderer', td, row, c, hot.colToProp(c), value);
      }
    }
    if (headRef.current && hooks.afterGetColHeader?.length) {
      for (const th of headRef.current.querySelectorAll('th[data-c]')) {
        th.className = th.dataset.base;
        hot.model.runHooks('afterGetColHeader', Number(th.dataset.c), th, Number(th.dataset.level));
      }
    }
    if (hooks.afterRender?.length) hot.model.runHooks('afterRender', false);
  });

  /* ---------- headers ---------- */
  // Header rows: nestedHeaders, else one row from colHeaders (an array, or a
  // function of the column as Handsontable allows), else column titles.
  const nested = settings.nestedHeaders || [
    Array.isArray(settings.colHeaders)
      ? columns.map((c, i) => settings.colHeaders[i] ?? c.title ?? c.name)
      : typeof settings.colHeaders === 'function'
        ? columns.map((c, i) => settings.colHeaders(i))
        : columns.map((c) => c.title ?? c.name),
  ];
  const groupRow = nested.length > 1 ? nested[0] : null;
  const slotRow = nested[nested.length - 1];
  const groups = useMemo(() => {
    if (!groupRow) return [];
    // Expand spans to columns, then re-split over visible columns and the frozen edge.
    const owner = [];
    groupRow.forEach((g, gi) => {
      const span = typeof g === 'object' ? g.colspan || 1 : 1;
      for (let i = 0; i < span; i++) owner.push(gi);
    });
    const out = [];
    for (const c of visCols) {
      const gi = owner[c];
      const isFrozen = c < frozenCount;
      const prev = out.at(-1);
      if (prev && prev.gi === gi && prev.frozen === isFrozen) prev.cols.push(c);
      else out.push({ gi, frozen: isFrozen, cols: [c], first: !out.some((o) => o.gi === gi) });
    }
    return out;
  }, [groupRow, visCols.join(','), frozenCount]);

  const label = (h) => (typeof h === 'object' && h !== null ? h.label : h) ?? '';
  const stickyLeft = (c) => (frozenLeft.has(c) ? { position: 'sticky', left: frozenLeft.get(c), zIndex: 2 } : null);

  const sortMark = (c) => (model.sort?.col === c ? (model.sort.dir === 1 ? '▲' : '▼') : '↕');
  const sortTitle = (c) =>
    model.sort?.col !== c ? 'Sort ascending' : model.sort.dir === 1 ? 'Sort descending' : 'Clear sort';

  /* ---------- render ---------- */
  return (
    <div className="dhg-root" style={{ height: settings.height ?? '75vh', width: settings.width ?? '100%' }}>
      <div className="dhg-sizer" aria-hidden="true" style={{ width: contentWidth }} />
      <div
        ref={scrollRef}
        className="dhg-scroll"
        tabIndex={0}
        role="grid"
        aria-rowcount={view.length}
        aria-colcount={visCols.length}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          const t = e.currentTarget;
          const was = scrollPosRef.current;
          scrollPosRef.current = { top: t.scrollTop, left: t.scrollLeft };
          setScroll({ top: t.scrollTop, left: t.scrollLeft, height: t.clientHeight });
          if (t.scrollTop !== was.top) hot.model.runHooks('afterScrollVertically');
          if (t.scrollLeft !== was.left) hot.model.runHooks('afterScrollHorizontally');
        }}
        onContextMenu={(e) => {
          if (!e.target.closest('td[data-c], .dhg-rowhead')) return;
          if (hot.settings.contextMenu === false) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <table className="dhg-table" style={{ width: totalWidth }}>
          <colgroup>
            {settings.rowHeaders !== false && <col style={{ width: ROW_HEADER_W }} />}
            {visCols.map((c) => (
              <col key={c} style={{ width: colWidth(c) }} />
            ))}
          </colgroup>
          <thead ref={headRef}>
            {groupRow && (
              <tr style={{ height: HEAD_H[0] }}>
                {settings.rowHeaders !== false && (
                  <th className="dhg-corner" style={{ top: 0, left: 0 }} rowSpan={2} />
                )}
                {groups.map((g, i) => (
                  <th
                    key={i}
                    colSpan={g.cols.length}
                    className={'dhg-group' + (g.frozen ? ' dhg-frozen' : '')}
                    style={{ top: 0, ...(g.frozen ? { position: 'sticky', left: frozenLeft.get(g.cols[0]), zIndex: 4 } : null) }}
                  >
                    <div
                      className="dhg-group-label"
                      style={g.frozen ? null : { position: 'sticky', left: frozenLeft.get('end') + 4 }}
                      dangerouslySetInnerHTML={{ __html: g.first || !g.frozen ? label(groupRow[g.gi]) : '' }}
                    />
                  </th>
                ))}
              </tr>
            )}
            <tr style={{ height: HEAD_H[1] }}>
              {!groupRow && settings.rowHeaders !== false && <th className="dhg-corner" style={{ top: 0, left: 0 }} />}
              {visCols.map((c) => {
                const base = 'dhg-colhead' + (filters.hasMenu(c) ? ' dhg-has-filter' + (settings.columnSorting === false ? ' dhg-sort-off' : '') : '') + (c < frozenCount ? ' dhg-frozen' : '') + (sel && colPos.get(c) >= range?.left && colPos.get(c) <= range?.right ? ' dhg-hl' : '');
                return (
                  <th
                    key={c}
                    data-c={c}
                    data-level={nested.length - 1}
                    data-base={base}
                    className={base}
                    style={{ top: groupRow ? HEAD_H[0] : 0, ...(stickyLeft(c) && { position: 'sticky', left: frozenLeft.get(c), zIndex: 4 }) }}
                    title={columns[c]?.description || ''}
                    onClick={(e) => onColHeaderClick(e, c)}
                  >
                    <span className="dhg-colhead-label" dangerouslySetInnerHTML={{ __html: label(slotRow[c]) }} />
                    {filters.hasMenu(c) && (
                      <button
                        type="button"
                        className={'dhg-filter' + (filters.isFiltered(c) ? ' dhg-filtered' : '') + (settings.columnSorting === false ? ' dhg-filter-only' : '')}
                        title={filters.isFiltered(c) ? 'Filtered: change filter' : 'Filter'}
                        aria-label="Filter"
                        aria-haspopup="dialog"
                        onMouseDown={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          filterMenu?.col === c ? setFilterMenu(null) : openFilterMenu(c);
                        }}
                      />
                    )}
                    {settings.columnSorting !== false && (
                      <button
                        type="button"
                        className={'dhg-sort' + (model.sort?.col === c ? ' dhg-sorted' : '')}
                        title={sortTitle(c)}
                        aria-label={sortTitle(c)}
                        onMouseDown={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSort(c);
                        }}
                      >
                        {sortMark(c)}
                      </button>
                    )}
                    <span className="dhg-resize" onMouseDown={(e) => startResize(e, c)} onClick={(e) => e.stopPropagation()} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {topSpace > 0 && <tr style={{ height: topSpace }} aria-hidden="true" />}
            {windowRows.map((row, i) => {
              const vr = first + i;
              return (
                <tr key={row} data-r={row} style={{ height: ROW_H }}>
                  {settings.rowHeaders !== false && (
                    <th
                      className={
                        'dhg-rowhead' +
                        (range && vr >= range.top && vr <= range.bottom ? ' dhg-hl' : '') +
                        (settings.manualRowMove ? ' dhg-movable' : '') +
                        (rowDrop === vr ? ' dhg-drop-before' : rowDrop === view.length && vr === view.length - 1 ? ' dhg-drop-after' : '')
                      }
                      onMouseDown={(e) => onRowHeaderMouseDown(e, row)}
                      title={settings.manualRowMove ? `record ${row + 1}; drag selected rows to move them` : `record ${row + 1}`}
                    >
                      {settings.rowHeaders === 'physical' ? row + 1 : vr + 1}
                    </th>
                  )}
                  {visCols.map((c) => {
                    const vc = colPos.get(c);
                    const value = model.get(row, c);
                    const col = columns[c];
                    const isFocus = sel && sel.focus.row === row && sel.focus.col === c;
                    const isEditing = editing && editing.row === row && editing.col === c;
                    const info = hot._cellInfo(row, c);
                    const isCheck = col?.editor === 'checkbox';
                    const base =
                      'dhg-cell' +
                      (info.readOnly ? ' htDimmed' : '') +
                      (info.className ? ' ' + info.className : '') +
                      (isCheck ? ' dhg-checkbox' : '') +
                      (c < frozenCount ? ' dhg-frozen' : '') +
                      (inRange(vr, vc) ? ' dhg-in-range' : '') +
                      (isFocus ? ' dhg-focus' : '') +
                      (col?.editor && !['text', 'longtext', 'checkbox'].includes(col.editor) ? ' dhg-has-menu' : '') +
                      (model.isSearchHit(row, c) ? ' htSearchResult' : '') +
                      (hot.settings.cellClassName ? ' ' + (hot.settings.cellClassName(row, c) || '') : '');
                    // A cell's own editor (from cells() or setCellMeta) wins. The cell
                    // meta also carries the column's raw settings, where DataHarmonizer
                    // gives a multivalued menu column editor 'text'; that one is not a
                    // cell's own, so the column's resolved editor (multi) is used.
                    const metaEditor = info.meta?.editor;
                    const ownEditor = metaEditor && metaEditor !== hot.settings.columns?.[c]?.editor ? metaEditor : null;
                    const Editor = isEditing ? EDITORS[ownEditor ?? col.editor] : null;
                    return (
                      <td
                        key={c}
                        data-c={c}
                        data-base={base}
                        data-fn={info.renderer || info.meta ? '1' : undefined}
                        className={base}
                        style={stickyLeft(c) || undefined}
                        onMouseDown={(e) => onCellMouseDown(e, row, c)}
                        onMouseEnter={() => onCellMouseEnter(row, c)}
                        onClick={(e) => {
                          const p = clickEditRef.current;
                          clickEditRef.current = null;
                          if (p && p.row === row && p.col === c && e.detail === 1) startEdit(row, c);
                        }}
                        onDoubleClick={() => startEdit(row, c)}
                      >
                        {Editor ? (
                          <EditorHost Editor={Editor} column={editorColumn(col, info.meta, hot.settings)} value={value} initial={editing.initial} commit={commit} cancel={cancel} />
                        ) : isCheck ? (
                          <div className="dhg-text dhg-check">
                            <input
                              type="checkbox"
                              tabIndex={-1}
                              checked={col.isChecked(value)}
                              disabled={info.readOnly}
                              onMouseDown={(e) => e.stopPropagation()}
                              onChange={() => {
                                select({ row, col: c }, { row, col: c }, { scrollTo: false });
                                toggleCheck(row, c);
                                scrollRef.current?.focus({ preventScroll: true });
                              }}
                            />
                          </div>
                        ) : (
                          <div className="dhg-text">{displayValue(col, value)}</div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {bottomSpace > 0 && <tr style={{ height: bottomSpace }} aria-hidden="true" />}
          </tbody>
        </table>
      </div>
      {filterMenu && (
        <FilterMenu
          key={filterMenu.col}
          hot={hot}
          col={filterMenu.col}
          anchor={filterMenu.anchor}
          onClose={() => {
            setFilterMenu(null);
            scrollRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={hot.contextMenuItems()}
          onPick={(item) => {
            setMenu(null);
            hot.runContextMenu(item);
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** Wraps an editor so it can find its <td> for placing dropdowns. */
function EditorHost({ Editor, ...props }) {
  const ref = useRef(null);
  const [anchor, setAnchor] = useState(null);
  useLayoutEffect(() => setAnchor(ref.current.closest('td')), []);
  return (
    <div ref={ref} className="dhg-editor" onMouseDown={(e) => e.stopPropagation()}>
      {anchor && <Editor anchor={anchor} {...props} />}
    </div>
  );
}

function ContextMenu({ x, y, items, onPick, onClose }) {
  const menuRef = useRef(null);
  // Start hidden; useLayoutEffect adjusts position before the browser paints.
  const [pos, setPos] = useState({ left: x, top: y, visibility: 'hidden' });

  useLayoutEffect(() => {
    if (!menuRef.current) return;
    const h = menuRef.current.offsetHeight;
    const w = menuRef.current.offsetWidth;
    const top  = y + h > window.innerHeight ? Math.max(0, y - h) : y;
    const left = x + w > window.innerWidth  ? Math.max(0, x - w) : x;
    setPos({ left, top });
  }, []);

  useEffect(() => {
    const close = () => onClose();
    const t = setTimeout(() => window.addEventListener('mousedown', close), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', close);
    };
  }, []);
  return (
    <div ref={menuRef} className="dhg-menu" style={pos} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it, i) =>
        it.separator ? (
          <div key={'sep' + i} className="dhg-menu-sep" role="separator" />
        ) : (
          <div
            key={it.key}
            className={'dhg-menu-item' + (it.disabled ? ' dhg-disabled' : '')}
            aria-disabled={it.disabled || undefined}
            onClick={() => !it.disabled && onPick(it)}
            dangerouslySetInnerHTML={{ __html: it.name }}
          />
        )
      )}
    </div>
  );
}

/** Pasted text: picklist labels become stored values; multivalued items one by one. */
function resolveText(col, text) {
  if (text === '' || text === null || text === undefined) return null;
  if (col?.editor === 'multi') return joinMulti(splitMulti(text, col.delimiter).map((t) => col.resolve(t)), col.delimiter);
  if (col?.resolve) return col.resolve(text);
  return text;
}
