/**
 * Shared Playwright helpers for DataHarmonizer tests, written for DH's own
 * grid (lib/grid), which replaced Handsontable.
 *
 * Grid page structure quick-reference (see docs/README_developer.md)
 * ─────────────────────────────────────────────────────────────────────────────
 *   One <table> per grid, inside the scrolling box .dhg-scroll. Frozen
 *   columns are the same cells, kept in place with position: sticky and
 *   marked td.dhg-frozen; there are no clone tables (.ht_clone_left).
 *
 *   Data row   .dhg-scroll tbody tr[data-r]   (data-r = physical row; a
 *              spacer <tr> without data-r may come first, so never count
 *              rows with tr:nth-child)
 *   Cell       td.dhg-cell, with data-c = column index in the tab's column
 *              list. Hidden columns draw no <td>, so the nth <td> in a row
 *              is the nth shown column, as in Handsontable's .ht_master.
 *   Selected   td.dhg-focus (one cell), td.dhg-in-range (a range)
 *
 * The colIdx that the helpers below take counts shown columns, hidden ones
 * left out, as before; dhColIndex() returns that count. gridCellByCol()
 * takes the column-list index (data-c) instead.
 *
 * Only rows near the view are drawn: scroll (scrollGrid, scrollToSlotRow) or
 * hot.selectCell() a far-off row before looking for it.
 *
 * The grid draws a menu cell's ▾ with CSS, so it is not in the cell's text;
 * the ▼ (U+25BC) stripping below is harmless and kept for old values.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Selectors for the grid's page parts, each beside the Handsontable one it
 * replaces. Use these in tests rather than writing class names by hand.
 */
export const GRID = {
  scroll:       '.dhg-scroll',                  // was .ht_master .wtHolder
  rows:         '.dhg-scroll tbody tr[data-r]', // was .ht_master.handsontable tbody tr, .ht_clone_left… tr
  cell:         'td.dhg-cell',                  // was .htCore tbody td
  frozenCell:   'td.dhg-frozen',                // was .ht_clone_left.handsontable tbody td
  focusCell:    'td.dhg-focus',                 // was .htCore tbody td.current
  colHeaders:   '.dhg-scroll thead tr:last-child th.dhg-colhead', // was .ht_master .htCore thead tr:last-child th
  colLabel:     '.dhg-colhead-label',           // was .htCore th span
  sectionLabel: '.dhg-group-label',             // section (first) header row
  editor:       '.dhg-editor',                  // the open cell editor
  editorInput:  '.dhg-editor .dhg-input, textarea.dhg-longtext', // was textarea.handsontableInput
  // The dropdown and the multi-line text box are placed in <body>, not in the cell.
  dropdown:     '.dhg-dropdown',                // was div.handsontableEditor.listbox
  option:       '.dhg-dropdown .dhg-option:not(.dhg-optgroup):not(.dhg-empty)', // was div.handsontableEditor.listbox td
  contextMenu:  '.dhg-menu',                    // was .htContextMenu
  menuItem:     '.dhg-menu .dhg-menu-item',     // was .htContextMenu td, .htItemWrapper
};

/** Rows of the grid in the shown tab pane (or within `scope`). */
export function gridRows(page, scope = '.tab-pane.show') {
  return page.locator(`${scope} ${GRID.rows}`);
}

/** The cell in the nth drawn row whose column-list index (data-c) is `col`. */
export function gridCellByCol(page, rowIndex, col, scope = '.tab-pane.show') {
  return gridRows(page, scope).nth(rowIndex).locator(`td[data-c="${col}"]`);
}

/** A context-menu item by its text (right-click a cell first). */
export function contextMenuItem(page, text) {
  return page.locator(GRID.menuItem, { hasText: text });
}

/** An option in the open cell editor's dropdown, by its text. */
export function dropdownOption(page, text) {
  return page.locator(GRID.option, { hasText: text });
}

/** Text of every column header label in the shown tab, in order. */
export async function gridHeaderLabels(page, scope = '.tab-pane.show') {
  return page.locator(`${scope} ${GRID.colHeaders} ${GRID.colLabel}`).allInnerTexts();
}

/** Scroll the grid in `scope` back to the top, or down by `dy` pixels. */
export async function scrollGrid(page, scope = '.tab-pane.show', dy = null) {
  await page.evaluate(([scope, dy]) => {
    const box = document.querySelector(`${scope} .dhg-scroll`);
    if (box) box.scrollTop = dy === null ? 0 : box.scrollTop + dy;
  }, [scope, dy]);
}

/**
 * Return a Playwright locator for the cell at (rowIndex, colIdx) in the
 * shown tab's grid. colIdx counts shown columns (frozen ones included).
 * The name is kept from the Handsontable days so tests need no change.
 */
export function hotCellLocator(page, rowIndex, colIdx) {
  return gridRows(page).nth(rowIndex).locator('td').nth(colIdx);
}

/**
 * Return a Playwright locator for the cell at (rowIndex, colIdx) in the
 * Slot/Field tab grid. colIdx counts shown columns.
 *
 * CAUTION: that count depends on whether schema_id is hidden by concise
 * view.  Prefer slotNameCellLocator() for the name ("Field ID") column, which
 * uses the "field-id-bold" CSS class instead of a fixed index.
 *
 * KEY_COLUMNs (slot_type, slot_group, name, class_id, schema_name):
 *   left-click opens the Field Key Modal; right-click opens the context menu.
 */
export function slotCellLocator(page, rowIndex, colIdx) {
  return gridRows(page).nth(rowIndex).locator('td').nth(colIdx);
}

/**
 * Return a Playwright locator for the name ("Field ID") cell of a slot row,
 * using the "field-id-bold" CSS class added by SchemaEditor's
 * cells() callback.  Works regardless of whether schema_id is hidden.
 *
 * Double-clicking this cell opens the Field Key Modal.
 */
export function slotNameCellLocator(page, rowIndex) {
  return gridRows(page).nth(rowIndex).locator('td.field-id-bold');
}

/**
 * Find the 0-based DOM row index of a slot row matching both `name` and
 * `slotTypeTitle` in the currently active tab's grid.
 * Returns -1 if not found.
 *
 * Pass the display title:
 *   'Schema field'              → base slot   (slot_type = 'slot')
 *   'Table field (from schema)' → slot_usage  (slot_type = 'slot_usage')
 *   'Table field (stand-alone)' → attribute   (slot_type = 'attribute')
 *
 * The name cell is located by the "field-id-bold" CSS class added by
 * SchemaEditor's cells() callback — this works regardless of whether schema_id
 * is hidden by concise view (hidden columns draw no td, so a fixed td index
 * is unreliable across schema configurations).
 *
 * The slot type is matched by the CSS class that SchemaEditor adds to every td
 * in the row (e.g. 'slot_usage', 'slot', 'attribute').  The text content of
 * the first td is used as a fallback for non-SchemaEditor grids.
 */
export async function findSlotRowIndex(page, name, slotTypeTitle) {
  return page.evaluate(
    ([name, slotTypeTitle]) => {
      function ht(td) { return (td?.textContent ?? '').replace(/\u25bc/g, '').trim(); }
      // Map display titles to the CSS class added by SchemaEditor's cells() callback.
      const titleToClass = {
        'Schema field':              'slot',
        'Table field (from schema)': 'slot_usage',
        'Table field (stand-alone)': 'attribute',
      };
      const cssClass = titleToClass[slotTypeTitle] || null;
      const scope = document.querySelector('.tab-pane.show');
      const rows  = (scope || document).querySelectorAll('.dhg-scroll tbody tr[data-r]');
      for (let i = 0; i < rows.length; i++) {
        const tds     = rows[i].querySelectorAll('td');
        const tdArr   = Array.from(tds);
        // Locate the name cell by CSS class (robust across schema configurations).
        const nameTd  = tdArr.find(td => td.classList.contains('field-id-bold'));
        if (!nameTd || ht(nameTd) !== name) continue;
        // Primary: CSS class check (SchemaEditor adds slot_type as a class to every td).
        // Fallback: text content of tds[0] (first visible td).
        const matchesCss = cssClass && tdArr.some(td => td.classList.contains(cssClass));
        if (!matchesCss && ht(tds[0]) !== slotTypeTitle) continue;
        return i;
      }
      return -1;
    },
    [name, slotTypeTitle]
  );
}

/**
 * Find the 0-based DOM row index of the first row whose column `colIdx`
 * contains `text` in the active tab's grid (colIdx counts shown columns).
 * Returns -1 if not found.
 */
export async function findRowIndex(page, colIdx, text) {
  return page.evaluate(
    ([colIdx, text]) => {
      function ht(td) { return (td?.textContent ?? '').replace(/\u25bc/g, '').trim(); }
      const rows  = document.querySelectorAll('.tab-pane.show .dhg-scroll tbody tr[data-r]');
      for (let i = 0; i < rows.length; i++) {
        const tds = rows[i].querySelectorAll('td');
        if (tds[colIdx] && ht(tds[colIdx]) === text) return i;
      }
      return -1;
    },
    [colIdx, text]
  );
}

/**
 * Scroll the Slot/Field tab grid down incrementally until the row matching
 * `name` + `slotTypeTitle` appears in the DOM, then return its DOM index.
 * Returns -1 if not found within `timeout` ms.
 *
 * Needed for large schemas: the grid draws only rows near the view.
 *
 * Always resets scrollTop to 0 first so rows that sort to the top after a
 * tab refresh (re-sort) are found even when the saved scroll position was
 * further down the list.
 */
export async function scrollToSlotRow(page, name, slotTypeTitle, timeout = 20_000) {
  // Reset to the top so we scan from the beginning regardless of the
  // previously-saved scroll position.
  await page.evaluate(() => {
    const holder = document.querySelector('.tab-pane.show .dhg-scroll');
    if (holder) holder.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const idx = await findSlotRowIndex(page, name, slotTypeTitle);
    if (idx !== -1) return idx;
    // Scroll the grid down 300 px and wait for re-render.
    await page.evaluate(() => {
      const holder = document.querySelector('.tab-pane.show .dhg-scroll');
      if (holder) holder.scrollTop += 300;
    });
    await page.waitForTimeout(200);
  }
  return -1;
}

/**
 * Find the row index in the ClassSlot lower-panel grid for a slot with the given name.
 * slotTypeTitle is optional — pass display title e.g. 'Table field (from schema)' or
 * 'Table field (stand-alone)'.  The type is matched via the CSS class SchemaEditor
 * adds to every td in the row ('slot_usage', 'attribute', 'slot').
 */
export async function findClassSlotRowIndex(page, name, slotTypeTitle = null) {
  return await page.evaluate(
    ([name, slotTypeTitle]) => {
      function ht(td) { return (td?.textContent ?? '').replace(/\u25bc/g, '').trim(); }
      // Map display titles to the CSS class added by SchemaEditor's cells() callback.
      const titleToClass = {
        'Schema field':              'slot',
        'Table field (from schema)': 'slot_usage',
        'Table field (stand-alone)': 'attribute',
      };
      const cssClass = slotTypeTitle ? (titleToClass[slotTypeTitle] || null) : null;
      const panel = document.getElementById('slot-lower-panel');
      if (!panel) return -1;
      const rows = panel.querySelectorAll('.dhg-scroll tbody tr[data-r]');
      for (let i = 0; i < rows.length; i++) {
        const cells = Array.from(rows[i].querySelectorAll('td'));
        // Locate name cell by 'field-id-bold' CSS class (robust across schema configs).
        const nameTd = cells.find(td => td.classList.contains('field-id-bold'));
        if (!nameTd || ht(nameTd) !== name) continue;
        if (!slotTypeTitle) return i;
        // Check CSS class (primary) or fall back to text content.
        if (cssClass) {
          if (cells.some(td => td.classList.contains(cssClass))) return i;
        } else {
          if (cells.some(td => ht(td) === slotTypeTitle)) return i;
        }
      }
      return -1;
    },
    [name, slotTypeTitle]
  );
}

/**
 * Scroll the ClassSlot lower-panel grid to the row for the given slot name and return its index.
 * Mirrors scrollToSlotRow: resets to top first, then advances 300 px per tick so the grid
 * draws off-screen rows (e.g. rank-82 'authors' in the Influenza schema).
 */
export async function scrollToClassSlotRow(page, name, slotTypeTitle = null, timeout = 20_000) {
  // Reset to top so rows sorted to the top of the list are found first.
  await page.evaluate(() => {
    const holder = document.querySelector('#slot-lower-panel .dhg-scroll');
    if (holder) holder.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const idx = await findClassSlotRowIndex(page, name, slotTypeTitle);
    if (idx >= 0) return idx;
    // Advance the lower-panel grid 300 px and wait for re-render.
    await page.evaluate(() => {
      const holder = document.querySelector('#slot-lower-panel .dhg-scroll');
      if (holder) holder.scrollTop += 300;
    });
    await page.waitForTimeout(200);
  }
  throw new Error(`ClassSlot row not found for name="${name}" slotTypeTitle="${slotTypeTitle}" after ${timeout}ms`);
}

/**
 * Returns a Playwright locator for a cell in the ClassSlot lower-panel grid.
 * colIdx counts shown columns, as dhColIndex() returns it.
 */
export function classSlotCellLocator(page, rowIndex, colIdx) {
  return gridRows(page, '#slot-lower-panel').nth(rowIndex).locator('td').nth(colIdx);
}

// ── Column-name resolution helpers ────────────────────────────────────────────
//
// These async helpers let callers identify columns by slot name rather than
// a hardcoded index, so tests survive column reordering, insertions, and
// deletions.
//
// Two complementary approaches are exported:
//
//   1. dhColIndex(page, dhName, slotName)
//      Returns the DOM td index (0-based) for a named column.  Useful when
//      the same column is referenced multiple times in one test — fetch once,
//      cache in a const, pass to the synchronous locator helpers.
//
//   2. hotCellByName / slotCellByName / classSlotCellByName
//      Async "named" variants of the locator helpers.  Ideal for one-off uses
//      where the extra variable is unnecessary overhead.
//
// Both approaches use dh.slot_name_to_column (the DH runtime mapping) and
// account for hidden columns (the grid draws no td for a hidden column).
//
// Example — one-off use:
//   const cell = await hotCellByName(page, 0, 'Schema', 'title');
//   await cell.dblclick();
//
// Example — repeated use (cache the index):
//   const descColIdx = await dhColIndex(page, 'ClassSlot', 'description');
//   const cell1 = classSlotCellLocator(page, row1, descColIdx);
//   const cell2 = classSlotCellLocator(page, row2, descColIdx);

/**
 * Resolve the DOM td index (0-based) for a column identified by its slot name
 * in the given DH instance.
 *
 * Uses dh.slot_name_to_column to find the physical column index, then counts
 * the non-hidden columns before it to obtain the actual DOM td position
 * (hidden columns draw no td, shifting subsequent tds).
 *
 * Returns -1 if the DH instance or column name is not found.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} dhName   - Key in window._appContext.dhs
 *                            (e.g. 'Schema', 'Class', 'Slot', 'ClassSlot',
 *                             'Enum', 'UniqueKey', 'Annotation')
 * @param {string} slotName - Slot name as in slot_name_to_column
 *                            (e.g. 'title', 'description', 'locales')
 * @returns {Promise<number>} DOM td index (0-based), or -1 if not found.
 */
export async function dhColIndex(page, dhName, slotName) {
  return page.evaluate(([dhName, slotName]) => {
    const dh  = window._appContext?.dhs?.[dhName];
    const hot = dh?.hot;
    if (!hot || !dh) return -1;
    const physCol = dh.slot_name_to_column[slotName];
    if (physCol === undefined) return -1;
    const hiddenPlugin = hot.getPlugin('hiddenColumns');
    const hiddenCols   = new Set(hiddenPlugin?.getHiddenColumns() ?? []);
    let domCol = 0;
    for (let c = 0; c < physCol; c++) {
      if (!hiddenCols.has(c)) domCol++;
    }
    return domCol;
  }, [dhName, slotName]);
}

/**
 * Async variant of hotCellLocator that resolves `slotName` to a column index
 * at runtime.  For the Schema and Class tabs, which use fixedColumnsLeft=1 with
 * no hidden columns, the name column (col 0) is still reached via the synchronous
 * hotCellLocator(page, row, 0) — this helper is intended for non-frozen columns.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} rowIndex - 0-based visual row index
 * @param {string} dhName   - Key in window._appContext.dhs
 * @param {string} slotName - Column's slot name (e.g. 'title', 'description')
 * @returns {Promise<import('@playwright/test').Locator>}
 */
export async function hotCellByName(page, rowIndex, dhName, slotName) {
  const colIdx = await dhColIndex(page, dhName, slotName);
  return hotCellLocator(page, rowIndex, colIdx);
}

/**
 * Async variant of slotCellLocator that resolves `slotName` to a column index
 * at runtime.  For use with the Slot/Field tab grid.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} rowIndex - 0-based visual row index
 * @param {string} dhName   - Key in window._appContext.dhs (typically 'Slot')
 * @param {string} slotName - Column's slot name (e.g. 'description', 'title')
 * @returns {Promise<import('@playwright/test').Locator>}
 */
export async function slotCellByName(page, rowIndex, dhName, slotName) {
  const colIdx = await dhColIndex(page, dhName, slotName);
  return slotCellLocator(page, rowIndex, colIdx);
}

/**
 * Async variant of classSlotCellLocator that resolves `slotName` to a column
 * index at runtime.  For use with the ClassSlot lower-panel grid.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} rowIndex - 0-based visual row index
 * @param {string} dhName   - Key in window._appContext.dhs (typically 'ClassSlot')
 * @param {string} slotName - Column's slot name (e.g. 'title', 'slot_group')
 * @returns {Promise<import('@playwright/test').Locator>}
 */
export async function classSlotCellByName(page, rowIndex, dhName, slotName) {
  const colIdx = await dhColIndex(page, dhName, slotName);
  return classSlotCellLocator(page, rowIndex, colIdx);
}
