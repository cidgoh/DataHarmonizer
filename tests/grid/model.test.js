import { describe, it, expect, vi } from 'vitest';
import { GridModel } from '../../lib/grid/GridModel.js';
import { makeColumn, parseDate, formatDate, toNative, fromNative } from '../../lib/grid/columns.js';
import { parseTSV, toTSV } from '../../lib/grid/clipboard.js';

const cols = (n) => Array.from({ length: n }, (_, i) => makeColumn({ name: 'c' + i }, i));

describe('GridModel raw rows and view', () => {
  it('keeps spare blank rows at the end', () => {
    const m = new GridModel({ columns: cols(2), data: [['a', 'b']], minSpareRows: 3 });
    expect(m.rows.length).toBe(4);
    m.setCells([[3, 0, 'x']]);
    expect(m.rows.length).toBe(7);
    expect(m.countEmptyRows(true)).toBe(3);
  });

  it('hides rows without touching raw data, and sorts only the view', () => {
    const m = new GridModel({ columns: cols(1), data: [['b'], ['c'], ['a'], [null]] });
    m.hideRows([1]);
    expect(m.view()).toEqual([0, 2, 3]);
    m.setSort(0, 1);
    expect(m.view()).toEqual([2, 0, 3]); // empty row stays last
    m.setSort(0, -1);
    expect(m.view()).toEqual([0, 2, 3]);
    expect(m.rows.map((r) => r[0])).toEqual(['b', 'c', 'a', null]);
  });

  it('sorts picklist columns by label, not stored value', () => {
    const col = makeColumn({ type: 'key-value-list', source: [{ _id: 'z1', label: 'Apple' }, { _id: 'a1', label: 'Zebra' }] }, 0);
    const m = new GridModel({ columns: [col], data: [['a1'], ['z1']] });
    m.setSort(0, 1);
    expect(m.view()).toEqual([1, 0]);
  });

  it('runs beforeChange with Handsontable-shaped changes; can cancel, edit and add', () => {
    const m = new GridModel({ columns: cols(2), data: [['a', 'b']] });
    const edit = (changes) => {
      expect(changes[0]).toEqual([0, 0, 'a', 'x']);
      changes[0][3] = 'X';
      changes.push([0, 1, undefined, 'triggered']);
    };
    m.addHook('beforeChange', edit);
    m.setCells([[0, 0, 'x']]);
    expect(m.getRow(0)).toEqual(['X', 'triggered']);
    m.removeHook('beforeChange', edit);
    m.addHook('beforeChange', () => false);
    expect(m.setCells([[0, 0, 'y']])).toBe(false);
    expect(m.get(0, 0)).toBe('X');
  });

  it('fires afterChange even when the value is unchanged (DataHarmonizer awaits it)', () => {
    const m = new GridModel({ columns: cols(1), data: [['a']] });
    const after = vi.fn();
    m.addHook('afterChange', after, true);
    m.setCells([[0, 0, 'a']], 'validation');
    expect(after).toHaveBeenCalledWith([[0, 0, 'a', 'a']], 'validation');
    m.setCells([[0, 0, 'b']]);
    expect(after).toHaveBeenCalledTimes(1); // once-hook removed
  });

  it('shifts hidden rows on insert and remove, and undo restores them', () => {
    const m = new GridModel({ columns: cols(1), data: [['0'], ['1'], ['2'], ['3']] });
    m.hideRows([2]);
    m.insertRows(1, 2);
    expect([...m.hiddenRows]).toEqual([4]);
    expect(m.get(4, 0)).toBe('2');
    m.removeRows([0, 4]);
    expect(m.rows.map((r) => r[0])).toEqual([null, null, '1', '3']);
    expect([...m.hiddenRows]).toEqual([]);
    m.undo();
    expect(m.rows.map((r) => r[0])).toEqual(['0', null, null, '1', '2', '3']);
    expect([...m.hiddenRows]).toEqual([4]);
    m.undo();
    expect(m.rows.map((r) => r[0])).toEqual(['0', '1', '2', '3']);
    expect([...m.hiddenRows]).toEqual([2]);
  });

  it('undoes and redoes cell edits', () => {
    const m = new GridModel({ columns: cols(1), data: [['a']] });
    m.setCells([[0, 0, 'b']]);
    m.undo();
    expect(m.get(0, 0)).toBe('a');
    m.redo();
    expect(m.get(0, 0)).toBe('b');
  });

  it('runs beforeChange on undo and redo; a refusal leaves both stacks as they were', () => {
    const m = new GridModel({ columns: cols(2), data: [['a', '1'], ['b', '2']] });
    const seen = [];
    let refuse = false;
    m.addHook('beforeChange', (changes, source) => {
      seen.push([source, changes.map((c) => c && c.slice())]);
      if (refuse) return false;
    });
    m.setCells([[0, 0, 'x']]);
    m.setCells([[1, 0, 'a']]); // allowed now that row 0 is x
    expect(m.undo()).toBe(true);
    expect(seen.at(-1)).toEqual(['UndoRedo.undo', [[1, 0, 'a', 'b']]]);
    refuse = true; // e.g. undoing row 0 would now clash with something
    expect(m.undo()).toBe(false);
    expect(m.get(0, 0)).toBe('x');
    expect(m.undoStack.length).toBe(1);
    expect(m.redoStack.length).toBe(1);
    refuse = false;
    expect(m.redo()).toBe(true);
    expect(seen.at(-1)).toEqual(['UndoRedo.redo', [[1, 0, 'b', 'a']]]);
    expect(m.get(1, 0)).toBe('a');
    // a hook can repair the value being written by an undo
    m.addHook('beforeChange', (changes) => changes.forEach((c) => c && (c[3] = String(c[3]).toUpperCase())));
    m.undo();
    expect(m.get(1, 0)).toBe('B');
  });
});

describe('columns', () => {
  it('stores keys and shows labels; accepts pasted labels', () => {
    const c = makeColumn({ type: 'key-value-list', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }] }, 0);
    expect(c.editor).toBe('select');
    expect(c.labelOf('GENEPIO:1')).toBe('Nasal swab');
    expect(c.resolve('nasal SWAB')).toBe('GENEPIO:1');
    expect(c.resolve('GENEPIO:1')).toBe('GENEPIO:1');
    expect(c.resolve('something else')).toBe('something else');
  });

  it('multivalued columns show each label', () => {
    const c = makeColumn({ type: 'autocomplete', source: [{ _id: 'a', label: 'A' }, { _id: 'b', label: 'B' }] }, 0);
    expect(c.editor).toBe('multi');
    expect(c.labelOf('a;b')).toBe('A; B');
  });

  it('an app can store multivalued items with its own delimiter', () => {
    const c = makeColumn({ type: 'autocomplete', source: [{ _id: 'a', label: 'A' }, { _id: 'b', label: 'B' }] }, 0,
      { multivaluedDelimiter: '|' });
    expect(c.delimiter).toBe('|');
    expect(c.labelOf('a|b')).toBe('A|B');
  });

  it('parses and formats the date-fns patterns DataHarmonizer uses', () => {
    const d = parseDate('2024-02-29 03:15 PM', 'yyyy-MM-dd hh:mm aa');
    expect(formatDate(d, 'yyyy-MM-dd HH:mm')).toBe('2024-02-29 15:15');
    expect(parseDate('2023-02-31', 'yyyy-MM-dd')).toBeNull();
    expect(parseDate('Missing', 'yyyy-MM-dd')).toBeNull();
    expect(toNative('2024-02-29 03:15 PM', 'datetime', 'yyyy-MM-dd hh:mm aa')).toBe('2024-02-29T15:15');
    expect(fromNative('2024-02-29T15:15', 'datetime', 'yyyy-MM-dd hh:mm aa')).toBe('2024-02-29 03:15 PM');
    expect(fromNative('09:05', 'time', 'hh:mm aa')).toBe('09:05 AM');
    expect(fromNative('2020-03-16', 'date', 'yyyy-MM-dd')).toBe('2020-03-16');
  });
});

describe('clipboard', () => {
  it('round-trips Excel TSV with quotes, tabs and newlines', () => {
    const lines = [['a', 'b\tc'], ['say "hi"', 'two\nlines']];
    expect(parseTSV(toTSV(lines))).toEqual(lines);
    expect(parseTSV('x\ty\r\n1\t2\r\n')).toEqual([['x', 'y'], ['1', '2']]);
  });
});
