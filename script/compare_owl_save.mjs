/**
 * Playwright script: load swo_software.owl into DH, save the OWL twice —
 * once with the original Adobe Acrobat Reader values, once with two changed
 * dropdown cells — then diff the two files side-by-side.
 *
 * Run (requires the DH dev server running on http://localhost:8081):
 *   node script/compare_owl_save.mjs
 *
 * Or start the server first:
 *   yarn dev &
 *   node script/compare_owl_save.mjs
 */

import { chromium } from 'playwright';
import path from 'path';
import fs   from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.resolve(__dirname, '..');

const SWO_DIR       = path.resolve(ROOT, '../swo/src/ontology/components');
const TEMPLATE_FILE = path.join(SWO_DIR, 'swo_software.yaml');
const DATA_FILE     = path.join(SWO_DIR, 'swo_software.owl');
const OUT_V1        = path.join(SWO_DIR, 'swo_software_dh_save.owl');
const OUT_V2        = path.join(SWO_DIR, 'swo_software2.owl');

const BASE_URL = 'http://localhost:8081';

// ── helpers ──────────────────────────────────────────────────────────────────

async function loadSwoData(page) {
  await page.goto(BASE_URL);
  await page.waitForSelector('.htCore', { timeout: 15_000 });
  await page.setInputFiles('#upload-template-input', TEMPLATE_FILE);
  await page.waitForFunction(
    () => Object.values(window._appContext?.dhs ?? {}).some(
      d => d._application === 'robot' && (d.slots?.length ?? 0) > 0
    ), { timeout: 20_000 }
  );
  await page.setInputFiles('#open-file-input', DATA_FILE);
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.ht_master .htCore tbody tr');
      return rows.length > 1 && rows[0]?.querySelector('td')?.textContent?.trim().length > 0;
    }, { timeout: 20_000 }
  );
}

/**
 * Trigger DH's saveDataFile() with ext=owl and capture the resulting browser
 * download.  In headless mode showSaveFilePicker is unavailable so pickSaveTarget()
 * returns null and writeOwlFile() falls back to saveAs() from file-saver, which
 * triggers a Playwright download event.
 *
 * Returns the saved OFN text as a string.
 */
async function captureOwlSave(page, baseName, outPath) {
  // Set form values so saveDataFile() reads the right ext + filename.
  // Make the OWL option visible in case _updateSaveOptions() hasn't run.
  await page.evaluate(({ baseName }) => {
    const opt = document.getElementById('save-as-owl-option');
    if (opt) opt.style.display = '';
    document.getElementById('file-ext-save-as-select').value = 'owl';
    document.getElementById('base-name-save-as-input').value = baseName;
  }, { baseName });

  // Register the download listener BEFORE triggering the save so the event
  // is not missed even if saveAs() fires before page.evaluate() resolves.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    page.evaluate(() => window._appContext.toolbar.saveDataFile()),
  ]);

  await download.saveAs(outPath);
  return fs.readFileSync(outPath, 'utf8');
}

/** Find Adobe Acrobat Reader row; returns { physRow, statusColIdx, verColIdx, statusVal, versionVal }. */
async function findAdobeRow(page) {
  return page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh  = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return null;
    const ontIdColIdx  = dh.slot_name_to_column['ontology_id']          ?? -1;
    const statusColIdx = dh.slot_name_to_column['has declared status']  ?? -1;
    const verColIdx    = dh.slot_name_to_column['has version']          ?? -1;
    const count = dh.hot.countSourceRows();
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id === 'obo:SWO_9000077') {
        return {
          physRow:      r,
          statusColIdx,
          verColIdx,
          statusVal:    dh.hot.getSourceDataAtCell(r, statusColIdx),
          versionVal:   dh.hot.getSourceDataAtCell(r, verColIdx),
        };
      }
    }
    return null;
  });
}

/**
 * List the title (display label) of non-root permissible_values for a named enum.
 * These are the string values that DH stores in cells — the rdfs:label of each
 * term, stored in the 'title' annotation of each permissible_value entry.
 */
async function enumTitles(page, enumName) {
  return page.evaluate((enumName) => {
    const schema = window._appContext?.template?.default?.schema;
    const e = schema?.enums?.[enumName];
    if (!e) return [];
    return Object.values(e.permissible_values ?? {})
      .filter(pv => pv?.is_a)          // skip root (top-level) entries
      .map(pv => pv?.title ?? '')
      .filter(Boolean);
  }, enumName);
}

/** Directly set two cells in the Software HOT table (physRow = source row index). */
async function setCells(page, physRow, statusColIdx, newStatus, verColIdx, newVersion) {
  return page.evaluate(({ physRow, statusColIdx, newStatus, verColIdx, newVersion }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh  = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return false;
    const visRow = dh.hot.toVisualRow(physRow);
    dh.hot.setDataAtCell(visRow, statusColIdx, newStatus);
    dh.hot.setDataAtCell(visRow, verColIdx,    newVersion);
    return true;
  }, { physRow, statusColIdx, newStatus, verColIdx, newVersion });
}

// ── main ─────────────────────────────────────────────────────────────────────

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page    = await context.newPage();

  try {
    console.log('Loading template + OWL data …');
    await loadSwoData(page);

    // ── Snapshot 1: original values ──────────────────────────────────────────
    const adobeInfo = await findAdobeRow(page);
    if (!adobeInfo) throw new Error('Adobe Acrobat Reader (obo:SWO_9000077) row not found!');

    console.log(`Adobe Acrobat Reader (physRow ${adobeInfo.physRow}):`);
    console.log(`  has declared status = ${adobeInfo.statusVal}`);
    console.log(`  has version         = ${adobeInfo.versionVal}`);

    console.log('\nSaving V1 (original values) …');
    const owlV1 = await captureOwlSave(page, 'swo_software_dh_save', OUT_V1);
    console.log(`Saved V1 → ${OUT_V1}  (${owlV1.split('\n').length} lines)`);

    // ── Choose different values ───────────────────────────────────────────────
    // "has declared status" (slot range = DevelopmentStatusMenu)
    const statusTitles = await enumTitles(page, 'DevelopmentStatusMenu');
    const curStatus    = String(adobeInfo.statusVal ?? '');
    const newStatus    = statusTitles.find(t => t !== curStatus) ?? statusTitles[0];

    // "has version" (slot range = VersionNumberMenu)
    const verTitles = await enumTitles(page, 'VersionNumberMenu');
    const curVer    = String(adobeInfo.versionVal ?? '');
    const newVer    = verTitles.find(t => t !== curVer) ?? verTitles[0];

    console.log('\nChanging Adobe Acrobat Reader:');
    console.log(`  has declared status: "${curStatus}"  →  "${newStatus}"`);
    console.log(`  has version:         "${curVer}"  →  "${newVer}"`);

    // ── Modify cells ──────────────────────────────────────────────────────────
    const ok = await setCells(page, adobeInfo.physRow,
      adobeInfo.statusColIdx, newStatus,
      adobeInfo.verColIdx,    newVer);
    if (!ok) throw new Error('setCells returned false — Software DH not found');

    // HOT processes setDataAtCell asynchronously; wait until source data reflects
    // the new values before triggering the OWL save.
    await page.waitForFunction(
      ({ physRow, statusColIdx, verColIdx, newStatus, newVer }) => {
        const dh = Object.values(window._appContext?.dhs ?? {}).find(d => d.container_name === 'Software');
        if (!dh?.hot) return false;
        return dh.hot.getSourceDataAtCell(physRow, statusColIdx) === newStatus &&
               dh.hot.getSourceDataAtCell(physRow, verColIdx)    === newVer;
      },
      { physRow: adobeInfo.physRow, statusColIdx: adobeInfo.statusColIdx,
        verColIdx: adobeInfo.verColIdx, newStatus, newVer },
      { timeout: 5_000 }
    );

    // ── Snapshot 2: modified values ───────────────────────────────────────────
    console.log('\nSaving V2 (modified values) …');
    const owlV2 = await captureOwlSave(page, 'swo_software2', OUT_V2);
    console.log(`Saved V2 → ${OUT_V2}  (${owlV2.split('\n').length} lines)`);

    // ── Diff ─────────────────────────────────────────────────────────────────
    // Use a multiset diff so that duplicate lines (e.g. the same SubClassOf axiom
    // appearing for multiple software entries) are counted correctly.
    const v1Lines = owlV1.split('\n');
    const v2Lines = owlV2.split('\n');

    function countLines(lines) {
      const counts = new Map();
      for (const l of lines) if (l.trim()) counts.set(l, (counts.get(l) ?? 0) + 1);
      return counts;
    }
    const c1 = countLines(v1Lines);
    const c2 = countLines(v2Lines);
    const removed = [], added = [];
    for (const [l, n] of c1) {
      const diff = n - (c2.get(l) ?? 0);
      for (let i = 0; i < diff; i++) removed.push(l);
    }
    for (const [l, n] of c2) {
      const diff = n - (c1.get(l) ?? 0);
      for (let i = 0; i < diff; i++) added.push(l);
    }

    console.log(`\n── Diff (${removed.length} removed, ${added.length} added) ──`);
    removed.forEach(l => console.log(`- ${l}`));
    added  .forEach(l => console.log(`+ ${l}`));

    // Also show the full Adobe Acrobat Reader block from each file for reference
    const adobeIri = 'obo:SWO_9000077';
    const v1Block  = v1Lines.filter(l => l.includes(adobeIri));
    const v2Block  = v2Lines.filter(l => l.includes(adobeIri));
    console.log(`\n── Adobe Acrobat Reader block in V1 (${v1Block.length} lines) ──`);
    v1Block.forEach(l => console.log(l));
    console.log(`\n── Adobe Acrobat Reader block in V2 (${v2Block.length} lines) ──`);
    v2Block.forEach(l => console.log(l));

  } finally {
    await browser.close();
  }
})();
