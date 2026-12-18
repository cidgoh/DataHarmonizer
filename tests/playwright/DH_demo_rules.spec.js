/* Tests for DataHarmonizer rule validation and date-constraint behaviour using
 * the DemoSchema / DemoClass template (tests/playwright/fixtures/demo_schema.yaml).
 *
 * All 21 test scenarios load in a SINGLE browser invocation.  The beforeAll
 * hook populates 21 HOT rows via hot.loadData() — which bypasses the
 * beforeChange hook and stores data cleanly — runs dh.validate() once, and
 * stores the resulting invalid_cells map in `sharedResult`.  Individual tests
 * assert against specific rows of that map without any further browser I/O.
 *
 * Running the tests
 * ─────────────────
 *   Normal headless run:
 *     npx playwright test tests/playwright/DH_demo_rules.spec.js
 *
 *   Headed visual run (500 ms pause per test):
 *     HEADED=1 PWSLOW=500 npx playwright test tests/playwright/DH_demo_rules.spec.js
 *
 *   Headed interactive run (pauses at each cell for screenshot — click Resume or F8):
 *     HEADED=1 PWPAUSE=1 npx playwright test tests/playwright/DH_demo_rules.spec.js
 *
 *   In headed mode the browser stays open for the full run.  All 27 test rows
 *   are loaded into the grid at once, so cells from the error-scenario rows
 *   (rows 0, 3, 6, 10, 11, 15, 18, 24, 25, 26) appear red throughout — this
 *   is correct and expected, not stray failures.  Each test selects and
 *   scrolls to its specific cell so you can follow which scenario is being
 *   examined.  Tests are ordered passes-first within each rule group so the
 *   run ends on a confirmed-red cell, leaving no ambiguity that the final
 *   rule fired.
 *
 * Row layout (see R constant below):
 *   0-2   Rule 1a: Serum → volume_ml required
 *   3-5   Rule 1b: Serum → temperature_c ABSENT
 *   6-9   Rule 2:  Critical → temperature_c ≤ −20
 *   10-14 Rule 3:  Hospital → hazard_level in HighHazardMenu
 *   15-17 Todos:   analysis_date ≥ collection_date
 *   18-20 {today}: collection_date must not be in the future
 *   21-26 Rule 4:  is_pregnant → due_date required (else absent) — elseconditions
 *
 * The demo schema covers four ClassRule use-cases and two date-constraint
 * mechanisms:
 *
 *   Rule 1 — menu → required / forbidden
 *     sample_type == "Serum"  →  volume_ml required; temperature_c ABSENT
 *
 *   Rule 2 — menu → numeric constraint
 *     hazard_level == "Critical"  →  temperature_c maximum_value: -20
 *
 *   Rule 3 — menu → enum restriction on another field
 *     location_code == "Hospital"  →  hazard_level in HighHazardMenu (High|Critical)
 *
 *   Rule 4 — elseconditions (bifurcated postcondition/elsecondition)
 *     is_pregnant == "yes"  →  due_date required          (postcondition)
 *     is_pregnant != "yes"  →  due_date must be absent    (elsecondition)
 *     Note: the LinkML spec spells this `inapplicable: true`; DH uses
 *     `value_presence: ABSENT` as the supported equivalent.
 *
 *   Date todos — cross-field constraint (DH extension via todos)
 *     analysis_date >= collection_date  (todos: ">={collection_date}")
 *
 *   maximum_value: "{today}" — direct date upper bound
 *     collection_date must not be in the future
 *
 * Schema loading strategy
 * ───────────────────────
 * The demo schema lives in tests/playwright/fixtures/demo_schema.yaml — a
 * test fixture, not a production template.  It is read from disk by Node.js
 * at test startup and injected into the browser via sessionStorage using the
 * `?demo=` URL parameter.  Template.create() receives it as a forced_schema,
 * so the webpack dev server never needs to serve it and no build step is
 * required when the YAML is changed.
 *
 * Standard LinkML types must be declared explicitly in the test schema
 * ────────────────────────────────────────────────────────────────────
 * DataHarmonizer does NOT resolve `imports: linkml:types` at runtime.  Any
 * standard LinkML type whose URI the validator needs — for numeric range checks
 * (minimum_value / maximum_value), date parsing, or cross-field date
 * comparisons — must appear in the schema's own `types:` section with the
 * correct `uri`.  Without the type entry, Validator.js silently skips the
 * constraint (the check is guarded by `if (slotType)`).
 *
 * Types required by this fixture (see demo_schema.yaml `types:` section):
 *   integer  uri: xsd:integer   — temperature_c range check (maximum_value: -20)
 *   decimal  uri: xsd:decimal   — volume_ml range check (minimum_value: 0)
 *   date     uri: xsd:date      — {today} upper bound and cross-field date todos
 *
 * Rule preconditions with equals_string also need value_presence: PRESENT
 * ────────────────────────────────────────────────────────────────────────
 * The validator's absent-value early-return (Validator.js, inside validate())
 * returns undefined (no error) for any empty cell before the equals_string
 * check is reached.  An empty precondition field therefore "passes" and fires
 * the postconditions on unrelated rows.  Add `value_presence: PRESENT` to
 * every precondition slot_condition that uses equals_string to ensure the
 * rule does not fire when the trigger field is blank.
 */

import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { parse as parseYaml } from 'yaml';

// ── Schema fixture ────────────────────────────────────────────────────────────

const DEMO_SCHEMA_PATH = path.resolve('tests/playwright/fixtures/demo_schema.yaml');
const demoSchema = parseYaml(readFileSync(DEMO_SCHEMA_PATH, 'utf-8'));

// ── Row index constants ───────────────────────────────────────────────────────

/**
 * Symbolic names mapping each test scenario to its HOT physical row index.
 * These must match the order of the `rows` array inside the beforeAll evaluate.
 */
const R = {
  // Rule 1a: Serum → volume_ml required
  SERUM_NO_VOL:   0,  // Serum, no volume       → volume_ml required
  SERUM_VOL:      1,  // Serum, volume present   → no error
  TISSUE_NO_VOL:  2,  // Tissue, no volume       → no error (rule doesn't fire)

  // Rule 1b: Serum → temperature_c ABSENT
  SERUM_TEMP:     3,  // Serum + volume + temp present → absent error
  SERUM_NO_TEMP:  4,  // Serum + volume, no temp       → ok
  TISSUE_TEMP:    5,  // Tissue + temp present          → no error (rule doesn't fire)

  // Rule 2: Critical → temperature_c ≤ −20
  CRIT_HIGH:      6,  // Critical + temp = -10   → error (above maximum)
  CRIT_AT:        7,  // Critical + temp = -20   → ok (at limit)
  CRIT_LOW:       8,  // Critical + temp = -80   → ok (below limit)
  LOW_WARM:       9,  // Low      + temp =  25   → ok (rule doesn't fire)

  // Rule 3: Hospital → hazard_level in HighHazardMenu (High|Critical)
  HOSP_LOW:      10,  // Hospital + Low           → not allowed
  HOSP_MED:      11,  // Hospital + Medium        → not allowed
  HOSP_HIGH:     12,  // Hospital + High          → ok
  HOSP_CRIT:     13,  // Hospital + Critical      → ok
  FIELD_LOW:     14,  // Field    + Low           → ok (rule doesn't fire)

  // Todos: analysis_date ≥ collection_date
  ANA_BEFORE:    15,  // analysis before collection → error
  ANA_SAME:      16,  // analysis == collection     → ok
  ANA_AFTER:     17,  // analysis after collection  → ok

  // maximum_value: "{today}" — collection_date must not be future
  COL_FUTURE:    18,  // future date  → error
  COL_TODAY:     19,  // today        → ok
  COL_PAST:      20,  // past date    → ok

  // Rule 4: elseconditions — is_pregnant == "yes" → due_date required
  //                          otherwise             → due_date must be absent
  PREG_YES_DATE:     21,  // is_pregnant=yes,   due_date present → no error (postcond met)
  PREG_NO_NODATE:    22,  // is_pregnant=no,    due_date absent  → no error (elsecond met)
  PREG_BLANK_NODATE: 23,  // is_pregnant=blank, due_date absent  → no error (elsecond met)
  PREG_YES_NODATE:   24,  // is_pregnant=yes,   due_date absent  → error (postcond: required)
  PREG_NO_DATE:      25,  // is_pregnant=no,    due_date present → error (elsecond: absent)
  PREG_BLANK_DATE:   26,  // is_pregnant=blank, due_date present → error (elsecond: absent)
};

// ── Shared state (populated once in beforeAll, kept for visual peek) ──────────

/** Validation result populated by beforeAll; read by every test assertion. */
let sharedResult = null; // { invalid_cells, slot_names }

/**
 * The page is kept open (not closed in beforeAll) so that peekAtRow() can
 * interact with it during each test when PWSLOW is set.  Closed in afterAll.
 */
let sharedPage = null;

/**
 * Return the validation error message for `slotName` on `row` in the
 * sharedResult, or undefined if that cell is valid.
 *
 * JSON serialisation of invalid_cells may convert numeric row/col keys to
 * strings; both representations are checked.
 */
function errorAt(slotName, row) {
  if (!sharedResult) throw new Error('sharedResult not populated — beforeAll failed?');
  const col = sharedResult.slot_names.indexOf(slotName);
  if (col < 0) throw new Error(`slot "${slotName}" not found in slot_names`);
  const rowData = sharedResult.invalid_cells[row]
                ?? sharedResult.invalid_cells[String(row)]
                ?? {};
  return rowData[col] ?? rowData[String(col)];
}

/**
 * Scroll the HOT grid to `slotName`'s cell on `rowIndex` and select it,
 * then pause for PWSLOW ms so the user can observe which cell is being
 * checked and its validation state (red = invalid, plain = valid).
 *
 * Note: page.evaluate() is not a Playwright "slow action" so slowMo does
 * not apply to it automatically.  The explicit waitForTimeout() is what
 * creates the per-test pause in headed runs.
 *
 * No-op when PWSLOW is not set, so headless runs pay no cost.
 */
async function peekAtRow(rowIndex, slotName) {
  if (!sharedPage || (!process.env.PWSLOW && !process.env.PWPAUSE)) return;
  await sharedPage.evaluate(
    ({ row, slot }) => {
      const dh  = window._appContext.dhs.DemoClass;
      const col = dh.slot_names.indexOf(slot);
      if (col >= 0) dh.hot.selectCell(row, col);
    },
    { row: rowIndex, slot: slotName }
  );
  if (process.env.PWPAUSE) {
    // Opens the Playwright Inspector and pauses until the user clicks Resume
    // or presses F8 — useful for taking screenshots at each step.
    await sharedPage.pause();
  } else {
    await sharedPage.waitForTimeout(Number(process.env.PWSLOW));
  }
}

// ── Single-browser describe block ─────────────────────────────────────────────

test.describe('DemoClass rules and date constraints', () => {

  /**
   * Load the app once, populate 21 HOT rows via hot.loadData() (bypasses the
   * beforeChange hook so data is stored cleanly), run dh.validate() across all
   * rows, and store results in sharedResult.  The page is kept open for the
   * visual peekAtRow() calls during individual tests.
   */
  test.beforeAll(async ({ browser }) => {
    sharedPage = await browser.newPage();

    // Inject schema before navigation so web/index.js finds it in sessionStorage.
    await sharedPage.addInitScript(({ schema }) => {
      sessionStorage.setItem('dh_demo_demo_rules', JSON.stringify(schema));
    }, { schema: demoSchema });

    await sharedPage.goto('/?demo=demo_rules');
    await sharedPage.waitForSelector('.dhg-scroll', { timeout: 15_000 });
    await sharedPage.waitForFunction(
      () => window._appContext?.dhs?.DemoClass?.slot_names?.includes?.('sample_type'),
      { timeout: 15_000 }
    );

    sharedResult = await sharedPage.evaluate(async () => {
      const dh    = window._appContext.dhs.DemoClass;
      const hot   = dh.hot;
      const slots = dh.slot_names;
      // slots order: ['sample_type','volume_ml','temperature_c',
      //               'hazard_level','location_code','collection_date','analysis_date']

      // Compute today / next-year strings inside the browser using LOCAL date
      // components (not toISOString(), which returns the UTC date).
      // date-fns.parse('yyyy-MM-dd') creates a Date at local midnight, so the
      // comparison with `{today}` = new Date() must use the same local reference.
      const localDateStr = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      };
      const today = localDateStr(new Date());
      const future = (() => {
        const d = new Date();
        d.setFullYear(d.getFullYear() + 1);
        return localDateStr(d);
      })();

      /** Build a full-width row (all columns null) with named slot overrides. */
      function makeRow(vals) {
        const row = new Array(slots.length).fill(null);
        for (const [name, val] of Object.entries(vals)) {
          const c = slots.indexOf(name);
          if (c >= 0) row[c] = val;
        }
        return row;
      }

      // 21 rows — one per test scenario.  Order must match the R constants above.
      const rows = [
        // Rule 1a: Serum → volume_ml required
        /* R.SERUM_NO_VOL  =  0 */ makeRow({ sample_type: 'Serum' }),
        /* R.SERUM_VOL     =  1 */ makeRow({ sample_type: 'Serum', volume_ml: '5.5' }),
        /* R.TISSUE_NO_VOL =  2 */ makeRow({ sample_type: 'Tissue' }),

        // Rule 1b: Serum → temperature_c ABSENT
        /* R.SERUM_TEMP    =  3 */ makeRow({ sample_type: 'Serum', volume_ml: '5.5', temperature_c: '20' }),
        /* R.SERUM_NO_TEMP =  4 */ makeRow({ sample_type: 'Serum', volume_ml: '5.5' }),
        /* R.TISSUE_TEMP   =  5 */ makeRow({ sample_type: 'Tissue', temperature_c: '20' }),

        // Rule 2: Critical → temperature_c ≤ −20
        /* R.CRIT_HIGH     =  6 */ makeRow({ hazard_level: 'Critical', temperature_c: '-10' }),
        /* R.CRIT_AT       =  7 */ makeRow({ hazard_level: 'Critical', temperature_c: '-20' }),
        /* R.CRIT_LOW      =  8 */ makeRow({ hazard_level: 'Critical', temperature_c: '-80' }),
        /* R.LOW_WARM      =  9 */ makeRow({ hazard_level: 'Low',      temperature_c:  '25' }),

        // Rule 3: Hospital → hazard_level in HighHazardMenu
        /* R.HOSP_LOW      = 10 */ makeRow({ location_code: 'Hospital', hazard_level: 'Low' }),
        /* R.HOSP_MED      = 11 */ makeRow({ location_code: 'Hospital', hazard_level: 'Medium' }),
        /* R.HOSP_HIGH     = 12 */ makeRow({ location_code: 'Hospital', hazard_level: 'High' }),
        /* R.HOSP_CRIT     = 13 */ makeRow({ location_code: 'Hospital', hazard_level: 'Critical' }),
        /* R.FIELD_LOW     = 14 */ makeRow({ location_code: 'Field',    hazard_level: 'Low' }),

        // Todos: analysis_date ≥ collection_date
        /* R.ANA_BEFORE    = 15 */ makeRow({ collection_date: '2024-06-01', analysis_date: '2024-05-15' }),
        /* R.ANA_SAME      = 16 */ makeRow({ collection_date: '2024-06-01', analysis_date: '2024-06-01' }),
        /* R.ANA_AFTER     = 17 */ makeRow({ collection_date: '2024-06-01', analysis_date: '2024-06-15' }),

        // maximum_value: "{today}" — collection_date must not be future
        /* R.COL_FUTURE    = 18 */ makeRow({ collection_date: future }),
        /* R.COL_TODAY     = 19 */ makeRow({ collection_date: today }),
        /* R.COL_PAST      = 20 */ makeRow({ collection_date: '2020-01-01' }),

        // Rule 4: elseconditions — is_pregnant → due_date required / absent
        /* R.PREG_YES_DATE     = 21 */ makeRow({ is_pregnant: 'yes', due_date: '2025-09-01' }),
        /* R.PREG_NO_NODATE    = 22 */ makeRow({ is_pregnant: 'no' }),
        /* R.PREG_BLANK_NODATE = 23 */ makeRow({}),
        /* R.PREG_YES_NODATE   = 24 */ makeRow({ is_pregnant: 'yes' }),
        /* R.PREG_NO_DATE      = 25 */ makeRow({ is_pregnant: 'no',  due_date: '2025-09-01' }),
        /* R.PREG_BLANK_DATE   = 26 */ makeRow({ due_date: '2025-09-01' }),
      ];

      // loadData() replaces the data source synchronously and bypasses
      // beforeChange, so values are stored exactly as supplied.
      hot.loadData(rows);

      // Full validation across all rows — populates dh.invalid_cells.
      await dh.validate();

      return {
        invalid_cells: dh.invalid_cells,
        slot_names:    dh.slot_names,
      };
    });
    // Page stays open — peekAtRow() uses it during individual tests.
  });

  test.afterAll(async () => {
    await sharedPage?.close();
    sharedPage = null;
  });

  // Within each group: "rule does not fire" (passes) cases come first so the
  // browser ends on a correctly-flagged error cell, confirming the rule fires.

  // ── Rule 1a: Serum → volume_ml required ────────────────────────────────────

  test('Rule 1a: Non-Serum sample — volume_ml is not required', async () => {
    await peekAtRow(R.TISSUE_NO_VOL, 'volume_ml');
    expect(errorAt('volume_ml', R.TISSUE_NO_VOL)).toBeUndefined();
  });

  test('Rule 1a: Serum sample — volume_ml present clears the required error', async () => {
    await peekAtRow(R.SERUM_VOL, 'volume_ml');
    expect(errorAt('volume_ml', R.SERUM_VOL)).toBeUndefined();
  });

  test('Rule 1a: Serum sample — missing volume_ml is flagged as required', async () => {
    await peekAtRow(R.SERUM_NO_VOL, 'volume_ml');
    expect(errorAt('volume_ml', R.SERUM_NO_VOL)).toBe('This field is required');
  });

  // ── Rule 1b: Serum → temperature_c ABSENT ──────────────────────────────────

  test('Rule 1b: Non-Serum sample — temperature_c present does not raise absent error', async () => {
    await peekAtRow(R.TISSUE_TEMP, 'temperature_c');
    expect(errorAt('temperature_c', R.TISSUE_TEMP)).toBeUndefined();
  });

  test('Rule 1b: Serum sample — empty temperature_c passes the ABSENT check', async () => {
    await peekAtRow(R.SERUM_NO_TEMP, 'temperature_c');
    expect(errorAt('temperature_c', R.SERUM_NO_TEMP)).toBeUndefined();
  });

  test('Rule 1b: Serum sample — temperature_c present is flagged as absent', async () => {
    await peekAtRow(R.SERUM_TEMP, 'temperature_c');
    expect(errorAt('temperature_c', R.SERUM_TEMP)).toBe('Value is not absent');
  });

  // ── Rule 2: Critical hazard → temperature_c ≤ −20 ──────────────────────────

  test('Rule 2: Non-Critical hazard — temperature_c constraint does not apply', async () => {
    await peekAtRow(R.LOW_WARM, 'temperature_c');
    expect(errorAt('temperature_c', R.LOW_WARM)).toBeUndefined();
  });

  test('Rule 2: Critical hazard — temperature_c below −20 passes', async () => {
    await peekAtRow(R.CRIT_LOW, 'temperature_c');
    expect(errorAt('temperature_c', R.CRIT_LOW)).toBeUndefined();
  });

  test('Rule 2: Critical hazard — temperature_c at −20 passes', async () => {
    await peekAtRow(R.CRIT_AT, 'temperature_c');
    expect(errorAt('temperature_c', R.CRIT_AT)).toBeUndefined();
  });

  test('Rule 2: Critical hazard — temperature_c above −20 flagged', async () => {
    await peekAtRow(R.CRIT_HIGH, 'temperature_c');
    expect(errorAt('temperature_c', R.CRIT_HIGH)).toBe('Value is greater than maximum value');
  });

  // ── Rule 3: Hospital → hazard_level in HighHazardMenu ──────────────────────

  test('Rule 3: Field location — Low hazard passes (rule does not fire)', async () => {
    await peekAtRow(R.FIELD_LOW, 'hazard_level');
    expect(errorAt('hazard_level', R.FIELD_LOW)).toBeUndefined();
  });

  test('Rule 3: Hospital location — Critical hazard passes', async () => {
    await peekAtRow(R.HOSP_CRIT, 'hazard_level');
    expect(errorAt('hazard_level', R.HOSP_CRIT)).toBeUndefined();
  });

  test('Rule 3: Hospital location — High hazard passes', async () => {
    await peekAtRow(R.HOSP_HIGH, 'hazard_level');
    expect(errorAt('hazard_level', R.HOSP_HIGH)).toBeUndefined();
  });

  test('Rule 3: Hospital location — Low hazard is not allowed', async () => {
    await peekAtRow(R.HOSP_LOW, 'hazard_level');
    expect(errorAt('hazard_level', R.HOSP_LOW)).toBeTruthy();
  });

  test('Rule 3: Hospital location — Medium hazard is not allowed', async () => {
    await peekAtRow(R.HOSP_MED, 'hazard_level');
    expect(errorAt('hazard_level', R.HOSP_MED)).toBeTruthy();
  });

  // ── Todos: analysis_date ≥ collection_date ──────────────────────────────────

  test('Todos: analysis_date after collection_date passes', async () => {
    await peekAtRow(R.ANA_AFTER, 'analysis_date');
    expect(errorAt('analysis_date', R.ANA_AFTER)).toBeUndefined();
  });

  test('Todos: analysis_date equal to collection_date passes', async () => {
    await peekAtRow(R.ANA_SAME, 'analysis_date');
    expect(errorAt('analysis_date', R.ANA_SAME)).toBeUndefined();
  });

  test('Todos: analysis_date before collection_date is flagged', async () => {
    await peekAtRow(R.ANA_BEFORE, 'analysis_date');
    expect(errorAt('analysis_date', R.ANA_BEFORE)).toBeTruthy();
  });

  // ── maximum_value: "{today}" — collection_date must not be future ───────────

  test('maximum_value {today}: past collection_date passes', async () => {
    await peekAtRow(R.COL_PAST, 'collection_date');
    expect(errorAt('collection_date', R.COL_PAST)).toBeUndefined();
  });

  test('maximum_value {today}: today collection_date passes', async () => {
    await peekAtRow(R.COL_TODAY, 'collection_date');
    expect(errorAt('collection_date', R.COL_TODAY)).toBeUndefined();
  });

  test('maximum_value {today}: future collection_date is flagged', async () => {
    await peekAtRow(R.COL_FUTURE, 'collection_date');
    expect(errorAt('collection_date', R.COL_FUTURE)).toBeTruthy();
  });

  // ── Rule 4: elseconditions — is_pregnant → due_date required / absent ───────
  // Passes (rule fires correctly in both branches):

  test('Rule 4 postcond: is_pregnant yes + due_date present — no error', async () => {
    await peekAtRow(R.PREG_YES_DATE, 'due_date');
    expect(errorAt('due_date', R.PREG_YES_DATE)).toBeUndefined();
  });

  test('Rule 4 elsecond: is_pregnant no + due_date absent — no error', async () => {
    await peekAtRow(R.PREG_NO_NODATE, 'due_date');
    expect(errorAt('due_date', R.PREG_NO_NODATE)).toBeUndefined();
  });

  test('Rule 4 elsecond: is_pregnant blank + due_date absent — no error (elsecond fires when precond not met)', async () => {
    await peekAtRow(R.PREG_BLANK_NODATE, 'due_date');
    expect(errorAt('due_date', R.PREG_BLANK_NODATE)).toBeUndefined();
  });

  // Errors (rule detects violations in both branches):

  test('Rule 4 postcond: is_pregnant yes + due_date absent — flagged as required', async () => {
    await peekAtRow(R.PREG_YES_NODATE, 'due_date');
    expect(errorAt('due_date', R.PREG_YES_NODATE)).toBe('This field is required');
  });

  test('Rule 4 elsecond: is_pregnant no + due_date present — flagged as absent', async () => {
    await peekAtRow(R.PREG_NO_DATE, 'due_date');
    expect(errorAt('due_date', R.PREG_NO_DATE)).toBe('Value is not absent');
  });

  test('Rule 4 elsecond: is_pregnant blank + due_date present — flagged as absent', async () => {
    await peekAtRow(R.PREG_BLANK_DATE, 'due_date');
    expect(errorAt('due_date', R.PREG_BLANK_DATE)).toBe('Value is not absent');
  });

});
