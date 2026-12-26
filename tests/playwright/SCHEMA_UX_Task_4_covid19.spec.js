/* Test: UX_Task_4_covid19
 *
 * Multi-schema workflow in SchemaEditor:
 *
 *   1. Create "Test" schema on Schema tab row 1
 *      (name="Test", URI="https://example.com/Test.yaml",
 *       title="Test Schema", description="Test Schema description",
 *       version="1.0.0", default_prefix="TEST")
 *   2. Switch to Table tab; add "TestTable" via Add Row button in footer,
 *      then fill in Table ID="TestTable", title="Test Table",
 *      description="Test table description"  (pattern: schema_editor_create_save.spec.js)
 *   3. Return to Schema tab; right-click row 2 (empty) →
 *      "Load LinkML schema.yaml" → web/templates/canada_covid19/schema.yaml
 *   4. Wait for "CanCOGeN_Covid-19" to appear in Schema tab (row 2 highlighted)
 *   5. Switch to Field tab; scrollToSlotRow("organism", "Table field (from schema)")
 *      (No Class selection needed: null class_id FK → "match any" shows all
 *      cancogen fields.  scrollToSlotRow implicitly verifies the tab is not empty.)
 *   6. Right-click organism → "Copy to schema" → select "Test" → confirm
 *      Copying a slot_usage also copies the base slot as a dependency
 *      (_analyzeCopyDependencies → addBaseSlotDep).  Copying a base slot
 *      copies only the slot itself.
 *   7. Return to Schema tab; click Test schema row
 *   8. Switch to Field tab; verify "organism" appears:
 *      - Primary (slot_usage): visible in DOM under the default slot_type filter
 *        (slot_usage + attribute are checked by default).
 *      - Fallback (slot): hidden by default filter; confirmed via HOT source data.
 *
 * Column layout reminder — Slot/Field tab .dhg-scroll tbody tds (0-based):
 *   tds[0]  = placeholder for class_id
 *   tds[1]  = slot_type   ("Type")
 *   tds[2]  = slot_group  ("Section")
 *   tds[3]  = name        ("Field ID")
 *   tds[4]  = rank        ("Ordering")
 *   tds[5]  = slot_uri
 *   tds[6]  = title
 *   tds[7]  = description
 *
 * Schema tab columns (resolved at runtime via dhColIndex — see code):
 *   col 0 (frozen): name ("Schema ID")
 *   non-frozen cols: id, title, description, version, in_language, locales, default_prefix
 *
 * Class tab columns (schema_id hidden by concise view):
 *   col 0 (frozen): name ("Table ID")
 *   non-frozen cols: title, description
 *
 * To run:
 *   npx playwright test tests/playwright/SCHEMA_UX_Task_4_covid19.spec.js
 */

import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import {
  hotCellLocator,
  slotCellLocator,
  findRowIndex,
  scrollToClassSlotRow,
  classSlotCellLocator,
  dhColIndex,
} from './playwright_utils.js';

test('UX_Task_4: create Test schema, add TestTable, create 3 pre-existing fields, load cancogen on row 2, copy organism to Test, verify in Field tab (pre-existing fields intact)', async ({ page }) => {
  test.setTimeout(180_000);

  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[BROWSER error]', msg.text());
  });

  // ── 1. Load the Schema Builder ───────────────────────────────────────────────
  await page.goto('/schema_builder.html');
  await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 20_000 });
  await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Schema ID'),
    null,
    { timeout: 15_000 }
  );
  await expect(page.locator('#tab-bar-Schema .nav-link')).toHaveClass(/active/);

  // ── 2. Enter "Test" schema name in Schema tab row 1 (HOT index 0) ───────────
  // The Schema grid starts with empty rows (minRows:5).  Col 0 (name) is frozen.
  // Double-click to open edit mode, type "Test", then Tab.
  const nameCell = hotCellLocator(page, 0, 0);
  await nameCell.click();
  await nameCell.dblclick();
  await page.keyboard.type('Test');
  await page.keyboard.press('Tab');

  // Wait for "Test" to appear in the name column.
  await page.waitForFunction(
    () => Array.from(
      document.querySelectorAll('.tab-pane.show td.dhg-frozen')
    ).some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'Test'),
    null,
    { timeout: 10_000 }
  );

  // ── 3. Fill remaining Schema tab fields for row 1 ───────────────────────────
  // Resolve column indices once; this survives future column reordering.
  const schemaIdCol      = await dhColIndex(page, 'Schema', 'id');
  const schemaTitleCol   = await dhColIndex(page, 'Schema', 'title');
  const schemaDescCol    = await dhColIndex(page, 'Schema', 'description');
  const schemaVersionCol = await dhColIndex(page, 'Schema', 'version');
  const schemaPrefixCol  = await dhColIndex(page, 'Schema', 'default_prefix');

  await hotCellLocator(page, 0, schemaIdCol).dblclick();
  await page.keyboard.type('https://example.com/Test.yaml');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, schemaTitleCol).dblclick();
  await page.keyboard.type('Test Schema');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, schemaDescCol).dblclick();
  await page.keyboard.type('Test Schema description');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, schemaVersionCol).dblclick();
  await page.keyboard.type('1.0.0');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, schemaPrefixCol).dblclick();
  await page.keyboard.type('TEST');
  await page.keyboard.press('Enter');

  // Re-select row 1 (index 0) so downstream FK lookups resolve to "Test" schema.
  await nameCell.click();
  await page.waitForTimeout(300);

  // ── 4. Switch to Table (Class) tab; add "TestTable" via Add Row ─────────────
  // Pattern matches schema_editor_create_save.spec.js: click #add-row, wait for
  // a row to appear in the grid, then fill in Table ID / title / description.
  await page.click('#tab-bar-Class > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Class .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Table ID'),
    null,
    { timeout: 10_000 }
  );

  // Click Add Row (footer toolbar button).
  await page.click('#add-row');

  // Wait for at least one row in the grid (minRows may pre-populate rows,
  // but click Add Row explicitly ensures the FK-annotated row exists).
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show .dhg-scroll tbody tr[data-r]').length >= 1,
    null, { timeout: 10_000 }
  );
  await page.waitForTimeout(300);

  const classTitleCol = await dhColIndex(page, 'Class', 'title');
  const classDescCol  = await dhColIndex(page, 'Class', 'description');

  const tableIdCell = hotCellLocator(page, 0, 0);
  await tableIdCell.click();
  await tableIdCell.dblclick();
  await page.keyboard.type('TestTable');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, classTitleCol).dblclick();
  await page.keyboard.type('Test Table');
  await page.keyboard.press('Tab');

  await hotCellLocator(page, 0, classDescCol).dblclick();
  await page.keyboard.type('Test table description');
  await page.keyboard.press('Enter');

  // ── 4.5. Create 3 pre-existing Test fields in Field tab ──────────────────────
  // Reproduces the user report: pre-existing Test schema slot_usage fields
  // appeared to disappear after copying a field from CanCOGeN to Test schema.
  // We create these BEFORE loading CanCOGeN so we can verify they survive.
  //
  // In the Slot tab, #add-row is overridden to open the Field Key Modal.
  // When a Table (class_id) is selected, the modal derives slot_type from
  // the "Field reuse" radio: slot_usage (default) or attribute.
  // For a field not yet in the library (Case C), the modal inserts two rows:
  //   1. A base slot (slot_type='slot') — hidden by the default filter
  //   2. A slot_usage row            — visible by the default filter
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
    () => Array.from(document.querySelectorAll('.dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Field ID'),
    null,
    { timeout: 10_000 }
  );
  await page.waitForTimeout(500);

  // Helper: create one Test field via the Field Key Modal.
  // Uses 'attribute' type so the free-text #fkm-name input is shown — slot_usage
  // type shows a strict picklist (#fkm-name-select) that requires existing base
  // slots, which the fresh "Test" schema does not have yet.
  const createTestField = async (fieldName) => {
    await page.click('#add-row');
    await page.waitForFunction(
      () => document.querySelector('#field-key-modal')?.classList.contains('show'),
      null, { timeout: 8_000 }
    );
    const fkm = page.locator('#field-key-modal.show');
    // schema_id is locked to 'Test' in Records-by-key mode.
    await fkm.locator('#fkm-class-id').selectOption({ label: 'TestTable' });
    await page.waitForTimeout(200);
    // Switch to 'attribute' — this shows #fkm-name (free-text).
    // 'slot_usage' type hides #fkm-name and shows #fkm-name-select (picklist of
    // existing schema slots); the "Test" schema has none at this stage.
    await fkm.locator('#fkm-field-type').selectOption('attribute');
    await page.waitForTimeout(200);
    await fkm.locator('#fkm-name').fill(fieldName);
    await page.waitForTimeout(200);
    await fkm.locator('#fkm-confirm-btn').click();
    await page.waitForFunction(
      () => !document.querySelector('#field-key-modal')?.classList.contains('show'),
      null, { timeout: 8_000 }
    );
    await page.waitForTimeout(300);
  };

  await createTestField('pre_existing_a');
  await createTestField('pre_existing_b');
  await createTestField('pre_existing_c');

  // Verify all 3 attribute rows are visible in the ClassSlot lower panel.
  // attribute-type fields live in the ClassSlot DH (lower panel), not the
  // primary Slot tab HOT which shows only schema-level 'slot' rows.
  // Wait for the lower panel to render at least 3 rows before querying DOM.
  await page.waitForFunction(
    () => {
      const panel = document.getElementById('slot-lower-panel');
      if (!panel) return false;
      return panel.querySelectorAll('.dhg-scroll tbody tr[data-r]').length >= 3;
    },
    null, { timeout: 10_000 }
  );
  const preExistingVisible = await page.evaluate(() => {
    const panel = document.getElementById('slot-lower-panel');
    if (!panel) return { pre_existing_a: false, pre_existing_b: false, pre_existing_c: false };
    const rows = panel.querySelectorAll('.dhg-scroll tbody tr[data-r]');
    const found = { pre_existing_a: false, pre_existing_b: false, pre_existing_c: false };
    for (const row of rows) {
      const tds  = Array.from(row.querySelectorAll('td'));
      // Use the field-id-bold class to locate the name column regardless of
      // whether schema_id is hidden (column layout differs between schemas).
      const nameTd = tds.find(td => td.classList.contains('field-id-bold'));
      if (!nameTd) continue;
      const name = nameTd.textContent.replace(/\u25bc/g, '').trim();
      if (name in found) found[name] = true;
    }
    return found;
  });
  expect(
    Object.values(preExistingVisible).every(Boolean),
    `All 3 pre-existing Test fields should be visible before copy: ${JSON.stringify(preExistingVisible)}`
  ).toBe(true);

  // ── 5. Return to Schema tab ──────────────────────────────────────────────────
  await page.click('#tab-bar-Schema > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Schema .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll(
      '.tab-pane.show .dhg-scroll tbody tr[data-r]'
    ).length > 0,
    null, { timeout: 10_000 }
  );

  // Click the Test schema row (row 1 / index 0) to set FK context.
  await nameCell.click();
  await page.waitForTimeout(300);

  // ── 6. Load cancogen schema onto row 2 (index 1) ─────────────────────────────
  // loadSchemaYAML uses dh_schema.hot.getSelected() as focus_row to decide
  // which row to place the loaded schema on.  After creating Test on row 0,
  // row 1 is the first empty row.  Explicitly select it, then trigger the
  // #schema_upload change handler via setInputFiles (same technique as task 1).
  const cancogenFile = path.resolve('web/templates/canada_covid19/schema.yaml');

  // Select row 1 so loadSchemaYAML places cancogen there.
  await page.evaluate(() => {
    const dh = window._appContext?.dhs?.Schema;
    if (dh) dh.hot.selectCell(1, 0);
  });
  await page.waitForTimeout(200);

  // Trigger the jQuery change handler via setInputFiles.  Unlike the right-click
  // "Load LinkML schema.yaml" menu (which calls $('#schema_upload').click() and
  // may open a native dialog), page.setInputFiles dispatches the 'change' event
  // directly on the hidden input, letting the FileReader/loadSchemaYAML path run.
  await page.setInputFiles('#schema_upload', cancogenFile);

  // Wait for "CanCOGeN_Covid-19" to appear in the Schema tab.
  await page.waitForFunction(
    () => Array.from(
      document.querySelectorAll('.tab-pane.show td.dhg-frozen')
    ).some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'CanCOGeN_Covid-19'),
    null,
    { timeout: 30_000 }
  );

  // Verify cancogen landed on row 2 (index 1).
  const cancogenRowIdx = await findRowIndex(page, 0, 'CanCOGeN_Covid-19');
  expect(cancogenRowIdx, 'CanCOGeN_Covid-19 should appear in Schema tab after load').not.toBe(-1);
  expect(cancogenRowIdx, 'CanCOGeN_Covid-19 should be on Schema tab row 2 (index 1)').toBe(1);

  // ── 5. Switch to Field tab; scroll to "organism" ────────────────────────────
  // class_id FK is null (no Class row selected) → null means "match any" so
  // all cancogen fields are visible without needing a Class tab detour.
  // scrollToSlotRow implicitly verifies the Field tab is not empty.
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
    () => document.querySelectorAll(
      '.tab-pane.show .dhg-scroll tbody tr[data-r]'
    ).length > 0,
    null, { timeout: 15_000 }
  );
  await page.waitForTimeout(500);

  const organismRowIdx = await scrollToClassSlotRow(
    page, 'organism', 'Table field (from schema)'
  );
  expect(organismRowIdx, '"organism" field not found in CanCOGeNCovid19 Field tab').toBeGreaterThanOrEqual(0);

  // ── 6. Right-click organism → "Copy to schema" ───────────────────────────────
  // DOM-index locators become stale after scrollIntoViewIfNeeded() re-renders
  // the virtual grid: a click on nth(rowIndex) can land on a different field.
  // Fix: select organism programmatically via ClassSlot DH's selectCell() API
  // (which scrolls the row into view), then right-click td.dhg-focus (the
  // selected cell — stable regardless of virtual-rendering position).
  const csTitleColIdx = await dhColIndex(page, 'ClassSlot', 'title');
  await page.evaluate(([titleCol]) => {
    const dh = window._appContext?.dhs?.ClassSlot;
    if (!dh?.hot) return;
    const n2c  = dh.slot_name_to_column;
    const schCol  = n2c['schema_id'] ?? 0;
    const nameCol = n2c['name'];
    const typeCol = n2c['slot_type'];
    for (let p = 0; p < dh.hot.countSourceRows(); p++) {
      if (
        dh.hot.getSourceDataAtCell(p, nameCol)  === 'organism'         &&
        dh.hot.getSourceDataAtCell(p, schCol)   === 'CanCOGeN_Covid-19' &&
        dh.hot.getSourceDataAtCell(p, typeCol)  === 'slot_usage'
      ) {
        const visual = dh.hot.toVisualRow(p);
        if (visual >= 0) dh.hot.selectCell(visual, titleCol);
        break;
      }
    }
  }, [csTitleColIdx]);
  // Wait for the focused cell to appear in the lower panel after selectCell
  // scrolls the row into the virtual viewport.
  const focusedCell = page.locator('#slot-lower-panel td.dhg-focus').first();
  await focusedCell.waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(200);
  await focusedCell.click({ button: 'right' });

  const copyItem = page
    .locator('.dhg-menu-item')
    .filter({ hasText: 'Copy to schema' })
    .first();
  await copyItem.waitFor({ state: 'visible', timeout: 8_000 });
  await copyItem.click();

  // ── 7. Select "Test" in the copy-to-schema modal and confirm ─────────────────
  // The modal lists only non-source schema names; "Test" is the only target here.
  await page.waitForFunction(
    () => document.querySelector('#copy-to-schema-modal')?.classList.contains('show'),
    null, { timeout: 8_000 }
  );

  await page.selectOption('#copy-to-schema-select', { label: 'Test' });
  await page.waitForTimeout(200);

  // The "Copy to table" select is shown for slot_usage/attribute rows and
  // lists the classes in the target schema.  TestTable is the only one here.
  await page.selectOption('#copy-to-class-select', { label: 'TestTable' });
  await page.waitForTimeout(200);

  await page.click('#copy-to-schema-confirm-btn');
  await page.waitForFunction(
    () => !document.querySelector('#copy-to-schema-modal')?.classList.contains('show'),
    null, { timeout: 8_000 }
  );

  // executeCopyToSchema calls dhAlert("N row(s) copied to schema…") which
  // opens #dh-dialog-modal.  Dismiss it before any further tab navigation.
  await page.waitForFunction(
    () => document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
    null, { timeout: 8_000 }
  );

  // Scope the click to the visible modal — multiple DH instances each inject
  // a copy of contentModals.html so there are multiple #dh-dialog-ok elements.
  // Playwright must click the one inside #dh-dialog-modal.show (the visible one).
  await page.locator('#dh-dialog-modal.show #dh-dialog-ok').click();
  // Wait for the modal to lose its .show class (Bootstrap begins hiding).
  // Do NOT wait for .modal-backdrop removal here: a copy-to-schema-modal/
  // dh-dialog-modal overlap in Bootstrap 4 can leave a stale backdrop element
  // briefly after the second modal hides, causing a spurious timeout.
  await page.waitForFunction(
    () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
    null, { timeout: 8_000 }
  );
  await page.waitForTimeout(400); // Allow Bootstrap CSS fade to complete.

  // ── 8. Return to Schema tab → click Test schema ──────────────────────────────
  await page.click('#tab-bar-Schema > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Schema .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );

  // nameCell (row 0, col 0) targets the Test schema row defined at step 2.
  await nameCell.click();
  await page.waitForTimeout(300);

  // ── 9. Switch to Field tab; verify "organism" appears in Test schema ──────────
  // In the split layout all Test schema fields (attribute + slot_usage) live in
  // the ClassSlot lower panel.  The primary Slot panel only shows schema-level
  // 'slot' rows; for a freshly created schema those are absent, so we wait on
  // the lower panel instead.
  //
  // Primary case (slot_usage copied): visible in ClassSlot lower panel.
  // Fallback case (base slot only): confirmed via Slot DH source data.
  await page.click('#tab-bar-Slot > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Slot .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
  // Wait for ClassSlot lower panel to have at least the 3 pre-existing rows.
  await page.waitForFunction(
    () => document.querySelectorAll(
      '#slot-lower-panel .dhg-scroll tbody tr[data-r]'
    ).length >= 3,
    null, { timeout: 15_000 }
  );
  // Scroll lower panel to top (copy appends at the bottom).
  await page.evaluate(() => {
    const holder = document.querySelector('#slot-lower-panel .dhg-scroll');
    if (holder) holder.scrollTop = 0;
  });
  await page.waitForTimeout(300);

  const copiedOrganismIdx = await scrollToClassSlotRow(
    page, 'organism', 'Table field (from schema)'
  ).catch(() => -1);
  if (copiedOrganismIdx < 0) {
    // slot_usage not visible under the default filter; check for a base-slot copy.
    const copiedAsBaseSlot = await page.evaluate(() => {
      const dh  = window._appContext?.dhs?.Slot;
      const hot = dh?.hot;
      if (!hot) return false;
      const n2c = dh.slot_name_to_column;
      const schemaIdCol = n2c['schema_id'] ?? n2c['schema_name'] ?? 0;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (
          hot.getSourceDataAtCell(p, n2c['name'])     === 'organism' &&
          hot.getSourceDataAtCell(p, schemaIdCol)      === 'Test'    &&
          hot.getSourceDataAtCell(p, n2c['slot_type']) === 'slot'
        ) return true;
      }
      return false;
    });
    expect(
      copiedAsBaseSlot,
      '"organism" not found in Test schema (checked slot_usage in DOM, slot in source data)'
    ).toBe(true);
  } else {
    // slot_usage found — verify class_id was reassigned to TestTable.
    // slot_usage rows are in the ClassSlot DH.
    const classIdCorrect = await page.evaluate(() => {
      const dh  = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot) return false;
      const n2c = dh.slot_name_to_column;
      const schemaIdCol = n2c['schema_id'] ?? n2c['schema_name'] ?? 0;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (
          hot.getSourceDataAtCell(p, n2c['name'])     === 'organism' &&
          hot.getSourceDataAtCell(p, schemaIdCol)      === 'Test'    &&
          hot.getSourceDataAtCell(p, n2c['slot_type']) === 'slot_usage'
        ) {
          return hot.getSourceDataAtCell(p, n2c['class_id']) === 'TestTable';
        }
      }
      return false;
    });
    expect(
      classIdCorrect,
      '"organism" (slot_usage) in Test schema should have class_id "TestTable"'
    ).toBe(true);
  }

  // ── 9b. Verify schema_id = 'Test' for all TestTable ClassSlot rows ───────────
  // In the split layout all visible rows are in the ClassSlot lower panel.
  // The primary Slot panel is empty for a schema with only attribute/slot_usage
  // rows, so the original frozen-cell DOM check is replaced with a HOT
  // source data check on the ClassSlot DH.  Expect 4 rows in Test schema:
  // 3 pre-existing attributes + copied organism slot_usage.
  const classSlotSchemaOk = await page.evaluate(() => {
    const dh  = window._appContext?.dhs?.ClassSlot;
    const hot = dh?.hot;
    if (!hot) return { ok: false, reason: 'ClassSlot DH not found' };
    const n2c = dh.slot_name_to_column;
    const schemaIdCol = n2c['schema_id'] ?? n2c['schema_name'] ?? 0;
    const names = ['pre_existing_a', 'pre_existing_b', 'pre_existing_c', 'organism'];
    // The ClassSlot DH contains rows from ALL schemas; filter to Test only.
    const foundInTest = new Set();
    for (let p = 0; p < hot.countSourceRows(); p++) {
      const schema = hot.getSourceDataAtCell(p, schemaIdCol);
      if (schema !== 'Test') continue;
      const name = hot.getSourceDataAtCell(p, n2c['name']);
      if (names.includes(name)) foundInTest.add(name);
    }
    const missing = names.filter(n => !foundInTest.has(n));
    if (missing.length) return { ok: false, reason: `not found with schema_id='Test': ${missing.join(', ')}` };
    return { ok: true };
  });
  expect(
    classSlotSchemaOk.ok,
    `All Test schema ClassSlot fields must have schema_id='Test': ${classSlotSchemaOk.reason}`
  ).toBe(true);

  // ── 10. Verify source (CanCOGeN) organism records were not corrupted ─────────
  // A HOT 15 bug: loadData() resets the row index mapper to natural order but
  // does NOT re-apply the active multiColumnSorting.  This caused the copy to
  // leave rows in insertion order (CanCOGeN interleaved with Test rows visually)
  // and in subsequent _appendRowsToTab calls the wrong physical positions were
  // targeted, corrupting existing CanCOGeN records.
  // Fix: re-apply getSortConfig() after every loadData() in _appendRowsToTab.
  // This assertion detects the corruption: the CanCOGeN organism slot_usage
  // should still exist with its original class_id (not overwritten to 'TestTable').
  // slot_usage rows for CanCOGeN organism are in the ClassSlot DH.
  const canCoGenOrganismIntact = await page.evaluate(() => {
    const dh  = window._appContext?.dhs?.ClassSlot;
    const hot = dh?.hot;
    if (!hot) return { ok: false, reason: 'no ClassSlot DH found' };
    const n2c = dh.slot_name_to_column;
    const schemaIdCol = n2c['schema_id'] ?? n2c['schema_name'] ?? 0;
    for (let p = 0; p < hot.countSourceRows(); p++) {
      const schema   = hot.getSourceDataAtCell(p, schemaIdCol);
      const name     = hot.getSourceDataAtCell(p, n2c['name']);
      const slotType = hot.getSourceDataAtCell(p, n2c['slot_type']);
      if (name === 'organism' && schema !== 'Test' && slotType === 'slot_usage') {
        const classId = hot.getSourceDataAtCell(p, n2c['class_id']);
        if (classId === 'TestTable') {
          return { ok: false, reason: `CanCOGeN organism class_id overwritten to 'TestTable' (schema=${schema})` };
        }
        return { ok: true };
      }
    }
    return { ok: false, reason: 'CanCOGeN organism slot_usage not found after copy — possible row displacement' };
  });
  expect(
    canCoGenOrganismIntact.ok,
    `CanCOGeN organism must remain intact after copy: ${canCoGenOrganismIntact.reason}`
  ).toBe(true);

  // ── 11. Verify pre-existing Test fields survived the copy ──────────────────
  // Each pre-existing field should have both a base slot (slot_type='slot')
  // and a slot_usage row (slot_type='slot_usage') in HOT source data after
  // the copy.  If either is missing, the _appendRowsToTab call dropped them.
  // createTestField uses 'attribute' type (ClassSlot DH); 'slot' rows are in Slot DH.
  const preExistingFieldsIntact = await page.evaluate(() => {
    const slotDh = window._appContext?.dhs?.Slot;
    const csDh   = window._appContext?.dhs?.ClassSlot;
    if (!slotDh?.hot && !csDh?.hot) return { ok: false, reason: 'no Slot or ClassSlot DH found' };
    const names = ['pre_existing_a', 'pre_existing_b', 'pre_existing_c'];
    const missingSlot      = [];
    const missingSlotUsage = [];

    function checkHot(dh) {
      if (!dh?.hot) return {};
      const n2c = dh.slot_name_to_column;
      const schemaIdCol = n2c['schema_id'] ?? n2c['schema_name'] ?? 0;
      const hasSlot = {}, hasSlotUsage = {};
      for (let p = 0; p < dh.hot.countSourceRows(); p++) {
        const schema = dh.hot.getSourceDataAtCell(p, schemaIdCol);
        const name   = dh.hot.getSourceDataAtCell(p, n2c['name']);
        const type   = dh.hot.getSourceDataAtCell(p, n2c['slot_type']);
        if (schema === 'Test' && names.includes(name)) {
          if (type === 'slot' || type === 'attribute')        hasSlot[name]      = true;
          if (type === 'slot_usage' || type === 'attribute')  hasSlotUsage[name] = true;
        }
      }
      return { hasSlot, hasSlotUsage };
    }

    const slotResult = checkHot(slotDh);
    const csResult   = checkHot(csDh);
    for (const want of names) {
      const hs = slotResult.hasSlot?.[want] || csResult.hasSlot?.[want];
      const hu = slotResult.hasSlotUsage?.[want] || csResult.hasSlotUsage?.[want];
      if (!hs) missingSlot.push(want);
      if (!hu) missingSlotUsage.push(want);
    }
    const parts = [];
    if (missingSlot.length)      parts.push(`missing base slot: ${missingSlot.join(', ')}`);
    if (missingSlotUsage.length) parts.push(`missing slot_usage: ${missingSlotUsage.join(', ')}`);
    if (parts.length) return { ok: false, reason: parts.join('; ') };
    return { ok: true };
  });
  expect(
    preExistingFieldsIntact.ok,
    `Pre-existing Test fields must survive the copy: ${preExistingFieldsIntact.reason}`
  ).toBe(true);
});
