import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import flatpickr from 'flatpickr';
import 'flatpickr/dist/flatpickr.min.css';
import { displayValue, splitMulti, joinMulti, parseDate, formatDate } from './columns.js';
import { tr } from '../utils/structuredPattern.js';

/**
 * Cell editors. Each gets:
 *   column   grid column (see columns.js)
 *   value    stored value of the cell
 *   initial  text typed to open the editor, or null (opened with Enter / F2 / double click)
 *   anchor   the <td> element, for placing dropdowns
 *   commit(value, move)  move: 'down' | 'right' | 'left' | 'up' | null
 *   cancel()
 */

const ROW_H = 24;
const MAX_ROWS = 10;
// Date editor panel: a compact calendar (see .dhg-calendar in grid.css) with
// its OK button underneath, and the slot's menu, if any, in a column beside it.
const DATE_COL_W = 252;
const DATE_MENU_W = 170;
const DATE_PANEL_H = { date: 262, datetime: 300, time: 84 };

/** Fixed-position panel under (or above) the cell, portalled to <body>. */
function Dropdown({ anchor, children, rows, width = 320, panelRef, maxRows = MAX_ROWS }) {
  const [pos, setPos] = useState(null);
  const own = useRef(null);
  const setRef = (el) => {
    own.current = el;
    if (panelRef) panelRef.current = el;
  };
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const wanted = Math.min(rows, maxRows) * ROW_H + 8;
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    const flip = below < wanted && above > below; // same rule as DataHarmonizer's KeyValueListEditor
    const height = Math.max(ROW_H, Math.min(wanted, (flip ? above : below) - 6));
    setPos({
      left: Math.min(r.left, window.innerWidth - width - 4),
      top: flip ? r.top - height : r.bottom,
      height,
      flip,
      room: (flip ? above : below) - 6,
    });
  }, [anchor, rows, width]);
  // A panel whose content is taller than its row estimate (a calendar, with the
  // page's own fonts) grows to fit it where there is room, rather than cut it off.
  // (A calendar is drawn after the panel opens, so its size is watched.)
  useLayoutEffect(() => {
    const el = own.current;
    if (!el || !pos) return undefined;
    const grow = () => {
      const over = el.scrollHeight - el.clientHeight;
      if (over <= 1) return;
      const height = Math.min(pos.height + over, Math.max(pos.room, pos.height));
      if (height <= pos.height) return;
      setPos({ ...pos, height, top: pos.flip ? pos.top - (height - pos.height) : pos.top });
    };
    grow();
    if (typeof ResizeObserver === 'undefined' || !el.firstElementChild) return undefined;
    const ro = new ResizeObserver(grow);
    ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [pos]);
  if (!pos) return null;
  return createPortal(
    <div
      ref={setRef}
      className="dhg-dropdown"
      style={{ left: pos.left, top: pos.top, maxHeight: pos.height, width }}
      onMouseDown={(e) => e.preventDefault()} // keep focus in the editor input
    >
      {children}
    </div>,
    document.body
  );
}

function keyMove(e) {
  if (e.key === 'Enter') return e.shiftKey ? 'up' : 'down';
  if (e.key === 'Tab') return e.shiftKey ? 'left' : 'right';
  return undefined;
}

export function TextEditor({ column, value, initial, commit, cancel }) {
  const [text, setText] = useState(initial ?? displayValue(column, value));
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    el.focus();
    if (initial === null) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <input
      ref={ref}
      className="dhg-input"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        const move = keyMove(e);
        if (move) {
          e.preventDefault();
          commit(column.resolve ? column.resolve(text) : text, move);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
      onBlur={() => commit(column.resolve ? column.resolve(text) : text, null)}
    />
  );
}

/**
 * Multi-line box for free-text slots (not numbers, dates or menus). It opens
 * over the cell, at least 250px wide and 4 lines tall, and grows with the
 * text up to what fits on screen. Enter saves and moves down, Tab saves and
 * moves right, Alt+Enter or Ctrl+Enter starts a new line, Escape cancels.
 */
const LONG_MIN_W = 250;
const LONG_MIN_LINES = 4;
const LONG_LINE_H = 18;
let measureCanvas = null;
function textWidth(text, font) {
  let ctx = null;
  try {
    measureCanvas ??= document.createElement('canvas');
    ctx = /jsdom/i.test(navigator.userAgent) ? null : measureCanvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return text.length * 7;
  ctx.font = font;
  return ctx.measureText(text).width;
}

export function LongTextEditor({ column, value, initial, commit, cancel, anchor }) {
  const [text, setText] = useState(initial ?? displayValue(column, value));
  const [box, setBox] = useState(null);
  const ref = useRef(null);
  const done = useRef(false);
  const save = (move) => {
    if (done.current) return;
    done.current = true;
    commit(text === '' ? null : text, move);
  };

  // Width: the longest line, within the cell width or 250px and half the screen.
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const font = getComputedStyle(anchor).font || '13px system-ui';
    const longest = Math.max(0, ...String(text).split('\n').map((l) => textWidth(l, font)));
    const maxW = Math.max(LONG_MIN_W, Math.min(640, window.innerWidth * 0.5));
    const width = Math.round(Math.min(maxW, Math.max(LONG_MIN_W, r.width, longest + 24)));
    const left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4));
    setBox((b) => b ?? { left, top: r.top, width, cellH: r.height });
  }, [anchor]);

  // Height: what the wrapped text needs, at least 4 lines, at most what fits below (or above) the cell.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !box) return;
    const minH = LONG_MIN_LINES * LONG_LINE_H + 10;
    const below = window.innerHeight - box.top - 8;
    const room = Math.max(minH, Math.max(below, box.top + box.cellH - 8));
    el.style.height = 'auto';
    const want = Math.max(minH, el.scrollHeight + 4);
    const height = Math.min(want, room, window.innerHeight * 0.6);
    const flip = height > below;
    el.style.height = height + 'px';
    el.style.top = (flip ? Math.max(4, box.top + box.cellH - height) : box.top) + 'px';
  }, [text, box]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (initial === null) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [!!box]);

  if (!box) return null;
  return createPortal(
    <textarea
      ref={ref}
      className="dhg-longtext"
      style={{ left: box.left, top: box.top, width: box.width, lineHeight: LONG_LINE_H + 'px' }}
      value={text}
      onMouseDown={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.altKey || e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          const el = e.currentTarget;
          const a = el.selectionStart;
          const next = text.slice(0, a) + '\n' + text.slice(el.selectionEnd);
          setText(next);
          requestAnimationFrame(() => el.setSelectionRange(a + 1, a + 1));
          return;
        }
        const move = keyMove(e);
        if (move) {
          e.preventDefault();
          save(move);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          done.current = true;
          cancel();
        }
      }}
      onBlur={() => save(null)}
    />,
    document.body
  );
}

/** Options filtered by typed text; keeps parents of matching children so the tree reads well. */
/**
 * Options filtered by typed text. A menu name heading (isGroupHeader, as
 * DataHarmonizer's updateSources() adds for slots with several menus) stays
 * above its matching choices and is dropped when none of them match.
 */
function useFiltered(options, text) {
  return useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!t) return options;
    const out = [];
    let header = null;
    for (const o of options) {
      if (o.isGroupHeader) {
        header = o;
        continue;
      }
      if (String(o.label).toLowerCase().includes(t) || String(o._id).toLowerCase().includes(t)) {
        if (header && o.optgroup === header.optgroup) {
          out.push(header);
          header = null;
        }
        out.push(o);
      }
    }
    return out;
  }, [options, text]);
}

/** Index of the next choice from i in direction dir, skipping menu name headings. */
function stepChoice(list, i, dir) {
  for (let j = i + dir; j >= 0 && j < list.length; j += dir) if (!list[j].isGroupHeader) return j;
  return i;
}
function firstChoice(list, i = 0) {
  if (list[i] && !list[i].isGroupHeader) return i;
  const j = stepChoice(list, i, 1);
  return list[j] && !list[j].isGroupHeader ? j : stepChoice(list, i, -1);
}

/**
 * The menu, led by any stored value that is not on it (such as fr-CA in a
 * menu that only has fr), so (show selected only) lists it and it can be
 * unticked. Such a value is what validation marks as a wrong menu value.
 */
function withStrays(source, ids) {
  const known = new Set(source.map((o) => String(o._id)));
  const strays = [...new Set(ids.filter((id) => id !== null && id !== undefined && id !== '').map(String))].filter(
    (id) => !known.has(id)
  );
  if (!strays.length) return source;
  return [...strays.map((id) => ({ _id: id, label: `${id} (not in menu)`, depth: 0, isStray: true })), ...source];
}

/** Only the options whose ids are in `ids`, with their menu name headings. */
function onlyThese(options, ids) {
  if (!ids) return options;
  const keep = new Set(ids);
  const out = [];
  let header = null;
  for (const o of options) {
    if (o.isGroupHeader) {
      header = o;
      continue;
    }
    if (keep.has(o._id)) {
      if (header && o.optgroup === header.optgroup) {
        out.push(header);
        header = null;
      }
      out.push(o);
    }
  }
  return out;
}

/**
 * Commands above a picklist: (clear), and (show selected only) to list just
 * the chosen items so one can be unticked without scrolling to it. The list
 * keeps the items shown when it was turned on, so an item unticked by mistake
 * can be ticked again.
 */
function ChoiceBar({ count, onClear, shown, setShown, chosen }) {
  return (
    <div className="dhg-choicebar">
      <span className="dhg-cmd" onClick={onClear}>
        {tr('picklist-clear')}
      </span>
      {shown ? (
        <span className="dhg-cmd" onClick={() => setShown(null)}>
          {tr('picklist-show-all')}
        </span>
      ) : (
        <span className={'dhg-cmd' + (count ? '' : ' dhg-cmd-off')} onClick={() => count && setShown([...chosen])}>
          {tr('picklist-show-selected-only', { count: count ? `: ${count}` : '' })}
        </span>
      )}
    </div>
  );
}

// Long menus draw only the rows in view (plus a margin), like the grid's own
// rows, so a picklist of many thousands of items opens and filters quickly.
const WINDOW_FROM = 100; // menus shorter than this are drawn whole
const OVERSCAN = 20;

function OptionList({ options, active, setActive, isSelected, onPick, multi }) {
  const listRef = useRef(null);
  const windowed = options.length > WINDOW_FROM;
  const [view, setView] = useState({ top: 0, height: MAX_ROWS * ROW_H });

  // The scrolling element is the dropdown panel the list sits in.
  const panelOf = () => listRef.current?.closest('.dhg-dropdown');
  useLayoutEffect(() => {
    if (!windowed) return undefined;
    const panel = panelOf();
    if (!panel) return undefined;
    const update = () => {
      const offset = listRef.current ? listRef.current.offsetTop : 0;
      setView({ top: Math.max(0, panel.scrollTop - offset), height: panel.clientHeight || MAX_ROWS * ROW_H });
    };
    update();
    panel.addEventListener('scroll', update);
    return () => panel.removeEventListener('scroll', update);
  }, [windowed]);

  // Keep the active row in view.
  useEffect(() => {
    if (!windowed) {
      listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const panel = panelOf();
    if (!panel || active < 0) return;
    const offset = listRef.current.offsetTop;
    const rowTop = offset + active * ROW_H;
    const height = panel.clientHeight || MAX_ROWS * ROW_H;
    let top = panel.scrollTop;
    if (rowTop < top) top = rowTop;
    else if (rowTop + ROW_H > top + height) top = rowTop + ROW_H - height;
    if (top !== panel.scrollTop) panel.scrollTop = top;
    // Draw the new window now; the scroll event comes later, or not at all
    // where nothing is laid out.
    setView((v) => {
      const t = Math.max(0, top - offset);
      return v.top === t && v.height === height ? v : { top: t, height };
    });
  }, [active, windowed]);

  if (options.length === 0) return <div className="dhg-option dhg-empty">No menu value matches what you typed</div>;
  const grouped = options.some((o) => o.isGroupHeader);

  let first = 0;
  let last = options.length;
  if (windowed) {
    first = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
    last = Math.min(options.length, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);
  }
  const row = (o, i) =>
    o.isGroupHeader ? (
      <div key={o._id} className="dhg-option dhg-optgroup" aria-disabled="true">
        {o.label}
      </div>
    ) : (
      <div
        key={o._id}
        className={'dhg-option' + (i === active ? ' dhg-active' : '') + (isSelected(o._id) ? ' dhg-selected' : '')}
        style={{ paddingLeft: 8 + ((o.depth || 0) + (grouped && o.optgroup ? 1 : 0)) * 14 }}
        title={o._id === o.label ? o.label : `${o.label}  [stored as: ${o._id}]`}
        onMouseEnter={() => setActive(i)}
        onClick={() => onPick(o)}
      >
        {multi && <span className="dhg-check">{isSelected(o._id) ? '☑' : '☐'}</span>}
        {o.label}
      </div>
    );
  return (
    <div ref={listRef} className={windowed ? 'dhg-optlist-windowed' : undefined}>
      {first > 0 && <div style={{ height: first * ROW_H }} aria-hidden="true" />}
      {options.slice(first, last).map((o, k) => row(o, first + k))}
      {last < options.length && <div style={{ height: (options.length - last) * ROW_H }} aria-hidden="true" />}
    </div>
  );
}

/** Single key-value picklist: shows labels, commits the option's _id. */
export function SelectEditor({ column, value, initial, anchor, commit, cancel }) {
  const [shown, setShown] = useState(null);
  const source = useMemo(() => withStrays(column.source, [value]), [column.source, value]);
  const options = useMemo(() => onlyThese(source, shown), [source, shown]);
  const [text, setText] = useState(initial ?? '');
  const filtered = useFiltered(options, text);
  const startIndex = Math.max(0, filtered.findIndex((o) => o._id === value));
  const [active, setActive] = useState(() => firstChoice(filtered, initial ? 0 : startIndex));
  const ref = useRef(null);
  useEffect(() => ref.current.focus(), []);
  useEffect(() => setActive((a) => firstChoice(filtered, Math.min(a, Math.max(0, filtered.length - 1)))), [filtered]);

  const pick = (o, move = 'down') => commit(o ? o._id : null, move);
  return (
    <>
      <input
        ref={ref}
        className="dhg-input"
        placeholder={displayValue(column, value) || tr('picklist-type-to-filter')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => stepChoice(filtered, a, 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => stepChoice(filtered, a, -1));
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            if (filtered[active] && !filtered[active].isGroupHeader) pick(filtered[active], keyMove(e));
            else if (!text) commit(value, keyMove(e));
            // A menu-only field takes only menu values: Enter leaves the list
            // saying nothing matches, Tab leaves the answer as it was.
            else if (column.menuOnly) { if (e.key === 'Tab') cancel(); }
            else commit(column.resolve(text), keyMove(e)); // unknown text kept for the validator
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          } else if ((e.key === 'Delete' || e.key === 'Backspace') && !text && e.ctrlKey) {
            pick(null);
          }
        }}
        onBlur={cancel}
      />
      <Dropdown anchor={anchor} rows={Math.max(filtered.length, 1) + 1}>
        <ChoiceBar
          count={value !== null && value !== undefined && value !== '' ? 1 : 0}
          chosen={[value]}
          onClear={() => pick(null)}
          shown={shown}
          setShown={setShown}
        />
        <OptionList
          options={filtered}
          active={active}
          setActive={setActive}
          isSelected={(id) => id === value}
          onPick={(o) => pick(o)}
        />
      </Dropdown>
    </>
  );
}

/** Multivalued key-value picklist, stored as "a; b". Space or click toggles; Enter/Tab saves. */
export function MultiEditor({ column, value, initial, anchor, commit, cancel, onToggle }) {
  // Values stored in the cell but not on the menu stay listed while editing.
  const allOptions = useMemo(() => withStrays(column.source, splitMulti(value, column.delimiter)), [column.source, value]);
  const [chosen, setChosen] = useState(() => splitMulti(value, column.delimiter));
  const [shown, setShown] = useState(null);
  const options = useMemo(() => onlyThese(allOptions, shown), [allOptions, shown]);
  const [text, setText] = useState(initial ?? '');
  const filtered = useFiltered(options, text);
  const [active, setActive] = useState(() => firstChoice(filtered));
  const ref = useRef(null);
  useEffect(() => ref.current.focus(), []);
  useEffect(() => setActive((a) => firstChoice(filtered, Math.min(a, Math.max(0, filtered.length - 1)))), [filtered]);
  // onToggle (optional) hears of each pick as it is made, before the editor closes.
  const toggle = (o) => {
    setChosen((c) => (c.includes(o._id) ? c.filter((x) => x !== o._id) : [...c, o._id]));
    onToggle?.(o._id);
  };
  // Keep the schema's option order in the stored value
  const ordered = () => {
    const order = new Map(allOptions.map((o, i) => [o._id, i]));
    return [...chosen].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  };
  return (
    <>
      <input
        ref={ref}
        className="dhg-input"
        placeholder={chosen.map((id) => column.optionById.get(id)?.label ?? id).join('; ') || tr('picklist-type-to-filter')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => stepChoice(filtered, a, 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => stepChoice(filtered, a, -1));
          } else if (e.key === ' ' && !text) {
            e.preventDefault();
            if (filtered[active] && !filtered[active].isGroupHeader) toggle(filtered[active]);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            commit(joinMulti(ordered(), column.delimiter), keyMove(e));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={() => commit(joinMulti(ordered(), column.delimiter), null)}
      />
      <Dropdown anchor={anchor} rows={Math.max(filtered.length, 1) + 2}>
        <div className="dhg-hint">Space or click to tick · Enter to save · Esc to cancel</div>
        <ChoiceBar count={chosen.length} chosen={chosen} onClear={() => setChosen([])} shown={shown} setShown={setShown} />
        <OptionList
          multi
          options={filtered}
          active={active}
          setActive={setActive}
          isSelected={(id) => chosen.includes(id)}
          onPick={toggle}
        />
      </Dropdown>
    </>
  );
}

/**
 * Date, datetime or time. Text stays editable (so partial dates and null-value
 * menu entries like "Missing" can be typed), with a compact calendar and, when
 * the slot also has a menu (any_of date + NullValueMenu), the menu's choices in
 * a column beside it.
 */
/**
 * Flatpickr (MIT) calendar shown inline in the editor's dropdown. The text box
 * stays the source of truth: picking a day or time writes the slot's own
 * format (yyyy-MM-dd, yyyy-MM-dd hh:mm aa, hh:mm aa) back into it.
 */
function Calendar({ kind, format, text, onPick }) {
  const host = useRef(null);
  const fp = useRef(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const input = document.createElement('input');
    input.type = 'hidden';
    host.current.appendChild(input);
    fp.current = flatpickr(input, {
      inline: true,
      enableTime: kind !== 'date',
      noCalendar: kind === 'time',
      time_24hr: !/aa/.test(format),
      minuteIncrement: 1,
      defaultDate: parseDate(text, format) || undefined,
      onChange: ([d]) => d && pick.current(formatDate(d, format)),
    });
    return () => {
      fp.current.destroy();
      input.remove();
    };
  }, [kind, format]);
  // Follow what is typed in the text box.
  useEffect(() => {
    const d = parseDate(text, format);
    const cur = fp.current?.selectedDates[0];
    if (fp.current && d && (!cur || cur.getTime() !== d.getTime())) fp.current.setDate(d, false);
  }, [text, format]);
  // Flatpickr's own hour and minute boxes may take focus; other clicks keep it in the text box.
  return (
    <div
      ref={host}
      className="dhg-calendar"
      onMouseDown={(e) => {
        if (e.target.tagName === 'INPUT') e.stopPropagation();
      }}
    />
  );
}

export function DateEditor({ column, value, initial, anchor, commit, cancel }) {
  const kind = column.editor; // date | datetime | time
  const [text, setText] = useState(initial ?? displayValue(column, value));
  const ref = useRef(null);
  useEffect(() => {
    ref.current.focus();
    if (initial === null) ref.current.select();
  }, []);
  const options = column.source || [];
  const panelRef = useRef(null);
  const done = (t, move) => commit(column.resolve ? column.resolve(t) : t || null, move);
  // Focus may move between the text box and the native picker; only leaving both saves.
  const onBlur = (e) => {
    const to = e.relatedTarget;
    if (to && (to === ref.current || panelRef.current?.contains(to))) return;
    done(text, null);
  };
  return (
    <>
      <input
        ref={ref}
        className="dhg-input"
        value={text}
        placeholder={column.format}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          const move = keyMove(e);
          if (move) {
            e.preventDefault();
            done(text, move);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={onBlur}
      />
      <Dropdown
        anchor={anchor}
        rows={Math.ceil(DATE_PANEL_H[kind] / ROW_H)}
        maxRows={Math.ceil(DATE_PANEL_H[kind] / ROW_H)}
        width={DATE_COL_W + (options.length ? DATE_MENU_W : 0)}
        panelRef={panelRef}
      >
        <div className="dhg-datepanel">
          <div className="dhg-datecol">
            <Calendar kind={kind} format={column.format} text={text} onPick={setText} />
            <div className="dhg-datefoot">
              <span className="dhg-hint">{column.format}</span>
              <button type="button" onClick={() => done(text, 'down')}>
                OK
              </button>
            </div>
          </div>
          {options.length > 0 && (
            // The slot's other choices (any_of date + NullValueMenu, or another menu), beside the calendar
            <div className="dhg-datemenu">
              <div className="dhg-datemenu-list">
                {options.map((o) =>
                  o.isGroupHeader ? (
                    <div key={o._id} className="dhg-option dhg-optgroup" aria-disabled="true">
                      {o.label}
                    </div>
                  ) : (
                    <div
                      key={o._id}
                      className={'dhg-option' + (o._id === value ? ' dhg-selected' : '')}
                      title={o.label}
                      style={{ paddingLeft: o.optgroup && options.some((x) => x.isGroupHeader) ? 18 : 8 }}
                      onClick={() => commit(o._id, 'down')}
                    >
                      {o.label}
                    </div>
                  )
                )}
              </div>
            </div>
          )}
        </div>
      </Dropdown>
    </>
  );
}

/**
 * Chip / tag editor for free-text multivalued fields (comments, examples).
 * Current values appear as removable chips; clicking a chip's label converts
 * it to an inline text input for editing. Typing in the main input and
 * pressing Enter adds a new chip. Enter on an empty input, Tab, or blur
 * commits. Backspace on an empty main input removes the last chip. Escape
 * cancels the whole editor.
 */
export function ChipEditor({ column, value, anchor, commit, cancel }) {
  const delimiter = column.delimiter || '|';
  const [chips, setChips] = useState(() =>
    (value || '').split(delimiter).map(s => s.trim()).filter(Boolean)
  );
  const [text, setText] = useState('');
  const [editIdx, setEditIdx] = useState(null);  // which chip is being edited inline
  const [editText, setEditText] = useState('');
  const inputRef = useRef(null);
  const chipEditRef = useRef(null);
  const containerRef = useRef(null);
  const chipsRef = useRef(chips);  // always tracks latest chips state
  chipsRef.current = chips;
  const [box, setBox] = useState(null);
  const committedRef = useRef(false);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    setBox({ left: r.left, top: r.top, minWidth: Math.max(r.width, 220) });
  }, [anchor]);

  useEffect(() => { if (box) inputRef.current?.focus(); }, [box]);

  // When a chip enters edit mode, focus its input.
  useEffect(() => {
    if (editIdx !== null) chipEditRef.current?.focus();
  }, [editIdx]);

  const addChip = () => {
    const v = text.trim();
    if (v) { setChips(c => [...c, v]); setText(''); }
  };

  // Finalise an in-progress chip edit and return the updated chips array.
  const resolveChipEdit = (currentChips) => {
    if (editIdx === null) return currentChips;
    const v = editText.trim();
    if (v) {
      const next = [...currentChips];
      next[editIdx] = v;
      return next;
    }
    // Empty → remove the chip
    return currentChips.filter((_, j) => j !== editIdx);
  };

  const done = (chipsNow, move) => {
    if (committedRef.current) return;
    committedRef.current = true;
    const resolved = resolveChipEdit(chipsNow);
    const v = text.trim();
    const final = v ? [...resolved, v] : resolved;
    commit(final.join(delimiter), move);
  };

  const startChipEdit = (i, chip) => {
    // Save any current chip edit first.
    if (editIdx !== null) {
      const v = editText.trim();
      setChips(c => {
        const next = [...c];
        if (v) next[editIdx] = v;
        else next.splice(editIdx, 1);
        return next;
      });
    }
    setEditIdx(i);
    setEditText(chip);
  };

  const finishChipEdit = (save = true) => {
    if (editIdx === null) return;
    if (save) {
      const v = editText.trim();
      setChips(c => {
        const next = [...c];
        if (v) next[editIdx] = v;
        else next.splice(editIdx, 1);
        return next;
      });
    }
    setEditIdx(null);
    setEditText('');
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const handleContainerBlur = (e) => {
    // Ignore focus moves that stay inside the editor.
    if (containerRef.current?.contains(e.relatedTarget)) return;
    // Leaving the editor entirely — commit using latest chips from ref.
    done(chipsRef.current, null);
  };

  if (!box) return null;
  return createPortal(
    <div
      ref={containerRef}
      className="dhg-chipeditor"
      style={{ left: box.left, top: box.top, minWidth: box.minWidth }}
      onMouseDown={e => e.stopPropagation()}
      onBlur={handleContainerBlur}
    >
      {chips.map((chip, i) => (
        editIdx === i ? (
          <span key={i} className="dhg-chip dhg-chip-editing">
            <textarea
              ref={chipEditRef}
              className="dhg-chip-edit-input"
              rows={3}
              value={editText}
              onChange={e => setEditText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); finishChipEdit(true); }
                else if (e.key === 'Escape') { e.preventDefault(); finishChipEdit(false); }
                else if (e.key === 'Tab') { e.preventDefault(); done(chipsRef.current, e.shiftKey ? 'left' : 'right'); }
              }}
            />
            <span
              className="dhg-chip-remove"
              onMouseDown={e => { e.preventDefault(); setEditIdx(null); setChips(c => c.filter((_, j) => j !== i)); setTimeout(() => inputRef.current?.focus(), 0); }}
            >×</span>
          </span>
        ) : (
          <span key={i} className="dhg-chip">
            <button
              className="dhg-chip-label"
              type="button"
              onMouseDown={e => { e.preventDefault(); startChipEdit(i, chip); }}
            >{chip}</button>
            <span
              className="dhg-chip-remove"
              onMouseDown={e => { e.preventDefault(); setChips(c => c.filter((_, j) => j !== i)); }}
            >×</span>
          </span>
        )
      ))}
      <input
        ref={inputRef}
        className="dhg-chip-input"
        value={text}
        placeholder={chips.length ? '' : 'type, then Enter to add…'}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (text.trim()) addChip();
            else done(chips, 'down');
          } else if (e.key === 'Tab') {
            e.preventDefault();
            done(chips, e.shiftKey ? 'left' : 'right');
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          } else if (e.key === 'Backspace' && !text) {
            e.preventDefault();
            setChips(c => c.slice(0, -1));
          }
        }}
      />
    </div>,
    document.body
  );
}

export const EDITORS = {
  text: TextEditor,
  longtext: LongTextEditor,
  select: SelectEditor,
  multi: MultiEditor,
  chips: ChipEditor,
  date: DateEditor,
  datetime: DateEditor,
  time: DateEditor,
};
