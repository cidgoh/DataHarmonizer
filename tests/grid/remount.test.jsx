import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

describe('A grid made again on the same element', () => {
  it('stays on the page after the old grid finishes unmounting', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const columns = [{ data: 0, title: 'a' }];
    let first;
    act(() => (first = new HotShim(root, { columns, data: [['old']] })));
    let second;
    act(() => {
      first.destroy(); // as DataHarmonizer.createHot() does when a schema loads
      second = new HotShim(root, { columns, data: [['new']] });
    });
    expect(root.querySelectorAll('.dhg-scroll').length).toBe(1);
    await act(() => new Promise((r) => setTimeout(r, 20))); // the old unmount runs
    expect(root.querySelectorAll('.dhg-scroll').length).toBe(1);
    expect(root.querySelector('td[data-c="0"]').textContent).toBe('new');
    expect(second.getDataAtCell(0, 0)).toBe('new');
  });

  it('reports the width of its columns, for an element sized with fit-content', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const columns = [{ data: 0, title: 'a', width: 120 }, { data: 1, title: 'b', width: 80 }];
    let hot;
    act(() => (hot = new HotShim(root, { columns, data: [['x', 'y']] })));
    // row numbers 52 + columns 200 + scrollbar room 20
    expect(hot.getContentWidth()).toBe(272);
    expect(root.querySelector('.dhg-sizer').style.width).toBe('272px');
    act(() => hot.getPlugin('hiddenColumns').hideColumns([1]));
    expect(hot.getContentWidth()).toBe(192);
  });
});
