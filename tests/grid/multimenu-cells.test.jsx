import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

// A multivalued menu column as DataHarmonizer sets it up (type 'autocomplete'
// with editor 'text' to keep Handsontable's own dropdown away) opens the menu
// editor, also when the table has a cells() function, as Schema Builder's
// Schema tab does for its Translations column.

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  document.body.innerHTML = '';
});

const languages = [
  { _id: 'fr', label: 'French (fr)' },
  { _id: 'de', label: 'German (de)' },
];

function openCell(cells) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  act(() => {
    new HotShim(root, {
      columns: [
        { name: 'name' },
        { name: 'locales', type: 'autocomplete', editor: 'text', multivalued: true, source: languages },
      ],
      data: [['mpox', null]],
      ...(cells ? { cells } : {}),
    });
  });
  const cell = root.querySelector('tr[data-r="0"] td[data-c="1"]');
  const click = () => {
    cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
  };
  act(click);
  act(click);
}

describe('Multivalued menu column', () => {
  it('opens its menu without a cells() function', () => {
    openCell();
    expect(document.querySelector('.dhg-dropdown')).toBeTruthy();
  });

  it('opens its menu with a cells() function that sets no editor', () => {
    openCell(() => ({ className: 'x' }));
    expect(document.querySelector('.dhg-dropdown')).toBeTruthy();
    const labels = [...document.querySelectorAll('.dhg-option')].map((o) => o.textContent).join(' ');
    expect(labels).toContain('French (fr)');
    expect(labels).toContain('German (de)');
  });

  it('still lets cells() give a cell its own editor', () => {
    openCell(() => ({ editor: 'chips' }));
    expect(document.querySelector('.dhg-chipeditor')).toBeTruthy();
    expect(document.querySelector('.dhg-dropdown')).toBeNull();
  });
});
