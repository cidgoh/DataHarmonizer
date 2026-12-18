import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

function make(settings = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => {
    hot = new HotShim(root, {
      data: [
        ['s1', 'GENEPIO:1', '2020-01-02'],
        ['s2', 'GENEPIO:2', null],
        ['s3', null, 'Missing'],
      ],
      nestedHeaders: [[{ label: 'Ids', colspan: 1 }, { label: 'Sample', colspan: 2 }], ['ID', 'Specimen', 'Date']],
      columns: [
        { name: 'id' },
        { name: 'specimen', type: 'key-value-list', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }, { _id: 'GENEPIO:2', label: 'Throat swab', depth: 1 }] },
        { name: 'date', type: 'dh.date', source: [{ _id: 'Missing', label: 'Missing' }], flatpickrConfig: { dateFormat: 'yyyy-MM-dd' } },
      ],
      fixedColumnsLeft: 1,
      minSpareRows: 2,
      ...settings,
    });
  });
  return { hot, root };
}

describe('HotShim, the Handsontable calls DataHarmonizer makes', () => {
  it('renders headers and labels, not stored values', () => {
    const { root } = make();
    const text = root.textContent;
    expect(text).toContain('Sample');
    expect(text).toContain('Nasal swab');
    expect(text).not.toContain('GENEPIO:1');
  });

  it('getData / getSourceData / counts behave like Handsontable', () => {
    const { hot } = make();
    expect(hot.countRows()).toBe(5);
    expect(hot.countEmptyRows(true)).toBe(2);
    const rowEnd = hot.countRows() - hot.countEmptyRows(true) - 1; // DataHarmonizer.validate()
    expect(hot.getData(0, 0, rowEnd, hot.countCols() - 1)).toHaveLength(3);
    expect(hot.getSourceData()[1]).toEqual(['s2', 'GENEPIO:2', null]);
    expect(hot.getColHeader()).toEqual(['ID', 'Specimen', 'Date']);
  });

  it('keeps physical rows under sorting and hiding', () => {
    const { hot } = make();
    act(() => hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'desc' }));
    act(() => hot.getPlugin('hiddenRows').hideRows([1]));
    expect(hot.toPhysicalRow(0)).toBe(2); // s3 shows first
    act(() => hot.selectCell(2, 0));
    expect(hot.getSelected()).toEqual([[2, 0, 2, 0]]);
    expect(hot.getDataAtCell(2, 0)).toBe('s3');
    expect(hot.getPlugin('hiddenRows').getHiddenRows()).toEqual([1]);
  });

  it("alter('remove_row') takes DataHarmonizer's [[index, amount]] pairs", () => {
    const { hot } = make();
    act(() => hot.alter('remove_row', [[0, 1], [2, 1]]));
    expect(hot.getDataAtCell(0, 0)).toBe('s2');
    act(() => hot.alter('insert_row_above', 0, 1));
    expect(hot.isEmptyRow(0)).toBe(true);
  });

  it('settings hooks are replaced by updateSettings, addHook hooks stay', () => {
    const calls = [];
    const { hot } = make({ afterChange: () => calls.push('settings1') });
    hot.addHook('afterChange', () => calls.push('added'));
    act(() => hot.updateSettings({ afterChange: () => calls.push('settings2') }));
    act(() => hot.setDataAtCell(0, 0, 'x'));
    expect(calls.sort()).toEqual(['added', 'settings2']);
  });

  it('awaiting addHookOnce(afterChange) after a batch of repairs resolves', async () => {
    const { hot } = make();
    const done = new Promise((resolve) => hot.addHookOnce('afterChange', resolve));
    act(() => hot.setDataAtCell([[0, 2, '2020-01-02', 'thisChange']], 'validation'));
    await expect(done).resolves.toBeDefined();
  });

  it('runs afterRenderer on each rendered cell (DataHarmonizer marks invalid cells there)', () => {
    const { hot, root } = make({
      afterRenderer: (TD, row, col) => {
        if (row === 1 && col === 2) TD.classList.add('empty-invalid-cell');
      },
    });
    act(() => hot.render());
    expect(root.querySelectorAll('td.empty-invalid-cell')).toHaveLength(1);
  });

  it('column title click selects the column and fires afterOnCellMouseDown; sorting has its own button', () => {
    const clicks = [];
    const headers = [];
    const { hot, root } = make({
      afterOnCellMouseDown: (e, coords) => clicks.push(coords),
      afterGetColHeader: (col, TH, level) => {
        if (level === 1 && col === 1) TH.classList.add('required');
        headers.push(col);
      },
    });
    const th = root.querySelector('th[data-c="1"]');
    expect(th.classList.contains('required')).toBe(true);
    act(() => th.querySelector('.dhg-colhead-label').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(clicks).toEqual([{ row: -1, col: 1 }]);
    expect(hot.model.sort).toBeFalsy();
    const [r1, c1, r2, c2] = hot.getSelectedLast();
    expect([c1, c2]).toEqual([1, 1]);
    expect(r2).toBeGreaterThan(r1);
    const btn = root.querySelector('th[data-c="1"] .dhg-sort');
    act(() => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(hot.model.sort).toEqual(expect.objectContaining({ col: 1, dir: 1 }));
    expect(clicks).toHaveLength(1);
    expect(root.querySelector('th[data-c="1"] .dhg-sort').textContent).toBe('▲');
    expect(root.querySelector('th[data-c="2"] .dhg-sort').textContent).toBe('↕');
  });

  it('a second click edits; free text gets a multi-line box, numbers keep the one-line box', () => {
    const changes = [];
    const { hot, root } = make({
      columns: [
        { name: 'id' },
        { name: 'details', datatype: 'xsd:string' },
        { name: 'age', datatype: 'xsd:integer' },
      ],
      data: [['s1', 'first line', '4']],
      afterChange: (ch) => ch && changes.push(...ch),
    });
    const cell = (c) => root.querySelector(`tr[data-r="0"] td[data-c="${c}"]`);
    const click = (el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(() => click(cell(1)));
    expect(document.querySelector('textarea.dhg-longtext')).toBeNull(); // first click only selects
    act(() => click(cell(1)));
    const box = document.querySelector('textarea.dhg-longtext');
    expect(box).not.toBeNull();
    expect(parseInt(box.style.width)).toBeGreaterThanOrEqual(250);
    expect(parseInt(box.style.height)).toBeGreaterThanOrEqual(4 * 18);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(box, 'first line\nsecond line');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBe('first line\nsecond line');
    expect(document.querySelector('textarea.dhg-longtext')).toBeNull();
    act(() => click(cell(2)));
    act(() => click(cell(2)));
    expect(cell(2).querySelector('input.dhg-input')).not.toBeNull();
    expect(document.querySelector('textarea.dhg-longtext')).toBeNull();
  });

  it('menu names show as headings that cannot be picked, as in DataHarmonizer', () => {
    const { hot, root } = make({
      columns: [
        { name: 'id' },
        {
          name: 'collector',
          type: 'key-value-list',
          source: [
            { _id: '\x00LabMenu', label: 'lab menu', optgroup: 'LabMenu', isGroupHeader: true },
            { _id: 'Lab A', label: 'Lab A', optgroup: 'LabMenu' },
            { _id: '\x00NullValueMenu', label: 'null value menu', optgroup: 'NullValueMenu', isGroupHeader: true },
            { _id: 'Missing', label: 'Missing', optgroup: 'NullValueMenu' },
          ],
        },
      ],
      data: [['s1', null]],
    });
    const cell = root.querySelector('tr[data-r="0"] td[data-c="1"]');
    const click = () => {
      cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(click);
    act(click);
    const heads = [...document.querySelectorAll('.dhg-option.dhg-optgroup')].map((e) => e.textContent);
    expect(heads).toEqual(['lab menu', 'null value menu']);
    expect(document.querySelector('.dhg-option.dhg-active').textContent).toBe('Lab A');
    const input = document.querySelector('.dhg-editor input');
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(document.querySelector('.dhg-option.dhg-active').textContent).toBe('Missing');
    // clicking a heading does nothing
    act(() => document.querySelector('.dhg-option.dhg-optgroup').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBeNull();
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBe('Missing');
    // a typed "lab" can't be matched to the heading
    hot.setDataAtCell(0, 1, 'lab menu');
    expect(hot.getDataAtCell(0, 1)).toBe('lab menu');
  });

  it('chosen items have their own style; "show selected only" lists just them', () => {
    const opts = ['A', 'B', 'C', 'D', 'E'].map((x) => ({ _id: x, label: 'Item ' + x }));
    const { hot, root } = make({
      columns: [{ name: 'id' }, { name: 'many', type: 'key-value-list', multivalued: true, source: opts }],
      data: [['s1', 'B; D']],
    });
    const cell = root.querySelector('tr[data-r="0"] td[data-c="1"]');
    const click = (el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(() => click(cell));
    act(() => click(cell));
    const labels = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent.replace(/^[☐☑]/, ''));
    expect(labels('.dhg-option.dhg-selected')).toEqual(['Item B', 'Item D']);
    const cmd = (t) => [...document.querySelectorAll('.dhg-cmd')].find((e) => e.textContent.startsWith(t));
    expect(cmd('(show selected only').textContent).toBe('(show selected only: 2)');
    act(() => cmd('(show selected only').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(labels('.dhg-option:not(.dhg-optgroup)')).toEqual(['Item B', 'Item D']);
    // untick D; it stays listed so it can be ticked again
    act(() => [...document.querySelectorAll('.dhg-option')].find((e) => e.textContent.endsWith('Item D')).dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(labels('.dhg-option:not(.dhg-optgroup)')).toEqual(['Item B', 'Item D']);
    expect(labels('.dhg-option.dhg-selected')).toEqual(['Item B']);
    act(() => cmd('(show all)').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(document.querySelectorAll('.dhg-option').length).toBe(5);
    const input = document.querySelector('.dhg-editor input');
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBe('B');
  });

  it('a stored value that is not on the menu is listed, so "show selected only" finds it', () => {
    const opts = [{ _id: 'en', label: 'English (en)' }, { _id: 'fr', label: 'French (fr)' }];
    const { hot, root } = make({
      columns: [{ name: 'id' }, { name: 'langs', type: 'key-value-list', multivalued: true, source: opts }],
      data: [['s1', 'fr-CA']],
    });
    const cell = root.querySelector('tr[data-r="0"] td[data-c="1"]');
    const click = (el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(() => click(cell));
    act(() => click(cell));
    const labels = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent.replace(/^[☐☑]/, ''));
    const cmd = (t) => [...document.querySelectorAll('.dhg-cmd')].find((e) => e.textContent.startsWith(t));
    act(() => cmd('(show selected only').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(labels('.dhg-option.dhg-selected')).toEqual(['fr-CA (not in menu)']);
    // untick it, pick fr instead
    act(() => cmd('(show all)').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const opt = (t) => [...document.querySelectorAll('.dhg-option')].find((e) => e.textContent.endsWith(t));
    act(() => opt('fr-CA (not in menu)').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    act(() => opt('French (fr)').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const input = document.querySelector('.dhg-editor input');
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(hot.getDataAtCell(0, 1)).toBe('fr');
  });

  it("the date editor shows the slot's menu beside a compact calendar, with OK under the calendar", () => {
    const changes = [];
    const { hot, root } = make({ afterChange: (ch) => ch && changes.push(...ch) });
    const cell = root.querySelector('tr[data-r="1"] td[data-c="2"]');
    const click = (el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    };
    act(() => click(cell));
    act(() => click(cell));
    const panel = document.querySelector('.dhg-dropdown .dhg-datepanel');
    expect(panel).not.toBeNull();
    expect(panel.querySelector('.dhg-datecol .dhg-calendar + .dhg-datefoot button').textContent).toBe('OK');
    const menu = [...panel.querySelectorAll('.dhg-datemenu .dhg-option')];
    expect(menu.map((o) => o.textContent)).toEqual(['Missing']);
    expect(parseInt(document.querySelector('.dhg-dropdown').style.width)).toBe(252 + 170);
    act(() => menu[0].click());
    expect(hot.getDataAtCell(1, 2)).toBe('Missing');
    // one save only: the text box losing focus afterwards must not save its old text over the pick
    expect(changes).toEqual([[1, 2, null, 'Missing']]);
  });
});
