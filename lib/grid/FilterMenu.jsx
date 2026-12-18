import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FILTER_CONDITIONS } from './columns.js';

/** Words the filter menu shows; a page can replace any of them with settings.filterText. */
export const FILTER_TEXT = {
  byCondition: 'Filter by condition:',
  byValue: 'Filter by value:',
  search: 'Search',
  value: 'Value',
  selectAll: 'Select all',
  clear: 'Clear',
  blank: '(Blank cells)',
  ok: 'OK',
  cancel: 'Cancel',
  loading: 'Loading values…',
  more: (n) => `${n} more values; type to narrow the list`,
  none: 'No values match',
  conditions: Object.fromEntries(FILTER_CONDITIONS.map((c) => [c.op, c.label])),
};

const MAX_SHOWN = 500; // values drawn at once; the search box narrows the rest

/**
 * The header filter menu of one column: a condition (Handsontable's
 * filter_by_condition) and a tick list of the column's values
 * (filter_by_value), applied together with OK. It reads and writes the
 * filters plugin, so conditions set in code show here too.
 */
export default function FilterMenu({ hot, col, anchor, onClose }) {
  const plugin = hot.getPlugin('filters');
  const text = { ...FILTER_TEXT, ...hot.settings.filterText, conditions: { ...FILTER_TEXT.conditions, ...hot.settings.filterText?.conditions } };
  const start = useMemo(() => plugin.getColumnFilter(col), [col]);
  const [op, setOp] = useState(start.op);
  const [value, setValue] = useState(start.value);
  // A local grid answers at once; a paged source answers later (undefined
  // while loading) or has no value list (null).
  const first = useMemo(() => plugin.valueList(col), [col]);
  const pending = first && typeof first.then === 'function';
  const [list, setList] = useState(pending ? undefined : first);
  const [checked, setChecked] = useState(start.values ? new Set(start.values) : null); // null: all ticked
  const [query, setQuery] = useState('');
  const box = useRef(null);
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom, visibility: 'hidden' });

  useEffect(() => {
    if (!pending) return;
    let live = true;
    first.then(
      (l) => live && setList(l),
      () => live && setList(null)
    );
    return () => {
      live = false;
    };
  }, [first]);

  // Below the header cell, kept inside the window.
  useLayoutEffect(() => {
    const r = box.current.getBoundingClientRect();
    const left = Math.max(4, Math.min(anchor.left, window.innerWidth - r.width - 4));
    const top = Math.max(4, Math.min(anchor.bottom, window.innerHeight - r.height - 4));
    setPos({ left, top });
  }, [list]);

  useEffect(() => {
    const away = (e) => !box.current?.contains(e.target) && onClose();
    const t = setTimeout(() => window.addEventListener('mousedown', away), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', away);
    };
  }, []);

  const label = (it) => (it.key === '' ? text.blank : it.label);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => (list || []).filter((it) => !needle || label(it).toLowerCase().includes(needle)), [list, needle]);
  const isOn = (key) => !checked || checked.has(key);
  const toggle = (key) => {
    const next = new Set(checked ?? (list || []).map((it) => it.key));
    next.has(key) ? next.delete(key) : next.add(key);
    setChecked(next);
  };
  // Select all and Clear act on the values the search shows, as in Handsontable.
  const setShown = (on) => {
    const next = new Set(checked ?? (list || []).map((it) => it.key));
    for (const it of shown) on ? next.add(it.key) : next.delete(it.key);
    setChecked(next);
  };

  const apply = () => {
    const all = !list || !checked || list.every((it) => checked.has(it.key));
    const needsArg = FILTER_CONDITIONS.find((c) => c.op === op)?.arg;
    plugin.setColumnFilter(col, {
      op: needsArg && value === '' ? 'none' : op,
      value,
      values: all ? null : [...checked],
    });
    onClose();
  };
  const keys = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') onClose();
    else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      apply();
    }
  };
  const needsArg = FILTER_CONDITIONS.find((c) => c.op === op)?.arg;

  return (
    <div
      ref={box}
      className="dhg-filter-menu"
      style={pos}
      role="dialog"
      aria-label={text.byCondition}
      onKeyDown={keys}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="dhg-filter-head">{text.byCondition}</div>
      <select className="dhg-filter-op" value={op} onChange={(e) => setOp(e.target.value)} autoFocus>
        {FILTER_CONDITIONS.map((c, i) => [
          c.group && i > 0 ? <option key={'s' + i} disabled>──────────</option> : null,
          <option key={c.op} value={c.op}>
            {text.conditions[c.op]}
          </option>,
        ])}
      </select>
      {needsArg && (
        <input className="dhg-filter-arg" placeholder={text.value} value={value} onChange={(e) => setValue(e.target.value)} />
      )}
      {list !== null && (
        <>
          <div className="dhg-filter-head">{text.byValue}</div>
          <input className="dhg-filter-search" type="search" placeholder={text.search} value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="dhg-filter-links">
            <span className="dhg-cmd" onClick={() => setShown(true)}>
              {text.selectAll}
            </span>
            <span className="dhg-cmd" onClick={() => setShown(false)}>
              {text.clear}
            </span>
          </div>
          <div className="dhg-filter-values">
            {list === undefined ? (
              <div className="dhg-hint">{text.loading}</div>
            ) : shown.length === 0 ? (
              <div className="dhg-hint">{text.none}</div>
            ) : (
              shown.slice(0, MAX_SHOWN).map((it) => (
                <label key={it.key} className="dhg-filter-value" title={label(it)}>
                  <input type="checkbox" checked={isOn(it.key)} onChange={() => toggle(it.key)} />
                  <span className={it.key === '' ? 'dhg-filter-blank' : null}>{label(it)}</span>
                  <span className="dhg-filter-count">{it.count}</span>
                </label>
              ))
            )}
            {shown.length > MAX_SHOWN && <div className="dhg-hint">{text.more(shown.length - MAX_SHOWN)}</div>}
          </div>
        </>
      )}
      <div className="dhg-filter-actions">
        <button type="button" className="dhg-filter-ok" onClick={apply}>
          {text.ok}
        </button>
        <button type="button" className="dhg-filter-cancel" onClick={onClose}>
          {text.cancel}
        </button>
      </div>
    </div>
  );
}
