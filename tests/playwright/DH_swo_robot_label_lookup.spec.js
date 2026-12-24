/**
 * Playwright regression test: SWO robot-mode label lookup for imported terms.
 *
 * Scenario:
 *   Load swo_software.yaml as the template, then swo_software.owl as data.
 *   The Software tab's second data row (obo:OBI_0000713) is an imported OBI
 *   term whose SubClassOf parent is obo:SWO_0000001 (the top-level "software"
 *   concept).  obo:SWO_0000001 is the ROOT of the SoftwareMenu enum — it does
 *   not appear as a row in any class tab.  For the parent column to show
 *   "software" (the enum key) instead of the raw CURIE "obo:SWO_0000001",
 *   parseRobotOfn's LabelEntry supplement step must add obo:SWO_0000001 to the
 *   Labels tab so the entity-table reverse-lookup can resolve it.
 *
 * Run:
 *   npx playwright test tests/playwright/DH_swo_robot_label_lookup.spec.js
 *   HEADED=1 npx playwright test tests/playwright/DH_swo_robot_label_lookup.spec.js
 */

import { test, expect } from '@playwright/test';
import path from 'path';

const SWO_DIR = path.resolve('../swo/src/ontology/components');
const TEMPLATE_FILE = path.join(SWO_DIR, 'swo_software.yaml');
const DATA_FILE     = path.join(SWO_DIR, 'swo_software.owl');

test('SWO robot: OBI term parent shows "software" label (not raw CURIE)', async ({ page }) => {

  // ── 1. Load the main app ───────────────────────────────────────────────────
  await page.goto('/');
  await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });

  // ── 2. Load the SWO software schema as the template ───────────────────────
  await page.setInputFiles('#upload-template-input', TEMPLATE_FILE);

  // Wait until at least one robot-mode DH instance with slots is ready.
  await page.waitForFunction(
    () => {
      const dhs = window._appContext?.dhs;
      if (!dhs) return false;
      return Object.values(dhs).some(
        d => d._application === 'robot' && (d.slots?.length ?? 0) > 0
      );
    },
    { timeout: 20_000 }
  );

  // ── 3. Load the SWO software OWL data file ────────────────────────────────
  await page.setInputFiles('#open-file-input', DATA_FILE);

  // Wait until the second HOT tbody row (index 1 = first data row after the
  // directive row) contains a non-empty ontology_id cell.
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.dhg-scroll tbody tr[data-r]');
      // rows[0] = robot directive row, rows[1] = first real data row
      return rows.length > 1 &&
             rows[1]?.querySelector('td')?.textContent?.trim().length > 0;
    },
    { timeout: 20_000 }
  );

  // ── 4. Resolve ontology_id and parent column indices from the app context ──
  const { ontIdColIdx, parentColIdx } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    // The robot-mode class tab (not Labels) is the Software tab.
    const dh = Object.values(dhs).find(
      d => d._application === 'robot' &&
           (d.container_name ?? '').toLowerCase() !== 'labels'
    );
    return {
      ontIdColIdx: dh?.slot_name_to_column?.['ontology_id'] ?? -1,
      parentColIdx: dh?.slot_name_to_column?.['parent']     ?? -1,
    };
  });

  expect(ontIdColIdx,  'ontology_id column not found').toBeGreaterThanOrEqual(0);
  expect(parentColIdx, 'parent column not found').toBeGreaterThanOrEqual(0);

  // ── 5. Find the physical row index for obo:OBI_0000713 ───────────────────
  // Physical row 0 is the robot directive row; data rows start at 1.
  // Read through the hot API (getSourceDataAtCell) instead of querying the DOM,
  // so hidden columns — which draw no <td> in the new grid — don't affect the
  // lookup.  No sorting is applied on first load, so physical == visual order.
  const obiVisualRow = await page.evaluate(({ ontIdColIdx }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh  = Object.values(dhs).find(
      d => d._application === 'robot' &&
           (d.container_name ?? '').toLowerCase() !== 'labels'
    );
    const hot = dh?.hot;
    if (!hot) return -1;
    const count = hot.countSourceRows();
    for (let i = 1; i < count; i++) {
      const val = String(hot.getSourceDataAtCell(i, ontIdColIdx) ?? '').trim();
      if (val === 'obo:OBI_0000713') return i;
    }
    return -1;
  }, { ontIdColIdx });

  expect(obiVisualRow, 'Row for obo:OBI_0000713 not found in Software tab')
    .toBeGreaterThan(0);

  // ── 6. Read the parent cell value and verify it shows the label ────────────
  // Also read via hot API so hidden columns don't interfere.
  const parentValue = await page.evaluate(({ obiVisualRow, parentColIdx }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh  = Object.values(dhs).find(
      d => d._application === 'robot' &&
           (d.container_name ?? '').toLowerCase() !== 'labels'
    );
    const hot = dh?.hot;
    if (!hot) return '';
    return String(hot.getSourceDataAtCell(obiVisualRow, parentColIdx) ?? '').trim();
  }, { obiVisualRow, parentColIdx });

  // The LabelEntry supplement in parseRobotOfn must resolve obo:SWO_0000001
  // → "software" via the Labels tab, so the parent field stores the enum key
  // "software" rather than the raw CURIE.
  expect(parentValue).toBe('software');
});
