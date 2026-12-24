import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const labels = (root) => [...root.querySelectorAll('thead .dhg-colhead-label')].map((s) => s.textContent);

describe('One header row from colHeaders (Schema Builder translation table)', () => {
  it('shows the colHeaders array, and follows updateSettings', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, {
        data: [{ type: 'Schema', key: 'S', title: 'Hello' }],
        columns: [{ data: 'type' }, { data: 'key' }, { data: 'title' }],
        colHeaders: ['Type', 'Key', 'Title'],
        fixedColumnsStart: 2,
      });
    });
    expect(root.querySelectorAll('thead tr').length).toBe(1);
    expect(labels(root)).toEqual(['Type', 'Key', 'Title']);
    expect(hot.getColHeader(2)).toBe('Title');
    act(() => hot.updateSettings({ colHeaders: ['Type', 'Key', 'Titre'] }));
    expect(labels(root)).toEqual(['Type', 'Key', 'Titre']);
  });

  it('takes colHeaders as a function of the column', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, { data: [['a', 'b']], columns: [{ data: 0 }, { data: 1 }], colHeaders: (c) => 'Col ' + (c + 1) });
    });
    expect(labels(root)).toEqual(['Col 1', 'Col 2']);
    expect(hot.getColHeader()).toEqual(['Col 1', 'Col 2']);
  });
});
