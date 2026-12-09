# DataHarmonizer Developer Notes

Technical reference for developers working on the DataHarmonizer codebase.

---

## Schema Induction (`schema_induction.js`)

### Objective

DataHarmonizer v1.x was never able to read LinkML schemas directly, but instead used a command line tool containing a LinkML SchemaView() python function to compile a "raw" schema.yaml file into schema.json view, one that could be loaded into the DataHarmonizer static website.

DataHarmonizer 2.0 does away with the above step, enabling LinkML schemas to be read directly (with a few format requirements). To do this we have to convert LinkML's SchemaView() function into an equivalent javascript transformation. The `lib/utils/schema_induction.js` script performs this resolution in the browser at schema-load time, so schema.json is no longer needed, and may be deprecated into the future.

### Entry points

| Function | When used |
|----------|-----------|
| `fetchAndProcessYaml(url)` | Async. Called for HTTP/HTTPS loads (dev server, production). Fetches the YAML, resolves imports by fetching sibling files, induces all classes. |
| `processYamlSchema(yamlText)` | Sync. Called when a schema file is uploaded via "Load Template" or when the bundled YAML text is used in `file://` mode. Handles only `linkml:types` imports (no fetch is available). |

Both functions produce the same structure: a fully-induced schema object with `schema.classes[name].attributes` populated for every class.

### Processing pipeline

#### Step 1 — Parse YAML

The raw YAML text is parsed into a plain JavaScript object using the `yaml` npm library. The result reflects the file as written — global `slots`, per-class `slot_usage`, and `is_a` chains are all separate.

#### Step 2 — Resolve imports (`resolveImports`)

`schema.imports[]` is walked in order. Two kinds of import are handled:

- **`linkml:types`** — a built-in map of all standard LinkML scalar types (`string`, `integer`, `boolean`, `date`, `uri`, etc.) is merged into `schema.types` non-destructively; schema-defined types are never overwritten.
- **Relative YAML paths** — the file is fetched from the same directory as the parent schema, parsed, and recursively resolved. Its `slots`, `enums`, `types`, `prefixes`, `subsets`, and `classes` sections are merged into the main schema non-destructively. This is the mechanism by which a shared base YAML file can supply global slot definitions to a schema that imports it.

#### Step 3 — Induce classes (`induceAllClasses` / `induceClass`)

For every class that has a `slots` list or a direct `attributes` block, `induceClass` is called. It walks the `is_a` inheritance chain **from the root ancestor down to the target class**, accumulating a merged `attributes` dict in two sub-steps per ancestor:

**a. Slots list → global definition merged with slot_usage**

The class's `slots: [...]` is a **list of names** of slots that the class reuses from the top-level `schema.slots` dictionary. For each name in this list, the induction performs a three-way spread merge:

```
accumulated[slotName] = {
  ...accumulated[slotName],      // any definition already built up from is_a ancestors
  ...schema.slots[slotName],     // full global slot definition: range, annotations,
                                 // required, pattern, examples, foreign_key, etc.
  ...cls.slot_usage[slotName],   // class-specific overrides: rank, title, required,
                                 // description, slot_group, pattern, etc.
}
```

The global `schema.slots` entry is the authoritative source for all properties shared across every class that references that slot — including `annotations` such as `foreign_key`. The `slot_usage` layer adds or overwrites individual scalar properties for this class's context (display rank, column title, required flag, validation pattern, etc.) without altering the shared global definition.

Note: because `slot_usage` is merged via object spread, if it supplies an `annotations` object, that object **replaces** the global slot's `annotations` entirely for this class — it does not deep-merge individual annotation entries. A `slot_usage` that needs to add a new annotation while preserving existing ones must repeat all annotations explicitly.

**b. Direct attributes overlay**

After all `slots` entries have been processed, any fields defined directly in the class's `attributes: {}` block are spread on top of whatever `accumulated` already holds for that name:

```
accumulated[attrName] = {
  ...accumulated[attrName],   // result from the slots pass (if the name appeared there)
  ...attrDef,                 // the inline attribute definition
}
```

Direct `attributes` entries are **not sourced from the global `slots` dictionary** — they carry precisely the properties written in the class definition and nothing more.

**c. Name guarantee**

After each merge step, if the resulting entry lacks a `name` field, the slot/attribute key name is written in.

#### Step 4 — Replace class attributes

`schema.classes[className].attributes` is replaced with the fully-resolved dict produced by the above steps. The original `slots` list and `slot_usage` entries remain in place (they are used by the Schema Builder's own display and save logic), but the DH runtime reads only from `attributes` when building column definitions, validation rules, and picklists.

### Design principles

- **`slots:`** is a list of names pointing into the top-level `schema.slots` dictionary. Adding a slot name here brings in all global properties for that slot, including any `annotations` (such as `foreign_key`). The order of names in this list controls the order in which slots are accumulated.
- **`slot_usage:`** is an override layer applied on top of the global definition for a specific class. It can add new properties or overwrite scalar values but, because the merge uses a shallow object spread, it cannot selectively extend a nested object (such as `annotations`) without replacing it entirely.
- **`attributes:`** is a standalone definition layer merged last. Properties written here are not sourced from `schema.slots`, so they carry none of the global slot's annotations. This layer is used for slots that are intrinsic to a single class and not shared across the schema.

---

## CRUD Operations (`AppContext.js`)

DataHarmonizer's 1-to-many mode links multiple Handsontable tabs in a parent–child hierarchy driven by foreign-key annotations in the schema. `AppContext.js` implements all CRUD coordination across those tabs.

### Relation map (`crudGetRelations`)

At load time, `crudGetRelations(schema)` walks every class's `attributes` and looks for slots annotated with `foreign_key: OtherClass.slot_name`. For each such slot it builds a symmetric entry in `this.relations`:

```
relations[childClass].parent[parentClass][childSlot]  = parentSlot
relations[childClass].dependent_slots[childSlot]      = { foreign_class, foreign_slot }
relations[parentClass].child[childClass][parentSlot]  = childSlot
relations[parentClass].target_slots[parentSlot][childClass] = childSlot
```

`relations[cls].dependents` is then populated by `crudGetDependents`, which walks the child graph breadth-first to collect every transitive descendant of a class.

### Dependent-row state (`dependent_rows`)

`this.dependent_rows` is a `Map` keyed by class name. Each entry records the current cascade context for that class:

| Field | Meaning |
|-------|---------|
| `fkey_vals` | Foreign-key slot values used to filter this class's rows |
| `fkey_status` | 0 = unsatisfied, 1 = partial, 2 = no FKs, 3 = fully satisfied |
| `key_vals` | The class's own key slot values (used by children as their FK values) |
| `key_changed_vals` | Which key slots are changing and to what new value |

### Refreshing tab display (`refreshTabDisplay`)

Called whenever the user selects a row in any tab. It calls `crudGetDependentRows` to recompute `dependent_rows` for the selected class and all its descendants, then:

- Calls `setDHTabStatus` on each descendant — enabling or disabling the tab based on `fkey_status`.
- Calls `tabFilter` on each descendant — hiding rows whose FK values do not match the cascade context.

`tabFilter` uses Handsontable's HiddenRows plugin so that hidden rows remain in the source data and are not deleted.

The Display dropdown menu (toolbar `#display-dropdown-btn-group`) currently exposes two levels of row filtering that compose on top of `tabFilter`:

| Control | Scope | Mechanism |
|---------|-------|-----------|
| Main type radio ("All records" / "Record(s) by selected key") | All tabs | Switches `tabFilter` between an empty key filter (show all) and the FK-driven filter |
| "Fields, by type" checkboxes | Schema Builder Field/Slot tab only | `AppContext.applySlotTypeFilter()` hides rows whose `slot_type` column value is not in the checked set, composing additively with the HiddenRows state left by `tabFilter` |

**Future direction:** In the future each tab in a multi-table template could contribute its own section of additional filter controls to the Display menu — shown only when that tab is active and hidden when the user switches away — providing schema-specific row-filtering options (e.g., filter by status, by date range, or by any enumerated column) without requiring changes to the shared toolbar code. The existing pattern (show `#slot_type_optgroup` on Slot-tab entry, hide it on departure, store filter state on `dh._slotTypeFilter`) serves as a reference implementation for this per-tab extensibility.

### Cascade update (`getChangeReport` + `beforeChange` hook)

When a user edits a key slot in a tab's row, `DataHarmonizer.js`'s `beforeChange` hook fires. It calls `getChangeReport` which in turn calls `crudGetDependentRows` with the pending change. If any descendant rows would be affected, a confirmation dialog lists them. On confirmation, each affected row in each descendant tab has its FK slot updated via `setSourceDataAtCell` (physical row index, reaches hidden rows).

#### How cascade FK values are built for dependents

`crudGetDependentRows` iterates the `dependents` map of the changed class in dependency order. For each dependent class it derives `fkey_vals` **purely from the cascade chain already recorded in `dependent_rows`** — not from the user's current tab selection. This ensures the cascade scope is determined only by the record being changed:

- If `start_name = 'Schema'` and Schema.name is being renamed, every descendant (Class, Slot, UniqueKey, Enum, etc.) is searched using only `{schema_id: oldName}`. A currently selected Class row does **not** narrow the search to that class's rows.
- If `start_name = 'Class'` and Class.name is being renamed, descendants are searched using `{class_id: oldName, schema_id: <value from Schema's cascade entry>}`.

Null FK values (parents not in the cascade chain) are excluded from the row search, so only the keys that actually flow from the changed record are applied as filters.

`key_vals` stored for intermediate classes in `dependent_rows` contains only FK-chain values (no user-selection values), preventing user selections from leaking into downstream FK lookups.

### Cascade delete (`getChangeReport` + right-click Delete)

The same `getChangeReport` machinery is used. On confirmation, dependent rows are removed via `crudDeleteRowsByPhysical`, which filters the source data array and calls `hot.loadData()` — removing all matching rows (visible or hidden) without needing visual-row index conversion.

### Row search (`crudFindRowByKeyVals` / `crudFindAllRowsByKeyVals`)

Searches are done on physical (source) row indices using `getSourceDataAtCell`, so hidden rows are always included. Null values in the search filter are treated as "match any" by being excluded from the filter before the search.

### Current scope and future directions

The cascade system currently operates in **single-hierarchy** mode: a rename or delete on a given class propagates to all descendants of that class using only the changed record's key values as the filter. The user's selections in other tabs do not influence the cascade scope.

A future option could support **multi-focus cascading**, where the user first narrows one or more intermediate tabs (e.g., selects a specific Class row) and the cascade is then scoped to that focused subset — for example, renaming only the UniqueKey rows that belong to the selected class, rather than all UniqueKey rows for the schema. This would require extending `crudGetDependentRows` to optionally incorporate user-selection values from non-start-class tabs into the `fkey_vals` chain.

---

### Schema Builder dynamic menus (`hotSettingsMenuHooks` + `refreshMenus`)

The Schema Builder drives several Handsontable dropdown columns whose option lists are computed from live HOT data: **SchemaMenu** (schema names), **SchemaClassMenu** (class names), **SchemaSlotMenu** (slot names), **SchemaSlotGroupMenu** (slot-group names), and **SchemaEnumMenu** (enum names). These are called *dynamic menus* because their contents change as the user edits the Schema, Class, Slot, SlotGroup, and Enum tabs.

#### Trigger: `hotSettingsMenuHooks`

`SchemaEditor.hotSettingsMenuHooks(dh, hot_settings, tab_name, keyColumns)` wires two HOT hooks on each tab:

- **`afterChange`** — calls `refreshMenusForTab(tab_name)` only when a cell in one of the *key columns* for that tab changes. Non-key edits (e.g. changing a slot's `rank`, `required`, or `comments`) are ignored.
- **`afterRemoveRow`** — always triggers, since removing any row may remove a named item from the menu.

The `keyColumns` argument is an array of slot names resolved to column indices at registration time. The `afterChange` callback short-circuits immediately if no changed cell falls in that set — avoiding a full menu rebuild on every keystroke in irrelevant columns.

| Tab | Columns that trigger a refresh |
|-----|-------------------------------|
| Schema | `name` |
| Class | `name`, `schema_id`, `description` |
| SlotGroup | `name`, `schema_id`, `class_id` |
| Slot | `name`, `description` |
| Enum | `name`, `description` |

`refreshMenusForTab` calls `getMenusForTab(tab_name)` (which reads `TAB_MENU_MAP`) to determine which menus to rebuild — the tab's own menu plus any declared dependents in topological order. Unknown tab names fall back to rebuilding all `SCHEMAMENUS`.

#### Static menu: `SchemaDataTypeMenu`

`SchemaDataTypeMenu` (the built-in LinkML data types) is derived from `schema.types`, which never changes at runtime. It is populated once in `initMenus()` — including calling `updateColumnSettings` for any slot that references it — and is absent from `SCHEMAMENUS`, so it is never included in `refreshMenus()` sweeps.

#### Updating Handsontable column source: `updateColumnSettings`

When `refreshMenus` rebuilds a menu it calls `tab_dh.updateColumnSettings(colIdx, { source: newSource })`. This uses HOT's `updateSettings({ columns })` API rather than direct prototype assignment (`getColumnMeta(col).source = newSource`).

The reason: HOT's meta system stores column sources in two places — the live column-meta prototype (used for prototype-chain lookups) **and** `hot.getSettings().columns[col]` (the authoritative settings record). Direct prototype assignment updates only the prototype; `getSettings().columns` stays stale at `[]`. The next time HOT processes column settings (e.g. on a render cycle), it reads from `getSettings().columns` and resets the prototype back to `[]`, making the dropdown appear empty. `updateColumnSettings` keeps both in sync.

---

## DataHarmonizer Field/Slot Special Attributes

When `AppContext.useTemplate()` processes a class's induced `attributes` dict, it augments each slot object with additional properties that the DH runtime needs for grid rendering, validation, and export. These properties are **not** part of the LinkML specification — they exist only in memory at runtime and are never written back to `schema.yaml`.

| Attribute | Type | Set in | Purpose |
|-----------|------|--------|---------|
| `section_title` | string | `useTemplate()` | The slot_group label under which this slot is grouped in the grid's column header hierarchy. |
| `datatype` | string | `useTemplate()` | Handsontable cell type derived from the slot's `range` (e.g. `xsd:date`, `xsd:token`, `xsd:boolean`, `xsd:nonNegativeInteger`). Controls grid input widget and parser used during validation. |
| `sources` | string[] | `useTemplate()` | Names of every enum that contributes to this slot's picklist (a slot may draw from more than one enum). |
| `permissible_values` | object | `setSlotRangeLookup()` | Permissible values keyed by enum name, preserving the per-source structure. Used when a slot draws from multiple enums and per-source lookup is needed. |
| `merged_permissible_values` | object | `setSlotRangeLookup()` | All permissible values from all source enums merged into a single flat lookup, using the active locale's titles. Used at validation and save time for picklist value resolution. |
| `default_merged_permissible_values` | object | `setSlotRangeLookup()` | Same flat lookup as `merged_permissible_values` but always in the default (English) locale. Used by the Save As "Default label (en)" option so that English labels can be emitted regardless of the active UI locale. |
| `flatVocabulary` | string[] | `setSlotRangeLookup()` | Display strings for the Handsontable autocomplete/dropdown source, indented to represent hierarchy within the enum. |
| `flatVocabularyLCase` | string[] | `setSlotRangeLookup()` | Lowercase version of `flatVocabulary` used for case-insensitive validation lookups. |
| `capitalize` | boolean | `useTemplate()` | Derived from a `structured_pattern` annotation on the slot. When `true`, the grid capitalises the first character of input. |
| `pattern` | RegExp | `useTemplate()` | The slot's `pattern` string compiled into a `RegExp` object. Replaces the original string value so the validator can call `.test()` directly without recompiling on every cell. |
| `exportField` | object | `setExportField()` | Maps export format prefixes to arrays of field-mapping rules derived from the slot's `exact_mappings`. Consumed by format-specific export modules. |
| `getColumn` | function | template code | Optional hook that template-specific code may attach to a slot to override the Handsontable column configuration object produced by the default column-building logic. |

### Notes

- **`pattern` is the only case where a standard LinkML attribute is replaced** — the string value from the schema is overwritten with a compiled `RegExp` in the live slot object. The original string is not preserved on the slot.
- Slots whose `range` is a class (for 1-to-many foreign-key columns) receive a `datatype` of `xsd:token` and no `flatVocabulary`; their values are constrained by cascade FK logic rather than a picklist.
- `merged_permissible_values` and `default_merged_permissible_values` are only present on slots that have at least one enum source. Slots with a scalar `range` (date, integer, string, etc.) have none of the picklist attributes.

---

## `tabular_to_schema.py` — Legacy Schema Build Tool

`script/tabular_to_schema.py` was the previous way of assembling a complete DataHarmonizer `schema.yaml` from spreadsheet-based source files. It combines three inputs:

| Input file | Contents |
|------------|----------|
| `schema_core.yaml` | Base schema skeleton: class definitions, shared slot stubs, enum stubs, prefixes, types, and settings |
| `schema_slots.tsv` | One row per slot (field), with columns for all slot attributes (title, range, required, pattern, etc.) |
| `schema_enums.tsv` | One row per permissible value, with columns for enum name, value text, title, and description |

The script reads the TSV files, populates the slot and enum structures from `schema_core.yaml`, and writes a single combined `schema.yaml` that the DH runtime (or `linkml-runtime SchemaView`) can consume.

This approach is being superseded by the **built-in Schema Builder** — a DataHarmonizer template that lets authors load, edit, and save `schema.yaml` files directly in the browser without any Python build step. See `README_schema_builder.md` for usage.

---

## Locale and i18n Architecture

DataHarmonizer uses two independent but coordinated locale layers. Understanding how they interact is essential for working on template authoring, interface translation, or data file loading.

### The two layers

| Layer | What it covers | Source |
|-------|---------------|--------|
| **Interface i18n** | Toolbar labels, menu items, button text, modal copy | `web/translations/translations.json` via i18next |
| **Schema locale overlay** | Column headers, descriptions, picklist titles for one language | `schema.extensions.locales.<langcode>` deep-merged onto the default schema |

A schema's default `in_language` is `"en"`. A schema may declare zero or more additional locales.

---

### Interface i18n (`translations.json` + i18next)

**`web/translations/translations.json`** holds all translatable UI strings in a key-first format:

```json
{
  "template_label": { "en": "Load template", "fr": "Charger le modèle" },
  "template-ok":    { "en": "OK",             "fr": "OK" }
}
```

At startup (`lib/utils/i18n.js`), `transformStructFirstSpec()` converts this to the language-first format i18next expects, and `englishIsDefault()` duplicates the `"en"` translations under the key `"default"` so that the fallback language always resolves to English. The result is passed to `i18next.init()`.

The `#select-translation-localization` dropdown in the toolbar is populated from `Object.keys(interface_translation)` — whichever language codes appear in `translations.json` are offered to the user. Adding a new UI language requires only adding entries to that file.

DOM elements are re-translated via `$(document).localize()` (jquery-i18next) whenever the language changes.

---

### Schema locale overlay (`schema.extensions.locales`)

A schema author may embed per-language overrides directly in `schema.yaml`:

```yaml
extensions:
  locales:
    value:
      fr:
        slots:
          sample_collector_sample_id:
            title: "Identifiant de l'échantillon"
            description: "Identifiant unique assigné par le collecteur"
        enums:
          OrdinalScaleMenu:
            permissible_values:
              Absent:
                title: "Absent"
```

At template load time (`lib/utils/templates.js`), each locale block is **deep-merged** onto a `structuredClone` of the default schema using `deepMerge()` (`lib/utils/objects.js`). The merge is recursive: nested objects are merged key-by-key, arrays and scalar values are replaced outright. Properties absent from the locale block are inherited unchanged from the default schema.

The result is stored as `template.locales[langcode].schema`. The DH runtime reads from `template.localized` (the schema for the currently active locale) when building column definitions, validation rules, and picklists.

**Scope:** The locale overlay only affects textual string fields — `title`, `description`, `comments`, and enum `permissible_values` titles. Numeric ranges, date constraints, regular-expression patterns, and other non-string slot properties are not locale-aware and remain identical across all languages. `see_also` URIs could in principle vary by locale (e.g. pointing to a language-specific reference page) but this is not currently implemented.

**Note on `annotations`:** Because `deepMerge` uses shallow object spread for the final property assignment at each key, a `slot_usage` or locale override that provides an `annotations` object replaces the entire `annotations` block rather than extending it. Any annotations that should be preserved must be repeated explicitly.

---

### Locale selection flow

When the user changes the `#select-translation-localization` dropdown:

1. `i18next.changeLanguage(langcode)` — switches the interface language; `$(document).localize()` re-renders all `data-i18n` DOM elements.
2. `findBestLocaleMatch(template.locales, [langcode])` — checks whether the selected locale is supported by the current template's schema. If not supported, `null` is passed to `reload()` and the default schema is used (interface language still switches).
3. `context.reload(template_path, langcode)` — reloads the template using the locale-overlaid schema for `langcode`, rebuilding column headers, descriptions, and picklist options.

---

### Data file `in_language`

A JSON data file may carry a top-level `in_language` field (e.g., `"in_language": "fr"`). When the file is opened:

1. **`check_locale(in_language)`** — calls `i18next.changeLanguage()` and updates the dropdown to match, so the UI language mirrors the data content language.
2. **`context.reload(template_path, in_language)`** — reloads the template with the appropriate locale overlay before populating the grid.

When saving to JSON, the currently active locale is written back into `in_language` in the output file.

---

### Adding a new locale

1. Add translated UI strings to `web/translations/translations.json` under the new language code.
2. In `schema.yaml`, add a block under `extensions.locales.value.<langcode>` containing translated `slots`, `enums`, and/or `classes` entries. Only fields that differ from the default need to be listed.
3. No code changes are required — the dropdown and deep-merge machinery derive the available locales dynamically from these two sources.

---

### Key functions

| Function | File | Purpose |
|----------|------|---------|
| `transformStructFirstSpec()` | `lib/utils/i18n.js` | Converts key-first `translations.json` to language-first i18next format |
| `initI18n()` | `lib/utils/i18n.js` | Initialises i18next with interface translations and custom formatters |
| `deepMerge(base, overlay)` | `lib/utils/objects.js` | Recursively merges a locale overlay onto the default schema |
| `findBestLocaleMatch()` | `lib/utils/templates.js` | Finds the best available locale for a user preference (exact, then language-code fallback) |
| `check_locale(lang)` | `lib/Toolbar.js` | Synchronises the UI language to a data file's `in_language` value |
| `initializeLocale()` | `lib/Toolbar.js` | Populates the locale dropdown and wires the change handler |

---

## Tests (`tests/playwright/`)

Playwright end-to-end tests live in `tests/playwright/`. Run a specific test with:

```
npx playwright test tests/playwright/<spec-file>.spec.js
```

Set `headless: false` in `playwright.config.js` to watch tests in a browser during development.

### HOT DOM structure — rules for writing selectors

Every DataHarmonizer Handsontable instance uses `fixedColumnsLeft: 1`, which freezes the first **visible** data column. This splits the rendered DOM into two clones:

| Clone | CSS class | Contents |
|-------|-----------|----------|
| Left clone | `.ht_clone_left` | Frozen column cells only |
| Master | `.ht_master` | All other column cells (non-frozen) |

Rules to keep in mind when writing selectors:

- **`td:nth-of-type(N)` not `td:nth-child(N)`** — each HOT `<tbody>` row begins with a `<th>` row-number cell. `nth-child` counts it, `nth-of-type` does not. Always use `td:nth-of-type(N)`.
- **Dropdown cells prepend `▼` (U+25BC)** — strip it with `.textContent.replace(/\u25bc/g, '').trim()` before any equality check.
- **Scope reads to `.tab-pane.show`** — Bootstrap 4 keeps both the old and new pane in the DOM with `.show` during the tab-switch fade animation. Without scoping, a selector can hit cells in the departing (old) pane and return a false positive. Use `document.querySelector('.tab-pane.show')` as the root, and if switching between tabs wait for `document.querySelectorAll('.tab-pane.show').length === 1` before querying.

### `hotCellLocator(page, rowIndex, colIdx)` — column routing

The helper function in the test files routes column indices to the correct DOM clone:

```js
function hotCellLocator(page, rowIndex, colIdx) {
  if (colIdx === 0) {
    // Frozen column → left clone only
    return page.locator('.tab-pane.show .ht_clone_left.handsontable tbody tr')
      .nth(rowIndex).locator('td:nth-of-type(1)');
  }
  // Non-frozen columns → master, with +1 offset for the frozen-column placeholder td
  return page.locator('.tab-pane.show .ht_master.handsontable tbody tr')
    .nth(rowIndex).locator(`td:nth-of-type(${colIdx + 1})`);
}
```

The `colIdx + 1` offset in the master accounts for a placeholder `<td>` HOT renders at position 1 for the frozen column (even though its content is in `.ht_clone_left`, the master still reserves the cell so column widths stay aligned).

**Important:** `colIdx` here is the **logical DH column index** — the position of the column as it would appear visually to the user — not the raw position in the underlying data array. If a tab hides columns via the `hiddenColumns` plugin, those columns do not occupy a `<td>` in the rendered DOM, so they do not affect the `nth-of-type` count.

### Per-tab frozen column mapping — the Class (Table) tab

The Schema tab's data column order starts with `name` (Schema ID) as col 0, which `fixedColumnsLeft: 1` freezes directly. In the Class tab (Tables) the column order in `schema_slots.tsv` starts with `schema_id` (col 0), but **`schema_id` is hidden by the `hiddenColumns` plugin** at runtime. This shifts the first visible column to `name` (Table ID, data col 1), which becomes the frozen column.

Consequence for `hotCellLocator` in Class-tab tests:

| What you want to interact with | `colIdx` to pass | Lands in |
|-------------------------------|-----------------|----------|
| Table ID (`name`) | `0` | `.ht_clone_left` td:nth-of-type(1) |
| Title | `1` | `.ht_master` td:nth-of-type(2) |
| Description | `2` | `.ht_master` td:nth-of-type(3) |

Using `colIdx=1` for the table name is an off-by-one error: it lands in the Title column, leaving the Table ID blank, which causes schema export to produce a class named `null`.

The `schema_id` value itself is populated automatically by `DataHarmonizer.addRows()` (the FK from the currently selected Schema row is written into the new row via `hot.setDataAtCell` with source `'add_row'`). It does not need to be typed manually in tests; just verify that the add-row button correctly identified the FK before clicking it.

### `ifabsent` defaults — when they fire

`ifabsent` expressions in a slot definition (e.g. `ifabsent: string(Container)` on `root_class`) cause DataHarmonizer to fill a default value in two distinct situations, both implemented in `DataHarmonizer.js`:

| Trigger | Hook | Condition | Behaviour |
|---------|------|-----------|-----------|
| User clicks `#add-row` | `afterCreateRow` (~line 1360) | Always — fires for every newly `alter()`'d row | Fills **all** columns that have an `ifabsent` value |
| User enters edit mode (click/dblclick) on any cell | `afterBeginEditing` (~line 202) | Only when **every** source-data cell in that row is `null`, `undefined`, or `''` | Fills all **sibling** columns that have an `ifabsent` value (skips the cell being actively edited) |

The second trigger means that typing directly into a `minRows` empty row (without ever pressing `#add-row`) still produces the same `ifabsent` defaults, as long as no data has been previously loaded into that row. This is the normal keyboard-first user workflow.

In tests: when `dblclick` is called on the Schema tab's first row, `afterBeginEditing` fires and fills `root_class = "Container"` (and `in_language = "en"`, etc.) automatically. No explicit `#add-row` click is needed for the Schema tab.

### `minRows: 5` and hidden rows after tab switch

`DataHarmonizer.js` sets `minRows: 5`, so every HOT instance always holds at least 5 source rows (initially empty). When a FK-driven tab (Class, Slot, etc.) becomes active, `AppContext.tabFilter()` hides all rows whose FK column does not match the selected parent record. If the tab has never had data entered, all 5 `minRows` rows are hidden.

When `addRows()` runs after clicking `#add-row`, it calls `hot.countRows()` — which counts **all** source rows, including hidden ones — to find the insertion index. The new row is inserted after the 5 hidden empty rows (source index 5) and is the only visible row. Its FK value is set in the HOT data model via `setDataAtCell`, confirmed by the `afterChange` hook firing, but the frozen clone-left cell may not re-render it immediately in the DOM. Tests should not depend on the FK column value appearing in the DOM right after `#add-row`; instead wait for a master-pane `<tr>` to appear, then type directly into the row.

---

## DH_LinkML Schema — `Annotation` class

### Why `Annotation` has no `class_id` or `slot_id` FK slot

The `Annotation` class deliberately omits a hardcoded foreign-key slot pointing to `Class` or `Slot`. The reason is that annotations in LinkML can be attached to any schema element — the schema itself, a class, a slot, an enum, a prefix, or a permissible value. Each annotation row therefore belongs conceptually to a *heterogeneous* set of parent objects; there is no single parent table that a FK column could reference without artificially restricting annotations to one element type.

The only stable FK shared by all annotation rows is `schema_id`, which is inherited from the global `schema_id` slot (`foreign_key: Schema.name`). Class-level annotations carry an *optional* `class_id` column; slot-level annotations carry an *optional* `slot_name` column (pending rename — see below). Neither is a true FK in the cascade sense, because they are optional on a class that can legitimately have rows with neither set (schema-wide annotations).

### Naming convention — pending `class_name` → `class_id` and `slot_name` → `slot_id` renames

All other FK slots in the DH_LinkML schema follow the `_id` suffix convention and carry an explicit `foreign_key` annotation (`schema_id`, `class_id`, `enum_id`, `slot_id`). The `Annotation` class currently uses `class_name` and `slot_name` — legacy names that predate this convention. They should be brought in line:

**`class_name` → `class_id`**

| File | Change |
|------|--------|
| `web/templates/schema_editor/schema.yaml` | Annotation `slots:` list: `class_name` → `class_id`; Annotation `slot_usage:` key: `class_name:` → `class_id:`; remove or retain global `class_name` slot depending on whether anything else references it |
| `web/templates/schema_editor/schema_core.yaml` | `unique_keys.annotation_key.unique_key_slots`: replace `class_name` with `class_id` |
| `lib/SchemaEditor.js` | Audit all 31+ hits for `class_name` — most are local JS variable names. Confirm none are `slot_name_to_column['class_name']` lookups against the Annotation DH instance |

The global `class_id` slot (`range: SchemaClassMenu`, `foreign_key: Class.name`, ~line 903 in `schema.yaml`) is the intended target. When `Annotation` inherits it via `slots:`, the `slot_usage` override must **not** impose `required: true` — schema-level and slot-level annotations have no `class_id` value.

**`slot_name` → `slot_id`**

Trickier: `slot_id` is already used as the PK-equivalent slot on the `Slot` class. Verify there is no collision in the global `slots:` dict before renaming. The same `required: false` caveat applies — only slot-level annotations carry this field.

### Both `class_name`/`class_id` and `slot_name`/`slot_id` are optional on `Annotation`

| Annotation scope | `class_id` | `slot_name` / `slot_id` |
|------------------|-----------|------------------------|
| Schema-level | — | — |
| Class-level | set | — |
| Slot-level | set | set |

The cascade delete / rename machinery (`AppContext.js`) does not treat these columns as cascade FKs (they are not registered in `crudGetRelations`) precisely because `Annotation` rows are not exclusively owned by a single parent class.

---

## Cell Validation Architecture

### Handsontable validation is not used

DataHarmonizer does **not** use Handsontable's built-in validation pipeline (`validator` column option, `hot.validateCells()`, `afterValidate` hook). The one exception is the `key-value-list` cell type, which registers a `keyValueListValidator` through Handsontable's normal channel to give immediate feedback when a user picks from a dropdown — but that validator's own comment notes it is separate from the authoritative "Validate" pass.

Handsontable's invalid-cell CSS class is explicitly disabled via `invalidCellClassName: ''`.

### Custom validation pipeline

All authoritative validation runs through DH's own code:

| Entry point | Scope | Trigger |
|---|---|---|
| `DataHarmonizer.validate()` (`DataHarmonizer.js:182`) | Full grid | "Validate" toolbar button |
| `Validator.validateRow()` (`Validator.js:551`) | Single row | `afterChange` hook on cell edit |

Results are stored in `invalid_cells` (`physRow → { colIndex: errorMessage }`). Cells are marked red via the `afterRenderer` hook, which adds `.invalid-cell` or `.empty-invalid-cell` CSS classes — not via Handsontable metadata.

### What is validated

`Validator.js` checks: required fields, xsd type parsing (date, number, boolean), min/max values, regex patterns, enum membership, cardinality, unique key constraints, identifier uniqueness, and LinkML `rules` with preconditions/postconditions. Uniqueness checks run only on full validation, not on the incremental per-row edit path.
