import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import { GridModel } from '../../lib/grid/GridModel.js';
import { makeSimServer } from '../../grid-prototype/demo/simServer.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const columns = [
  { name: 'id' },
  { name: 'specimen', type: 'key-value-list', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }, { _id: 'GENEPIO:2', label: 'Anal swab' }] },
  { name: 'date', type: 'dh.date', flatpickrConfig: { dateFormat: 'yyyy-MM-dd' } },
];

async function make(total) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => {
    hot = new HotShim(root, { columns, data: [], height: 600 });
  });
  const server = makeSimServer({ columns: hot.model.columns, slots: [], total, latency: 0 });
  await act(async () => {
    await hot.setDataSource(server, { pageSize: 50, maxPages: 4 });
  });
  await act(async () => {
    await tick();
  });
  return { hot, root, server };
}

describe('Paged data source (a million records)', () => {
  it('reads only the pages on screen and keeps few in memory', async () => {
    const { hot, root, server } = await make(1_000_000);
    expect(hot.countRows()).toBe(1_000_000);
    expect(root.textContent).toContain('SIM-0000001');
    expect(server.stats.rowsSent).toBeLessThanOrEqual(100);
    for (let p = 0; p < 10; p++) hot.getDataAtCell(p * 50 * 1000, 0);
    await act(async () => {
      await tick();
    });
    expect(hot.model.pages.size).toBeLessThanOrEqual(4);
    expect(hot.getDataAtCell(9 * 50 * 1000, 0)).toBe(`SIM-${String(9 * 50 * 1000 + 1).padStart(7, '0')}`);
  });

  it('sorts on the server by label and sends edits by record key', async () => {
    const { hot, server } = await make(5000);
    await act(async () => {
      await hot.getPlugin('columnSorting').sort({ column: 1, sortOrder: 'asc' });
    });
    hot.getDataAtCell(0, 1);
    await act(async () => {
      await tick();
    });
    expect(hot.getDataAtCell(0, 1)).toBe('GENEPIO:2'); // "Anal swab" sorts before "Nasal swab"
    const key = hot.getDataAtCell(0, 0);
    await act(async () => {
      hot.setDataAtCell(0, 2, '2024-05-06');
      await tick();
    });
    expect(server.stats.saves).toBe(1);
    const again = await server.fetch(0, 1, { sort: { col: 1, dir: 1 } });
    expect(again[0][0]).toBe(key);
    expect(again[0][2]).toBe('2024-05-06');
  });

  it('shows only records matching a value by sending the filter to the server', async () => {
    const { hot, server } = await make(5000);
    const all = await server.fetch(0, 5000);
    const expected = all.filter((r) => r[1] === 'GENEPIO:2');
    const filters = hot.getPlugin('filters');
    filters.addCondition(1, 'eq', ['GENEPIO:2']);
    await act(async () => {
      await filters.filter();
    });
    expect(hot.countRows()).toBe(expected.length);
    hot.getDataAtCell(0, 0);
    await act(async () => {
      await tick();
    });
    expect(hot.getDataAtCell(0, 0)).toBe(expected[0][0]);
    expect(hot.getDataAtCell(0, 1)).toBe('GENEPIO:2');
    // sorting keeps the filter, as ORDER BY with WHERE
    await act(async () => {
      await hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'desc' });
    });
    hot.getDataAtCell(0, 0);
    await act(async () => {
      await tick();
    });
    expect(hot.countRows()).toBe(expected.length);
    expect(hot.getDataAtCell(0, 0)).toBe(expected.at(-1)[0]);
    // search looks only inside the filtered records
    let hits;
    await act(async () => {
      hits = await hot.getPlugin('search').query('SIM-000');
    });
    expect(hits.length).toBe(Math.min(1000, expected.length));
    expect(hits.every((h) => h.row < expected.length)).toBe(true);
    // clearing the conditions shows every record again
    filters.clearConditions();
    await act(async () => {
      await filters.filter();
    });
    expect(hot.countRows()).toBe(5000);
  });

  it('puts a cell back when the server refuses the edit (duplicate key)', async () => {
    const { hot, server } = await make(5000);
    const refused = [];
    hot.addHook('afterSaveRefused', (changes, err) => refused.push(err.message));
    hot.getDataAtCell(1, 0);
    await act(async () => {
      await tick();
    });
    await act(async () => {
      hot.setDataAtCell(1, 0, 'SIM-0000001'); // record 1 already has this key
      await tick();
    });
    expect(refused).toEqual(['duplicate key SIM-0000001']);
    expect(hot.getDataAtCell(1, 0)).toBe('SIM-0000002');
    expect(hot.model.undoStack.length).toBe(0);
    // a new, unused key is accepted, and later edits to that record follow it
    await act(async () => {
      hot.setDataAtCell(1, 0, 'NEW-1');
      await tick();
    });
    await act(async () => {
      hot.setDataAtCell(1, 2, '2024-01-01');
      await tick();
    });
    const [row] = await server.fetch(1, 2);
    expect(row[0]).toBe('NEW-1');
    expect(row[2]).toBe('2024-01-01');
    // undo goes through the server too
    await act(async () => {
      hot.undo();
      hot.undo();
      await tick();
    });
    expect((await server.fetch(1, 2))[0][0]).toBe('SIM-0000002');
  });

  it('scales the scrollbar past the browser height limit', async () => {
    const { root } = await make(1_000_000);
    const spacers = [...root.querySelectorAll('tbody tr[aria-hidden]')];
    const total = spacers.reduce((s, tr) => s + parseFloat(tr.style.height), 0);
    expect(total).toBeLessThanOrEqual(15_000_000);
  });
});

describe('Large local tables', () => {
  it('keeps the row order while editing a sorted column', () => {
    const m = new GridModel({ columns: [{ name: 'a' }], data: [['b'], ['a'], ['c']] });
    m.setSort(0, 1);
    expect(m.view()).toEqual([1, 0, 2]);
    m.setCells([[1, 0, 'z']]);
    expect(m.view()).toEqual([1, 0, 2]); // no jump while typing
    m.setSort(0, 1);
    expect(m.view()).toEqual([0, 2, 1]);
  });

  it('removes and restores many rows with hidden rows kept in step', () => {
    const data = Array.from({ length: 1000 }, (_, i) => [String(i)]);
    const m = new GridModel({ columns: [{ name: 'a' }], data });
    m.hideRows([5, 500, 999]);
    m.removeRows([...Array(100).keys()].map((i) => i * 10));
    expect(m.rows.length).toBe(900);
    expect(m.get(0, 0)).toBe('1');
    expect([...m.hiddenRows].map((r) => m.get(r, 0)).sort()).toEqual(['5', '999']);
    m.undo();
    expect(m.rows.length).toBe(1000);
    expect(m.rows.map((r) => r[0])).toEqual(data.map((r) => r[0]));
    expect([...m.hiddenRows].sort((a, b) => a - b)).toEqual([5, 500, 999]);
  });

  it('sends the column filter menu to the server and asks it for the value list', async () => {
    const { hot } = await make(2000);
    const f = hot.getPlugin('filters');
    const list = await f.valueList(1);
    expect(list.map((it) => it.label)).toEqual(['Anal swab', 'Nasal swab', '']);
    expect(list.reduce((n, it) => n + it.count, 0)).toBe(2000);
    await act(async () => {
      await f.setColumnFilter(1, { values: ['GENEPIO:2'] });
      await tick();
    });
    const anal = list.find((it) => it.key === 'GENEPIO:2').count;
    expect(hot.countRows()).toBe(anal);
    expect(hot.getDataAtCell(0, 1)).toBe('GENEPIO:2');
    await act(async () => {
      await f.setColumnFilter(1, { op: 'empty' });
      await tick();
    });
    expect(hot.countRows()).toBe(list.find((it) => it.key === '').count);
    expect(hot.getDataAtCell(0, 1)).toBe(null);
  });
});
