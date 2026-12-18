import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EDITORS } from './editors.jsx';
import { displayValue, splitMulti, joinMulti } from './columns.js';
import { parseTSV, toTSV } from './clipboard.js';

const ROW_H = 24;
const HEAD_H = [30, 26]; // section row, slot row
const ROW_HEADER_W = 52;
const OVERSCAN = 8;
// Browsers cap an element's height (Firefox near 17.9 million px). Past this the
// scrollbar is scaled: one scroll pixel moves more than one pixel of rows.
const MAX_SCROLL_PX = 15_000_000;

/**
 * The view. Everything it shows comes from `hot` (the HotShim): hot.model for
 * data, hot.settings for columns/headers, hot.selection for the selection.
 * All row numbers passed back to hot are physical (record) indexes.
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
    setEditingState(e);
  };
  const [menu, setMenu] = useState(null); // {x, y}
  const [widths, setWidths] = useState({});
  const dragRef = useRef(null);

  const colWidth = (c) => widths[c] ?? columns[c]?.width ?? settings.colWidths ?? 200;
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

  const ensureVisible = (row, col) => {
    const el = scrollRef.current;
    if (!el) return;
    const vr = viewPos.get(row);
    if (vr !== undefined) {
      const top = vr * ROW_H;
      const viewH = el.clientHeight - headTotal;
      const shownTop = el.scrollTop * ratio;
      if (top < shownTop) el.scrollTop = top / ratio;
      else if (top + ROW_H > shownTop + viewH) el.scrollTop = Math.ceil((top + ROW_H - viewH) / ratio);
    }
    if (col !== undefined && col >= frozenCount && colPos.has(col)) {
      let left = settings.rowHeaders === false ? 0 : ROW_HEADER_W;
      for (const c of visCols) {
        if (c === col) break;
        left += colWidth(c);
      }
      const visibleLeft = el.scrollLeft + frozenLeft.get('end');
      const w = colWidth(col);
      if (left < visibleLeft) el.scrollLeft = left - frozenLeft.get('end');
      else if (left + w > el.scrollLeft + el.clientWidth) el.scrollLeft = left + w - el.clientWidth;
    }
  };

  // Scroll requests from hot.scrollViewportTo() / selectCell()
  useLayoutEffect(() => {
    const req = hot.takeScrollRequest();
    if (req) ensureVisible(req.row, req.col);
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
    if (columns[col]?.readOnly) return;
    if (editing && editing.row === row && editing.col === col) return;
    // DataHarmonizer hooks multivalued editing here (it opens its own modal).
    if (hot.model.runHooks('afterBeginEditing', row, col) === false) return;
    if (hot.settings.externalEditor?.(row, col)) return;
    setEditing({ row, col, initial });
  };

  const commit = (value, move) => {
    if (!editingRef.current) return;
    const { row, col } = editingRef.current;
    setEditing(null);
    hot.setDataAtCell(row, col, value, 'edit');
    if (move) moveFocus(...{ down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1] }[move]);
    scrollRef.current?.focus({ preventScroll: true });
  };
  const cancel = () => {
    setEditing(null);
    scrollRef.current?.focus({ preventScroll: true });
  };

  const clearRange = (source = 'edit') => {
    const changes = rangeCells().flat().filter(([, c]) => !columns[c]?.readOnly).map(([r, c]) => [r, c, null]);
    if (changes.length) hot.setDataAtCell(changes, source);
  };

  /* ---------- keyboard ---------- */
  const onKeyDown = (e) => {
    if (editing) return;
    if (hot.model.runHooks('beforeKeyDown', e) === false || e.defaultPrevented) return;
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
          if (col === undefined || columns[col]?.readOnly) return;
          changes.push([row, col, resolveText(columns[col], text)]);
        });
      });
      hot.setDataAtCell(changes, 'CopyPaste.paste');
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
  };
  const onCellMouseEnter = (row, col) => {
    if (dragRef.current?.selecting && sel) select(sel.anchor, { row, col }, { scrollTo: false });
  };
  useEffect(() => {
    const up = () => (dragRef.current = null);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const onRowHeaderMouseDown = (e, row) => {
    const anchor = e.shiftKey && sel ? sel.anchor : { row, col: visCols[0] };
    select(anchor, { row, col: visCols.at(-1) }, { scrollTo: false });
    scrollRef.current.focus({ preventScroll: true });
  };

  const startResize = (e, col) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = colWidth(col);
    const move = (ev) => setWidths((w) => ({ ...w, [col]: Math.max(40, w0 + ev.clientX - x0) }));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // A click on a column title selects the column (afterSelection, as in
  // Handsontable) and fires afterOnCellMouseDown with row -1, so the page can
  // show the slot's help. Sorting has its own button in the header.
  const onColHeaderClick = (e, col) => {
    if (e.target.closest('.dhg-resize, .dhg-sort')) return;
    const vis = model.view();
    if (vis.length) {
      const anchor = e.shiftKey && sel ? sel.anchor : { row: vis[0], col };
      select(anchor, { row: vis[vis.length - 1], col }, { scrollTo: false });
    }
    scrollRef.current?.focus({ preventScroll: true });
    hot.model.runHooks('afterOnCellMouseDown', e.nativeEvent, { row: -1, col }, e.currentTarget);
  };

  const toggleSort = (col) => {
    if (settings.columnSorting === false) return;
    const s = model.sort;
    if (!s || s.col !== col) model.setSort(col, 1);
    else if (s.dir === 1) model.setSort(col, -1);
    else model.setSort(null);
  };

  /* ---------- Handsontable-compatible render hooks ---------- */
  const bodyRef = useRef(null);
  const headRef = useRef(null);
  useLayoutEffect(() => {
    if (bodyRef.current && hot.model.hooks.afterRenderer?.length) {
      for (const td of bodyRef.current.querySelectorAll('td[data-c]')) {
        td.className = td.dataset.base;
        hot.model.runHooks('afterRenderer', td, Number(td.parentNode.dataset.r), Number(td.dataset.c));
      }
    }
    if (headRef.current && hot.model.hooks.afterGetColHeader?.length) {
      for (const th of headRef.current.querySelectorAll('th[data-c]')) {
        th.className = th.dataset.base;
        hot.model.runHooks('afterGetColHeader', Number(th.dataset.c), th, Number(th.dataset.level));
      }
    }
  });

  /* ---------- headers ---------- */
  const nested = settings.nestedHeaders || [columns.map((c) => c.title ?? c.name)];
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
                const base = 'dhg-colhead' + (c < frozenCount ? ' dhg-frozen' : '') + (sel && colPos.get(c) >= range?.left && colPos.get(c) <= range?.right ? ' dhg-hl' : '');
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
                      className={'dhg-rowhead' + (range && vr >= range.top && vr <= range.bottom ? ' dhg-hl' : '')}
                      onMouseDown={(e) => onRowHeaderMouseDown(e, row)}
                      title={`record ${row + 1}`}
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
                    const base =
                      'dhg-cell' +
                      (c < frozenCount ? ' dhg-frozen' : '') +
                      (inRange(vr, vc) ? ' dhg-in-range' : '') +
                      (isFocus ? ' dhg-focus' : '') +
                      (col?.editor && col.editor !== 'text' && col.editor !== 'longtext' ? ' dhg-has-menu' : '') +
                      (model.isSearchHit(row, c) ? ' htSearchResult' : '') +
                      (hot.settings.cellClassName ? ' ' + (hot.settings.cellClassName(row, c) || '') : '');
                    const Editor = isEditing ? EDITORS[col.editor] : null;
                    return (
                      <td
                        key={c}
                        data-c={c}
                        data-base={base}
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
                          <EditorHost Editor={Editor} column={col} value={value} initial={editing.initial} commit={commit} cancel={cancel} />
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
  useEffect(() => {
    const close = () => onClose();
    const t = setTimeout(() => window.addEventListener('mousedown', close), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', close);
    };
  }, []);
  return (
    <div className="dhg-menu" style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it) => (
        <div key={it.key} className="dhg-menu-item" onClick={() => onPick(it)}>
          {it.name}
        </div>
      ))}
    </div>
  );
}

/** Pasted text: picklist labels become stored values; multivalued items one by one. */
function resolveText(col, text) {
  if (text === '' || text === null || text === undefined) return null;
  if (col?.editor === 'multi') return joinMulti(splitMulti(text).map((t) => col.resolve(t)));
  if (col?.resolve) return col.resolve(text);
  return text;
}
