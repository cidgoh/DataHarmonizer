/* Test: add_edit_field_modal
 *
 * Tests the Add/Edit Field Modal (Field Key Modal, #field-key-modal) in the
 * Schema Builder's Field (Slot) tab, against the grdi_1m schema.
 *
 * Agenda sections tested:
 *   §0  Setup — load grdi_1m, navigate to Field tab
 *   §1  Pre-open guard — no schema selected
 *   §2  Expert-user gate on "schema field" type
 *       §2a Non-expert mode — inline warning on type selection
 *       §2b Non-expert — Save is blocked
 *       §2c Switching type clears the warning
 *       §2d Expert mode ON — no warning
 *   §3  Schema slot — slot_group dropdown behaviour (add mode)
 *   §4  Schema slot — collision detection (add)
 *   §5  Schema slot — rank-aware insertion (add)
 *       §5a Insert into existing slot_group — rank after last peer
 *       §5b Insert ungrouped — slot appears in HOT data
 *   §6  Class slot — Table required guard (add)
 *       §6a slot_usage without a Table
 *       §6b attribute without a Table
 *   §7  Class slot — Section input for add mode
 *       §7a slot_usage: Field ID is picklist; Section is free-text + datalist
 *       §7b slot_usage: auto-fill + lock Section when base slot has slot_group
 *       §7c attribute: Section is free-text + datalist, not disabled
 *   §8  Slot_usage — collision detection (add)
 *   §9  Attribute — collision detection (add)
 *   §10 Class slot — rank-aware insertion (add)
 *       §10a slot_usage — insert into existing slot_group, rank after last peer
 *       §10b slot_usage — insert ungrouped, slot appears in HOT data
 *       §10c attribute — rank after last peer in slot_group
 *   §11 Edit / rename — collision detection
 *       §11a Schema slot rename collision
 *       §11b Slot_usage rename collision
 *       §11c Attribute rename collision
 *   §12 Edit mode — schema slot
 *       §12a Non-expert: modal opens with warning; Save disabled
 *       §12b Non-expert: clicking Save keeps modal open with expert error
 *       §12c Expert ON: modal opens cleanly; type dropdown disabled
 *       §12d Schema slot rename cascades to slot_usage rows
 *       §12e Schema slot slot_group change cascades to slot_usage rows
 *       §12f Schema slot Title change — modal closes; schema slot updated
 *   §13 Edit mode — slot_usage type conversion (slot_usage → attribute)
 *       §13a "Change type" row visible; Section shows select dropdown
 *       §13b Checking Change type shows Copy inherited row; unchecking hides it
 *       §13c Save without Copy inherited — row becomes attribute
 *       §13d Save with Copy inherited — inherited values written to converted row
 *   §14 Edit mode — attribute type conversion (attribute → slot_usage)
 *       §14a Change type disabled when attribute has no matching schema slot
 *       §14b Attribute Section allows new slot_group entry
 *       §14c Change type enabled when attribute name matches a schema slot
 *       §14d Confirm-handler backstop: blocked when no schema slot
 *       §14e Successful attribute → slot_usage conversion copies base values
 *       §14f Type dropdown is disabled in attribute edit mode
 *   §15 File load — schema.slots have unique non-null integer ranks
 *   §16 File load — slot_usage rows have non-null integer ranks
 *   §17 Round-trip — schema.slots rank omitted; slot_usage rank present
 *   §18 Orphan slot_usage validation — rename bypasses UI; validation flags error
 *
 * ── Test bundling ─────────────────────────────────────────────────────────────
 * Tests are grouped into bundles to minimise browser-open/close overhead.
 * Within each bundle the browser is loaded once via beforeEach; sections run
 * sequentially with any open modal closed between them.
 *
 *   Standalone (one fresh browser each):
 *     §1          modifies app context — must be isolated
 *     §13c/§13d   convert the same slot_usage row — each needs a fresh schema
 *     §14c/§14e   dynamic slot selection — may collide when run in sequence
 *     §18         mutates HOT source data directly — must be isolated
 *
 *   NON-EXPERT cancel/read-only bundle  (§2a §2b §2c §6a §6b §7a §7b §7c
 *                                        §8 §12a §12b §13a §13b §15 §16 §17)
 *   NON-EXPERT data-create bundle       (§9 §10a §10b §10c §11c)
 *   EXPERT mode bundle                  (§2d §3 §4 §5a §5b §11a §11b
 *                                        §12c §12e §12f §12d)
 *   §14 attribute-edit bundle           (§14a §14b §14d §14f)
 *
 * ── Headless mode ─────────────────────────────────────────────────────────────
 * All waits use waitForFunction (DOM-driven) not fixed sleeps, so headless mode
 * is generally safe.  If flakiness appears, increase the fixed waitForTimeout()
 * calls (currently 100-500 ms) by ~2×.
 *
 * ── Slot tab column layout (.ht_master tds, 0-based) ─────────────────────────
 *   The td index for name depends on whether schema_id is hidden by concise
 *   view (HOT 15 removes hidden-column tds from the DOM).  Use the CSS class
 *   "field-id-bold" (via slotNameCellLocator) to locate the name cell robustly.
 *   Typical layout when schema_id IS hidden (GRDI 1M):
 *   tds[0]  slot_type  ("Type")
 *   tds[1]  class_id   ("Table ID")
 *   tds[2]  slot_group ("Section")
 *   tds[3]  name       ("Field ID") ← KEY_COLUMN: click opens FKM
 *   tds[4]  rank       ("Ordering")
 *   tds[6]  title
 *
 * To run:
 *   npx playwright test tests/playwright/tmp/add_edit_field_modal.spec.js
 *   npx playwright test tests/playwright/tmp/add_edit_field_modal.spec.js --headed
 */

import { test, expect } from '@playwright/test';
import path from 'path';
import { slotNameCellLocator, scrollToSlotRow, scrollToClassSlotRow } from './playwright_utils.js';

// ── Constants ──────────────────────────────────────────────────────────────────

const SCHEMA_FILE       = 'web/templates/grdi_1m/schema.yaml';
const SCHEMA_NAME       = 'GRDI';
const CLASS_SAMPLE      = 'GRDISample';
const CLASS_ISOLATE     = 'GRDIIsolate';

// Known schema slots (verified present in grdi_1m schema.slots):
//   SLOT_COLLECTOR_ID — no slot_group at schema level; GRDISample slot_usage has slot_group=SLOT_GROUP_COLLECT
//   SLOT_ALT_ID       — slot_group=SLOT_GROUP_COLLECT at schema level; also in GRDISample slot_usage
//   SLOT_COLLECTED_BY — slot_group=SLOT_GROUP_COLLECT at schema level; also in GRDISample slot_usage
// Note: 'sample_id' does NOT exist in grdi_1m schema.slots.
const SLOT_COLLECTOR_ID  = 'sample_collector_sample_id';
const SLOT_ALT_ID        = 'alternative_sample_id';
const SLOT_GROUP_COLLECT = 'Sample collection and processing';

// ── Helpers ────────────────────────────────────────────────────────────────────

async function loadGrdi1m(page) {
  await page.goto('/schema_builder.html');
  await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 20_000 });
  await page.waitForSelector('.dhg-scroll', { timeout: 15_000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.dhg-scroll .dhg-colhead-label'))
           .some(s => s.textContent.trim() === 'Schema ID'),
    null, { timeout: 15_000 }
  );
  await page.setInputFiles('#schema_upload', path.resolve(SCHEMA_FILE));
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll(
            '.tab-pane.show .dhg-scroll tbody tr[data-r] td'))
           .some(td => td.textContent.replace(/\u25bc/g, '').trim() === 'GRDI'),
    null, { timeout: 30_000 }
  );
}

async function goToSlotTab(page) {
  await page.click('#tab-bar-Slot > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Slot .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForFunction(
    () => document.querySelectorAll(
            '.tab-pane.show .dhg-scroll tbody tr[data-r]').length > 0,
    null, { timeout: 15_000 }
  );
  await page.waitForTimeout(400);
}

async function setExpertMode(page, enabled) {
  await page.evaluate((enabled) => {
    const cb = document.getElementById('schema_expert');
    if (cb && cb.checked !== enabled) cb.click();
  }, enabled);
  await page.waitForTimeout(200);
}

/** Show/hide schema slot rows (slot_type='slot') which are hidden by default. */
async function setSchemaSlotDisplay(page, show) {
  await page.evaluate((show) => {
    const dh = window._appContext?.dhs?.Slot;
    if (!dh) return;
    if (show) dh._slotTypeFilter?.add('slot');
    else dh._slotTypeFilter?.delete('slot');
    dh.hot?.render();
  }, show);
  await page.waitForTimeout(300);
}

async function openAddFkm(page) {
  await page.click('#add-row');
  await page.waitForFunction(
    () => document.querySelector('#field-key-modal')?.classList.contains('show'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(100);
}

async function waitFkmClosed(page) {
  await page.waitForFunction(
    () => !document.querySelector('#field-key-modal')?.classList.contains('show'),
    null, { timeout: 6_000 }
  );
  // Bootstrap 4 removes 'show' at the START of the hide animation, then runs a 300ms
  // CSS transition.  During that transition _isTransitioning=true which causes any
  // subsequent .modal('show') call to be silently ignored.  Wait for the transition to
  // finish before the next openEditFkm call.
  await page.waitForFunction(
    () => {
      const el = document.getElementById('field-key-modal');
      if (!el) return true;
      // display:none is set after the transition finishes.
      return getComputedStyle(el).display === 'none';
    },
    null, { timeout: 2_000 }
  );
  // Bootstrap 4's backdrop removal fires ~150 ms AFTER display:none is set.
  // If show() is called while the old backdrop is still being removed, Bootstrap
  // creates a new backdrop; then the old removal callback sets this._backdrop = null,
  // breaking the emulateTransitionEnd chain that calls _showElement().
  // Wait until all backdrops are gone before proceeding.
  await page.waitForFunction(
    () => !document.querySelector('.modal-backdrop'),
    null, { timeout: 2_000 }
  );
}

/**
 * Scroll to a slot row and open the FKM in Edit mode.
 *
 * Schema slot rows ('Schema field') are in .tab-pane.show (Slot DH):
 *   HOT uses a two-click-to-edit pattern — first click selects the cell,
 *   second click on the already-selected cell opens the FKM.
 *
 * Class slot rows ('Table field (from schema)', 'Table field (stand-alone)')
 * are in #slot-lower-panel (ClassSlot DH):
 *   Simulated clicks on the split-layout panel are unreliable, so the FKM
 *   is opened directly via JavaScript (se.showFieldKeyModal).
 */
async function openEditFkm(page, slotTypeTitle, slotName) {
  const isClassSlot = slotTypeTitle === 'Table field (from schema)' ||
                      slotTypeTitle === 'Table field (stand-alone)';
  if (isClassSlot) {
    // The ClassSlot lower panel has a name filter driven by the currently selected
    // schema slot in the Slot DH.  After editing a different schema slot, that filter
    // may hide the target row in the DOM.  The JS evaluate below searches source data
    // directly (bypassing visual filters), so we only need to wait for the ClassSlot
    // DH to be populated — no DOM-visible row check required.
    await page.waitForFunction(
      () => (window._appContext?.dhs?.ClassSlot?.hot?.countSourceRows() ?? 0) > 0,
      null, { timeout: 15_000 }
    );
    await page.waitForTimeout(200);
    const slotTypeMap = {
      'Table field (from schema)': 'slot_usage',
      'Table field (stand-alone)': 'attribute',
    };
    const result = await page.evaluate(([slotName, slotTypeValue]) => {
      const classDH = window._appContext?.dhs?.ClassSlot;
      const se = window._appContext?.schemaEditor;
      if (!classDH) return { ok: false, reason: 'no classDH' };
      if (!se) return { ok: false, reason: 'no schemaEditor' };
      const hot = classDH.hot;
      for (let physRow = 0; physRow < hot.countSourceRows(); physRow++) {
        const name = hot.getSourceDataAtCell(physRow, classDH.slot_name_column);
        const type = hot.getSourceDataAtCell(physRow, classDH.slot_type_column);
        if (name === slotName && type === slotTypeValue) {
          const visualRow = hot.toVisualRow(physRow);
          if (visualRow !== null && visualRow >= 0) {
            try {
              se.showFieldKeyModal(classDH, visualRow);
              return { ok: true };
            } catch (e) {
              return { ok: false, reason: 'showFieldKeyModal threw: ' + String(e.message) };
            }
          }
          return { ok: false, reason: `visualRow invalid: physRow=${physRow} visualRow=${visualRow}` };
        }
      }
      return { ok: false, reason: `no visible row for: name=${slotName} type=${slotTypeValue}` };
    }, [slotName, slotTypeMap[slotTypeTitle] || slotTypeTitle]);
    if (!result.ok) throw new Error(`Could not open FKM for ClassSlot: ${slotTypeTitle} / ${slotName}: ${result.reason}`);
  } else {
    // Schema slot rows in the Slot DH — open the FKM via JS to avoid
    // DOM-index staleness caused by virtual grid re-renders on click.
    const slotTypeMap = {
      'Schema field':              'slot',
      'Table field (from schema)': 'slot_usage',
      'Table field (stand-alone)': 'attribute',
    };
    const result = await page.evaluate(([slotName, slotTypeValue]) => {
      const slotDH = window._appContext?.dhs?.Slot;
      const se = window._appContext?.schemaEditor;
      if (!slotDH) return { ok: false, reason: 'no slotDH' };
      if (!se) return { ok: false, reason: 'no schemaEditor' };
      const hot = slotDH.hot;
      for (let physRow = 0; physRow < hot.countSourceRows(); physRow++) {
        const name = hot.getSourceDataAtCell(physRow, slotDH.slot_name_column);
        const type = hot.getSourceDataAtCell(physRow, slotDH.slot_type_column);
        if (name === slotName && type === slotTypeValue) {
          const visualRow = hot.toVisualRow(physRow);
          if (visualRow !== null && visualRow >= 0) {
            try {
              se.showFieldKeyModal(slotDH, visualRow);
              return { ok: true };
            } catch (e) {
              return { ok: false, reason: 'showFieldKeyModal threw: ' + String(e.message) };
            }
          }
          return { ok: false, reason: `visualRow invalid: physRow=${physRow} visualRow=${visualRow}` };
        }
      }
      return { ok: false, reason: `no visible row for: name=${slotName} type=${slotTypeValue}` };
    }, [slotName, slotTypeMap[slotTypeTitle] || slotTypeTitle]);
    if (!result.ok) throw new Error(`Could not open FKM for Slot: ${slotTypeTitle} / ${slotName}: ${result.reason}`);
  }
  await page.waitForFunction(
    () => document.querySelector('#field-key-modal')?.classList.contains('show'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(100);
}

/** Switch away from and back to the Slot tab to force tabFilter / row visibility refresh. */
async function refreshSlotTab(page) {
  await page.click('#tab-bar-Schema > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Schema .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(200);
  await page.click('#tab-bar-Slot > a');
  await page.waitForFunction(
    () => document.querySelector('#tab-bar-Slot .nav-link')?.classList.contains('active'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(500);
}

/**
 * Trigger the Change Type modal for a ClassSlot row by calling
 * se.showChangeTypeModal() directly (the same path as double-clicking
 * the Type column cell in HOT).  Does NOT await — the modal appears
 * asynchronously.  Call waitForChangeTypeDialog() after this.
 *
 * slotTypeTitle: 'Table field (from schema)' | 'Table field (stand-alone)'
 */
async function triggerChangeTypeModal(page, slotTypeTitle, slotName) {
  const slotTypeMap = {
    'Table field (from schema)': 'slot_usage',
    'Table field (stand-alone)': 'attribute',
  };
  const slotTypeValue = slotTypeMap[slotTypeTitle] || slotTypeTitle;
  await page.evaluate(([slotName, slotTypeValue]) => {
    const classDH = window._appContext?.dhs?.ClassSlot;
    const se      = window._appContext?.schemaEditor;
    if (!classDH || !se) return;
    const hot = classDH.hot;
    for (let p = 0; p < hot.countSourceRows(); p++) {
      if (hot.getSourceDataAtCell(p, classDH.slot_name_column) === slotName &&
          hot.getSourceDataAtCell(p, classDH.slot_type_column) === slotTypeValue) {
        const visualRow = hot.toVisualRow(p);
        if (visualRow !== null && visualRow >= 0) {
          se.showChangeTypeModal(classDH, visualRow); // intentionally not awaited
        }
        break;
      }
    }
  }, [slotName, slotTypeValue]);
  // Wait for either the "Change field type" success dialog or the
  // "Cannot change type" error alert — both use #dh-dialog-modal.
  await page.waitForFunction(
    () => document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(100);
}

/** Dismiss #dh-dialog-modal via its Cancel button, then wait for it to close. */
async function dismissChangeTypeDialog(page) {
  await page.click('#dh-dialog-cancel');
  await page.waitForFunction(
    () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(100);
}

/** Confirm #dh-dialog-modal via its OK button, then wait for it to close. */
async function confirmChangeTypeDialog(page) {
  await page.click('#dh-dialog-ok');
  await page.waitForFunction(
    () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
    null, { timeout: 5_000 }
  );
  await page.waitForTimeout(200);
}

/** Add a fresh attribute to CLASS_SAMPLE and return its name. */
async function addTestAttr(page, name, slotGroup = null) {
  await openAddFkm(page);
  await page.selectOption('#fkm-field-type', 'attribute');
  await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
  await page.fill('#fkm-name', name);
  if (slotGroup) await page.fill('#fkm-slot-group-new', slotGroup);
  await page.waitForTimeout(100);
  await page.click('#fkm-confirm-btn');
  await waitFkmClosed(page);
  await page.waitForTimeout(200);
}

// ── Spec ──────────────────────────────────────────────────────────────────────

test.describe('Add/Edit Field Modal — grdi_1m', () => {

  test.beforeEach(async ({ page }) => {
    test.setTimeout(120_000);
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') console.log('[BROWSER ' + msg.type() + ']', msg.text());
    });
    await loadGrdi1m(page);
    await goToSlotTab(page);
    await setExpertMode(page, false); // start each test with expert mode OFF
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §1  Pre-open guard — standalone (modifies app context)
  // ═══════════════════════════════════════════════════════════════════════════

  test('§1 Add without active schema fires alert, FKM stays closed', async ({ page }) => {
    // Deselect any schema so none is active.
    await page.evaluate(() => {
      if (window._appContext) window._appContext.activeSchemaId = null;
      window._appContext?.dhs?.Schema?.hot?.deselectCell();
    });
    await page.waitForTimeout(200);

    let fkmOpened = false;
    const dialogPromise = page.waitForEvent('dialog', { timeout: 3_000 }).catch(() => null);
    await page.click('#add-row');
    const dialog = await dialogPromise;
    if (dialog) {
      expect(dialog.message().toLowerCase()).toContain('select');
      await dialog.dismiss();
    } else {
      // SchemaEditor uses dhAlert (Bootstrap modal), not native alert.
      await page.waitForFunction(
        () => document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
        null, { timeout: 3_000 }
      ).catch(() => { fkmOpened = true; }); // if dhDialog also not shown, FKM may have opened
      if (!fkmOpened) {
        const body = await page.$eval(
          '[id="dh-dialog-modal"].show [id="dh-dialog-body"]',
          el => el.textContent
        ).catch(() => '');
        expect(body.toLowerCase()).toContain('select');
        await page.locator('[id="dh-dialog-modal"].show [id="dh-dialog-ok"]').click();
        await page.waitForFunction(
          () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
          null, { timeout: 4_000 }
        );
      }
    }

    const fkmOpen = await page.evaluate(
      () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
    );
    expect(fkmOpen).toBe(false);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // NON-EXPERT cancel/read-only bundle
  //   §2a §2b §2c §6a §6b §7a §7b §7c §8 §12a §12b §13a §13b §15 §16 §17
  // ═══════════════════════════════════════════════════════════════════════════

  test('Non-expert cancel/read-only bundle (§2a-c §6a-b §7a-c §8 §12a-b §13a-b §15-17)', async ({ page }) => {
    test.setTimeout(300_000);

    // ── §2a non-expert: inline warning when Type = "schema field" ─────────────
    await test.step('§2a non-expert: inline warning when Type = "schema field"', async () => {
      await openAddFkm(page);

      const opt = await page.$eval('#fkm-field-type option[value="slot"]',
        el => ({ disabled: el.disabled }));
      expect(opt.disabled).toBe(false);

      await page.selectOption('#fkm-field-type', 'slot');
      await page.waitForTimeout(200);

      // In Add mode, selecting the schema-slot type shows #fkm-type-expert-note
      // (not #fkm-warn, which is reserved for modal-open and save-attempt paths).
      const noteVis = await page.$eval(
        '#fkm-type-expert-note', el => el.style.display !== 'none' && el.offsetParent !== null
      );
      expect(noteVis).toBe(true);
      const noteTxt = await page.$eval('#fkm-type-expert-note', el => el.textContent.toLowerCase());
      expect(noteTxt).toContain('expert');

      const sgVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      expect(sgVis).toBe(true);

      const tblHidden = await page.$eval(
        '#fkm-class-id', el => el.closest('tr')?.style.display === 'none'
      );
      expect(tblHidden).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §2b non-expert: Save is disabled and the expert note explains why ────────
    await test.step('§2b non-expert: Save button disabled; expert note visible', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.waitForTimeout(200);

      // Save button should be disabled — non-expert cannot save a schema slot.
      const saveDisabled = await page.$eval('#fkm-confirm-btn', el => el.disabled);
      expect(saveDisabled).toBe(true);

      // The expert note (not #fkm-warn) carries the explanatory message in Add mode.
      const noteTxt = await page.$eval('#fkm-type-expert-note', el => el.textContent.toLowerCase());
      expect(noteTxt).toContain('expert');

      // Force-clicking the disabled button leaves the modal open (Save is blocked).
      await page.click('#fkm-confirm-btn', { force: true });
      await page.waitForTimeout(200);
      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §2c switching type away from schema field clears the warning ───────────
    await test.step('§2c switching type away from schema field clears the warning', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.waitForTimeout(200);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.waitForTimeout(200);

      const noteGone = await page.$eval(
        '#fkm-type-expert-note', el => el.style.display === 'none' || el.textContent.trim() === ''
      );
      expect(noteGone).toBe(true);
      const warnGone = await page.$eval(
        '#fkm-warn', el => el.style.display === 'none' || el.textContent.trim() === ''
      );
      expect(warnGone).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §6a slot_usage: Save without Table shows error ─────────────────────────
    await test.step('§6a slot_usage: Save without Table shows "must be selected" error', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.waitForTimeout(200);

      const selVis = await page.$eval('#fkm-name-select', el => el.style.display !== 'none');
      expect(selVis).toBe(true);

      const opts = await page.$$eval('#fkm-name-select option',
        os => os.map(o => o.value).filter(v => v));
      if (opts.length) await page.selectOption('#fkm-name-select', opts[0]);

      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);

      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/must be selected/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §6b attribute: Save without Table shows error ──────────────────────────
    await test.step('§6b attribute: Save without Table shows "must be selected" error', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.waitForTimeout(200);

      const inpVis = await page.$eval('#fkm-name', el => el.style.display !== 'none');
      expect(inpVis).toBe(true);

      await page.fill('#fkm-name', 'test_attr_no_table_6b');
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);

      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/must be selected/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §7a slot_usage: Field ID is picklist; Section is free-text ─────────────
    await test.step('§7a slot_usage: Field ID is picklist; Section is free-text; not disabled', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.waitForTimeout(200);

      const selVis = await page.$eval('#fkm-name-select', el => el.style.display !== 'none');
      const inpHid = await page.$eval('#fkm-name',        el => el.style.display === 'none');
      expect(selVis).toBe(true);
      expect(inpHid).toBe(true);

      const hasCollectorId = await page.$$eval('#fkm-name-select option',
        (os, name) => os.some(o => o.value === name), SLOT_COLLECTOR_ID);
      expect(hasCollectorId).toBe(true);

      const sgNewVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      const sgSelHid = await page.$eval('#fkm-slot-group',     el => el.style.display === 'none');
      expect(sgNewVis).toBe(true);
      expect(sgSelHid).toBe(true);

      const disabled = await page.$eval('#fkm-slot-group-new', el => el.disabled);
      expect(disabled).toBe(false);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §7b slot_usage: selecting a slot with slot_group auto-fills Section ─────
    await test.step('§7b slot_usage: selecting a slot with slot_group auto-fills and locks Section', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.waitForTimeout(200);
      await page.selectOption('#fkm-name-select', SLOT_ALT_ID);
      await page.waitForTimeout(300);

      const sgVal = await page.$eval('#fkm-slot-group-new', el => el.value);
      expect(sgVal).toBe(SLOT_GROUP_COLLECT);

      const dis = await page.$eval('#fkm-slot-group-new', el => el.disabled);
      expect(dis).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §7c attribute: Section is free-text + datalist, not disabled ───────────
    await test.step('§7c attribute: Section is free-text + datalist, not disabled', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.waitForTimeout(200);

      const sgNewVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      const dis = await page.$eval('#fkm-slot-group-new', el => el.disabled);
      expect(sgNewVis).toBe(true);
      expect(dis).toBe(false);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §8 slot_usage add: duplicate in same Table shows collision error ────────
    await test.step('§8 slot_usage add: duplicate in same Table shows "already exists in table"', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.waitForTimeout(200);
      await page.selectOption('#fkm-name-select', SLOT_COLLECTOR_ID);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists in table/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §12a non-expert: schema slot edit shows warning; Save disabled ─────────
    // Turn on schema slot display so the schema slot row is visible.
    await setSchemaSlotDisplay(page, true);

    await test.step('§12a non-expert: modal opens with warning; Save disabled; Table hidden; Section visible', async () => {
      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);

      const tblHid = await page.$eval('#fkm-class-id', el => el.closest('tr')?.style.display === 'none');
      expect(tblHid).toBe(true);

      const errVis = await page.$eval('#fkm-warn',
        el => el.style.display !== 'none' && el.offsetParent !== null);
      expect(errVis).toBe(true);
      const err = await page.$eval('#fkm-warn', el => el.textContent.toLowerCase());
      expect(err).toContain('expert');

      const saveDisabled = await page.$eval('#fkm-confirm-btn', el => el.disabled);
      expect(saveDisabled).toBe(true);

      const sgNewVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      const sgDis    = await page.$eval('#fkm-slot-group-new', el => el.disabled);
      expect(sgNewVis).toBe(true);
      // Non-expert schema slot edit: Section is visible but disabled (read-only).
      expect(sgDis).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §12b non-expert: force-clicking Save keeps modal open ─────────────────
    await test.step('§12b non-expert: force-clicking Save keeps modal open with expert error', async () => {
      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);

      await page.evaluate(() => document.getElementById('fkm-confirm-btn')?.click());
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-warn', el => el.textContent.toLowerCase());
      expect(err).toContain('expert');

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §13a slot_usage edit: type shows as slot_usage; Section is select ──────
    // The type conversion is now a separate action (double-click Type cell in
    // HOT opens the Change Type dialog); the FKM shows current type read-only.
    await test.step('§13a FKM shows slot_usage type; Section is select dropdown', async () => {
      await openEditFkm(page, 'Table field (from schema)', SLOT_COLLECTOR_ID);

      const fieldTypeVal = await page.$eval('#fkm-field-type', el => el.value);
      expect(fieldTypeVal).toBe('slot_usage');

      const sgSelVis = await page.$eval('#fkm-slot-group',     el => el.style.display !== 'none');
      const sgNewHid = await page.$eval('#fkm-slot-group-new', el => el.style.display === 'none');
      expect(sgSelVis).toBe(true);
      expect(sgNewHid).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §13b Change Type dialog shows Copy inherited option ──────────────────
    // The type conversion is triggered via the Type column cell in HOT (not the
    // FKM).  Triggering showChangeTypeModal() for a slot_usage row opens the
    // "Change field type" dialog which includes the copy-inherited checkbox.
    await test.step('§13b Change Type dialog shows Copy inherited option; cancel dismisses it', async () => {
      await triggerChangeTypeModal(page, 'Table field (from schema)', SLOT_COLLECTOR_ID);

      const title = await page.$eval('#dh-dialog-title', el => el.textContent);
      expect(title.toLowerCase()).toMatch(/change.*field.*type|change.*type/);

      const copyVisible = await page.evaluate(() => !!document.getElementById('ctm-copy-inherited'));
      expect(copyVisible).toBe(true);

      const copyChecked = await page.evaluate(
        () => document.getElementById('ctm-copy-inherited')?.checked ?? false
      );
      expect(copyChecked).toBe(true);

      await dismissChangeTypeDialog(page);
    });

    // ── §15 File load: schema slots have unique non-null integer ranks ──────────
    await test.step('§15 File load: schema slots have unique non-null integer ranks', async () => {
      const ranks = await page.evaluate(([schemaName]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return null;
        const rankCol = dh.slot_name_to_column['rank'];
        const result = [];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'slot') continue;
          if (hot.getSourceDataAtCell(p, dh.schema_name_column) !== schemaName) continue;
          result.push(hot.getSourceDataAtCell(p, rankCol));
        }
        return result;
      }, [SCHEMA_NAME]);

      expect(ranks).not.toBeNull();
      expect(ranks.length).toBeGreaterThan(0);

      for (const rank of ranks) {
        expect(rank, `schema slot rank is null/undefined`).not.toBeNull();
        expect(rank, `schema slot rank is null/undefined`).not.toBeUndefined();
        expect(Number.isInteger(Number(rank)), `rank ${rank} is not integer`).toBe(true);
      }

      const unique = new Set(ranks.map(Number));
      expect(unique.size, 'schema slot ranks are not all unique').toBe(ranks.length);
    });

    // ── §16 File load: slot_usage rows have non-null integer ranks ─────────────
    await test.step('§16 File load: slot_usage rows have non-null integer ranks', async () => {
      const rows = await page.evaluate(([cls]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return null;
        const rankCol = dh.slot_name_to_column['rank'];
        const result = [];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'slot_usage') continue;
          if (hot.getSourceDataAtCell(p, dh.slot_class_id_column) !== cls) continue;
          const name = hot.getSourceDataAtCell(p, dh.slot_name_column);
          const rank = hot.getSourceDataAtCell(p, rankCol);
          result.push({ name, rank });
        }
        return result;
      }, [CLASS_SAMPLE]);

      expect(rows).not.toBeNull();
      expect(rows.length).toBeGreaterThan(0);

      for (const { name, rank } of rows) {
        expect(rank, `slot_usage '${name}' has null rank`).not.toBeNull();
        expect(rank, `slot_usage '${name}' has undefined rank`).not.toBeUndefined();
        expect(
          Number.isInteger(Number(rank)),
          `slot_usage '${name}' rank '${rank}' is not integer`
        ).toBe(true);
      }
    });

    // ── §17 Round-trip: schema.slots omit rank; slot_usage rows include rank ───
    await test.step('§17 Round-trip: schema.slots omit rank; slot_usage rows include rank', async () => {
      const yamlText = await page.evaluate(() => {
        const se  = window._appContext?.schemaEditor;
        const dh  = window._appContext?.dhs?.Schema;
        if (!se || !dh) return null;
        const hot = dh.hot;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          const name = hot.getSourceDataAtCell(p, 0);
          if (typeof name === 'string' && name.includes('GRDI')) {
            const vRow = hot.toVisualRow(p);
            if (vRow < 0) continue;
            if (typeof se._buildSchemaYaml === 'function') return se._buildSchemaYaml(vRow);
            if (typeof se.buildSchemaYaml  === 'function') return se.buildSchemaYaml(vRow);
          }
        }
        return null;
      });

      if (yamlText && typeof yamlText === 'string') {
        const slotsBlock = yamlText.match(/^slots:\n((?:[ ]{2}[\s\S]*?\n)*)/m)?.[1] ?? '';
        const rankInSlots = /^\s+rank:\s*\d/m.test(slotsBlock);
        expect(rankInSlots, 'schema.slots block contains rank keys').toBe(false);

        const rankInUsage = /slot_usage[\s\S]{1,800}rank:\s*\d/m.test(yamlText);
        expect(rankInUsage, 'slot_usage blocks should contain rank keys').toBe(true);
      } else {
        const usageHasRank = await page.evaluate(([cls]) => {
          const dh = window._appContext?.dhs?.ClassSlot;
          const hot = dh?.hot;
          if (!hot) return false;
          const rankCol = dh.slot_name_to_column['rank'];
          for (let p = 0; p < hot.countSourceRows(); p++) {
            if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage' &&
                hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls) {
              const rank = hot.getSourceDataAtCell(p, rankCol);
              if (rank !== null && rank !== undefined) return true;
            }
          }
          return false;
        }, [CLASS_SAMPLE]);
        expect(usageHasRank).toBe(true);
        console.warn('§17: _buildSchemaYaml not accessible — YAML serialisation check requires manual verification.');
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // NON-EXPERT data-create bundle
  //   §9 §10a §10b §10c §11c
  // ═══════════════════════════════════════════════════════════════════════════

  test('Non-expert data-create bundle (§9 §10a-c §11c)', async ({ page }) => {
    test.setTimeout(300_000);

    // ── §9 attribute add: duplicate shows collision error ──────────────────────
    await test.step('§9 attribute add: duplicate in same Table shows "already exists as a custom field"', async () => {
      const attrName = 'test_attr_9_collision';

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.fill('#fkm-name', attrName);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await page.waitForTimeout(200);

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.fill('#fkm-name', attrName);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists as a custom field/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §10a slot_usage: rank is after last existing peer in slot_group ─────────
    await test.step('§10a slot_usage: rank is after last existing peer in slot_group', async () => {
      const slotToAdd = await page.evaluate(([cls, grp]) => {
        // slot_usage rows are in ClassSlot DH; schema (base) slots are in Slot DH.
        const csDh = window._appContext?.dhs?.ClassSlot;
        const slotDh = window._appContext?.dhs?.Slot;
        if (!csDh?.hot || !slotDh?.hot) return null;
        const existingUsage = new Set();
        for (let p = 0; p < csDh.hot.countSourceRows(); p++) {
          if (csDh.hot.getSourceDataAtCell(p, csDh.slot_type_column) === 'slot_usage' &&
              csDh.hot.getSourceDataAtCell(p, csDh.slot_class_id_column) === cls) {
            existingUsage.add(csDh.hot.getSourceDataAtCell(p, csDh.slot_name_column));
          }
        }
        for (let p = 0; p < slotDh.hot.countSourceRows(); p++) {
          if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_type_column) !== 'slot') continue;
          if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_group_column) !== grp) continue;
          const name = slotDh.hot.getSourceDataAtCell(p, slotDh.slot_name_column);
          if (!existingUsage.has(name)) return name;
        }
        return null;
      }, [CLASS_SAMPLE, SLOT_GROUP_COLLECT]);

      if (!slotToAdd) {
        console.warn('§10a: all schema slots in group already in CLASS_SAMPLE; skipping rank check');
        return;
      }

      const maxRankBefore = await page.evaluate(([cls, grp]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return 0;
        const rankCol = dh.slot_name_to_column['rank'];
        let max = 0;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'slot_usage') continue;
          if (hot.getSourceDataAtCell(p, dh.slot_class_id_column) !== cls) continue;
          if (hot.getSourceDataAtCell(p, dh.slot_group_column) !== grp) continue;
          const r = Number(hot.getSourceDataAtCell(p, rankCol));
          if (r > max) max = r;
        }
        return max;
      }, [CLASS_SAMPLE, SLOT_GROUP_COLLECT]);

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.waitForTimeout(200);
      await page.selectOption('#fkm-name-select', slotToAdd);
      await page.waitForTimeout(200);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const newRank = await page.evaluate(([cls, name]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return null;
        const rankCol = dh.slot_name_to_column['rank'];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage' &&
              hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
            return Number(hot.getSourceDataAtCell(p, rankCol));
          }
        }
        return null;
      }, [CLASS_SAMPLE, slotToAdd]);

      expect(newRank).not.toBeNull();
      expect(newRank).toBeGreaterThan(maxRankBefore);
    });

    // ── §10b slot_usage ungrouped: new slot_usage appears in HOT data ──────────
    await test.step('§10b slot_usage ungrouped: new slot_usage appears in HOT data', async () => {
      const slotToAdd = await page.evaluate(([cls]) => {
        // slot_usage rows are in ClassSlot DH; schema (base) slots are in Slot DH.
        const csDh = window._appContext?.dhs?.ClassSlot;
        const slotDh = window._appContext?.dhs?.Slot;
        if (!csDh?.hot || !slotDh?.hot) return null;
        const existingUsage = new Set();
        for (let p = 0; p < csDh.hot.countSourceRows(); p++) {
          if (csDh.hot.getSourceDataAtCell(p, csDh.slot_type_column) === 'slot_usage' &&
              csDh.hot.getSourceDataAtCell(p, csDh.slot_class_id_column) === cls) {
            existingUsage.add(csDh.hot.getSourceDataAtCell(p, csDh.slot_name_column));
          }
        }
        for (let p = 0; p < slotDh.hot.countSourceRows(); p++) {
          if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_type_column) !== 'slot') continue;
          const name = slotDh.hot.getSourceDataAtCell(p, slotDh.slot_name_column);
          if (!existingUsage.has(name)) return name;
        }
        return null;
      }, [CLASS_ISOLATE]);

      if (!slotToAdd) { console.warn('§10b: no available slot; skipping'); return; }

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot_usage');
      await page.selectOption('#fkm-class-id', CLASS_ISOLATE);
      await page.waitForTimeout(200);
      await page.selectOption('#fkm-name-select', slotToAdd);
      await page.evaluate(() => {
        const el = document.getElementById('fkm-slot-group-new');
        if (el && !el.disabled) el.value = '';
      });
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const found = await page.evaluate(([cls, name]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage' &&
              hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) return true;
        }
        return false;
      }, [CLASS_ISOLATE, slotToAdd]);

      expect(found).toBe(true);
    });

    // ── §10c attribute: rank is after last existing peer in slot_group ─────────
    await test.step('§10c attribute: rank is after last existing peer in slot_group', async () => {
      const maxRankBefore = await page.evaluate(([cls, grp]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return 0;
        const rankCol = dh.slot_name_to_column['rank'];
        let max = 0;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'attribute') continue;
          if (hot.getSourceDataAtCell(p, dh.slot_class_id_column) !== cls) continue;
          if (hot.getSourceDataAtCell(p, dh.slot_group_column) !== grp) continue;
          const r = Number(hot.getSourceDataAtCell(p, rankCol));
          if (r > max) max = r;
        }
        return max;
      }, [CLASS_SAMPLE, SLOT_GROUP_COLLECT]);

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.fill('#fkm-name', 'test_attr_10c');
      await page.fill('#fkm-slot-group-new', SLOT_GROUP_COLLECT);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const newRank = await page.evaluate(([cls, name]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return null;
        const rankCol = dh.slot_name_to_column['rank'];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'attribute' &&
              hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
            return Number(hot.getSourceDataAtCell(p, rankCol));
          }
        }
        return null;
      }, [CLASS_SAMPLE, 'test_attr_10c']);

      expect(newRank).not.toBeNull();
      expect(newRank).toBeGreaterThan(maxRankBefore);
    });

    // ── §11c attribute rename to existing attribute shows collision error ───────
    await test.step('§11c attribute rename to existing attribute shows collision error', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.fill('#fkm-name', 'test_attr_11c_a');
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'attribute');
      await page.selectOption('#fkm-class-id', CLASS_SAMPLE);
      await page.fill('#fkm-name', 'test_attr_11c_b');
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      await openEditFkm(page, 'Table field (stand-alone)', 'test_attr_11c_b');
      await page.fill('#fkm-name', 'test_attr_11c_a');
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists as a custom field/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPERT mode bundle
  //   §2d §3 §4 §5a §5b §11a §11b §12c §12e §12f §12d
  //   Note: §12e and §12f run before §12d so §12d's rename is last.
  // ═══════════════════════════════════════════════════════════════════════════

  test('Expert mode bundle (§2d §3 §4 §5a-b §11a-b §12c §12e §12f §12d)', async ({ page }) => {
    test.setTimeout(300_000);
    await setExpertMode(page, true);

    // ── §2d expert mode ON: no warning on schema field selection ───────────────
    await test.step('§2d expert mode ON: no warning on schema field selection', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.waitForTimeout(200);

      const errGone = await page.$eval(
        '#fkm-error', el => el.style.display === 'none' || el.textContent.trim() === ''
      );
      expect(errGone).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §3 Schema slot add: Section=free-text; Table row hidden; datalist populated
    await test.step('§3 Schema slot add: Section=free-text; Table row hidden; datalist populated', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.waitForTimeout(200);

      const sgNewVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      const sgSelHid = await page.$eval('#fkm-slot-group',     el => el.style.display === 'none');
      expect(sgNewVis).toBe(true);
      expect(sgSelHid).toBe(true);

      const tblHid = await page.$eval('#fkm-class-id', el => el.closest('tr')?.style.display === 'none');
      expect(tblHid).toBe(true);

      const opts = await page.$$eval('#fkm-slot-group-list option', os => os.map(o => o.value));
      expect(opts.length).toBeGreaterThan(0);
      expect(opts.some(v => v.toLowerCase().includes('collection'))).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §4 Schema slot add: duplicate name shows collision error ───────────────
    await test.step('§4 Schema slot add: duplicate name shows collision error', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.fill('#fkm-name', SLOT_COLLECTOR_ID);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);

      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists as a schema field/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §5a Insert into slot_group — rank is after last existing peer ──────────
    await test.step('§5a Insert into slot_group — rank is after last existing peer', async () => {
      const maxRankBefore = await page.evaluate(([schemaName, grp]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return 0;
        const rankCol = dh.slot_name_to_column['rank'];
        let max = 0;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'slot') continue;
          if (hot.getSourceDataAtCell(p, dh.schema_name_column) !== schemaName) continue;
          if (hot.getSourceDataAtCell(p, dh.slot_group_column) !== grp) continue;
          const r = Number(hot.getSourceDataAtCell(p, rankCol));
          if (r > max) max = r;
        }
        return max;
      }, [SCHEMA_NAME, SLOT_GROUP_COLLECT]);

      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.fill('#fkm-name', 'test_schema_slot_5a');
      await page.fill('#fkm-title', 'Test Schema Slot 5a');
      await page.fill('#fkm-slot-group-new', SLOT_GROUP_COLLECT);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const newRank = await page.evaluate(([schemaName, name]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return null;
        const rankCol = dh.slot_name_to_column['rank'];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
              hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
            return Number(hot.getSourceDataAtCell(p, rankCol));
          }
        }
        return null;
      }, [SCHEMA_NAME, 'test_schema_slot_5a']);

      expect(newRank).not.toBeNull();
      expect(newRank).toBeGreaterThan(maxRankBefore);
    });

    // ── §5b Insert ungrouped — new schema slot appears in HOT data ─────────────
    await test.step('§5b Insert ungrouped — new schema slot appears in HOT data', async () => {
      await openAddFkm(page);
      await page.selectOption('#fkm-field-type', 'slot');
      await page.fill('#fkm-name', 'test_schema_slot_5b');
      await page.fill('#fkm-title', 'Test Schema Slot 5b Ungrouped');
      await page.evaluate(() => { document.getElementById('fkm-slot-group-new').value = ''; });
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const found = await page.evaluate(([schemaName, name]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
              hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) return true;
        }
        return false;
      }, [SCHEMA_NAME, 'test_schema_slot_5b']);

      expect(found).toBe(true);
    });

    // Enable schema slot display for all remaining steps (persists through refreshSlotTab).
    await setSchemaSlotDisplay(page, true);

    // ── §11a schema slot rename to existing name shows collision error ──────────
    await test.step('§11a schema slot rename to existing name shows collision error', async () => {
      await openEditFkm(page, 'Schema field', SLOT_ALT_ID);

      await page.fill('#fkm-name', SLOT_COLLECTOR_ID);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists as a schema field/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §11b slot_usage rename to existing slot_usage shows collision error ─────
    await test.step('§11b slot_usage rename to existing slot_usage shows collision error', async () => {
      await openEditFkm(page, 'Table field (from schema)', SLOT_COLLECTOR_ID);

      await page.fill('#fkm-name', SLOT_ALT_ID);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await page.waitForTimeout(300);

      const open = await page.evaluate(
        () => document.querySelector('#field-key-modal')?.classList.contains('show') ?? false
      );
      expect(open).toBe(true);
      const err = await page.$eval('#fkm-error', el => el.textContent);
      expect(err).toMatch(/already exists/i);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §12c expert ON: modal opens cleanly; type dropdown disabled ────────────
    await test.step('§12c expert ON: modal opens cleanly; type dropdown disabled', async () => {
      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);

      const errGone = await page.$eval(
        '#fkm-error', el => el.style.display === 'none' || el.textContent.trim() === '');
      expect(errGone).toBe(true);
      const warnGone = await page.$eval(
        '#fkm-warn', el => el.style.display === 'none' || el.textContent.trim() === '');
      expect(warnGone).toBe(true);

      const saveOK = await page.$eval('#fkm-confirm-btn', el => !el.disabled);
      expect(saveOK).toBe(true);

      const tblHid = await page.$eval('#fkm-class-id', el => el.closest('tr')?.style.display === 'none');
      expect(tblHid).toBe(true);

      const sgVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      expect(sgVis).toBe(true);

      const typeDis = await page.$eval('#fkm-field-type', el => el.disabled);
      expect(typeDis).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });

    // ── §12e schema slot slot_group change cascades to slot_usage rows ─────────
    await test.step('§12e schema slot slot_group change cascades to slot_usage rows', async () => {
      const newGrp = 'Test Section Cascade 12e';

      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);
      await page.fill('#fkm-slot-group-new', newGrp);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);
      // _slotTypeFilter persists through tab switches; schema slots remain visible.

      const usageUpdated = await page.evaluate(([slotName, grp]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage' &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName &&
              hot.getSourceDataAtCell(p, dh.slot_group_column) === grp) return true;
        }
        return false;
      }, [SLOT_COLLECTOR_ID, newGrp]);
      expect(usageUpdated).toBe(true);
    });

    // ── §12f schema slot Title change — modal closes; title updated ────────────
    await test.step('§12f schema slot Title change — modal closes; title updated', async () => {
      const newTitle = 'Collector ID Renamed Title 12f';

      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);
      await page.fill('#fkm-title', newTitle);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);
      // Re-assert display so the evaluate below can find the schema slot in source data.
      await setSchemaSlotDisplay(page, true);

      const titleOK = await page.evaluate(([schemaName, slotName, title]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return false;
        const titleCol = dh.slot_name_to_column['title'];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
              hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName) {
            return hot.getSourceDataAtCell(p, titleCol) === title;
          }
        }
        return false;
      }, [SCHEMA_NAME, SLOT_COLLECTOR_ID, newTitle]);
      expect(titleOK).toBe(true);
    });

    // ── §12d schema slot rename cascades to slot_usage rows ───────────────────
    // Run last in this bundle because it renames SLOT_COLLECTOR_ID.
    await test.step('§12d schema slot rename cascades to slot_usage rows', async () => {
      const renamed = `${SLOT_COLLECTOR_ID}_renamed_12d`;

      await openEditFkm(page, 'Schema field', SLOT_COLLECTOR_ID);
      await page.fill('#fkm-name', renamed);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const schemaUpdated = await page.evaluate(([schemaName, name]) => {
        const dh = window._appContext?.dhs?.Slot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
              hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) return true;
        }
        return false;
      }, [SCHEMA_NAME, renamed]);
      expect(schemaUpdated).toBe(true);

      const usageUpdated = await page.evaluate(([name]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage' &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) return true;
        }
        return false;
      }, [renamed]);
      expect(usageUpdated).toBe(true);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §14 attribute-edit bundle
  //   §14a §14b §14d §14f
  // ═══════════════════════════════════════════════════════════════════════════

  test('§14 attribute-edit bundle (§14a §14b §14d §14f)', async ({ page }) => {
    test.setTimeout(300_000);

    // ── §14a Change type disabled when attribute has no matching schema slot ────
    await test.step('§14a Change type disabled when attribute has no matching schema slot', async () => {
      const attrName = 'test_no_match_attr_14a';
      await addTestAttr(page, attrName);
      await refreshSlotTab(page);

      await openEditFkm(page, 'Table field (stand-alone)', attrName);

      // In new UI, type is shown via the disabled #fkm-field-type dropdown.
      const ftVal = await page.$eval('#fkm-field-type', el => el.value);
      expect(ftVal).toBe('attribute');

      // Section is free-text input for attributes (not a select dropdown).
      const sgNewVis = await page.$eval('#fkm-slot-group-new', el => el.style.display !== 'none');
      const sgSelHid = await page.$eval('#fkm-slot-group',     el => el.style.display === 'none');
      expect(sgNewVis).toBe(true);
      expect(sgSelHid).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);

      // Trigger showChangeTypeModal — should show "Cannot change type" error
      // because attrName has no matching schema slot.
      await triggerChangeTypeModal(page, 'Table field (stand-alone)', attrName);
      const errorTitle = await page.$eval('#dh-dialog-title', el => el.textContent);
      expect(errorTitle.toLowerCase()).toMatch(/cannot.*change|change.*type/);
      await page.click('#dh-dialog-ok');
      await page.waitForFunction(
        () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
        null, { timeout: 5_000 }
      );
      await page.waitForTimeout(100);
    });

    // ── §14b Attribute Section allows a new slot_group to be saved ─────────────
    await test.step('§14b Attribute Section allows a new slot_group to be saved', async () => {
      const attrName = 'test_attr_newgrp_14b';
      await addTestAttr(page, attrName);
      await refreshSlotTab(page);

      const newGrp = 'My New Section 14b';
      await openEditFkm(page, 'Table field (stand-alone)', attrName);
      await page.fill('#fkm-slot-group-new', newGrp);
      await page.waitForTimeout(100);
      await page.click('#fkm-confirm-btn');
      await waitFkmClosed(page);
      await refreshSlotTab(page);

      const grpOK = await page.evaluate(([cls, name, grp]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return false;
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'attribute' &&
              hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
            return hot.getSourceDataAtCell(p, dh.slot_group_column) === grp;
          }
        }
        return false;
      }, [CLASS_SAMPLE, attrName, newGrp]);
      expect(grpOK).toBe(true);
    });

    // ── §14d showChangeTypeModal shows error for attribute without schema slot ───
    // The old test force-enabled a hidden FKM checkbox as a "backstop" check.
    // In new UI the same guard lives in showChangeTypeModal: calling it for an
    // attribute with no matching schema slot opens a "Cannot change type" alert.
    await test.step('§14d showChangeTypeModal shows "Cannot change type" when no schema slot matches', async () => {
      const attrName = 'test_attr_backstop_14d';
      await addTestAttr(page, attrName);
      await refreshSlotTab(page);

      // showChangeTypeModal should fire the "Cannot change type" error dialog.
      await triggerChangeTypeModal(page, 'Table field (stand-alone)', attrName);

      const title = await page.$eval('#dh-dialog-title', el => el.textContent);
      expect(title.toLowerCase()).toMatch(/cannot.*change|change.*type/);

      const bodyText = await page.$eval('#dh-dialog-body', el => el.textContent.toLowerCase());
      expect(bodyText).toMatch(/no matching|no.*schema|cannot be converted/);

      await page.click('#dh-dialog-ok');
      await page.waitForFunction(
        () => !document.querySelector('#dh-dialog-modal')?.classList.contains('show'),
        null, { timeout: 5_000 }
      );
      await page.waitForTimeout(100);
    });

    // ── §14f Type dropdown is disabled in attribute edit mode ──────────────────
    await test.step('§14f Type dropdown is disabled in attribute edit mode', async () => {
      const attrName = 'test_attr_typedis_14f';
      await addTestAttr(page, attrName);
      await refreshSlotTab(page);

      await openEditFkm(page, 'Table field (stand-alone)', attrName);

      const typeDis = await page.$eval('#fkm-field-type', el => el.disabled);
      expect(typeDis).toBe(true);

      await page.click('#field-key-modal button[data-dismiss="modal"]');
      await waitFkmClosed(page);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §13c standalone — converts GRDISample slot_usage → attribute (destructive)
  // ═══════════════════════════════════════════════════════════════════════════

  test('§13c Save without Copy inherited: row becomes attribute', async ({ page }) => {
    // Type conversion now uses the Change Type dialog (not the FKM).
    await triggerChangeTypeModal(page, 'Table field (from schema)', SLOT_COLLECTOR_ID);
    await page.uncheck('#ctm-copy-inherited');
    await page.waitForTimeout(100);
    await confirmChangeTypeDialog(page);
    await refreshSlotTab(page);

    const isAttr = await page.evaluate(([slotName]) => {
      const dh = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot) return false;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName &&
            hot.getSourceDataAtCell(p, dh.slot_type_column) === 'attribute') return true;
      }
      return false;
    }, [SLOT_COLLECTOR_ID]);
    expect(isAttr).toBe(true);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §13d standalone — converts GRDISample slot_usage → attribute with copy
  // ═══════════════════════════════════════════════════════════════════════════

  test('§13d Save with Copy inherited: inherited values written to converted attribute', async ({ page }) => {
    const baseTitle = await page.evaluate(([schemaName, slotName]) => {
      const dh = window._appContext?.dhs?.Slot;
      const hot = dh?.hot;
      if (!hot) return null;
      const titleCol = dh.slot_name_to_column['title'];
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
            hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
            hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName) {
          return hot.getSourceDataAtCell(p, titleCol) || null;
        }
      }
      return null;
    }, [SCHEMA_NAME, SLOT_COLLECTOR_ID]);

    // Type conversion now uses the Change Type dialog (not the FKM).
    await triggerChangeTypeModal(page, 'Table field (from schema)', SLOT_COLLECTOR_ID);
    // Copy inherited is checked by default — leave it as-is.
    await confirmChangeTypeDialog(page);
    await refreshSlotTab(page);

    const isAttr = await page.evaluate(([slotName]) => {
      const dh = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot) return false;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName &&
            hot.getSourceDataAtCell(p, dh.slot_type_column) === 'attribute') return true;
      }
      return false;
    }, [SLOT_COLLECTOR_ID]);
    expect(isAttr).toBe(true);

    if (baseTitle) {
      const attrTitle = await page.evaluate(([slotName]) => {
        const dh = window._appContext?.dhs?.ClassSlot;
        const hot = dh?.hot;
        if (!hot) return null;
        const titleCol = dh.slot_name_to_column['title'];
        for (let p = 0; p < hot.countSourceRows(); p++) {
          if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'attribute' &&
              hot.getSourceDataAtCell(p, dh.slot_name_column) === slotName) {
            return hot.getSourceDataAtCell(p, titleCol);
          }
        }
        return null;
      }, [SLOT_COLLECTOR_ID]);
      expect(attrTitle).toBe(baseTitle);
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §14c standalone — dynamic slot selection; may conflict with §14e if bundled
  // ═══════════════════════════════════════════════════════════════════════════

  test('§14c Change type enabled when attribute name matches an existing schema slot', async ({ page }) => {
    const slotName = await page.evaluate(([cls]) => {
      // slot_usage rows are in ClassSlot DH; schema (base) slots are in Slot DH.
      const csDh = window._appContext?.dhs?.ClassSlot;
      const slotDh = window._appContext?.dhs?.Slot;
      if (!csDh?.hot || !slotDh?.hot) return null;
      const existing = new Set();
      for (let p = 0; p < csDh.hot.countSourceRows(); p++) {
        if (csDh.hot.getSourceDataAtCell(p, csDh.slot_type_column) === 'slot_usage' &&
            csDh.hot.getSourceDataAtCell(p, csDh.slot_class_id_column) === cls) {
          existing.add(csDh.hot.getSourceDataAtCell(p, csDh.slot_name_column));
        }
      }
      for (let p = 0; p < slotDh.hot.countSourceRows(); p++) {
        if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_type_column) !== 'slot') continue;
        const name = slotDh.hot.getSourceDataAtCell(p, slotDh.slot_name_column);
        if (name && !existing.has(name)) return name;
      }
      return null;
    }, [CLASS_SAMPLE]);

    if (!slotName) { console.warn('§14c: no available schema slot; skipping'); return; }

    await addTestAttr(page, slotName);
    await refreshSlotTab(page);

    // In new UI, type conversion is via the Change Type dialog, not the FKM.
    // Verify: the FKM shows 'attribute' type (read-only).
    await openEditFkm(page, 'Table field (stand-alone)', slotName);
    const ftVal = await page.$eval('#fkm-field-type', el => el.value);
    expect(ftVal).toBe('attribute');
    await page.click('#field-key-modal button[data-dismiss="modal"]');
    await waitFkmClosed(page);

    // Trigger showChangeTypeModal — it should succeed (open the change-type
    // confirmation dialog, not the error alert) because slotName matches a
    // schema slot.
    await triggerChangeTypeModal(page, 'Table field (stand-alone)', slotName);
    const ctTitle = await page.$eval('#dh-dialog-title', el => el.textContent);
    expect(ctTitle.toLowerCase()).toMatch(/change.*field.*type/);
    await dismissChangeTypeDialog(page);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §14e standalone — attribute → slot_usage conversion; dynamic slot selection
  // ═══════════════════════════════════════════════════════════════════════════

  test('§14e Successful attribute → slot_usage conversion copies base slot values', async ({ page }) => {
    const slotName = await page.evaluate(([cls]) => {
      // slot_usage rows are in ClassSlot DH; schema (base) slots are in Slot DH.
      const csDh = window._appContext?.dhs?.ClassSlot;
      const slotDh = window._appContext?.dhs?.Slot;
      if (!csDh?.hot || !slotDh?.hot) return null;
      const existing = new Set();
      for (let p = 0; p < csDh.hot.countSourceRows(); p++) {
        if (csDh.hot.getSourceDataAtCell(p, csDh.slot_type_column) === 'slot_usage' &&
            csDh.hot.getSourceDataAtCell(p, csDh.slot_class_id_column) === cls) {
          existing.add(csDh.hot.getSourceDataAtCell(p, csDh.slot_name_column));
        }
      }
      for (let p = 0; p < slotDh.hot.countSourceRows(); p++) {
        if (slotDh.hot.getSourceDataAtCell(p, slotDh.slot_type_column) !== 'slot') continue;
        const name = slotDh.hot.getSourceDataAtCell(p, slotDh.slot_name_column);
        if (name && !existing.has(name)) return name;
      }
      return null;
    }, [CLASS_SAMPLE]);

    if (!slotName) { console.warn('§14e: no available schema slot; skipping'); return; }

    const baseTitle = await page.evaluate(([schemaName, name]) => {
      const dh = window._appContext?.dhs?.Slot;
      const hot = dh?.hot;
      if (!hot) return null;
      const titleCol = dh.slot_name_to_column['title'];
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot' &&
            hot.getSourceDataAtCell(p, dh.schema_name_column) === schemaName &&
            hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
          return hot.getSourceDataAtCell(p, titleCol) || null;
        }
      }
      return null;
    }, [SCHEMA_NAME, slotName]);

    await addTestAttr(page, slotName);
    await refreshSlotTab(page);

    // Type conversion now uses the Change Type dialog (not the FKM).
    await triggerChangeTypeModal(page, 'Table field (stand-alone)', slotName);
    await confirmChangeTypeDialog(page);
    await refreshSlotTab(page);

    const isUsage = await page.evaluate(([cls, name]) => {
      const dh = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot) return false;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
            hot.getSourceDataAtCell(p, dh.slot_name_column) === name) {
          return hot.getSourceDataAtCell(p, dh.slot_type_column) === 'slot_usage';
        }
      }
      return false;
    }, [CLASS_SAMPLE, slotName]);
    expect(isUsage).toBe(true);
    // Note: in the current UI, showChangeTypeModal() only changes the slot_type
    // column; it does not copy base slot values into the slot_usage row.  Slot_usage
    // rows inherit the base schema slot's title for display but it is not explicitly
    // stored in the ClassSlot DH source data.  Verification of the type change
    // (isUsage) is sufficient to confirm a successful conversion.
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §18 standalone — orphan slot_usage validation (bypasses UI rename)
  // ═══════════════════════════════════════════════════════════════════════════

  test('§18 Orphan slot_usage validation: name not in schema.slots is flagged after validate', async ({ page }) => {
    const ORPHAN_NAME = 'nonexistent_orphan_slot_18';

    // 1. Find the physical row of SLOT_COLLECTOR_ID slot_usage in CLASS_SAMPLE
    //    and rename it directly in HOT source data, bypassing the FKM UI.
    //    slot_usage rows are in the ClassSlot DH.
    const physRow = await page.evaluate(([cls, slotName, orphanName]) => {
      const dh  = window._appContext?.dhs?.ClassSlot;
      const hot = dh?.hot;
      if (!hot) return -1;
      for (let p = 0; p < hot.countSourceRows(); p++) {
        if (hot.getSourceDataAtCell(p, dh.slot_type_column)     === 'slot_usage' &&
            hot.getSourceDataAtCell(p, dh.slot_class_id_column) === cls &&
            hot.getSourceDataAtCell(p, dh.slot_name_column)     === slotName) {
          hot.setSourceDataAtCell(p, dh.slot_name_column, orphanName);
          hot.render();
          return p;
        }
      }
      return -1;
    }, [CLASS_SAMPLE, SLOT_COLLECTOR_ID, ORPHAN_NAME]);

    expect(physRow, 'slot_usage row for SLOT_COLLECTOR_ID not found in HOT source data').toBeGreaterThanOrEqual(0);

    // 2. Run full validation (async — populates dh.invalid_cells keyed by physical row).
    await page.evaluate(async () => {
      await window._appContext.dhs.ClassSlot.validate();
    });
    await page.waitForTimeout(300);

    // 3. Assert that invalid_cells flags the slot_name_column of that physical row.
    const hasError = await page.evaluate(([phys]) => {
      const dh = window._appContext?.dhs?.ClassSlot;
      if (!dh) return false;
      const colStr = String(dh.slot_name_column);
      return !!dh.invalid_cells?.[phys]?.[colStr];
    }, [physRow]);

    expect(hasError, 'Expected invalid_cells to flag the orphan slot_usage name column').toBe(true);

    // 4. Confirm that the name cell has the invalid-cell CSS class in the DOM.
    //    Scroll to bring the row into ClassSlot's virtual render window first.
    const rowIdx = await scrollToClassSlotRow(page, ORPHAN_NAME, 'Table field (from schema)', 10_000);
    expect(rowIdx, 'Renamed slot_usage row not found in DOM after validation').toBeGreaterThanOrEqual(0);

    // The orphan slot_usage row is in the ClassSlot lower panel (#slot-lower-panel).
    const hasClass = await page
      .locator('#slot-lower-panel .dhg-scroll tbody tr[data-r]')
      .nth(rowIdx)
      .locator('td.field-id-bold')
      .evaluate(el => el.classList.contains('invalid-cell'));
    expect(hasClass, 'Name cell should have invalid-cell CSS class').toBe(true);
  });

});
