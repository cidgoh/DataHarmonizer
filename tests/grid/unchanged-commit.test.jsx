import { it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// A minimum_value of 0 loaded from a schema is the number 0; the editor gives
// the text "0". Enter without typing must not count as a change.
function editAndEnter(root, row, col, text) {
  const cell = () => root.querySelector(`tr[data-r="${row}"] td[data-c="${col}"]`);
  const click = () => {
    cell().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell().dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
  };
  act(click);
  act(click);
  const box = document.querySelector('.dhg-editor input, .dhg-longtext');
  if (text !== undefined) {
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
}

it('Enter on an untouched number cell fires no change; a real edit does', () => {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const data = [['ns_per_100_kbp', 0, null]];
  const seen = [];
  let hot;
  act(() => {
    hot = new HotShim(root, {
      data,
      columns: [{ data: 0 }, { data: 1 }, { data: 2 }],
      beforeChange: (ch) => seen.push(['before', ...ch.map((c) => c.slice())]),
      afterChange: (ch, src) => seen.push(['after', src]),
    });
  });
  editAndEnter(root, 0, 1);
  editAndEnter(root, 0, 2);
  expect(seen).toEqual([]);
  expect(data[0][1]).toBe(0);
  editAndEnter(root, 0, 1, '5');
  expect(data[0][1]).toBe('5');
  expect(seen.map((s) => s[0])).toEqual(['before', 'after']);
});
