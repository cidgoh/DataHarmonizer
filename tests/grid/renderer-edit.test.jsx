import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// Like the Schema Builder translation table: editable columns with a renderer
// that calls TextRenderer, rows as objects, one header row.
describe('Editing a cell whose column has a renderer', () => {
  it('keeps the editor and the grid, and saves the edit', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const errors = [];
    const onError = (e) => errors.push(e.message);
    window.addEventListener('error', onError);
    const data = [{ key: 'S', fr: 'Bonjour' }, { key: 'C', fr: '' }];
    let hot;
    const renderer = (h, td, row, col, prop, value, cp) => {
      HotShim.renderers.TextRenderer(h, td, row, col, prop, value || '(inherited)', cp);
      if (!value) td.classList.add('translation-inherited');
    };
    act(() => {
      hot = new HotShim(root, {
        data,
        columns: [{ data: 'key', readOnly: true }, { data: 'fr', wordWrap: true, renderer }],
        colHeaders: ['Key', 'French'],
        afterChange() {
          hot.render(); // the translation table redraws after each change
        },
      });
    });
    const cell = () => root.querySelector('tr[data-r="0"] td[data-c="1"]');
    expect(cell().textContent).toBe('Bonjour');
    const click = () => {
      cell().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      cell().dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(click);
    act(click); // second click edits
    const box = document.querySelector('.dhg-longtext, .dhg-editor input');
    expect(box).not.toBeNull();
    act(() => hot.render()); // a redraw while editing leaves the editor alone
    expect(cell().querySelector('.dhg-editor')).not.toBeNull();
    act(() => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
      set.call(box, 'Salut');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    expect(root.querySelector('.dhg-scroll')).not.toBeNull();
    expect(cell().querySelector('.dhg-editor')).toBeNull();
    expect(cell().textContent).toBe('Salut');
    expect(data[0].fr).toBe('Salut');
    expect(root.querySelector('tr[data-r="1"] td[data-c="1"]').textContent).toBe('(inherited)');
  });
});
