import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import flatpickr from 'flatpickr';
import 'flatpickr/dist/flatpickr.min.css';
import { displayValue, splitMulti, joinMulti, parseDate, formatDate } from './columns.js';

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

/** Fixed-position panel under (or above) the cell, portalled to <body>. */
function Dropdown({ anchor, children, rows, width = 320, panelRef, maxRows = MAX_ROWS }) {
  const [pos, setPos] = useState(null);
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
    });
  }, [anchor, rows, width]);
  if (!pos) return null;
  return createPortal(
    <div
      ref={panelRef}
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

/** Options filtered by typed text; keeps parents of matching children so the tree reads well. */
function useFiltered(options, text) {
  return useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!t) return options;
    return options.filter(
      (o) => String(o.label).toLowerCase().includes(t) || String(o._id).toLowerCase().includes(t)
    );
  }, [options, text]);
}

function OptionList({ options, active, setActive, isSelected, onPick, multi }) {
  const listRef = useRef(null);
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  if (options.length === 0) return <div className="dhg-option dhg-empty">No match</div>;
  return (
    <div ref={listRef}>
      {options.map((o, i) => (
        <div
          key={o._id}
          className={
            'dhg-option' + (i === active ? ' dhg-active' : '') + (isSelected(o._id) ? ' dhg-selected' : '')
          }
          style={{ paddingLeft: 8 + (o.depth || 0) * 14 }}
          title={o._id === o.label ? o.label : `${o.label}  [stored as: ${o._id}]`}
          onMouseEnter={() => setActive(i)}
          onClick={() => onPick(o)}
        >
          {multi && <span className="dhg-check">{isSelected(o._id) ? '☑' : '☐'}</span>}
          {o.label}
        </div>
      ))}
    </div>
  );
}

/** Single key-value picklist: shows labels, commits the option's _id. */
export function SelectEditor({ column, value, initial, anchor, commit, cancel }) {
  const options = column.source;
  const [text, setText] = useState(initial ?? '');
  const filtered = useFiltered(options, text);
  const startIndex = Math.max(0, filtered.findIndex((o) => o._id === value));
  const [active, setActive] = useState(initial ? 0 : startIndex);
  const ref = useRef(null);
  useEffect(() => ref.current.focus(), []);
  useEffect(() => setActive((a) => Math.min(a, Math.max(0, filtered.length - 1))), [filtered]);

  const pick = (o, move = 'down') => commit(o ? o._id : null, move);
  return (
    <>
      <input
        ref={ref}
        className="dhg-input"
        placeholder={displayValue(column, value) || 'type to filter'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            if (filtered[active]) pick(filtered[active], keyMove(e));
            else if (!text) commit(value, keyMove(e));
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
      <Dropdown anchor={anchor} rows={filtered.length + 1}>
        <div className="dhg-option dhg-clear" onClick={() => pick(null)}>
          (clear)
        </div>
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
export function MultiEditor({ column, value, initial, anchor, commit, cancel }) {
  const options = column.source;
  const [chosen, setChosen] = useState(() => splitMulti(value));
  const [text, setText] = useState(initial ?? '');
  const filtered = useFiltered(options, text);
  const [active, setActive] = useState(0);
  const ref = useRef(null);
  useEffect(() => ref.current.focus(), []);
  const toggle = (o) =>
    setChosen((c) => (c.includes(o._id) ? c.filter((x) => x !== o._id) : [...c, o._id]));
  // Keep the schema's option order in the stored value
  const ordered = () => {
    const order = new Map(options.map((o, i) => [o._id, i]));
    return [...chosen].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  };
  return (
    <>
      <input
        ref={ref}
        className="dhg-input"
        placeholder={chosen.map((id) => column.optionById.get(id)?.label ?? id).join('; ') || 'type to filter'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === ' ' && !text) {
            e.preventDefault();
            if (filtered[active]) toggle(filtered[active]);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            commit(joinMulti(ordered()), keyMove(e));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={() => commit(joinMulti(ordered()), null)}
      />
      <Dropdown anchor={anchor} rows={filtered.length + 1}>
        <div className="dhg-hint">Space or click to tick · Enter to save · Esc to cancel</div>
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
 * menu entries like "Missing" can be typed), with a native picker and, when the
 * slot also has a menu (any_of date + NullValueMenu), the menu choices below.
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
        rows={(kind === 'date' ? 13 : kind === 'time' ? 5 : 15) + options.length}
        maxRows={20}
        width={330}
        panelRef={panelRef}
      >
        <div className="dhg-picker">
          <Calendar kind={kind} format={column.format} text={text} onPick={setText} />
          <button type="button" onClick={() => done(text, 'down')}>
            OK
          </button>
        </div>
        <div className="dhg-hint">Format: {column.format}</div>
        {options.map((o) => (
          <div key={o._id} className="dhg-option" onClick={() => commit(o._id, 'down')}>
            {o.label}
          </div>
        ))}
      </Dropdown>
    </>
  );
}

export const EDITORS = {
  text: TextEditor,
  select: SelectEditor,
  multi: MultiEditor,
  date: DateEditor,
  datetime: DateEditor,
  time: DateEditor,
};
