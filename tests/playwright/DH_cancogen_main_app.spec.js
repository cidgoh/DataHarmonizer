/* Tests for the DataHarmonizer main application (not SchemaEditor) using the
 * CanCOGeN COVID-19 template:
 *
 *   1. load canCOGeN file, edit a cell, save and verify
 *      Loads an example xlsx, edits a cell, saves as xlsx, and verifies the
 *      edited value is present in the downloaded file.
 *
 *   2. switch to French and verify interface, column headers, and menus
 *      Switches the locale to French and confirms the File menu label, a
 *      French column header, and picklist values are all translated.
 *
 *   3. search "2025" — 3rd result lands in "r1 fastq filename" column
 *      Loads the example xlsx, switches to row-first search order, searches
 *      for "2025", navigates to the 3rd result, and verifies the selected
 *      cell is in the "r1 fastq filename" column.
 *      Background: the file has 3 data rows, each containing "2025" in four
 *      columns (col 0 specimen ID, col 25 isolate, col 115 r1 fastq filename,
 *      col 116 r2 fastq filename).  In row-first order the 3rd hit is
 *      row 0 / col 115.  Scroll-to-centre cannot be verified in Playwright.
 *
 * Run all:
 *   npx playwright test tests/playwright/DH_cancogen_main_app.spec.js
 */

import { test, expect } from '@playwright/test';
import path from 'path';
import { readFileSync } from 'fs';
import { read as xlsxRead, utils as XlsxUtils } from 'xlsx';
import { GRID, gridRows } from './playwright_utils.js';

// ── Test 1: load, edit, save, verify ─────────────────────────────────────────

const TEST_FILE_NAME = 'canCOGeN-validTestData_3-0-0.xlsx';
const EXAMPLE_FILE = path.resolve(
  'web/templates/canada_covid19/exampleInput/' + TEST_FILE_NAME
);

test('load canCOGeN file, edit a cell, save and verify', async ({ page }) => {

  // 1. Load the app and wait for the grid to render
  await page.goto('/');
  await page.waitForSelector(GRID.scroll, { timeout: 15_000 });

  // 2. Open the file — trigger the hidden file input directly,
  //    no need to navigate through File > Open menu
  await page.setInputFiles('#open-file-input', EXAMPLE_FILE);

  // Wait for data to load (first data cell becomes non-empty)
  await page.waitForFunction(() =>
    document.querySelector('.dhg-scroll tbody tr[data-r] td.dhg-cell')?.textContent?.trim().length > 0
  );

  // 3. Click on a specific cell (row 0, col 1) and edit it.
  //    col 1 = second data column = td:nth-child(3) in the old HOT layout
  //    (child 1 was the row-header th; td.nth(1) is the second td).
  const firstCell = gridRows(page).nth(0).locator('td').nth(1);
  await firstCell.dblclick();                    // enters edit mode
  await page.keyboard.press('Control+A');        // select existing content
  await page.keyboard.type('EDITED_VALUE');
  await page.keyboard.press('Enter');            // commit

  // 4. Save As — open the modal via the dropdown
  await page.click('#file-menu-button');
  await page.click('#save-as-dropdown-item');
  await page.waitForSelector('#save-as-modal.show');
  await page.fill('#base-name-save-as-input', 'test-output');
  await page.selectOption('#file-ext-save-as-select', 'xlsx');

  // 5. Capture the download
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#save-as-confirm-btn'),
  ]);
  const savedPath = await download.path();

  const OUTPUT_FILE = path.resolve('test-results/' + TEST_FILE_NAME);
  await download.saveAs(OUTPUT_FILE);
  console.log(`File saved to: ${OUTPUT_FILE}`);

  // 6. Parse saved xlsx and assert the edited cell value is present
  const wb = xlsxRead(readFileSync(savedPath));
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XlsxUtils.sheet_to_json(ws, { header: 1 });

  // Find first data row (skip section header + column header rows)
  const dataRow = rows.find(r => r[1] === 'EDITED_VALUE');
  expect(dataRow).toBeTruthy();
});

// ── Test 2: French locale ─────────────────────────────────────────────────────

test('switch to French and verify interface, column headers, and menus', async ({ page }) => {

  // 1. Load the app and wait for the grid to render
  await page.goto('/');
  await page.waitForSelector(GRID.scroll, { timeout: 15_000 });

  // 2. Switch interface language to French via the top-right language selector.
  //    The option value is the display locale 'fr-CA' (the app maps the i18n
  //    key 'fr' → 'fr-CA' via INTERFACE_LANG_DISPLAY, then falls back to 'fr'
  //    when no fr-CA bundle exists, so CanCOGeN's 'fr' schema locale is used).
  await page.selectOption('#select-translation-localization', 'fr-CA');

  // 3. Verify the File menu label is now in French
  await expect(page.locator('#file-menu-button')).toContainText('Fichier');

  // 4. Verify a French column header is visible.
  //    DH's afterGetColHeader hook still adds secondary-header-cell and
  //    data-ref to the new grid's th.dhg-colhead elements.
  await expect(
    page.locator('th.secondary-header-cell[data-ref="ID du dossier"] div.secondary-header-text').first()
  ).toContainText('ID du dossier');

  // 5. Find the related_specimen_primary_id column by its French header text
  const field = page.locator('th.secondary-header-cell[data-ref="ID principal de l\u2019\u00e9chantillon associ\u00e9"]').first();
  await expect(field).toContainText("ID principal de l\u2019\u00e9chantillon associ\u00e9");

  // The new grid's th.dhg-colhead elements carry data-c (the column-list index).
  // Use it to find the matching data cell with td[data-c="N"], which is simpler
  // and more robust than nth-child counting across different header structures.
  const relatedSpecimenDataC = await field.evaluate(el => el.dataset.c);

  // 6. Click the first data row cell to open its picklist menu
  const relatedSpecimenCell = page.locator(GRID.rows).first().locator(
    `td[data-c="${relatedSpecimenDataC}"]`
  );
  await relatedSpecimenCell.dblclick();

  // 7. Verify the French null value "Sans objet" appears in the dropdown menu.
  //    The list is sorted alphabetically so "Sans objet" is not necessarily first.
  await page.waitForSelector(GRID.dropdown, { timeout: 5_000 });
  const dropdownOptions = page.locator(GRID.option);
  await expect(dropdownOptions.filter({ hasText: 'Sans objet' }).first()).toBeVisible();
});

// ── Test 3: search "2025" — 3rd result is in "r1 fastq filename" ─────────────

test('search "2025" — 3rd result lands in "r1 fastq filename" column', async ({ page }) => {

  // 1. Load the app and wait for the grid to render.
  await page.goto('/');
  await page.waitForSelector(GRID.scroll, { timeout: 15_000 });

  // 2. Load the example file.
  await page.setInputFiles('#open-file-input', EXAMPLE_FILE);
  await page.waitForFunction(() =>
    document.querySelector('.dhg-scroll tbody tr[data-r] td.dhg-cell')?.textContent?.trim().length > 0
  );

  // 3. Switch to row-first search navigation so results are ordered
  //    left-to-right across each row before moving to the next row.
  //    The default checkbox state is "checked" (column-first); unchecking it
  //    gives row-first order where the 3 data rows each contribute four hits
  //    in column order: col 0 (specimen ID), col 25 (isolate),
  //    col 115 (r1 fastq filename), col 116 (r2 fastq filename).
  //    The 3rd overall hit is therefore row 0 / col 115 = "r1 fastq filename".
  //
  //    #validate_by_column lives inside a collapsed Bootstrap dropdown so it
  //    is not reachable by Playwright's click/uncheck actions.  Manipulate it
  //    directly in the page and fire the change event that the Toolbar
  //    handler listens for.
  await page.evaluate(() => {
    const cb = document.getElementById('validate_by_column');
    if (cb && cb.checked) {
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  // 4. Type "2025" into the search field and trigger the search handler.
  await page.fill('#search-field', '2025');
  await page.dispatchEvent('#search-field', 'keyup');

  // Wait for the navigation buttons to appear (confirms results were found).
  await expect(page.locator('#next-search-button')).toBeVisible({ timeout: 5_000 });

  // 5. Navigate to the 3rd result (three clicks of the Next button).
  await page.click('#next-search-button'); // → result 1  (row 0, specimen ID)
  await page.click('#next-search-button'); // → result 2  (row 0, isolate)
  await page.click('#next-search-button'); // → result 3  (row 0, r1 fastq filename)

  // 6. Wait for the grid to render the selection on the 3rd result cell.
  await page.waitForSelector(GRID.focusCell, { timeout: 5_000 });

  // 6b. Verify that the grid has scrolled the cell into the visible horizontal
  //     area of the scrolling container — i.e. it was not merely selected
  //     off-screen.  We check that the cell's left/right bounds fall within
  //     the .dhg-scroll container's horizontal extent.
  await page.waitForFunction(() => {
    const scroll = document.querySelector('.dhg-scroll');
    const cell   = document.querySelector('td.dhg-focus');
    if (!scroll || !cell) return false;
    const scrollRect = scroll.getBoundingClientRect();
    const cellRect   = cell.getBoundingClientRect();
    return cellRect.left >= scrollRect.left && cellRect.right <= scrollRect.right + 1;
  }, { timeout: 5_000 });

  // 7. Identify which column the selected cell is in, then read its header text.
  //    The focused cell's data-c attribute gives the column-list index; the
  //    matching th in the last header row carries data-ref (set by DH's
  //    afterGetColHeader hook) which equals the slot's title / field label.
  const colHeaderText = await page.evaluate(() => {
    const cell = document.querySelector('td.dhg-focus');
    if (!cell) return null;
    const col = cell.dataset.c;
    const headerTh = document.querySelector(`.dhg-scroll thead tr:last-child th[data-c="${col}"]`);
    return headerTh?.getAttribute('data-ref')
        ?? headerTh?.querySelector('.dhg-colhead-label')?.textContent?.trim()
        ?? null;
  });

  expect(colHeaderText).toContain('r1 fastq filename');
});
