# DataHarmonizer — Playwright Test Suite

End-to-end browser tests covering the main DataHarmonizer (DH) data-entry app and the
Schema Builder.  All tests run against the local Vite dev server (`yarn dev`, port 8080), which
Playwright starts itself, or reuses if one is already running on that port.

---

## Running the tests

```bash
# One-time setup: download Playwright's browser
npx playwright install chromium

# All tests (headless)
yarn test:playwright

# Another port, if 8080 is taken by something else
PW_PORT=8090 yarn test:playwright

# Single spec file (headless)
npx playwright test tests/playwright/DH_demo_rules.spec.js

# Headed, 600 ms pause per test step
HEADED=1 PWSLOW=600 npx playwright test tests/playwright/DH_demo_rules.spec.js

# Headed, pause-per-step with Playwright Inspector (press F8 or click Resume to advance)
HEADED=1 PWPAUSE=1 npx playwright test tests/playwright/DH_demo_rules.spec.js
```

`PWSLOW` and `PWPAUSE` are only used by specs that call `peekAtRow()`; other specs
ignore them.

---

## Test files

### DataHarmonizer main app

| File | Tests | What it covers |
|------|------:|----------------|
| `DH_cancogen_main_app.spec.js` | 3 | Loads the CanCOGeN COVID-19 template; exercises data entry, cell edits, French localisation, and column search |
| `oca-template-main-app.spec.js` | 3 | Loads an OCA bundle as a template; multivalued field entry, enum selection, full validation, JSON save, French overlay verification |
| `DH_demo_rules.spec.js` | **27** | Validator rule engine and date constraints (see detail below) |

#### `DH_demo_rules.spec.js` — rule and constraint coverage (27 tests)

All 27 scenarios load in a **single browser invocation** via `hot.loadData()`.
`dh.validate()` runs once; each test asserts against the resulting `invalid_cells` map.

| Group | Tests | Functionality |
|-------|------:|---------------|
| Rule 1a — menu → required | 3 | `sample_type == "Serum"` makes `volume_ml` required |
| Rule 1b — menu → forbidden | 3 | `sample_type == "Serum"` makes `temperature_c` absent |
| Rule 2 — menu → numeric range | 4 | `hazard_level == "Critical"` enforces `temperature_c ≤ −20` |
| Rule 3 — menu → enum restriction | 5 | `location_code == "Hospital"` restricts `hazard_level` to `HighHazardMenu` |
| Date `todos` — cross-field | 3 | `analysis_date >= collection_date` via `todos: ">={collection_date}"` |
| `maximum_value: "{today}"` | 3 | `collection_date` must not be in the future |
| Rule 4 — `elseconditions` | **6** | `is_pregnant == "yes"` → `due_date` required (postcondition); otherwise `due_date` must be absent (elsecondition); blank-trigger case also covered |

---

### Schema Builder — CRUD operations

One `test()` per atomic operation; each test performs ~3–8 simulated user actions
(clicks, keyboard input, row selection, save).

| File | Tests | What it covers |
|------|------:|----------------|
| `SCHEMA_schema_crud_test.spec.js` | 11 | Schema, Prefix, Setting, and Extension row create / update / delete; Prefix cascade delete |
| `SCHEMA_class_crud_test.spec.js` | 10 | Class and UniqueKey row CRUD; UniqueKey cascade delete |
| `SCHEMA_slot_crud_test.spec.js` | 11 | Slot and ClassSlot row CRUD; split-view layout; cascade delete scenarios |
| `SCHEMA_enum_split_layout.spec.js` | 10 | Enum and PermissibleValue split-view CRUD; cascade delete flows |

---

### Schema Builder — field editing and advanced slot features

| File | Tests | What it covers |
|------|------:|----------------|
| `SCHEMA_add_edit_field_modal.spec.js` | 18 | Field Key Modal: expert-mode gates, collision detection, rank-aware insertion, slot_usage ↔ attribute type conversion, orphan validation |
| `SCHEMA_slot_group_rerank.spec.js` | 1 | Re-ranking logic when a field's section (slot_group) is changed; rank contiguity and section-end placement |
| `SCHEMA_grdi_slot_features.spec.js` | 2 | Expert-mode guards on GRDI schema; multiselect editor for `examples` column; `unique_key_slots` dropdown filtering |

---

### Schema Builder — end-to-end UX workflow tasks

Each file is a single multi-step `test()` simulating a realistic schema-authoring
session (~10–40 user actions per test).

| File | Simulated workflow |
|------|--------------------|
| `SCHEMA_editor_create_save.spec.js` | Create a fresh two-table schema from scratch; handle cascade dialogs; verify keypress patterns on Schema tab |
| `SCHEMA_UX_task_1_covid19.spec.js` | Edit CanCOGeN: change field requirements, remove rows, add a field via modal, assign section, save and diff YAML |
| `SCHEMA_UX_task_2_covid19.spec.js` | Edit GRDI 1M schema: make `sample_collector_sample_id` in GRDIIsolate table recommended |
| `SCHEMA_UX_task_3_influenza.spec.js` | Influenza schema translation: add locales, create French translations for fields and enums, save YAML |
| `SCHEMA_UX_Task_4_covid19.spec.js` | Multi-schema workflow: create schema, add tables and fields, load a second schema, copy fields with dependency tracking |
| `SCHEMA_UX_Task_5_create_1m.spec.js` | GRDI-pattern two-table schema (Samples/Isolates): schema-level slots, table fields, foreign-key references, range assignment via multiselect |
| `SCHEMA_cancogen_translation.spec.js` | CanCOGeN translation: add French translations for slot_usage fields and enums; verify saved YAML |

---

## Fixture files

| File | Used by |
|------|---------|
| `fixtures/demo_schema.yaml` | `DH_demo_rules.spec.js` — injected via `sessionStorage` before page load; never served by webpack |
| `tmp/cancogen_test.yaml` | SCHEMA UX task specs — written/read during save-and-reload workflows |
| `tmp/influenza_test.yaml` | `SCHEMA_UX_task_3_influenza.spec.js` |

---

## Utilities

| File | Purpose |
|------|---------|
| `playwright_utils.js` | Shared helpers (cell selection, wait-for-HOT, row-count assertions) used across SCHEMA specs |
| `run_tests_headed.py` | Python helper script for running specs in headed mode from the command line |
