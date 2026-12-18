import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  document.body.innerHTML = '';
});

// 24px rows under a 26px header; 52px row numbers; 100px columns, the first frozen.
const VIEW_ROWS = 10;
const make = () => {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const columns = Array.from({ length: 20 }, (_, c) => ({ data: c, title: 'c' + c, width: 100 }));
  const data = Array.from({ length: 1000 }, (_, r) => columns.map((_, c) => `r${r}c${c}`));
  let hot;
  act(() => {
    hot = new HotShim(root, { rowIndexing: 'visual', columns, data, fixedColumnsLeft: 1, colHeaders: true, rowHeaders: true });
  });
  const el = root.querySelector('.dhg-scroll');
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 26 + VIEW_ROWS * 24 });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 52 + 100 + 400 });
  return { hot, el };
};
// Row 500 centered: 500*24 + 12 - 120; column 10 centered: 52+1000 + 50 - 152 - 200.
const ROW500 = 500 * 24 + 12 - 120;
const COL10 = 52 + 1000 + 50 - 152 - 200;

describe('Scrolling to a cell', () => {
  it('centers an off-screen cell both ways, straight away', () => {
    const { hot, el } = make();
    act(() => {
      hot.scrollToCell(500, 10);
      expect([el.scrollTop, el.scrollLeft]).toEqual([ROW500, COL10]); // readable at once
    });
    expect([el.scrollTop, el.scrollLeft]).toEqual([ROW500, COL10]);
  });

  it('leaves a shown cell alone, unless asked to center its row', () => {
    const { hot, el } = make();
    act(() => hot.scrollToCell(500, 10));
    act(() => hot.scrollToCell(503, 11)); // already on screen
    expect([el.scrollTop, el.scrollLeft]).toEqual([ROW500, COL10]);
    act(() => hot.scrollToCell(503, 11, { align: 'center' }));
    expect([el.scrollTop, el.scrollLeft]).toEqual([ROW500 + 3 * 24, COL10]);
    act(() => hot.scrollToCell(503, 0, { align: 'center' })); // frozen column: no sideways move
    expect(el.scrollLeft).toBe(COL10);
  });

  it('moves only as far as needed with nearest, and keeps Handsontable snaps', () => {
    const { hot, el } = make();
    act(() => hot.scrollToCell(500, 10, { align: 'nearest' }));
    expect(el.scrollTop).toBe(501 * 24 - 240); // row at the bottom edge
    act(() => hot.scrollViewportTo({ row: 100, verticalSnap: 'top' }));
    expect(el.scrollTop).toBe(100 * 24);
    act(() => hot.scrollViewportTo({ col: 15, horizontalSnap: 'end' }));
    expect(el.scrollLeft).toBe(52 + 1600 - 552);
  });

  it('animates both directions in one scroll when smooth', () => {
    const { hot, el } = make();
    const calls = [];
    el.scrollTo = (o) => calls.push(o);
    act(() => hot.scrollToCell(500, 10, { smooth: true }));
    expect(calls[0]).toEqual({ top: ROW500, left: COL10, behavior: 'smooth' });
  });

  it('centers what the next and previous arrows step to, revealing hidden rows', () => {
    const { hot, el } = make();
    act(() => hot.getPlugin('hiddenRows').hideRows([700]));
    const list = [{ row: 10, col: 1 }, { row: 700, col: 12 }];
    let hit;
    act(() => (hit = hot.stepThrough(list, 1, { from: { row: 10, col: 1 }, scope: 'all' })));
    expect([hit.row, hit.col]).toEqual([700, 12]);
    expect(el.scrollTop).toBe(700 * 24 + 12 - 120);
    expect(el.scrollLeft).toBe(52 + 1200 + 50 - 152 - 200);
  });
});
