import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import { placeTip, attachValidationTip } from '../../grid-prototype/demo/validationTip.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// Grid body seen from 100 (header bottom) to 500, 0..800 across, frozen columns up to 120.
const view = { top: 100, bottom: 500, left: 0, right: 800, frozenRight: 120 };
const tip = { width: 300, height: 30 };

describe('placeTip', () => {
  it('goes below the cell when there is room', () => {
    expect(placeTip({ top: 200, bottom: 224, left: 300 }, tip, view)).toEqual({ top: 228, left: 300, side: 'below' });
  });

  it('goes above near the bottom of the grid', () => {
    expect(placeTip({ top: 470, bottom: 494, left: 300 }, tip, view)).toEqual({ top: 436, left: 300, side: 'above' });
  });

  it('goes below an open editor, not over it, and above it when the editor reaches the bottom', () => {
    const cell = { top: 200, bottom: 224, left: 300, right: 400 };
    // a multi-line box from the cell down to 300
    expect(placeTip({ top: 200, bottom: 300, left: 300 }, tip, view, cell).top).toBe(304);
    // a menu from the cell down to 490: no room below, so above the cell
    expect(placeTip({ top: 200, bottom: 490, left: 300 }, tip, view, cell)).toMatchObject({ top: 166, side: 'above' });
  });

  it('never covers the column header', () => {
    // a tall editor fills the body; the side with more room wins, kept below the header
    const at = placeTip({ top: 110, bottom: 480, left: 300 }, tip, view, { top: 110, bottom: 134, left: 300, right: 400 });
    expect(at.top).toBeGreaterThanOrEqual(view.top);
    expect(at.top + tip.height).toBeLessThanOrEqual(view.bottom);
  });

  it('stays inside the grid on the right', () => {
    expect(placeTip({ top: 200, bottom: 224, left: 700 }, tip, view).left).toBe(500);
  });

  it('is hidden when the cell has scrolled under the header or behind frozen columns', () => {
    expect(placeTip({ top: 70, bottom: 94, left: 300 }, tip, view)).toBeNull();
    expect(placeTip({ top: 200, bottom: 224, left: 20 }, tip, view, { top: 200, bottom: 224, right: 110, frozen: false })).toBeNull();
    expect(placeTip({ top: 200, bottom: 224, left: 20 }, tip, view, { top: 200, bottom: 224, right: 110, frozen: true })).not.toBeNull();
  });
});

describe('cell geometry and the message', () => {
  const make = () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, { columns: [{ name: 'id' }, { name: 'note' }], data: [['a', 'x'], ['b', 'y'], ['c', 'z']] });
    });
    return hot;
  };

  it('getCell finds a rendered cell by raw row, and not a hidden one', () => {
    const hot = make();
    expect(hot.getCell(1, 1).textContent).toBe('y');
    act(() => hot.getPlugin('hiddenRows').hideRows([1]));
    expect(hot.getCell(1, 1)).toBeNull();
    expect(hot.getCell(2, 1).textContent).toBe('z');
  });

  it('getActiveEditor is null until a cell is being edited', () => {
    const hot = make();
    expect(hot.getActiveEditor()).toBeNull();
    hot._editing = { row: 2, col: 1 };
    const ed = hot.getActiveEditor();
    expect([ed.row, ed.col, ed.isOpened()]).toEqual([2, 1, true]);
    expect(ed.getBoxes().length).toBe(1);
  });

  it('shows the selected cell\'s message below it, and hides it for a valid cell', () => {
    const hot = make();
    const rect = (top, bottom, left, right) => () => ({ top, bottom, left, right, width: right - left, height: bottom - top });
    const scroll = hot.rootElement.querySelector('.dhg-scroll');
    scroll.getBoundingClientRect = rect(0, 500, 0, 800);
    Object.defineProperty(scroll, 'clientHeight', { value: 500 });
    Object.defineProperty(scroll, 'clientWidth', { value: 800 });
    hot.rootElement.querySelector('thead').getBoundingClientRect = rect(0, 50, 0, 800);
    hot.getCell(1, 1).getBoundingClientRect = rect(74, 98, 200, 300);
    const update = attachValidationTip(hot, (r, c) => (r === 1 && c === 1 ? 'Not in menu: y' : null));
    const bar = document.getElementById('validation-status-bar');
    bar.getBoundingClientRect = rect(0, 26, 0, 200);
    act(() => hot.selectCell(1, 1));
    update();
    expect(bar.style.display).toBe('block');
    expect(bar.textContent).toBe('Not in menu: y');
    expect([bar.style.top, bar.style.left, bar.dataset.side]).toEqual(['102px', '200px', 'below']);
    act(() => hot.selectCell(0, 1));
    update();
    expect(bar.style.display).toBe('none');
  });
});
