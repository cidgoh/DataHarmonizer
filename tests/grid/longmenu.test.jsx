import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

// A picklist of many thousands of items draws only the rows in view.

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// Each test leaves its editor open; start the next one with an empty page.
afterEach(() => {
  document.body.innerHTML = '';
});

const N = 20000;
const opts = Array.from({ length: N }, (_, i) => ({ _id: 'T' + i, label: 'Term ' + i }));

function open(value = null, multivalued = false) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => {
    hot = new HotShim(root, {
      columns: [{ name: 'id' }, { name: 'term', type: 'key-value-list', multivalued, source: opts }],
      data: [['s1', value]],
    });
  });
  const cell = root.querySelector('tr[data-r="0"] td[data-c="1"]');
  const click = () => {
    cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
  };
  act(click);
  act(click);
  return { hot, root };
}
const shown = () => [...document.querySelectorAll('.dhg-option:not(.dhg-empty)')];
const key = (k) =>
  act(() => document.querySelector('.dhg-editor input').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));

describe('Long picklists', () => {
  it('draws a window of rows, not all of them', () => {
    const { hot } = open();
    expect(shown().length).toBeGreaterThan(5);
    expect(shown().length).toBeLessThan(100);
    expect(shown()[0].textContent).toBe('Term 0');
    // spacer below keeps the scroll height of the whole list
    const list = document.querySelector('.dhg-optlist-windowed');
    const spacer = list.lastElementChild;
    expect(parseInt(spacer.style.height, 10)).toBeGreaterThan((N - 100) * 24);
  });

  it('opens at the stored value, and arrow keys move through the window', () => {
    const { hot } = open('T12345');
    const active = document.querySelector('.dhg-option.dhg-active');
    expect(active.textContent).toBe('Term 12345');
    expect(shown().length).toBeLessThan(100);
    key('ArrowDown');
    expect(document.querySelector('.dhg-option.dhg-active').textContent).toBe('Term 12346');
  });

  it('scrolling the panel draws the rows now in view', () => {
    const { hot } = open();
    const panel = document.querySelector('.dhg-dropdown');
    act(() => {
      panel.scrollTop = 5000 * 24;
      panel.dispatchEvent(new Event('scroll'));
    });
    const labels = shown().map((e) => e.textContent);
    expect(labels).toContain('Term 5005');
    expect(labels).not.toContain('Term 0');
  });

  it('typing filters the whole list and commits the picked value', () => {
    const { hot } = open();
    const input = document.querySelector('.dhg-editor input');
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(input, 'Term 1999');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const labels = shown().map((e) => e.textContent);
    expect(labels[0]).toBe('Term 1999');
    act(() => shown()[0].dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBe('T1999');
  });

  it('multi-select shows a chosen item far down the list', () => {
    const { hot } = open('T15000', true);
    // "(show selected only)" brings a chosen item from far down the list
    const cmd = [...document.querySelectorAll('.dhg-cmd')].find((e) => e.textContent.startsWith('(show selected only'));
    expect(cmd.textContent).toBe('(show selected only: 1)');
    act(() => cmd.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(document.querySelector('.dhg-option.dhg-selected')?.textContent.replace(/^[☐☑]/, '')).toBe('Term 15000');
    // scrolling there shows it ticked in the whole list too
    act(() => [...document.querySelectorAll('.dhg-cmd')].find((e) => e.textContent === '(show all)').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const panel = document.querySelector('.dhg-dropdown');
    act(() => {
      panel.scrollTop = 14995 * 24;
      panel.dispatchEvent(new Event('scroll'));
    });
    expect(document.querySelector('.dhg-option.dhg-selected')?.textContent.replace(/^[☐☑]/, '')).toBe('Term 15000');
  });
});
