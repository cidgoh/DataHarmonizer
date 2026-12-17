/**
 * Playwright regression tests: SWO robot-mode VersionNumber, Organization, and
 * LabelEntry (external terms) tabs.
 *
 * Scenarios:
 *   Load swo_software.yaml as the template, then swo_software.owl as data.
 *
 *   VersionNumber tab:
 *     The VersionNumber class is a scope-1 class whose instances are
 *     NamedIndividuals declared without axiom blocks (e.g. obo:SWO_2000019).
 *     The stub-block synthesis step in parseRobotOfn must route them to the
 *     VersionNumber tab so they appear as data rows.
 *
 *   Organization tab:
 *     The Organization class has class_uri obo:OBI_0000245 (an external OBI
 *     term) but all SWO-defined organization entries use obo:SWO_XXXXXXX IRIs.
 *     The getOwnerPattern() enum-meaning dominant-namespace scan must derive
 *     ^obo:SWO_ (not ^obo:OBI_) so that SWO organization rows are editable
 *     rather than read-only.
 *
 *   LabelEntry tab (swo-merged.owl):
 *     Loading the full merged SWO ontology (swo-merged.owl) against the slice
 *     schema (swo_software.yaml) must NOT flood the Labels tab with thousands
 *     of irrelevant terms.  parseRobotOfn Phase 1 routing step 3 is restricted
 *     to IRIs in schemaIriSet (enum meanings, class_uri, slot_uri values).
 *     obo:IAO_0000030 ("information content entity") is an ancestor of the
 *     Software root but is not in the schema, so it must NOT appear in Labels.
 *
 * Run:
 *   npx playwright test tests/playwright/DH_swo_robot_tabs.spec.js
 *   HEADED=1 npx playwright test tests/playwright/DH_swo_robot_tabs.spec.js
 */

import { test, expect } from '@playwright/test';
import path from 'path';

const SWO_DIR       = path.resolve('../swo/src/ontology/components');
const TEMPLATE_FILE = path.join(SWO_DIR, 'swo_software.yaml');
const DATA_FILE     = path.join(SWO_DIR, 'swo_software.owl');

const MERGED_OWL_FILE = path.resolve('../swo/src/ontology/swo-merged.owl');

// ── Shared setup: load template + OWL data ───────────────────────────────────
async function loadSwoData(page) {
  await page.goto('/');
  await page.waitForSelector('.htCore', { timeout: 15_000 });

  // Load template
  await page.setInputFiles('#upload-template-input', TEMPLATE_FILE);

  // Wait until at least one robot-mode DH instance with slots is ready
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

  // Load OWL data
  await page.setInputFiles('#open-file-input', DATA_FILE);

  // Wait until the Software tab's directive row (row 0) is non-empty,
  // indicating data has been parsed and loaded into HOT.
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.ht_master .htCore tbody tr');
      return rows.length > 1 &&
             rows[0]?.querySelector('td')?.textContent?.trim().length > 0;
    },
    { timeout: 20_000 }
  );
}

// ── Test 1: VersionNumber tab has data rows ───────────────────────────────────
test('SWO robot: VersionNumber tab contains obo:SWO_2000019 after OWL load', async ({ page }) => {
  await loadSwoData(page);

  // Find the VersionNumber DH instance and its slot column indices.
  const { ontIdColIdx } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'VersionNumber');
    return {
      ontIdColIdx: dh?.slot_name_to_column?.['ontology_id'] ?? -1,
    };
  });

  expect(ontIdColIdx, 'ontology_id column not found in VersionNumber DH').toBeGreaterThanOrEqual(0);

  // Read all data rows from the VersionNumber DH instance directly.
  const rows = await page.evaluate(({ ontIdColIdx }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'VersionNumber');
    if (!dh?.hot) return [];
    // Row 0 is the ROBOT directive row; data starts at row 1.
    const count = dh.hot.countSourceRows();
    const result = [];
    for (let r = 1; r < count; r++) {
      const id = dh.hot.getSourceDataAtCell(r, ontIdColIdx);
      if (id && String(id).trim()) result.push(String(id).trim());
    }
    return result;
  }, { ontIdColIdx });

  expect(rows.length, 'VersionNumber tab has no data rows').toBeGreaterThan(0);

  // obo:SWO_2000019 is a declared NamedIndividual that the stub-block
  // synthesis step must route to the VersionNumber tab.
  expect(rows).toContain('obo:SWO_2000019');
});

// ── Test 2: Organization rows are editable (not read-only) ───────────────────
test('SWO robot: Organization tab rows are editable (obo:SWO_ owner namespace)', async ({ page }) => {
  await loadSwoData(page);

  // Confirm the Organization DH instance exists.
  const { ontIdColIdx, labelColIdx } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Organization');
    return {
      ontIdColIdx: dh?.slot_name_to_column?.['ontology_id'] ?? -1,
      labelColIdx: dh?.slot_name_to_column?.['label']       ?? -1,
    };
  });

  expect(ontIdColIdx, 'ontology_id column not found in Organization DH').toBeGreaterThanOrEqual(0);

  // Find the visual row index of obo:SWO_0000760 (Adobe Systems) in the
  // Organization DH.  It is a SWO-minted IRI and must NOT be read-only.
  const { visualRow, totalRows, isReadOnly } = await page.evaluate(({ ontIdColIdx }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Organization');
    if (!dh?.hot) return { visualRow: -1, totalRows: 0, isReadOnly: null };

    const count = dh.hot.countSourceRows();
    let targetRow = -1;
    for (let r = 1; r < count; r++) {
      const id = dh.hot.getSourceDataAtCell(r, ontIdColIdx);
      if (String(id ?? '').trim() === 'obo:SWO_0000760') {
        targetRow = dh.hot.toVisualRow(r);
        break;
      }
    }

    let readOnly = null;
    if (targetRow >= 0) {
      const meta = dh.hot.getCellMeta(targetRow, ontIdColIdx);
      readOnly = meta.readOnly ?? false;
    }

    return { visualRow: targetRow, totalRows: count - 1, isReadOnly: readOnly };
  }, { ontIdColIdx });

  expect(totalRows, 'Organization tab has no data rows').toBeGreaterThan(0);
  expect(visualRow, 'obo:SWO_0000760 (Adobe Systems) not found in Organization tab').toBeGreaterThan(-1);

  // The critical assertion: SWO-owned organization row must NOT be read-only.
  // The getOwnerPattern() enum-meaning dominant namespace scan must return
  // ^obo:SWO_ so that obo:SWO_0000760 is treated as an owner IRI.
  expect(isReadOnly, 'obo:SWO_0000760 row is read-only; getOwnerPattern() returned wrong namespace').toBe(false);
});

// ── Test 2b: SC_PROP columns are populated from DH-generated OWL ─────────────
test('SWO robot: Software SC_PROP columns populated from OWL (propLabelToIri schema seed)', async ({ page }) => {
  await loadSwoData(page);

  // obo:SWO_0000005 (MATLAB) has SubClassOf ObjectSomeValuesFrom(obo:SWO_0040005 obo:SWO_40000002)
  // in swo_software.owl.  obo:SWO_0040005 is the "is executed in" property whose IRI comes
  // only from the schema (slot_uri), since the OWL file has no rdfs:label for it.
  // If propLabelToIri is seeded from schema SC_PROP slot_uri, the column should be non-empty.
  const result = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return { found: false };

    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    // Find the slot index for "is executed in" (the SC_PROP slot with slot_uri obo:SWO_0040005)
    const isExecColIdx = dh.slot_name_to_column?.['is_executed_in'] ?? -1;
    if (ontIdColIdx < 0 || isExecColIdx < 0) return { found: false, ontIdColIdx, isExecColIdx };

    const count = dh.hot.countSourceRows();
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id !== 'obo:SWO_0000005') continue;  // MATLAB
      const val = dh.hot.getSourceDataAtCell(r, isExecColIdx);
      return { found: true, ontId: id, isExecVal: val };
    }
    return { found: false, totalRows: count - 1 };
  });

  expect(result.found, 'obo:SWO_0000005 (MATLAB) row not found in Software tab').toBe(true);
  // The "is executed in" cell must be non-empty — confirming propLabelToIri was seeded
  // from the schema's slot_uri (not from an OWL rdfs:label that doesn't exist in this file).
  expect(result.isExecVal, '"is executed in" cell for MATLAB is empty; propLabelToIri not seeded from schema').toBeTruthy();
});

// ── Test 2c: Adobe Acrobat Reader — has declared status + has version ─────────
test('SWO robot: Adobe Acrobat Reader has "Maintained" status and version instance', async ({ page }) => {
  await loadSwoData(page);

  // obo:SWO_9000077 (Adobe Acrobat Reader) in swo_software.owl has:
  //   SubClassOf(...  ObjectSomeValuesFrom(obo:SWO_9000067  obo:SWO_0000787))
  //     obo:SWO_9000067 = "has declared status"   →  obo:SWO_0000787 rdfs:label "Maintained"
  //   SubClassOf(...  ObjectHasValue(obo:SWO_0004000  obo:SWO_2000018))
  //     obo:SWO_0004000 = "has version"  (schema: SC 'has version' some %)
  //     obo:SWO_2000018 = NamedIndividual with schema title "Adobe Acrobat 10.1"
  //
  // Verifies two things:
  //   a) "has declared status" ObjectSomeValuesFrom filler resolves via iriToLabel → "Maintained"
  //   b) "has version" ObjectHasValue filler is now also accepted by the 'some' SC_PROP handler,
  //      returning the iriToLabel title "Adobe Acrobat 10.1" (seeded from schema enum titles).

  const result = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return { found: false };

    const ontIdColIdx    = dh.slot_name_to_column?.['ontology_id']       ?? -1;
    const statusColIdx   = dh.slot_name_to_column?.['has_declared_status'] ?? -1;
    const versionColIdx  = dh.slot_name_to_column?.['has_version']        ?? -1;

    if (ontIdColIdx < 0) return { found: false, reason: 'no ontology_id column' };
    if (statusColIdx < 0)  return { found: false, reason: 'no has declared status column' };
    if (versionColIdx < 0) return { found: false, reason: 'no has version column' };

    const count = dh.hot.countSourceRows();
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id !== 'obo:SWO_9000077') continue;  // Adobe Acrobat Reader
      return {
        found: true,
        ontId:   id,
        status:  dh.hot.getSourceDataAtCell(r, statusColIdx),
        version: dh.hot.getSourceDataAtCell(r, versionColIdx),
      };
    }
    return { found: false, reason: 'row not found', totalRows: count - 1 };
  });

  expect(result.found, `Adobe Acrobat Reader (obo:SWO_9000077) not found — reason: ${result.reason ?? '?'}, totalRows: ${result.totalRows ?? '?'}`).toBe(true);

  // "has declared status" is ObjectSomeValuesFrom → filler obo:SWO_0000787 has
  // rdfs:label "Maintained" in the OWL file → cell should contain "Maintained".
  expect(result.status, '"has declared status" cell for Adobe Acrobat Reader is empty').toBeTruthy();
  expect(String(result.status)).toContain('Maintained');

  // "has version" is ObjectHasValue → filler obo:SWO_2000018 has schema enum title
  // "Adobe Acrobat 10.1" (seeded into iriToLabel from permissible_values).
  // The SC_PROP 'some' handler now also accepts ObjectHasValue for NamedIndividuals.
  expect(result.version, '"has version" cell for Adobe Acrobat Reader is empty').toBeTruthy();
  expect(String(result.version)).toContain('Adobe Acrobat 10.1');
});

// ── Test 3b: Software root row parent cell is read-only ──────────────────────
test('SWO robot: Software enum root row has read-only parent cell', async ({ page }) => {
  await loadSwoData(page);

  // The Software DH's SC % slot enum should have obo:SWO_0000001 ("software")
  // as its root (no is_a).  After loadTabularData, dh._enumRootOntIds must
  // contain the compact form of that IRI, and the cells() callback must return
  // readOnly:true for col === parentColIdx on that row.
  const { parentColIdx, rootOntId, isReadOnly } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return { parentColIdx: -1, rootOntId: null, isReadOnly: null };

    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    const parentColIdx = dh.slot_name_to_column?.['parent'] ?? -1;

    // Find the first data row (row 1 visual); it should be the root.
    const count = dh.hot.countSourceRows();
    let rootOntId = null;
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id) { rootOntId = id; break; }
    }

    // Check if _enumRootOntIds contains this ID.
    const inRoots = dh._enumRootOntIds?.has(rootOntId) ?? false;

    // Check the cells() callback for the parent cell of row 1 (visual).
    let isReadOnly = null;
    if (parentColIdx >= 0 && rootOntId) {
      const meta = dh.hot.getCellMeta(1, parentColIdx);
      isReadOnly = meta.readOnly ?? false;
    }

    return { parentColIdx, rootOntId, isReadOnly, inRoots };
  });

  expect(parentColIdx, 'parent column not found in Software DH').toBeGreaterThanOrEqual(0);
  expect(rootOntId, 'No data rows in Software DH').not.toBeNull();

  // The root row's parent cell must be read-only.
  expect(isReadOnly, `Parent cell for root row "${rootOntId}" is not read-only`).toBe(true);
});

// ── Shared setup: load template + swo-merged.owl (full ontology) ─────────────
async function loadSwoMergedData(page) {
  await page.goto('/');
  await page.waitForSelector('.htCore', { timeout: 15_000 });

  // Load template
  await page.setInputFiles('#upload-template-input', TEMPLATE_FILE);

  // Wait until at least one robot-mode DH instance with slots is ready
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

  // Load swo-merged.owl — the full merged ontology is ~28 k lines; allow 60 s.
  await page.setInputFiles('#open-file-input', MERGED_OWL_FILE);

  // Wait until the Software tab's directive row (row 0) is non-empty,
  // indicating data has been parsed and loaded into HOT.
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.ht_master .htCore tbody tr');
      return rows.length > 1 &&
             rows[0]?.querySelector('td')?.textContent?.trim().length > 0;
    },
    { timeout: 60_000 }
  );
}

// ── Test 3: LabelEntry is scoped to schema-relevant terms when loading broad OWL ──
test('SWO robot: LabelEntry filters out non-schema terms (obo:IAO_0000030) when loading swo-merged.owl', async ({ page }) => {
  await loadSwoMergedData(page);

  // Confirm the Labels DH instance exists and find its column indices.
  const { ontIdColIdx, typeColIdx, labelColIdx } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Labels');
    return {
      ontIdColIdx: dh?.slot_name_to_column?.['ontology_id'] ?? -1,
      typeColIdx:  dh?.slot_name_to_column?.['type']        ?? -1,
      labelColIdx: dh?.slot_name_to_column?.['label']       ?? -1,
    };
  });

  expect(ontIdColIdx, 'ontology_id column not found in Labels DH').toBeGreaterThanOrEqual(0);
  expect(typeColIdx,  'type column not found in Labels DH').toBeGreaterThanOrEqual(0);
  expect(labelColIdx, 'label column not found in Labels DH').toBeGreaterThanOrEqual(0);

  // Scan the Labels tab: collect the row count and check for obo:IAO_0000030
  // ("information content entity").  IAO_0000030 is an ancestor of the Software
  // enum root in swo-merged.owl but is NOT in swo_software.yaml's enums, classes,
  // or slots.  The Phase 1 fallback must NOT route it to Labels when loading a
  // broad OWL file; routing is restricted to terms in schemaIriSet.
  const { totalRows, iaoEntry } = await page.evaluate(
    ({ ontIdColIdx, typeColIdx, labelColIdx }) => {
      const dhs = window._appContext?.dhs ?? {};
      const dh = Object.values(dhs).find(d => d.container_name === 'Labels');
      if (!dh?.hot) return { totalRows: 0, iaoEntry: null };

      const count = dh.hot.countSourceRows();
      let found = null;
      for (let r = 1; r < count; r++) {
        const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
        // obo:IAO_0000030 may be compacted to IAO:0000030 by compactForSchema.
        if (id === 'obo:IAO_0000030' || id === 'IAO:0000030') {
          found = { ontology_id: id,
                    label: String(dh.hot.getSourceDataAtCell(r, labelColIdx) ?? '').trim(),
                    type:  String(dh.hot.getSourceDataAtCell(r, typeColIdx)  ?? '').trim() };
          break;
        }
      }
      return { totalRows: count - 1, iaoEntry: found };
    },
    { ontIdColIdx, typeColIdx, labelColIdx }
  );

  // obo:IAO_0000030 ("information content entity") must NOT be in Labels.
  // It is an ancestor of the Software enum root but is not referenced directly
  // by the schema's enums, classes, or slot_uri values.  schemaIriSet filtering
  // in Phase 1 must exclude it.
  expect(iaoEntry, '"information content entity" (obo:IAO_0000030) should NOT be in Labels — schemaIriSet filtering broken').toBeNull();

  // Labels must not be flooded: loading swo-merged.owl (~2000+ labeled classes)
  // against the slice schema must not produce thousands of Labels rows.  With
  // Phase 1 restricted to schemaIriSet the count is bounded by the number of
  // schema-referenced property/annotation IRIs plus any enum supplement rows.
  expect(totalRows, 'Labels tab has too many rows — schemaIriSet filtering may be broken').toBeLessThan(500);
});

// ── Test 4: Validate swo-merged.owl — curation_status AI IRI normalization ───
//
// Scenario:
//   Loading swo-merged.owl against swo_software.yaml and then clicking Validate
//   used to flag the curation_status cell of imported OBI terms (e.g. GenePattern,
//   obo:OBI_0000713) as invalid, even though the value was present in
//   CurationStatusMenu.  The root cause: the schema declares two prefix shortcuts
//   for the IAO namespace —
//     IAO: http://purl.obolibrary.org/obo/IAO_
//     obo: http://purl.obolibrary.org/obo/
//   compactForSchema returns "IAO:0000120" (via the specific IAO: shortcut) while
//   the enum key stored in the YAML is "obo:IAO_0000120" (via the general obo:
//   shortcut) → validation false-positive.
//
//   The fix: after the AI handler extracts a compact IRI, it checks whether that
//   compact form is a direct key in permissible_values; if not, it expands both
//   the extracted value and each meaning IRI to full URLs and uses the matching
//   key instead.  The Next Error button must NOT navigate to a curation_status
//   cell after the fix.
test('SWO robot: validate swo-merged.owl — curation_status for imported OBI term (GenePattern) validates after AI IRI normalization', async ({ page }) => {
  await loadSwoMergedData(page);

  // Verify Software DH has a curation_status column.
  const { statusColIdx } = await page.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find(d => d.container_name === 'Software');
    return { statusColIdx: dh?.slot_name_to_column?.['curation_status'] ?? -1 };
  });
  expect(statusColIdx, 'curation_status column not found in Software DH').toBeGreaterThanOrEqual(0);

  // Click Validate.
  await page.click('#validate-btn');

  // Wait for validation to settle: either next-error or no-error becomes visible.
  await page.waitForFunction(
    () => {
      const nextBtn = document.getElementById('next-error-button');
      const noErrBtn = document.getElementById('no-error-button');
      return (nextBtn  && window.getComputedStyle(nextBtn).display  !== 'none') ||
             (noErrBtn && window.getComputedStyle(noErrBtn).display !== 'none');
    },
    { timeout: 30_000 }
  );

  // Read GenePattern's curation_status state.
  // obo:OBI_0000713 is GenePattern, an imported OBI term present in swo-merged.owl
  // with AnnotationAssertion(IAO:0000114 obo:OBI_0000713 obo:IAO_0000120).
  const result = await page.evaluate(({ statusColIdx }) => {
    const dhs = window._appContext?.dhs ?? {};
    const dh  = Object.values(dhs).find(d => d.container_name === 'Software');
    if (!dh?.hot) return { found: false, reason: 'no Software DH' };

    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    if (ontIdColIdx < 0) return { found: false, reason: 'no ontology_id column' };

    const count = dh.hot.countSourceRows();
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id !== 'obo:OBI_0000713') continue;

      const val     = String(dh.hot.getSourceDataAtCell(r, statusColIdx) ?? '').trim();
      const invalid = dh.invalid_cells?.[r]?.[statusColIdx];
      return {
        found:      true,
        statusVal:  val,
        isInvalid:  invalid !== undefined,
        invalidMsg: invalid ?? null,
      };
    }
    return { found: false, reason: 'GenePattern row not found', totalRows: count - 1 };
  }, { statusColIdx });

  expect(result.found,
    `GenePattern (obo:OBI_0000713) not found in Software tab — ` +
    `reason: ${result.reason ?? '?'}, rows: ${result.totalRows ?? '?'}`
  ).toBe(true);

  // The AI handler must have extracted a curation_status value.
  expect(result.statusVal,
    'curation_status is empty for GenePattern — AI IRI-valued annotation not extracted'
  ).toBeTruthy();

  // After the normalization fix the CURIE extracted from the OWL ("IAO:0000120")
  // must be mapped to the matching enum key ("obo:IAO_0000120") by IRI comparison.
  expect(result.isInvalid,
    `curation_status for GenePattern is invalid ` +
    `(value="${result.statusVal}", msg="${result.invalidMsg}") — ` +
    `AI handler IRI-to-enum-key normalization not working`
  ).toBe(false);

  // If other errors remain on the Software tab, clicking Next Error must NOT
  // navigate to a curation_status cell — confirming curation_status is clean.
  const nextErrVisible = await page.isVisible('#next-error-button');
  if (nextErrVisible) {
    await page.click('#next-error-button');
    // Allow the scroll/select animation to complete.
    await page.waitForTimeout(500);

    const focusedColName = await page.evaluate(() => {
      const dh = window._appContext?.getCurrentDataHarmonizer?.();
      if (!dh?.hot) return null;
      const sel = dh.hot.getSelected()?.[0];
      if (!sel) return null;
      return dh.slots?.[sel[1]]?.name ?? null;
    });

    // Next Error navigation must not land on curation_status.
    expect(focusedColName,
      'Next Error navigated to a curation_status cell — curation_status errors should be absent after AI IRI normalization fix'
    ).not.toBe('curation_status');
  }
});

// ── Test 5: Schema Builder OWL import lifecycle ───────────────────────────────
//
// End-to-end lifecycle:
//   1. Open Schema Builder at /schema_builder.html
//   2. Load swo-merged.owl via the OWL import wizard (hidden file input)
//   3. In the class-picker dialog, select the "software" root class
//   4. Click "Build Schema"
//   5. If the property range-suggestions dialog appears, accept defaults ("Apply")
//   6. Verify the generated schema is committed to the Schema DH
//   7. Open the demo popup via demoSchema()
//   8. Load swo-merged.owl as data into the popup
//   9. Assert the Software tab has >50 data rows — proves first-claim routing fix
//      (parentIriToTemplate) is working: Software (rank 1) must not be overwritten
//      by InformationContentEntity (rank 11) which shares all SWO-class IRIs.
test('Schema Builder OWL import: swo-merged.owl "software" → demo popup shows Software tab data', async ({ page }) => {
  // ── 1. Navigate to Schema Builder ──────────────────────────────────────────
  await page.goto('/schema_builder.html');
  await page.waitForSelector('.htCore', { timeout: 15_000 });

  // Wait for the Schema Editor context to be fully initialized
  await page.waitForFunction(
    () => window._appContext?.schemaEditor != null,
    { timeout: 20_000 }
  );

  // ── 2. Trigger OWL import wizard via the hidden file input ──────────────────
  // Using setInputFiles bypasses the dropdown-item click handler (which only
  // guards against loading when a schema row is already occupied) and directly
  // fires the 'change' event, which calls _runOwlImportWizard().
  await page.setInputFiles('#upload-owl-input', MERGED_OWL_FILE);

  // ── 3. Wait for the class-picker dialog ─────────────────────────────────────
  // parseOwlOfnForSchema on swo-merged.owl (~28 k lines of OFN) may take 10-30s.
  await page.waitForFunction(
    () => {
      const modal = document.getElementById('dh-dialog-modal');
      if (!modal) return false;
      const title = modal.querySelector('#dh-dialog-title')?.textContent ?? '';
      return title.includes('Select Root Classes') &&
             window.getComputedStyle(modal).display !== 'none';
    },
    { timeout: 90_000 }
  );

  // ── 4. Check the "software" class checkbox ──────────────────────────────────
  // Match rdfs:label === "software" exactly to avoid selecting subclasses
  // like "SoftwareInterface", "software documentation", etc.
  const checkedCount = await page.evaluate(() => {
    const modal = document.getElementById('dh-dialog-modal');
    for (const label of modal.querySelectorAll('label[for^="owl-cb-"]')) {
      if (label.textContent.trim() === 'software') {
        const cb = document.getElementById(label.htmlFor);
        // cb.click() fires 'change', which re-enables the "Build Schema" button.
        if (cb && !cb.checked) cb.click();
        return 1;
      }
    }
    return 0;
  });
  expect(checkedCount, '"software" class label not found in OWL class picker').toBe(1);

  // ── 5. Click "Build Schema" ─────────────────────────────────────────────────
  await page.click('#dh-dialog-ok');

  // ── 6. Handle property range-suggestions dialog (may or may not appear) ─────
  // After dialog 1 closes (~300 ms Bootstrap animation), buildSchemaFromOwlData
  // runs synchronously.  If single-range object properties exist the range-
  // suggestions dialog opens.  Wait for EITHER the dialog OR the schema to load.
  await page.waitForFunction(
    () => {
      // Case A: range-suggestions dialog appeared
      const modal = document.getElementById('dh-dialog-modal');
      if (modal) {
        const title = modal.querySelector('#dh-dialog-title')?.textContent ?? '';
        if (
          title.includes('Range Suggestions') &&
          window.getComputedStyle(modal).display !== 'none'
        ) return true;
      }
      // Case B: schema already loaded without suggestions (no single-range props)
      const dh = window._appContext?.dhs?.Schema;
      if (!dh?.hot) return false;
      const nameCol = dh.slot_name_to_column?.['name'];
      if (nameCol == null) return false;
      const count = dh.hot.countSourceRows();
      for (let r = 0; r < count; r++) {
        const n = String(dh.hot.getSourceDataAtCell(r, nameCol) ?? '').trim();
        if (n && n !== 'DH_LinkML') return true;
      }
      return false;
    },
    { timeout: 60_000 }
  );

  // If the range-suggestions dialog is visible, accept defaults ("Apply" = OK).
  const rangeSugVisible = await page.evaluate(() => {
    const modal = document.getElementById('dh-dialog-modal');
    if (!modal) return false;
    const title = modal.querySelector('#dh-dialog-title')?.textContent ?? '';
    return (
      title.includes('Range Suggestions') &&
      window.getComputedStyle(modal).display !== 'none'
    );
  });
  if (rangeSugVisible) {
    await page.click('#dh-dialog-ok');
  }

  // ── 7. Wait for loadSchemaYAML to commit the new schema ─────────────────────
  // After the range-suggestions dialog closes, loadSchemaYAML() writes the OWL-
  // derived schema into the Schema DH.  Confirm a non-DH_LinkML schema appears.
  await page.waitForFunction(
    () => {
      const dh = window._appContext?.dhs?.Schema;
      if (!dh?.hot) return false;
      const nameCol = dh.slot_name_to_column?.['name'];
      if (nameCol == null) return false;
      const count = dh.hot.countSourceRows();
      for (let r = 0; r < count; r++) {
        const n = String(dh.hot.getSourceDataAtCell(r, nameCol) ?? '').trim();
        if (n && n !== 'DH_LinkML') return true;
      }
      return false;
    },
    { timeout: 30_000 }
  );

  // ── 8. Open the demo popup ──────────────────────────────────────────────────
  // demoSchema() stores the generated schema in sessionStorage then calls
  // window.open(); the popup inherits a copy of the opener's sessionStorage,
  // reads the schema, and loads as a regular (non-editor) DH app.
  const popupPromise = page.context().waitForEvent('page');
  await page.evaluate(() => window._appContext.schemaEditor.demoSchema());
  const popup = await popupPromise;

  await popup.waitForLoadState('domcontentloaded', { timeout: 15_000 });
  await popup.waitForSelector('.htCore', { timeout: 15_000 });

  // Wait for robot-mode DH instances to be ready inside the popup.
  await popup.waitForFunction(
    () => {
      const dhs = window._appContext?.dhs;
      if (!dhs) return false;
      return Object.values(dhs).some(
        (d) => d._application === 'robot' && (d.slots?.length ?? 0) > 0
      );
    },
    { timeout: 30_000 }
  );

  // ── 9. Load swo-merged.owl as data into the demo popup ──────────────────────
  await popup.setInputFiles('#open-file-input', MERGED_OWL_FILE);

  // Wait until the Software tab's directive row (row 0) is non-empty.
  await popup.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.ht_master .htCore tbody tr');
      return (
        rows.length > 1 &&
        rows[0]?.querySelector('td')?.textContent?.trim().length > 0
      );
    },
    { timeout: 60_000 }
  );

  // ── 10. Assert Software tab has data rows ──────────────────────────────────
  // swo-merged.owl contains hundreds of software subclasses.  A first-claim
  // routing bug would cause 0 rows here (InformationContentEntity would
  // steal all SWO-class IRI mappings from Software).
  const softwareResult = await popup.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find((d) => d.container_name === 'Software');
    if (!dh?.hot) return { found: false, reason: 'Software DH not found' };
    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    if (ontIdColIdx < 0) return { found: false, reason: 'no ontology_id column' };
    const count = dh.hot.countSourceRows();
    // Row 0 is the ROBOT directive row; data starts at row 1.
    let rowCount = 0;
    const sample = [];
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id) {
        rowCount++;
        if (sample.length < 3) sample.push(id);
      }
    }
    return { found: rowCount > 0, rowCount, sample };
  });

  expect(
    softwareResult.found,
    `Software tab has no data rows in demo popup — ` +
    `reason: ${softwareResult.reason ?? '?'}`
  ).toBe(true);

  // swo-merged.owl has hundreds of software subclasses; healthy routing
  // should produce well over 50 rows.
  expect(
    softwareResult.rowCount,
    `Software tab row count (${softwareResult.rowCount}) is too low — ` +
    `parentIriToTemplate first-claim routing may be broken`
  ).toBeGreaterThan(50);

  // ── 11b. Assert OperatingSystem tab has data rows ───────────────────────────
  // Verifies smallest-enum-first routing: OperatingSystemMenu (8 entries) must
  // process before SoftwareMenu (550 entries) so OS instances route to the
  // OperatingSystem tab rather than being stolen by the Software tab.
  const osResult = await popup.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find((d) => d.container_name === 'OperatingSystem');
    if (!dh?.hot) return { found: false, reason: 'OperatingSystem DH not found' };
    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    if (ontIdColIdx < 0) return { found: false, reason: 'no ontology_id column' };
    const count = dh.hot.countSourceRows();
    let rowCount = 0;
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id) rowCount++;
    }
    return { found: rowCount > 0, rowCount };
  });

  expect(
    osResult.found,
    `OperatingSystem tab has no data rows — ` +
    `reason: ${osResult.reason ?? '?'} — smallest-enum-first routing may be broken`
  ).toBe(true);

  // ── 11c. Assert Algorithm tab has data rows ─────────────────────────────────
  // AlgorithmMenu (166 entries) is smaller than SoftwareMenu (550 entries) so
  // algorithms must route to Algorithm, not to Software.
  const algResult = await popup.evaluate(() => {
    const dhs = window._appContext?.dhs ?? {};
    const dh = Object.values(dhs).find((d) => d.container_name === 'Algorithm');
    if (!dh?.hot) return { found: false, reason: 'Algorithm DH not found' };
    const ontIdColIdx = dh.slot_name_to_column?.['ontology_id'] ?? -1;
    if (ontIdColIdx < 0) return { found: false, reason: 'no ontology_id column' };
    const count = dh.hot.countSourceRows();
    let rowCount = 0;
    for (let r = 1; r < count; r++) {
      const id = String(dh.hot.getSourceDataAtCell(r, ontIdColIdx) ?? '').trim();
      if (id) rowCount++;
    }
    return { found: rowCount > 0, rowCount };
  });

  expect(
    algResult.found,
    `Algorithm tab has no data rows — ` +
    `reason: ${algResult.reason ?? '?'} — smallest-enum-first routing may be broken`
  ).toBe(true);
});
