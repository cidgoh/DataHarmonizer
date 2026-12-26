/* SchemaEditor tests for advanced slot features using the GRDI 1M schema:
 *
 *   1. SchemaEditor GRDI: expert guard and slot cascade
 *      Verifies the Expert User mode guard and multiselect (examples column)
 *      for the 'sample_plan_name' slot.  Non-expert users are blocked from
 *      editing inherited slot values; expert mode allows base-slot edits to
 *      cascade to slot_usage rows via the informational dialog.
 *
 *   2. SchemaEditor GRDI: unique_key_slots multiselect
 *      Verifies that the unique_key_slots editor shows only the slots for the
 *      selected class, grouped by slot_group, with slot titles as option labels.
 *
 * Schema : web/templates/grdi_1m/schema.yaml
 *
 * Run all:
 *   npx playwright test tests/playwright/SCHEMA_grdi_slot_features.spec.js
 */

import { test, expect } from '@playwright/test';
import path from 'path';

// ── Shared helpers ────────────────────────────────────────────────────────────

async function waitForSchemaEditor(page) {
  await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 20_000 });
  await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Schema ID'),
    null, { timeout: 15_000 }
  );
}

/**
 * Navigate to a tab using a JS click (reaches off-screen / overflow-hidden tabs)
 * and wait for its pane to become the only visible one.
 */
async function goToTab(page, tabBarId) {
  await page.evaluate((id) => {
    const a = document.querySelector(`${id} a`);
    if (!a) throw new Error(`Tab not found: ${id}`);
    a.click();
  }, tabBarId);
  await page.waitForFunction(
    (id) => document.querySelector(`${id} .nav-link`)?.classList.contains('active'),
    tabBarId, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll('.tab-pane.show').length === 1,
    null, { timeout: 5_000 }
  );
}

// ── Helpers for expert-guard + cascade tests ──────────────────────────────────

/** Return the visual row index for the first HOT row matching slotName + slotType, or -1.
 * For slot_type='slot_usage' or 'attribute', the row is in the ClassSlot DH.
 * For slot_type='slot', the row is in the Slot DH.
 */
async function findSlotVisualRow(page, slotName, slotType) {
  return page.evaluate(
    ([slotName, slotType]) => {
      const isClassSlot = slotType === 'slot_usage' || slotType === 'attribute';
      const dh  = isClassSlot
        ? window._appContext?.dhs?.ClassSlot
        : window._appContext?.dhs?.Slot;
      const hot = dh?.hot;
      if (!hot || !dh) return -1;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_type_column) === slotType &&
            hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName) {
          return hot.toVisualRow(p) ?? -1;
        }
      }
      return -1;
    },
    [slotName, slotType]
  );
}

/** Return the current value of 'examples' for the given slot row.
 * For slot_type='slot_usage' or 'attribute', the row is in the ClassSlot DH.
 * For slot_type='slot', the row is in the Slot DH.
 */
async function getExamplesValue(page, slotName, slotType) {
  return page.evaluate(
    ([slotName, slotType]) => {
      const isClassSlot = slotType === 'slot_usage' || slotType === 'attribute';
      const dh  = isClassSlot
        ? window._appContext?.dhs?.ClassSlot
        : window._appContext?.dhs?.Slot;
      const hot = dh?.hot;
      if (!hot || !dh) return undefined;
      const physCol = dh.slot_name_to_column['examples'];
      if (physCol === undefined) return undefined;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_type_column) === slotType &&
            hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName) {
          return hot.getSourceDataAtCell(p, physCol);
        }
      }
      return undefined;
    },
    [slotName, slotType]
  );
}

/**
 * Scroll the Slot tab to the examples cell of the given visual row, select it,
 * and trigger HOT's beginEditing() — which opens the multiselect modal.
 * For slot_type='slot_usage'/'attribute' rows, uses ClassSlot DH; for 'slot' uses Slot DH.
 */
async function openExamplesModal(page, vRow, slotType = 'slot') {
  await page.evaluate(([vRow, slotType]) => {
    const isClassSlot = slotType === 'slot_usage' || slotType === 'attribute';
    const dh  = isClassSlot
      ? window._appContext?.dhs?.ClassSlot
      : window._appContext?.dhs?.Slot;
    const hot = dh?.hot;
    if (!hot || !dh) return;
    const physCol = dh.slot_name_to_column['examples'];
    if (physCol === undefined) return;
    const visCol = hot.toVisualColumn(physCol);
    hot.scrollViewportTo({ row: vRow, col: visCol });
    hot.selectCell(vRow, visCol);
    // Small delay lets the grid settle before we open the editor.
    // _getEditorManager().openEditor() calls startEdit() which fires afterBeginEditing.
    setTimeout(() => hot._getEditorManager().openEditor(), 50);
  }, [vRow, slotType]);
  await page.waitForFunction(
    () => !!document.querySelector('#multiselect-modal.show'),
    null, { timeout: 6_000 }
  );
  // Let Bootstrap animation finish and the 50 ms focus timeout fire.
  await page.waitForTimeout(250);
}

/**
 * Add free-text entries to the open Selectize control via the Selectize JS API.
 * Using the API is more reliable than UI typing+Enter because the onDropdownOpen
 * slideDown animation can hide the dropdown before the Enter keypress is processed.
 */
async function addSelectizeItems(page, ...items) {
  await page.evaluate((newItems) => {
    const shownModal = document.querySelector('[id="multiselect-modal"].show');
    const select = shownModal?.querySelector('.multiselect');
    if (!select?.selectize) return;
    const sz = select.selectize;
    for (const item of newItems) {
      if (!sz.options[item]) {
        sz.addOption({ value: item, label: item, _id: item, depth: 0 });
      }
      sz.addItem(item, /* silent = */ true);
    }
  }, items);
  await page.waitForTimeout(50);
}

/** Click the OK button in the multiselect modal and wait for it to close. */
async function confirmMultiselect(page) {
  await page.locator('#multiselect-modal.show button[data-dismiss="modal"]').click();
  await page.waitForFunction(
    () => !document.querySelector('#multiselect-modal.show'),
    null, { timeout: 5_000 }
  );
}

/** Wait for #dh-dialog-modal to appear and return its body text. */
async function waitForDhDialog(page) {
  // There are multiple #dh-dialog-modal elements (one per DH instance).
  // dhAlert() uses document.getElementById which always returns the first,
  // so we scope to the open (.show) one using querySelector.
  await page.waitForFunction(
    () => !!document.querySelector('[id="dh-dialog-modal"].show'),
    null, { timeout: 6_000 }
  );
  return page.evaluate(
    () => document.querySelector('[id="dh-dialog-modal"].show [id="dh-dialog-body"]')?.textContent ?? ''
  );
}

/** Dismiss the open #dh-dialog-modal via the OK button and wait for it to close. */
async function dismissDhDialog(page) {
  // Scope to the open (.show) dialog to avoid strict-mode violations when
  // multiple #dh-dialog-modal elements exist in the DOM.
  await page.locator('[id="dh-dialog-modal"].show [id="dh-dialog-ok"]').click();
  await page.waitForFunction(
    () => !document.querySelector('[id="dh-dialog-modal"].show'),
    null, { timeout: 5_000 }
  );
}

// ── Test group 1: expert guard + cascade ─────────────────────────────────────

test.describe('SchemaEditor GRDI: expert guard and slot cascade', () => {
  /* Verifies the Expert User mode guard and multiselect (examples column)
   * for the 'sample_plan_name' slot in the GRDI schema.
   *
   * Setup (cascade_confirm — bypasses guards):
   *   Set base-slot  sample_plan_name.examples = 'preset_example'
   *   Set GRDISample slot_usage.examples       = 'preset_example'
   *
   * Phase 1 — Non-expert mode
   *   Attempt 1: Edit base slot examples → "Expert User mode required" dialog.
   *   Attempt 2: Edit GRDISample slot_usage examples → same guard.
   *
   * Phase 2 — Expert mode
   *   Edit base-slot examples to "foo|bar".
   *   Expected:
   *     • Informational dialog lists GRDISample as an inheriting class.
   *     • Base slot examples = 'foo|bar'.
   *     • GRDISample slot_usage examples = 'foo|bar' (auto-cascaded from the
   *       base-slot edit to all slot_usage rows that carried a non-empty value).
   */
  test('GRDI expert guard and multiselect edit of sample_plan_name examples', async ({ page }) => {
    test.setTimeout(120_000);

    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[BROWSER error]', msg.text());
    });

    // ── 1. Load the Schema Builder ────────────────────────────────────────────
    await page.goto('/schema_builder.html');
    await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 20_000 });
    await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('.dhg-colhead-label'))
             .some(s => s.textContent.trim() === 'Schema ID'),
      null, { timeout: 15_000 }
    );

    // ── 2. Upload grdi_1m/schema.yaml ────────────────────────────────────────
    const sourceFile = path.resolve('web/templates/grdi_1m/schema.yaml');
    await page.setInputFiles('#schema_upload', sourceFile);

    await page.waitForFunction(
      () => Array.from(
        document.querySelectorAll('.tab-pane.show td.dhg-frozen')
      ).some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'GRDI'),
      null, { timeout: 30_000 }
    );

    // ── 3. Enable Expert User mode (needed for setup and final edit) ──────────
    await page.evaluate(() => {
      const cb = document.getElementById('schema_expert');
      if (cb && !cb.checked) cb.click();
    });
    await page.waitForTimeout(200);

    // ── 4. Navigate to Class tab; select GRDISample ──────────────────────────
    await page.click('#tab-bar-Class > a');
    await page.waitForFunction(
      () => document.querySelector('#tab-bar-Class .nav-link')?.classList.contains('active'),
      null, { timeout: 5_000 }
    );
    await page.waitForFunction(
      () => document.querySelectorAll('.tab-pane.show').length === 1,
      null, { timeout: 5_000 }
    );

    // Click the GRDISample row (col 0).
    const classRowIdx = await page.evaluate(() => {
      function ht(td) { return (td?.textContent ?? '').replace(/\u25bc/g, '').trim(); }
      const rows = document.querySelectorAll(
        '.tab-pane.show .dhg-scroll tbody tr[data-r]'
      );
      for (let i = 0; i < rows.length; i++) {
        if (ht(rows[i].querySelectorAll('td')[0]) === 'GRDISample') return i;
      }
      return -1;
    });
    expect(classRowIdx, 'GRDISample class row not found in Class tab').not.toBe(-1);

    await page.locator('.tab-pane.show .dhg-scroll tbody tr[data-r]')
      .nth(classRowIdx).locator('td').nth(0).click();
    await page.waitForTimeout(300);

    // ── 5. Navigate to Slot (Field) tab ──────────────────────────────────────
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

    // ── 5b. Show schema slot rows ─────────────────────────────────────────────
    // Schema slot rows (slot_type='slot') are hidden by default via _slotTypeFilter.
    await page.evaluate(() => {
      const dh = window._appContext?.dhs?.Slot;
      dh?._slotTypeFilter?.add('slot');
      dh?.hot?.render();
    });
    await page.waitForTimeout(300);

    // ── 6. Setup: seed examples on base slot and GRDISample slot_usage ────────
    // Base slot (slot_type='slot') is in Slot DH; slot_usage is in ClassSlot DH.
    await page.evaluate(() => {
      const slotDh = window._appContext?.dhs?.Slot;
      const csDh   = window._appContext?.dhs?.ClassSlot;
      // Seed base slot
      if (slotDh?.hot) {
        const physCol = slotDh.slot_name_to_column['examples'];
        if (physCol !== undefined) {
          for (let p = 0; p < slotDh.hot.countSourceRows(); p++) {
            if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_type_column) === 'slot' &&
                slotDh.hot.getSourceDataAtCell(p, slotDh.slot_name_column) === 'sample_plan_name') {
              const v = slotDh.hot.toVisualRow(p);
              if (v !== null) slotDh.hot.setDataAtCell(v, physCol, 'preset_example', 'cascade_confirm');
            }
          }
        }
      }
      // Seed slot_usage
      if (csDh?.hot) {
        const physCol = csDh.slot_name_to_column['examples'];
        if (physCol !== undefined) {
          for (let p = 0; p < csDh.hot.countSourceRows(); p++) {
            if (csDh.hot.getSourceDataAtCell(p, csDh.slot_type_column) === 'slot_usage' &&
                csDh.hot.getSourceDataAtCell(p, csDh.slot_name_column) === 'sample_plan_name' &&
                csDh.hot.getSourceDataAtCell(p, csDh.slot_class_id_column) === 'GRDISample') {
              const v = csDh.hot.toVisualRow(p);
              if (v !== null) csDh.hot.setDataAtCell(v, physCol, 'preset_example', 'cascade_confirm');
            }
          }
        }
      }
    });
    await page.waitForTimeout(300);

    const seededBase = await getExamplesValue(page, 'sample_plan_name', 'slot');
    const seededSU   = await getExamplesValue(page, 'sample_plan_name', 'slot_usage');
    expect(seededBase, 'Base slot examples should be seeded').toBe('preset_example');
    expect(seededSU,   'GRDISample slot_usage examples should be seeded').toBe('preset_example');

    // ── 7. Disable Expert User mode for non-expert attempts ──────────────────
    await page.evaluate(() => {
      const cb = document.getElementById('schema_expert');
      if (cb?.checked) cb.click();
    });
    await page.waitForTimeout(200);

    // ── 8. Find target rows ───────────────────────────────────────────────────
    const baseSlotVRow = await findSlotVisualRow(page, 'sample_plan_name', 'slot');
    expect(baseSlotVRow, 'sample_plan_name base slot row not found').not.toBe(-1);

    const suVRow = await findSlotVisualRow(page, 'sample_plan_name', 'slot_usage');
    expect(suVRow, 'sample_plan_name GRDISample slot_usage row not found').not.toBe(-1);

    // ── 9. Attempt 1 (non-expert): base slot → expert guard fires ────────────
    await openExamplesModal(page, baseSlotVRow);
    await addSelectizeItems(page, 'foo', 'bar');
    await confirmMultiselect(page);

    const expertDialog1 = await waitForDhDialog(page);
    expect(expertDialog1, 'Expert dialog 1 should mention Expert User mode')
      .toContain('Expert User mode');
    expect(expertDialog1, 'Expert dialog 1 should name the slot')
      .toContain('sample_plan_name');
    await dismissDhDialog(page);

    const baseAfter1 = await getExamplesValue(page, 'sample_plan_name', 'slot');
    expect(baseAfter1, 'Base slot examples must be unchanged after attempt 1')
      .toBe('preset_example');

    // ── 10. Attempt 2 (non-expert): GRDISample slot_usage → guard fires ───────
    await openExamplesModal(page, suVRow, 'slot_usage');
    await addSelectizeItems(page, 'foo', 'bar');
    await confirmMultiselect(page);

    const expertDialog2 = await waitForDhDialog(page);
    expect(expertDialog2, 'Expert dialog 2 should mention Expert User mode')
      .toContain('Expert User mode');
    expect(expertDialog2, 'Expert dialog 2 should name the slot')
      .toContain('sample_plan_name');
    await dismissDhDialog(page);

    const suAfter2 = await getExamplesValue(page, 'sample_plan_name', 'slot_usage');
    expect(suAfter2, 'Slot_usage examples must be unchanged after attempt 2')
      .toBe('preset_example');

    // ── 11. Enable Expert User mode ──────────────────────────────────────────
    await page.evaluate(() => {
      const cb = document.getElementById('schema_expert');
      if (cb && !cb.checked) cb.click();
    });
    await page.waitForTimeout(200);

    // ── 12. Expert mode: edit base-slot examples to "foo|bar" ────────────────
    await openExamplesModal(page, baseSlotVRow);

    // Clear the seeded 'preset_example' value, then enter 'foo' and 'bar'.
    await page.evaluate(() => {
      const s = document.querySelector('#multiselect-text .multiselect')?.selectize;
      if (s) s.clear(true); // silent clear — no onChange events
    });
    await page.waitForTimeout(50);
    await addSelectizeItems(page, 'foo', 'bar');
    await confirmMultiselect(page);

    // ── 13. Informational dialog + cascade ───────────────────────────────────
    // afterChange fires for the slot_type='slot' row, shows a dialog listing
    // every slot_usage row that reuses the slot (GRDISample in this schema),
    // and auto-cascades the new value to slot_usage rows that carried a
    // non-empty value (cascade_confirm source, expert mode only).
    const infoText = await waitForDhDialog(page);
    expect(infoText, 'Informational dialog should mention the new value')
      .toContain('foo|bar');
    expect(infoText, 'Informational dialog should list GRDISample')
      .toContain('GRDISample');
    await dismissDhDialog(page);

    // ── 14. Verify HOT source data reflects the expert edit ──────────────────
    const baseAfterExpert = await getExamplesValue(page, 'sample_plan_name', 'slot');
    expect(baseAfterExpert, 'Base slot examples should be "foo|bar" after expert edit')
      .toBe('foo|bar');

    // The GRDISample slot_usage is auto-cascaded: it carried a non-empty value so
    // afterChange propagated the new base-slot value 'foo|bar' to it.
    await page.waitForTimeout(300); // allow setTimeout cascade to commit
    const suAfterExpert = await getExamplesValue(page, 'sample_plan_name', 'slot_usage');
    expect(suAfterExpert, 'Slot_usage examples should be "foo|bar" (auto-cascaded from base slot)')
      .toBe('foo|bar');
  });
});

// ── Test group 2: unique_key_slots dropdown ───────────────────────────────────

test.describe('SchemaEditor GRDI: unique_key_slots multiselect', () => {
  /* Verifies that when a user edits the unique_key_slots cell in the UniqueKey
   * (Table Key) tab, the Selectize multiselect:
   *   • shows optgroups labelled by slot_group (not the class name/title)
   *   • contains only the slots that belong to the row's class
   *   • stores slot NAMEs as values, displays slot TITLEs as labels
   *
   * Class  : GRDISample  (title: "GRDI Sample")
   * Unique key: grdisample_key — unique_key_slots: [sample_collector_sample_id]
   */
  test('unique_key_slots multiselect shows filtered class optgroup', async ({ page }) => {
    test.setTimeout(120_000);

    page.on('console', msg => {
      const t = msg.type();
      if (t === 'error') console.log(`[BROWSER ${t}]`, msg.text());
    });

    // ── 1. Load Schema Builder ────────────────────────────────────────────────
    await page.goto('/schema_builder.html');
    await waitForSchemaEditor(page);

    // ── 2. Upload grdi_1m ────────────────────────────────────────────────────
    const sourceFile = path.resolve('web/templates/grdi_1m/schema.yaml');
    await page.setInputFiles('#schema_upload', sourceFile);

    await page.waitForFunction(
      () => Array.from(
        document.querySelectorAll('.tab-pane.show td.dhg-frozen')
      ).some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'GRDI'),
      null, { timeout: 30_000 }
    );

    // Allow refreshMenus (including UniqueKeySlotMenu) to complete.
    await page.waitForTimeout(500);

    // ── 3. Enable Expert User mode so the UniqueKey tab is visible during cascade ──
    await page.evaluate(() => {
      const cb = document.getElementById('schema_expert');
      if (cb && !cb.checked) cb.click();
    });
    await page.waitForTimeout(200);

    // ── 3b. Navigate to Class tab and select GRDISample ───────────────────────
    await goToTab(page, '#tab-bar-Class');
    await page.waitForFunction(
      () => document.querySelectorAll(
        '.tab-pane.show .dhg-scroll tbody tr[data-r]'
      ).length > 0,
      null, { timeout: 10_000 }
    );

    const firstClassName = await page.evaluate(() => {
      const row = document.querySelector(
        '.tab-pane.show .dhg-scroll tbody tr[data-r]'
      );
      return (row?.querySelectorAll('td')[0]?.textContent ?? '').replace(/\u25bc/g, '').trim();
    });
    expect(firstClassName, 'First class row should be GRDISample').toBe('GRDISample');

    await page.locator('.tab-pane.show .dhg-scroll tbody tr[data-r]')
      .first().locator('td').nth(0).click();
    await page.waitForTimeout(300);

    // ── 4. Wait for UniqueKey lower panel rows ───────────────────────────────
    // UniqueKey is embedded in the Class tab's lower panel (class-uk-lower-panel),
    // not a standalone Bootstrap tab pane.  Navigating to #tab-bar-UniqueKey
    // would hide the lower panel and show an empty pane, so we stay on the
    // Class tab and poll the DH directly for visible rows.
    await page.waitForFunction(
      () => {
        const dh  = window._appContext?.dhs?.UniqueKey;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          const v = hot.toVisualRow(p);
          if (v !== null && v >= 0) return true;
        }
        return false;
      },
      null, { timeout: 10_000 }
    );
    await page.waitForTimeout(300);

    const firstRowClassId = await page.evaluate(() => {
      const dh  = window._appContext?.dhs?.UniqueKey;
      const hot = dh?.hot;
      if (!hot || !dh) return null;
      const classIdCol = dh.slot_name_to_column['class_id'];
      if (classIdCol === undefined) return null;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        const v = hot.toVisualRow(p);
        if (v !== null && v >= 0) return hot.getSourceDataAtCell(p, classIdCol);
      }
      return null;
    });
    expect(firstRowClassId, 'First UniqueKey row should be for class GRDISample').toBe('GRDISample');

    // ── 5. Open the unique_key_slots editor on the first row ──────────────────
    const editStarted = await page.evaluate(() => {
      const dh  = window._appContext?.dhs?.UniqueKey;
      const hot = dh?.hot;
      if (!hot || !dh) return 'no dh/hot';
      const ukCol = dh.slot_name_to_column['unique_key_slots'];
      if (ukCol === undefined) return 'unique_key_slots column not found';
      const visCol = hot.toVisualColumn(ukCol);
      if (visCol === null || visCol < 0) return 'visCol null';
      let firstVRow = -1;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        const v = hot.toVisualRow(p);
        if (v !== null && v >= 0) { firstVRow = v; break; }
      }
      if (firstVRow < 0) return 'no visible rows';
      hot.scrollViewportTo({ row: firstVRow, col: visCol });
      hot.selectCell(firstVRow, visCol);
      // _getEditorManager().openEditor() calls startEdit() which fires afterBeginEditing.
      setTimeout(() => hot._getEditorManager().openEditor(), 100);
      return 'ok';
    });
    expect(editStarted, 'beginEditing setup').toBe('ok');

    await page.waitForFunction(
      () => !!document.querySelector('[id="multiselect-modal"].show'),
      null, { timeout: 8_000 }
    );
    // Allow afterBeginEditing hook to run.
    await page.waitForTimeout(300);

    // ── 6. Read Selectize state ───────────────────────────────────────────────
    const selectizeState = await page.evaluate(() => {
      const modal    = document.querySelector('[id="multiselect-modal"].show');
      const select   = modal?.querySelector('.multiselect');
      const selectize = select?.selectize;
      if (!selectize) return null;
      return {
        optgroups:    Object.values(selectize.optgroups ?? {}).map(g => ({
                        value: g.value,
                        label: g.label,
                      })),
        optionValues: Object.keys(selectize.options ?? {}),
        optionLabels: Object.values(selectize.options ?? {}).map(o => o.label),
      };
    });

    expect(selectizeState, 'Selectize not found in multiselect modal').not.toBeNull();

    // ── 7. Assert optgroups ───────────────────────────────────────────────────

    // A. grdi_1m has 11 slot_groups used by GRDISample.
    expect(
      selectizeState.optgroups.length,
      `Expected 11 optgroups, got ${selectizeState.optgroups.length}: ${JSON.stringify(selectizeState.optgroups)}`
    ).toBe(11);

    // B. Optgroup labels are slot_group names, not the class name/title.
    const optgroupLabels = selectizeState.optgroups.map(g => g.label);
    expect(optgroupLabels).toContain('Sample collection and processing');
    expect(optgroupLabels, 'Optgroup labels must not include the class name').not.toContain('GRDISample');
    expect(optgroupLabels, 'Optgroup labels must not include the class title').not.toContain('GRDI Sample');

    // ── 8. Assert option content ──────────────────────────────────────────────

    // C. Options must not be empty.
    expect(selectizeState.optionValues.length, 'Dropdown should have at least one option')
      .toBeGreaterThan(0);

    // D. The key slot is present (stored as slot NAME).
    expect(selectizeState.optionValues).toContain('sample_collector_sample_id');

    // E. Option labels are slot TITLES.
    expect(selectizeState.optionLabels).toContain('sample_collector_sample_ID');

    // F. All option values belong to GRDISample (no cross-class leakage).
    const allBelongToGRDISample = await page.evaluate(() => {
      const modal    = document.querySelector('[id="multiselect-modal"].show');
      const selectize = modal?.querySelector('.multiselect')?.selectize;
      if (!selectize) return false;
      // slot_usage and attribute rows are in ClassSlot DH.
      const dh  = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot || !dh) return false;
      const classIdCol = dh.slot_class_id_column;
      const nameCol    = dh.slot_name_column;
      const typeCol    = dh.slot_type_column;
      const grdiSampleSlots = new Set();
      for (let p = 0; p < hot.countSourceRows(); p++) {
        const cls  = hot.getSourceDataAtCell(p, classIdCol);
        const type = hot.getSourceDataAtCell(p, typeCol);
        if (cls === 'GRDISample' && (type === 'slot_usage' || type === 'attribute')) {
          grdiSampleSlots.add(hot.getSourceDataAtCell(p, nameCol));
        }
      }
      return Object.keys(selectize.options).every(v => grdiSampleSlots.has(v));
    });
    expect(allBelongToGRDISample, 'All dropdown options must come from GRDISample only').toBe(true);

    // ── 9. Close the modal cleanly ────────────────────────────────────────────
    await page.locator('[id="multiselect-modal"].show button[data-dismiss="modal"]').click();
    await page.waitForFunction(
      () => !document.querySelector('[id="multiselect-modal"].show'),
      null, { timeout: 5_000 }
    );
  });
});
