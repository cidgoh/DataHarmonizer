/* Test: _canada_covid19 (Translation tab workflow)
 *
 * Uses the CanCOGeN canada_covid19 schema because it already has:
 *   - in_language: en  (default language set → Translation tab renders immediately)
 *   - extensions.locales.value.fr  (French translations for 143 slots and 49 enums)
 *
 * The test exercises the Translation tab workflow introduced when the old
 * #translate-modal was removed:
 *   right-click any entity → "Translations" → Translation tab activates
 *   with the right category filter and that entity's row selected.
 *
 * Steps:
 *   1. Load the Schema Builder and load canada_covid19 via right-click.
 *   2. Verify the schema loaded with French translations (read existing locales).
 *   3. Navigate to Field (Slot) tab with CanCOGeNCovid19 class selected.
 *      Right-click specimen_collector_sample_id slot_usage → "Translations".
 *      Add a French title (new — slot_usage rows only have slot_group so far).
 *   4. Navigate to Enum (Picklist) tab.
 *      Right-click NullValueMenu → "Translations".
 *      Verify the existing French title, then modify it.
 *   5. Save as YAML and verify both changes are present in the saved file.
 *
 * To run this test:
 *   npx playwright test tests/playwright/SCHEMA_UX_task_3_influenza.spec.js
 */

import { test, expect } from '@playwright/test';
import path from 'path';

import YAML from 'yaml';
import {
  hotCellLocator,
  findRowIndex,
  scrollToClassSlotRow,
  classSlotCellLocator,
  dhColIndex,
} from './playwright_utils.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Wait for the Translation tab to become active, the filter dropdown to show
 * the expected value, and the HOT to have rows.
 *
 * Passing `filterValue` guards against stale data from a previous filter: when
 * the tab is re-activated (e.g. switching from 'slots' to 'enums'), countRows()
 * is > 0 immediately from old data.  Checking the filter value first ensures
 * activatePivotAndSelect() has run and rebuilt the HOT with the correct rows.
 */
async function waitForTranslationTab(page, filterValue = null, timeout = 15_000) {
  await page.waitForFunction(
    ([fv]) => {
      if (!document.getElementById('translation-tab-btn')?.classList.contains('active'))
        return false;
      if (fv) {
        const sel = document.getElementById('translation-filter-select');
        if (!sel || sel.value !== fv) return false;
      }
      return (window._appContext?.schemaEditor?.translationTabHot?.countRows() ?? 0) > 0;
    },
    [filterValue],
    { timeout }
  );
  await page.waitForTimeout(200);
}

/**
 * In the Translation tab's pivot HOT, find the 'fr' locale row for the entity
 * identified by (key, sub_key).  Returns the first matching row's index, or -1.
 *
 * In pivot mode each entity group has:
 *   base row  (_isBase: true,  key, sub_key)
 *   locale rows (_locale: 'fr', …)  immediately following the base row.
 */
async function findTranslationFrRow(page, key, sub_key = null) {
  return page.evaluate(
    ([key, sub_key]) => {
      const hot = window._appContext?.schemaEditor?.translationTabHot;
      if (!hot) return -1;
      const n = hot.countRows();
      let inGroup = false;
      for (let i = 0; i < n; i++) {
        const row = hot.getSourceDataAtRow(i);
        if (!row) continue;
        if (row._isBase) {
          inGroup = row.key === key &&
                    (sub_key === null ? !row.sub_key : row.sub_key === sub_key);
          continue;
        }
        if (inGroup && row._locale === 'fr-CA') return i;
        if (row._isBase) inGroup = false;
      }
      return -1;
    },
    [key, sub_key]
  );
}

// ── Test ─────────────────────────────────────────────────────────────────────

test('_canada_covid19: translation tab workflow — read, add, modify, save', async ({ page }) => {
  test.setTimeout(120_000);

  page.on('console', msg => {
    if (msg.type() === 'error') console.log('[BROWSER error]', msg.text());
  });

  // ── 1. Load the Schema Builder ─────────────────────────────────────────────
  await page.goto('/schema_builder.html');
  await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 20_000 });
  await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.dhg-scroll .dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Schema ID'),
    null,
    { timeout: 15_000 }
  );

  // Schema tab is active by default.
  await page.waitForFunction(
    () => document.querySelectorAll(
      '.tab-pane.show .dhg-scroll tbody tr[data-r]'
    ).length > 0,
    null,
    { timeout: 10_000 }
  );

  // ── 2. Right-click the first Schema row → Load LinkML schema.yaml ─────────
  const schemaFile = path.resolve('web/templates/canada_covid19/schema.yaml');

  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    (async () => {
      const firstSchemaCell = page
        .locator('.tab-pane.show .dhg-scroll tbody tr[data-r]')
        .first()
        .locator('td:nth-of-type(1)');
      await firstSchemaCell.click();
      await page.waitForTimeout(200);
      await firstSchemaCell.click({ button: 'right' });
      const loadItem = page
        .locator('.dhg-menu-item')
        .filter({ hasText: 'Load LinkML schema.yaml' })
        .first();
      await loadItem.waitFor({ state: 'visible', timeout: 8_000 });
      await loadItem.click();
    })(),
  ]);
  await fileChooser.setFiles(schemaFile);

  // Wait for the CanCOGeN_Covid-19 name to appear in the Schema tab.
  await page.waitForFunction(
    () => Array.from(
      document.querySelectorAll('.tab-pane.show .dhg-scroll tbody tr[data-r] td')
    ).some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'CanCOGeN_Covid-19'),
    null,
    { timeout: 30_000 }
  );

  const cancogenRowIdx = await findRowIndex(page, 0, 'CanCOGeN_Covid-19');
  expect(cancogenRowIdx, 'CanCOGeN_Covid-19 schema row not found after load').not.toBe(-1);
  console.log('[STEP] CanCOGeN schema loaded, row:', cancogenRowIdx);

  // ── 3. Verify existing French translations loaded correctly ────────────────
  // The canada_covid19 schema ships with extensions.locales.value.fr containing
  // 143 schema-level slot translations. Spot-check specimen_collector_sample_id.
  const existingTitle = await page.evaluate(() => {
    // Locales are stored in SchemaEditor.schemaLocales (a Map keyed by schema name),
    // not in hot cell metadata.
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const locales = se.getSchemaLocales?.('CanCOGeN_Covid-19');
    return locales?.['fr-CA']?.slots?.specimen_collector_sample_id?.title ?? null;
  });
  expect(
    existingTitle,
    'Existing fr schema-slot title for specimen_collector_sample_id should be loaded'
  ).toBe("ID du collecteur d\u2019\u00e9chantillons");
  console.log('[STEP] existingTitle assertion passed:', existingTitle);

  // Also verify existing slot_usage slot_group translation.
  const existingSlotGroup = await page.evaluate(() => {
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const locales = se.getSchemaLocales?.('CanCOGeN_Covid-19');
    return locales?.['fr-CA']?.classes?.CanCOGeNCovid19
               ?.slot_usage?.specimen_collector_sample_id?.slot_group ?? null;
  });
  expect(
    existingSlotGroup,
    'Existing fr slot_usage slot_group for specimen_collector_sample_id should be loaded'
  ).toBe('Identificateurs de base de donn\u00e9es');
  console.log('[STEP] existingSlotGroup passed:', existingSlotGroup);

  // ── 4. Add a French title for specimen_collector_sample_id slot_usage ─────
  // Enable Expert User mode — required for slot_usage translation paths.
  await page.evaluate(() => {
    const cb = document.getElementById('schema_expert');
    if (cb && !cb.checked) cb.click();
  });
  await page.waitForTimeout(200);

  // Switch to Class tab and select the CanCOGeNCovid19 class so the Slot tab's
  // lower panel is filtered to that class.
  await page.click('#tab-bar-Class > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Class .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );

  const cancogenClassRowIdx = await findRowIndex(page, 0, 'CanCOGeNCovid19');
  expect(cancogenClassRowIdx, 'CanCOGeNCovid19 class row not found in Class tab').not.toBe(-1);
  console.log('[STEP] CanCOGeNCovid19 class row:', cancogenClassRowIdx);
  await hotCellLocator(page, cancogenClassRowIdx, 0).click();
  await page.waitForTimeout(300);

  // Switch to Field (Slot) tab.
  await page.click('#tab-bar-Slot > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Slot .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show .dhg-scroll tbody tr[data-r]').length > 0,
    null, { timeout: 15_000 }
  );
  await page.waitForTimeout(500);
  console.log('[STEP] On Field (Slot) tab, looking for specimen_collector_sample_id');

  // Find specimen_collector_sample_id in the ClassSlot lower panel.
  // It is a slot_usage for CanCOGeNCovid19 and sorts near the top (rank 0).
  const specRowIdx = await scrollToClassSlotRow(
    page, 'specimen_collector_sample_id', 'Table field (from schema)'
  );
  expect(
    specRowIdx,
    '"specimen_collector_sample_id" slot_usage row not found in Slot tab lower panel'
  ).toBeGreaterThanOrEqual(0);
  console.log('[STEP] specimen_collector_sample_id row found at:', specRowIdx);

  // Use a row-relative locator so a grid re-render between scroll and click
  // doesn't send us to the wrong row.  scrollToClassSlotRow already scrolled
  // specimen_collector_sample_id into view, so .field-id-bold will be found.
  const specRow = page
    .locator('#slot-lower-panel .dhg-scroll tbody tr[data-r]')
    .filter({ has: page.locator('.field-id-bold', { hasText: 'specimen_collector_sample_id' }) })
    .first();
  await specRow.scrollIntoViewIfNeeded({ timeout: 10_000 });
  // Right-click on the first td in the row (any cell opens the context menu).
  await specRow.locator('td').first().click({ button: 'right', timeout: 10_000 });

  // Click "Translations" — enabled because CanCOGeN_Covid-19 has locales: fr.
  const translationsItem = page
    .locator('.dhg-menu-item')
    .filter({ hasText: 'Translations' })
    .first();
  await translationsItem.waitFor({ state: 'visible', timeout: 8_000 });
  // Use native element.click() to bypass Playwright's mousedown-triggered menu close.
  // element.click() fires only 'click', not 'mousedown', so the ContextMenu's
  // window mousedown close-listener is not triggered.
  await translationsItem.evaluate(el => el.click());

  // Translation tab activates with filter "Class slots and attributes" (value='slots').
  console.log('[STEP] Waiting for Translation tab (slots)...');
  await waitForTranslationTab(page, 'slots');
  console.log('[STEP] Translation tab (slots) ready');

  // Find the 'fr' locale row for specimen_collector_sample_id slot_usage
  // (key = 'CanCOGeNCovid19', sub_key = 'specimen_collector_sample_id').
  const specFrRowIdx = await findTranslationFrRow(
    page, 'CanCOGeNCovid19', 'specimen_collector_sample_id'
  );
  expect(
    specFrRowIdx,
    'fr locale row for specimen_collector_sample_id not found in Translation HOT'
  ).toBeGreaterThanOrEqual(0);

  // Add a French title (slot_usage rows currently only have slot_group translated).
  // setDataAtRowProp fires afterChange → writeBack() → locales update.
  const newSlotUsageTitle = 'ID collecteur (table)';
  const setResult = await page.evaluate(
    ({ rowIdx, title }) => {
      const hot = window._appContext?.schemaEditor?.translationTabHot;
      if (!hot) return false;
      hot.setDataAtRowProp(rowIdx, 'title', title, 'ui_edit');
      return true;
    },
    { rowIdx: specFrRowIdx, title: newSlotUsageTitle }
  );
  expect(setResult, 'setDataAtRowProp should succeed').toBe(true);
  await page.waitForTimeout(200);

  // Verify the new title is in locales.
  const savedSlotUsageTitle = await page.evaluate(() => {
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const locales = se.getSchemaLocales?.('CanCOGeN_Covid-19');
    return locales?.['fr-CA']?.classes?.CanCOGeNCovid19
               ?.slot_usage?.specimen_collector_sample_id?.title ?? null;
  });
  expect(
    savedSlotUsageTitle,
    'New fr title for specimen_collector_sample_id slot_usage should be in locales'
  ).toBe(newSlotUsageTitle);
  console.log('[STEP] slot_usage title written to locales:', savedSlotUsageTitle);

  // ── 5. Modify the French title for the NullValueMenu enum ─────────────────
  // Navigate to the Enum (Picklist) tab.
  await page.click('#tab-bar-Enum > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Enum .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show .dhg-scroll tbody tr[data-r]').length > 0,
    null, { timeout: 15_000 }
  );
  await page.waitForTimeout(500);

  // Scroll NullValueMenu into the visible viewport.
  await page.evaluate(() => {
    const dh  = window._appContext?.dhs?.Enum;
    const hot = dh?.hot;
    if (!hot || !dh) return;
    const n2c = dh.slot_name_to_column;
    for (let p = 0; p < hot.countSourceRows(); p++) {
      if (hot.getSourceDataAtCell(p, n2c['name']) === 'NullValueMenu') {
        hot.scrollViewportTo({ row: hot.toVisualRow(p), col: 0 });
        break;
      }
    }
  });

  await page.waitForFunction(
    () => {
      const scope = document.querySelector('.tab-pane.show');
      const rows  = (scope || document).querySelectorAll('.dhg-scroll tbody tr[data-r]');
      for (const row of rows) {
        const tds  = row.querySelectorAll('td');
        const text = (tds[0]?.textContent ?? '').replace(/\u25bc/g, '').trim();
        if (text === 'NullValueMenu') return true;
      }
      return false;
    },
    null, { timeout: 5_000 }
  );

  const nullValueMenuRowIdx = await findRowIndex(page, 0, 'NullValueMenu');
  expect(nullValueMenuRowIdx, 'NullValueMenu row not found in Enum tab').not.toBe(-1);

  // Verify existing French title for NullValueMenu before modifying.
  const existingEnumTitle = await page.evaluate(() => {
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const locales = se.getSchemaLocales?.('CanCOGeN_Covid-19');
    return locales?.['fr-CA']?.enums?.NullValueMenu?.title ?? null;
  });
  expect(existingEnumTitle, 'Existing fr title for NullValueMenu should be loaded')
    .not.toBeNull();

  // Right-click NullValueMenu → "Translations".
  const enumNameCell = hotCellLocator(page, nullValueMenuRowIdx, 0);
  await enumNameCell.scrollIntoViewIfNeeded();
  await enumNameCell.click({ button: 'right' });

  const translationsItemEnum = page
    .locator('.dhg-menu-item')
    .filter({ hasText: 'Translations' })
    .first();
  await translationsItemEnum.waitFor({ state: 'visible', timeout: 8_000 });
  console.log('[STEP] Enum Translations menu item visible, clicking...');
  await translationsItemEnum.evaluate(el => el.click());

  // Translation tab activates with filter "Enumerations" (value='enums').
  console.log('[STEP] Waiting for Translation tab (enums)...');
  await waitForTranslationTab(page, 'enums');
  console.log('[STEP] Translation tab (enums) ready');

  // Find the 'fr' locale row for NullValueMenu enum
  // (key = 'NullValueMenu', sub_key = null for enums).
  const enumFrRowIdx = await findTranslationFrRow(page, 'NullValueMenu', null);
  expect(enumFrRowIdx, 'fr locale row for NullValueMenu not found in Translation HOT')
    .toBeGreaterThanOrEqual(0);

  // Modify the French title.
  const modifiedEnumTitle = 'Menu Valeur nulle';
  const enumSetResult = await page.evaluate(
    ({ rowIdx, title }) => {
      const hot = window._appContext?.schemaEditor?.translationTabHot;
      if (!hot) return false;
      hot.setDataAtRowProp(rowIdx, 'title', title, 'ui_edit');
      return true;
    },
    { rowIdx: enumFrRowIdx, title: modifiedEnumTitle }
  );
  expect(enumSetResult, 'setDataAtRowProp for enum title should succeed').toBe(true);
  await page.waitForTimeout(300);

  // Verify the modified enum title is in locales.
  const savedEnumTitle = await page.evaluate(() => {
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const locales = se.getSchemaLocales?.('CanCOGeN_Covid-19');
    return locales?.['fr-CA']?.enums?.NullValueMenu?.title ?? null;
  });
  expect(savedEnumTitle, 'Modified fr title for NullValueMenu should be in locales')
    .toBe(modifiedEnumTitle);

  // ── 6. Save schema as YAML and verify ─────────────────────────────────────
  // Navigate back to the Schema tab to trigger the save context menu.
  await page.click('#tab-bar-Schema > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Schema .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );

  const cancogenRowIdxFinal = await findRowIndex(page, 0, 'CanCOGeN_Covid-19');
  expect(cancogenRowIdxFinal, 'CanCOGeN_Covid-19 row not found in Schema tab for save')
    .not.toBe(-1);

  // ── 6. Verify saved YAML content via _buildSchemaYaml() ───────────────────
  // saveSchema() uses showSaveFilePicker (File System Access API) which
  // Playwright cannot intercept as a 'download' event.  Call _buildSchemaYaml()
  // directly instead — it produces the same output without a file picker.

  // Select the CanCOGeN row so _buildSchemaYaml() finds the right schema.
  const cancogenCell = hotCellLocator(page, cancogenRowIdxFinal, 0);
  await cancogenCell.click();
  await page.waitForTimeout(300);

  const yamlString = await page.evaluate(() => {
    const se = window._appContext?.schemaEditor;
    if (!se) return null;
    const result = se._buildSchemaYaml();
    return result?.yaml_string ?? null;
  });
  expect(yamlString, 'Could not build schema YAML from SchemaEditor').not.toBeNull();
  const saved   = YAML.parse(yamlString);
  const locales = saved?.extensions?.locales?.value;

  // New slot_usage title was added.
  expect(
    locales?.['fr-CA']?.classes?.CanCOGeNCovid19?.slot_usage?.specimen_collector_sample_id?.title,
    'Saved YAML: new fr slot_usage title for specimen_collector_sample_id'
  ).toBe(newSlotUsageTitle);

  // Modified enum title.
  expect(
    locales?.['fr-CA']?.enums?.NullValueMenu?.title,
    'Saved YAML: modified fr enum title for NullValueMenu'
  ).toBe(modifiedEnumTitle);

  // Existing schema-level slot title is unchanged.
  expect(
    locales?.['fr-CA']?.slots?.specimen_collector_sample_id?.title,
    'Saved YAML: existing fr schema-slot title should be unchanged'
  ).toBe("ID du collecteur d\u2019\u00e9chantillons");

  // Existing slot_usage slot_group is unchanged.
  expect(
    locales?.['fr-CA']?.classes?.CanCOGeNCovid19?.slot_usage?.specimen_collector_sample_id?.slot_group,
    'Saved YAML: existing fr slot_usage slot_group should be unchanged'
  ).toBe('Identificateurs de base de donn\u00e9es');
});
