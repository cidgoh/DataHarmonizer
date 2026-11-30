# DataHarmonizer User Manual

DataHarmonizer is a browser-based spreadsheet editor for standardised data collection and validation. It presents one or more data-entry templates as tabbed spreadsheets, enforces schema constraints during editing, and can export data to multiple formats.

---

## Running DataHarmonizer

DataHarmonizer is designed to be a **stand-alone web browser application** — no server-side software is required to use it. There are three standard ways to run it.

### 1. Stand-alone (open index.html directly)

The simplest way. After a distribution build (see below), open the `web/dist/index.html` file directly in any modern browser. No installation, no server, no network access required.

- The default menu of templates is loaded from the bundled `menu.json`.
- The **first template in the menu** is loaded automatically on startup.
- All template data (schema, picklists, validation rules) is bundled into the distribution at compile time.

**What "compile time" means:**
Each template originates as a set of LinkML class definitions stored in `web/templates/<name>/schema.yaml` within the DataHarmonizer GitHub repository. Running `yarn build:web` in the project root compiles these into the self-contained `web/dist/` distribution folder. The resulting `web/dist/` folder (containing `index.html`, bundled JavaScript, and the template files) is what gets distributed or deployed.

### 2. Served from a web server

For team or public deployment, copy the `web/dist/` folder to any standard web server (Apache, Nginx, GitHub Pages, etc.) as the site root or a subfolder. No server-side code is needed — the server only serves static files.

Users navigate to the URL, and the application loads exactly as in the stand-alone case. This mode also enables the YAML schema loading path (described in the next section).

### 3. Development environment (`yarn dev`)

For schema developers and contributors:

1. Clone the repository and run `yarn install` to install dependencies.
2. Run `yarn dev` in a console window.
3. Open a browser and navigate to `http://localhost:8080` (the port may differ; webpack prints the exact URL).

The dev server uses webpack's hot-module-replacement so edits to templates, schema files, or application code are reflected in the browser immediately without a full rebuild.

---

## Schema Loading: YAML and JSON

### Background

Each template's schema is defined in `schema.yaml`. DataHarmonizer can load this file **directly at runtime** (no Python build step required), making it possible to edit `schema.yaml` and see the changes immediately by refreshing the browser. A pre-compiled `schema.json` can also be present as a fallback; it is produced either by the Python `script/linkml.py` tool or by the Node utility `script/induce_schema.cjs`.

### How schema loading works in each run mode

**Served from a web server (modes 2 and 3)**

When the application is running under any `http://` or `https://` origin (including `localhost`), schema loading follows this order:

1. **Try `schema.yaml`** — fetched directly from the server at `templates/<name>/schema.yaml`. The browser parses and processes it using `schema_induction.js`, which resolves `linkml:types` built-ins and merges the full inheritance chain (`is_a` / `slot_usage`) into each class's `attributes`. This is the preferred path and requires no pre-build step.
2. **Fall back to `schema.json`** — if the YAML fetch fails (file absent, server error, etc.), the application fetches `templates/<name>/schema.json` instead. This file must have been generated previously by `script/linkml.py` or `script/induce_schema.cjs`.

Both files are copied into `web/dist/templates/<name>/` by the build process whenever they exist in the repository.

**Stand-alone / `file://` protocol (mode 1)**

When `index.html` is opened directly from the filesystem, browsers block `fetch()` requests to other local files, so the HTTP path above is unavailable. Instead the application uses webpack-bundled copies loaded at build time:

1. **Try bundled `schema.json`** — if `schema.json` was present at the time `yarn build:web` ran, webpack includes it as a lazy JavaScript chunk. This is the preferred file:// path.
2. **Fall back to bundled `schema.yaml`** — if `schema.json` is absent, webpack also bundles `schema.yaml` as a raw-text chunk (via webpack `asset/source`). The application processes it synchronously using the same induction logic (resolving `linkml:types` and computing class attributes). This means templates can be used stand-alone even if only `schema.yaml` is present in the repository — the next `yarn build:web` will bundle it.

> **Tip:** To test a newly edited `schema.yaml` in stand-alone mode without committing or running `script/linkml.py`, simply run `yarn build:web` again. The updated `schema.yaml` will be rebundled. For quicker iteration, use mode 3 (`yarn dev`) where YAML is fetched live on every page reload.

### Loading a template at runtime

DataHarmonizer provides three ways to load a schema that is not part of the bundled menu. All three use the same detection and registration logic, so the result is identical: the schema's displayable classes are added as new entries to the **template dropdown**, the first root class is selected automatically, and the spreadsheet reloads.

#### File → Load Template (file browser)

Opens a file-picker. Accepts `.yaml` (preferred) or `.json` schema files from your local machine. A `.yaml` file is processed through the same induction logic as the server-fetch path — `linkml:types` built-ins are injected, and the full `is_a` / `slot_usage` inheritance chain is computed — so no separate build step is needed. A `.json` file may be either a compiled DataHarmonizer `schema.json` or an OCA bundle (see [OCA bundles](#oca-bundles-overlays-capture-architecture) below).

#### File → Load Template from URL

Opens a dialog for a URL pointing to a `schema.yaml` file, or to a `.json` OCA bundle. DataHarmonizer fetches the file, processes it identically to the file-upload path, and adds the resulting templates to the dropdown.

This path is useful for:
- Comparing two versions of the same schema side by side (each gets a uniquely named menu entry).
- Loading a schema hosted on GitHub Raw or any public HTTPS endpoint without downloading it first.
- Quickly testing a remote schema without modifying the local installation.

#### OCA bundles (Overlays Capture Architecture)

DataHarmonizer can load an [OCA](https://github.com/agrifooddatacanada/OCA_package_standard) schema bundle as a template, using either of the two loading methods above. Both the older `bundle` format (`{ "bundle": { "capture_base": … } }`) and the newer `oca_package` format (`{ "type": "oca_package/…", "oca_bundle": { "bundle": … } }`) are recognised. Detection is automatic: any `.json` file whose content has a `capture_base` with `attributes` is treated as OCA, so no special option needs to be chosen.

The bundle is converted in the browser into a LinkML schema, then loaded like any other `schema.yaml`. When conversion succeeds, a green **"OCA bundle converted and loaded as LinkML schema."** message appears briefly in the toolbar. The same conversion is used when an OCA bundle is loaded into the [Schema Builder](README_schema_builder.md), so a bundle can also be opened there, refined, and saved as a LinkML `schema.yaml`.

The conversion produces one data-entry template, named after the OCA `meta` overlay's `name` (converted to PascalCase, e.g. "Chicken gut health" → `ChickenGutHealth`), plus a `Container` class so the template can be saved and loaded as JSON. OCA bundle parts map to LinkML as follows:

| OCA bundle part | LinkML / DataHarmonizer result |
|---|---|
| `capture_base.attributes` | One schema-level slot (`schema.slots.<field>`) per attribute, listed in the template class's `slots` in OCA order. Each also gets a `slot_usage` entry with its `rank` (column order) |
| Attribute type `Text` / `Numeric` / `Boolean` / `DateTime` | `string` / `decimal` / `boolean` / `datetime`. `Numeric` with a format pattern like `[0-9]{3}` becomes `integer` |
| Attribute type `Array[…]` | Multivalued field of the inner type |
| `meta` overlay `name`, `description`, `language` | Schema and template title, description, and `in_language` |
| `label` overlay | Field titles (column headers) |
| `information` overlay | Field descriptions |
| `conformance` overlay `M` / `O` | `required` / `recommended` |
| `format` overlay | Field `pattern` (regular expression), for non-picklist fields |
| `cardinality` overlay, e.g. `1-4` | `minimum_cardinality` / `maximum_cardinality`. A maximum above 1 makes the field multivalued |
| `entry_code` + `entry` overlays | A picklist (enum) per field: codes become permissible values, entry labels become their titles |
| `unit` overlay | Field `unit` (`ucum_code`), shown as **Unit** in the column help (help sidebar and field description popup); the overlay's `metric_system` (e.g. `SI`) becomes the schema annotation `metric_system` |
| `capture_base.flagged_attributes` | `identifying_factor` annotation, which marks sensitive or identifying fields |

Notes and limitations:

- **Languages:** the language of the first `meta` overlay is the schema's primary language (`in_language`), and its `meta`, `label`, `information`, and `entry` overlays supply the default text. Overlays in each **other language** (e.g. `fra`) are converted into a translation under the schema's `extensions.locales` (e.g. `fr`). Select that language in the toolbar's language menu to see translated column titles, descriptions, and picklist labels. In the Schema Builder, the converted schema lists those locales and their translations can be edited and saved. Three-letter OCA language codes are mapped to two-letter codes where known (`eng` → `en`, `fra` → `fr`, …). Translations map as follows:

  | OCA overlay (other language) | Translation path in `extensions.locales.value.<lang>` |
  |---|---|
  | `meta` `name` / `description` | `title` / `description`, and `classes.<Class>.title` / `description` |
  | `label` | `slots.<field>.title` |
  | `information` | `slots.<field>.description` |
  | `entry` | `enums.<field>.permissible_values.<code>.title` |
- The `character_encoding` overlay is ignored.
- Picklist fields display entry labels (e.g. "Brahma") in the dropdown but store the entry **codes** (e.g. `B`), which is what gets saved in JSON data files.
- The generated schema has a placeholder `id` (`https://example.com/<SchemaName>`) and version `0.0.1`. Saved JSON data files record this `id` in their `schema` field. To give the schema a permanent identity, open the bundle in the Schema Builder, set its `id` and version, and save it as `schema.yaml`.
- A sample bundle is provided at `web/templates/oca_test/oca_bundle.json`.

#### How root classes are determined

When a schema is loaded by either method above, DataHarmonizer scans `schema.classes` to find which classes should appear as template tabs. The following checks are tried in order:

1. **`tree_root: true`** on the class — a direct LinkML annotation marking the class as a root template. The `Container` class and `dh_interface` class are excluded even if they carry this annotation, because they are structural classes rather than displayable templates.
2. **`is_a: dh_interface`** — the legacy DataHarmonizer convention; classes inheriting from `dh_interface` are treated as independent root templates.
3. **Container attribute ranges** (fallback) — if neither check above finds any classes, DataHarmonizer looks at the `Container` class's attributes for ranges that point to schema classes. Among those, the class that has **no `foreign_key` annotations** in any of its induced attributes is selected as the root (child tables link to their parent via foreign keys, so the root table is the one without any). If all candidate classes have foreign keys, the first Container range is used.

All detected root classes are added to the template dropdown. Each class produces one entry; child tables (linked via foreign keys) appear as additional tabs automatically when that root is loaded.

#### Schema name collision handling

The schema is registered in the template menu under its `schema.name` value. If a schema with that name is already present in the menu (e.g. you load two versions of the same schema), a numeric suffix is appended: `GRDI_1`, `GRDI_2`, etc. This lets you load and compare multiple versions in the same session without overwriting each other.

#### Locales

If the schema declares supported languages in `schema.extensions.locales`, those locale codes are recorded with the menu entry so that the language-switcher in the toolbar can offer them when that template is active.

---

## Templates and the Template Selector

A **template** is a single data-entry view built from one LinkML class. A schema can define multiple templates from different classes, each appearing as a separate entry in the template selector. The toolbar's template dropdown lets you switch between them.

### Bundled templates (menu.json)

The default set of templates is defined in `web/templates/menu.json`. Each entry in this file describes one schema (folder, version, list of displayable class names) and is compiled into the application bundle at build time. These templates are always available regardless of network access.

### Example: GRDI — one root, multiple linked tables

The GRDI schema (`web/templates/grdi_1m/schema.yaml`) uses a hierarchical 1-to-many structure:

| Tab | Class | Relationship |
|-----|-------|-------------|
| **GRDISample** | Root template | Independent |
| **GRDIIsolate** | Child of GRDISample | `foreign_key: GRDISample.sample_collector_sample_id` |
| **AMRTest** | Child of GRDIIsolate | `foreign_key: GRDIIsolate.isolate_id` |

Only `GRDISample` appears in the template dropdown (it is the root, with no foreign key pointing to any other class). Loading it produces a three-tab spreadsheet: **GRDISample**, **GRDIIsolate**, and **AMRTest**. Selecting a row in a parent tab filters the child tab to show only the rows associated with that parent record.

### Example: Mpox — two independent root templates, one schema

The Mpox schema (`web/templates/mpox/schema.yaml`) contains two classes that each produce a distinct template:

| Template | Class | Purpose |
|----------|-------|---------|
| **Mpox** | `Mpox` | Canadian national specification |
| **MpoxInternational** | `MpoxInternational` | International submission specification |

Both classes `is_a: dh_interface` — they are independent siblings, not parent and child, so they do not share data across tabs. They share many underlying schema-level slots but each selects its own subset and can override field properties through `slot_usage`.

Selecting a template from the dropdown reloads the spreadsheet columns for that class. Data already in the grid is replaced, so save before switching.

---

## The Spreadsheet Interface

Each template is displayed as a **Handsontable** spreadsheet. Column headers appear in two rows:

- **Top row (section):** the `slot_group` name that groups related fields — e.g. "Database Identifiers", "Sample collection and processing", "Host information".
- **Bottom row (field):** the field title. Required fields are highlighted. Hovering over a header shows the field description, examples, and comments from the schema.

One or more **columns on the left are frozen** (pinned) so they remain visible while scrolling horizontally. The number of frozen columns depends on the schema; most templates freeze only the first (identifier) column, but some freeze additional columns. Frozen columns are always visible regardless of which column-filter option is active.

---

## CRUD Operations

### Creating rows

**Add rows at the bottom** — click the **+** button in the footer, or type in the last empty row. The footer lets you specify how many rows to add.

**Insert a row above or below a specific row** — right-click any cell and choose **Insert row above** or **Insert row below**. In 1-to-many (multi-table) schemas, newly inserted rows in a child table are automatically pre-filled with the foreign-key value from the currently selected parent row.

**Paste from clipboard** — standard Ctrl/Cmd-V paste works across any selected range. Paste from an Excel selection to fill multiple rows and columns at once.

### Reading and navigating data

**Jump to a field** — use the **Settings** menu → **Jump to field** to open a search-as-you-type field picker. Selecting a field name scrolls the grid to that column.

**Show/hide columns** — the **Settings** menu offers four column-filter modes. Only one of the first three can be active at a time; selecting one clears any active section filter.

- **Show all columns** — restores every column to visible. This is the default state.
- **Show required columns only** — hides all optional columns; only columns flagged `required` in the schema are shown.
- **Show recommended columns** — shows columns that are either `required` or `recommended`; purely optional columns are hidden.
- **Show section** — lists every named section (slot group) in the template, each with a checkbox to its right. Sections work independently of the three options above:
  - Check one or more section checkboxes to show only the columns belonging to those sections. Sections can be combined freely — for example, checking "Sample collection" and "Host information" shows columns from both sections at once.
  - Uncheck a section to remove it from the visible set. When the last checked section is unchecked, all columns are restored automatically (equivalent to **Show all columns**).
  - Checking any section checkbox deactivates the Show all / Show required / Show recommended highlight, and vice versa — activating one of those three options clears all section checkboxes.

In all filter modes, **frozen columns** (the pinned identifier column(s) on the left) remain visible regardless of which sections or filters are active.

**Filter within a column** — click the dropdown arrow in any column header to filter rows by condition or value. This uses Handsontable's built-in filter panel.

**Help sidebar** — click the **?** button (or the field name in the header) to open a side panel with the full description, examples, and comments for the focused column.

### Updating cells

**Type directly** in any cell. Cells with picklist values open a dropdown showing all permissible values; start typing to filter the list.

**Fill a column** — open **Settings** → **Fill column** to select a field and a value; every row in the grid is set to that value. Useful for batch-applying a common value (e.g. `sample_collected_by` when all samples are from one lab).

**Modify a primary or unique key** — key fields that form a record's unique identifier cannot be edited inline. Right-click the row and choose **Change primary key** (if present) to enter the corrected value safely. DataHarmonizer checks for duplicates and, in 1-to-many schemas, cascades the change to dependent child rows.

**Undo / Redo** — Ctrl/Cmd-Z and Ctrl/Cmd-Y undo and redo individual cell changes.

### Deleting rows

Right-click any row → **Remove row**. If the schema has 1-to-many relationships and the row has dependent child records, a warning dialog lists the records that would also be deleted. Confirm to proceed; this action cannot be undone.

---

## Validation

### Running validation

Click the **Validate** button in the toolbar. DataHarmonizer validates **every tab** in the schema — not just the one currently displayed — and checks **every row** in each tab, regardless of whether rows are currently visible or hidden by a column filter or the Display setting.

Rules checked per cell:

- **Required** fields must not be empty.
- **Pattern** constraints (regular expressions) must match.
- **Range** constraints (numeric min/max, date formats) must be satisfied.
- **Picklist** fields must contain a value from the enumeration.
- **Identifier uniqueness** — columns with `identifier: true` must contain unique values.
- **Unique key combinations** — composite keys declared in `unique_keys` must be unique across rows.
- **Foreign key references** (in 1-to-many schemas) — child values must exist in the parent table.

Invalid cells are highlighted in red. Click a highlighted cell to see the validation error in the status bar at the bottom of the window.

### Tab error indicator

After validation, any tab that contains invalid cells has its tab label turned **red**. The tab label returns to normal automatically once every error on that tab has been corrected.

> **Note:** A tab may continue to show a red label even when all currently *visible* cells appear valid. This happens when errors exist in **hidden or filtered rows** — rows that are not displayed because a column filter is active or the Display option is set to "Record(s) by selected key". To reveal and fix those errors, open the **Display** dropdown in the toolbar and choose **All records**, which clears all filters and shows every row. The red label will disappear once all errors in those rows are resolved.

### Navigating errors with the Next Error button

After validation finds errors, a **Next Error** button appears in the toolbar. Clicking it scrolls to and selects the next invalid cell. Navigation wraps around so pressing the button repeatedly cycles through all invalid cells on the current tab. Rows that are hidden or filtered out are skipped automatically; switch to **Display: All records** to include them.

**Navigation direction** is controlled by the **Validate by column** checkbox in the **Settings** menu:

| Setting | Behaviour |
|---------|-----------|
| **Validate by column** checked (default) | Advances *vertically* — moves down through all error rows in the current column, then jumps to the first error row in the next column to the right. Useful when you want to fix one field across many records at a time. |
| **Validate by column** unchecked | Advances *horizontally* — moves across all invalid columns within the current row, then jumps to the first invalid column in the next row below. Useful when you want to fix all errors in one record before moving on. |

### Live re-validation on edit

When you edit a cell in a row that was previously marked invalid, DataHarmonizer immediately re-validates that row. If the row's errors are cleared, the red highlighting is removed without requiring a full re-validate. Uniqueness checks (identifier and unique-key constraints) are not re-evaluated live; run **Validate** again to confirm those after corrections.

### "No more errors" confirmation

When the last invalid cell on the current tab is corrected — either through live re-validation or a fresh **Validate** run — the **Next Error** button is replaced briefly by a **No more errors** confirmation message, then fades out.

---

## Exporting Data

Open the **File** menu → **Export To...** to choose a format:

- **TSV** — tab-separated values, one header row of field titles.
- **CSV** — comma-separated values.
- **XLSX** — Excel workbook. Multi-table (1-to-many) schemas export each template as a separate sheet.
- **JSON** — structured JSON matching the schema's Container class.
- Template-specific **custom export** formats may also appear (defined in the template's `export.js`).

If the grid contains invalid cells, DataHarmonizer warns you before exporting. You can choose to export anyway or return and fix errors first.

---

## Saving Data Files

Open the **File** menu → **Save As...** to save the current grid data to a file. Enter a base filename, choose a format from the drop-down (`.xlsx`, `.xls`, `.tsv`, `.csv`, `.json`, `.sqlite`), then click **Save**.

### Formatting Options

Click **Formatting Options ▾** to expand the options panel.

#### Save column headers

Controls what text is written in the header row (non-JSON formats only).

| Choice | Header written to file |
|--------|----------------------|
| **Field title** *(default)* | The human-readable display title in the active locale (e.g. `Sequencing date`) |
| **Field coding name** | The internal slot name from the schema (e.g. `sequencing_date`) |

For JSON output the key is always the slot's coding name; this option is disabled.

#### Save picklist choices by

Controls how enumeration (picklist) values are serialized.

| Choice | Value written to file |
|--------|-----------------------|
| **Code** | The internal permissible-value code (e.g. `Not Applicable`) |
| **Label** *(default)* | The display label in the active locale (e.g. `Non applicable` when French is active) |

The **Label** option shows the active locale name in parentheses (e.g. `Label (English)`, `Label (Français)`). To save labels in a different language, switch the locale selector to that language before saving.

For JSON output, picklist choices are always saved as codes and these options are disabled.

### SQLite format

Saving as `.sqlite` produces a single SQLite database file. Each template becomes a separate table named after its container class. Column headers are always written using the schema's internal slot coding names (the **Field coding name** option is implied; the header-format selector is ignored for SQLite).

The table schema is enriched from the loaded LinkML schema: each column definition includes type affinity, constraints, and defaults derived from the slot's properties:

| LinkML slot property | SQLite column DDL |
|---|---|
| `datatype` (`xsd:integer`, `xsd:long`, etc.) | Type affinity `INTEGER` |
| `datatype` (`xsd:float`, `xsd:double`) | Type affinity `REAL` |
| `datatype` (`xsd:decimal`) | Type affinity `NUMERIC` |
| `datatype` (all others, including date, string, URI) | Type affinity `TEXT` |
| `ifabsent` | `DEFAULT …` literal |
| `minimum_value` / `maximum_value` | `CHECK (col >= … AND col <= …)` |
| `datatype` (`xsd:date` / `xsd:datetime` / `xsd:time`) | `CHECK (date/datetime/time(col) IS NOT NULL)` |
| `multivalued: true` | `CHECK (json_valid(col) AND json_type(col) = 'array')` |
| `identifier: true` (single column) | `PRIMARY KEY` |
| `identifier: true` (multiple columns) | `UNIQUE` + table-level `PRIMARY KEY (…)` |
| `required: true` | *(nothing — so save can occur in DH for invalid data)* |

**CHECK constraints are enforced by the SQLite engine at save time**, not at open time. A file can be opened even if it contains rows that would violate a constraint; the constraint only fires when writing new rows. Empty cells are stored as SQL `NULL` and always pass all CHECK constraints.

**Multivalued fields** are stored as JSON arrays (e.g. `["value1","value2"]`) rather than delimiter-separated strings. On load, JSON arrays are automatically converted back to the semicolon-delimited format DataHarmonizer uses internally.

---

## Loading Data Files

Open the **File** menu → **Open** (or drag a file onto the grid) to load an existing data file. Supported formats: `.tsv`, `.csv`, `.xlsx`, `.xls`, `.json`, `.sqlite`.

DataHarmonizer matches the incoming file's column headers to the schema's field names (by `slot.name` first, then by `slot.title`). If all headers match, the data loads directly. If any columns cannot be matched automatically, the **Field Mapper** popup opens.

---

## Delimiter Behaviour

Fields that allow multiple values (multiselect picklists and other multivalued fields) store their values as a list within a single cell. DataHarmonizer uses the **semicolon** (`;`) as its standard separator between values, both for display in the spreadsheet and in saved tabular files.

### Schema-declared delimiter

If the loaded schema contains a top-level `list_delimiter` annotation (a standard LinkML annotation), that value controls the delimiter for all multivalued columns in that schema and no data-file sniffing is performed:

```yaml
annotations:
  list_delimiter: "|"
```

### Automatic pipe (`|`) detection on load

When no `list_delimiter` annotation is present, DataHarmonizer determines a **single document-wide delimiter** for each sheet by sniffing. It inspects every multivalued column, then applies one consistent delimiter across all of them. If `|` is identified as the delimiter, DataHarmonizer:

1. **Normalises on load** — splits every `|`-delimited multivalued cell on `|`, trims surrounding whitespace from each part, and re-joins with `;` for internal storage and display.
2. **Round-trips on save** — when you subsequently save the data as TSV, CSV, or XLSX, `|` is used in all multivalued cells rather than `;`, preserving the original file's convention.

### How the sniffed delimiter is chosen

DataHarmonizer counts how many multivalued cells across the entire sheet contain `|` versus `;`. If more cells contain `|` than `;`, the sheet is treated as `|`-delimited. This handles the common case where a `|`-delimited file has a few cells whose text values happen to contain a literal semicolon (e.g., a definition such as "X; also known as Y"). If the counts are equal, or `;` appears in more cells, semicolon is assumed. Semicolon is always the default when there is any ambiguity.

### Picklist label loading

A related pre-validation step applies to enum (picklist) fields. When loading a tabular file, DataHarmonizer checks whether cell values match the schema's internal permissible-value codes. If a value does not match a code but **does** match a permissible value's display label (title), it is automatically converted to the corresponding code before validation. This means files saved with **Label** output (the default save option) can be loaded back cleanly regardless of which locale was active when they were saved, as long as the same locale is active on load.

### Scope and limitations

- Delimiter detection is **per-template** (per spreadsheet tab). Different tabs in the same XLSX workbook can use different delimiters independently.
- Detection applies only to columns declared as multivalued in the schema. Regular text columns that happen to contain `|` or `;` characters are not affected.
- The detected delimiter is a **session flag** that resets when you load a new file. After a new load, the flag reflects only the most recently loaded file. If the new file uses `;`, any prior `|` flag is cleared.
- **JSON format** always uses native JSON arrays for multivalued values; this delimiter detection does not apply to JSON files.

---

## Field Mapper: Resolving Header Mismatches

When a loaded file has column headers that do not exactly match the schema's field names or titles, the Field Mapper dialog appears automatically. This happens when:

- A data file was created against an older or different schema version.
- The file uses different column naming conventions.
- Columns have been reordered.

### Reading the mapping table

The dialog displays a two-column table for each template in the schema:

| Left column (schema) | Right column (data file) |
|----------------------|--------------------------|
| Each schema field, numbered in order, grouped by section | The corresponding data-file column header, if matched |

Rows are colour-coded:
- **Matched rows** — both columns have a value; a matched column shown with a different number from the schema position is highlighted to indicate a reordering.
- **Mismatched schema rows** — the left side has a field name but the right side is empty — no data column was found for this schema field.
- **Mismatched data rows** — the right side has a column name that could not be matched to any schema field.

A **"Concise view"** checkbox hides matched rows so you can focus only on the mismatches.

### Resolving mismatches by drag and drop

Unmatched data-file column names appear on the right side as **draggable items** (highlighted in a different colour). To map a data column to a schema field:

1. Locate the schema field row (left column) that should receive the data.
2. Find the data column name (right column) in the mismatched area.
3. **Drag** the data column name vertically and **drop** it onto the target schema row's right-side cell.

On drop, the two cell labels swap — the data column name moves into the schema field's row, and the schema field's row now shows the data column it will be read from. A successful drop is confirmed by a colour change on the dropped cell (light blue).

Only right-column (data-file) items are draggable. Schema-field names on the left are fixed anchors.

### Loading the mapped data

Once you have assigned data columns to all schema fields you care about (unmapped fields will be left empty), click **Mapping complete**. DataHarmonizer reads the file using the drag-drop assignments and loads the result into the spreadsheet tabs.

Not all fields need to be mapped; any schema field left without a data-column assignment simply imports as blank.

### Saving a mapping profile

If you expect to load similarly structured files in the future, save the current drag-drop arrangement as a named profile:

1. Type a name in the **Profile name** text field (e.g. `LabSystemA_v2 to Mpox_8.5`).
2. Click **Save profile**.

The profile is stored in the browser's `localStorage` under a key scoped to the current schema name. It persists across browser sessions on the same machine.

### Loading a saved profile

When the Field Mapper opens for a subsequent file load:

1. The **Saved profiles** dropdown lists all profiles previously saved for this schema.
2. Select a profile name. The drag-drop table is immediately re-arranged to reflect the saved mappings.
3. Verify that the mappings still make sense for the new file, adjust as needed, then click **Mapping complete**.

### Deleting a profile

Select the profile in the dropdown, then click **Delete profile**. The profile is removed from `localStorage`. This does not affect any data currently in the grid.

### Resetting the mapping

Click **Reset** to discard any drag-drop changes made in the current session and restore the table to its auto-detected state (as it appeared when the file was first loaded).

### Limitation — JSON files must have consistent field names across all records

When loading a JSON data file, DataHarmonizer builds the column header by scanning every record (row) in each table and collecting the union of all field names encountered. This works correctly when every record in a given class/table uses the same set of field names.

However, if some records contain a typo or variant spelling of a field name — for example because records were merged in from another source — the union will contain **both** the correct name and the mistyped one. The correctly named field will match the schema and its data will load normally. The mistyped name will appear in the Field Mapper report as an unmatched data column (visible when the **Concise view** checkbox is off).

This situation cannot be resolved through the Field Mapper: two distinct data columns cannot both be mapped to the same schema field, and even if they could, the per-record ambiguity (which name applies to which record) has no clean resolution at load time.

**Remedy:** fix the JSON file directly so that every record of a given class uses identical field names before loading it into DataHarmonizer.

---

## Clearing Data

**File** → **New** clears all data from the active template's grid. A confirmation dialog appears first. In a 1-to-many multi-table schema, **New** clears only the currently active template's tab; use it on each tab in turn to clear all tables.

---

## Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Undo | Ctrl/Cmd-Z |
| Redo | Ctrl/Cmd-Y |
| Copy | Ctrl/Cmd-C |
| Paste | Ctrl/Cmd-V |
| Select all | Ctrl/Cmd-A |
| Move between cells | Arrow keys, Tab, Enter |
| Open cell picklist | Enter or F2 while cell is selected |
