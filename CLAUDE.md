# DataHarmonizer: notes for Claude

DataHarmonizer (DH) is a browser-based tool for entering and validating tabular
data against a LinkML schema. It has two apps in one page,
`web/index.html`: data entry, and the Schema Builder
(`index.html?template=schema_editor/Schema`; `web/schema_builder.html` only
redirects there). `?template=<folder>/<Template>` opens any menu template.

This branch (grid-beta) replaces Handsontable with DH's own React grid in
`lib/grid`, so DH can be used without a commercial licence. No Handsontable
code or CSS should come back.

## Commands

Yarn is the package manager.

- `yarn build:web` builds into `web/dist`: one self-contained `index.html`,
  the `schema_builder.html` redirect, the form page `form.html`, the visual
  form editor `form_editor.html`, and schema
  script files in `web/dist/dist-schemas`. `web/dist` is not committed, so rebuild after each pull.
- `yarn dev` runs the Vite dev server on port 8080.
- `npx vitest run` (or `yarn test`) runs the unit tests in `tests/grid` and
  `tests/jest`.
- `yarn test:playwright` runs the browser tests in `tests/playwright`.
  First time only: `npx playwright install chromium`. Use `PW_PORT=8090` if
  port 8080 is taken.
- `yarn dev:grid-demo` and `yarn build:grid-demo` run the stand-alone grid demo
  in `grid-prototype/`, which uses the code in `lib/grid`.

## Rules to keep

- DH must run as one `index.html` opened straight from disk, with no web
  server. Don't add anything that needs one.
- Multivalued values are joined with `|` inside the app
  (`MULTIVALUED_DELIMITER` in `lib/utils/fields.js`). Tabular files are
  sniffed for `;` or `|` per file, not per field. JSON stores arrays and is
  not sniffed. Saves default to the schema's delimiter, else the loaded file's,
  else `;`, and the Save as dialog offers both.
- Validation colours: an empty required cell is `#ffdede`; a value in the
  wrong form or not on the slot's menu is `#ffadb5`. Validation lives outside
  the grid. Integers pass as `xsd:decimal`.
- Multilingual handling stays outside the grid. A locale like `fr-CA` falls
  back to the `fr` key in a schema's `extensions.locales`.
- The selectize multi-select editor stays available as an option
  (Settings > Multi-select editor); the grid's own menu is the default.
- The grid keeps Handsontable's visual row numbering
  (`rowIndexing: 'visual'`) so DH code that counted rows that way still works.
- Schema Builder saves leave out values a class's `slot_usage` inherits
  unchanged from the schema slot, keep the loaded schema's types and root
  (Container) attribute names, and must give the same file on every save.

## Where things are

- `lib/grid/` is the grid: `GridModel.js` (data, kept apart from the rows
  shown, so rows can be hidden and sorted), `DHGrid.jsx` (drawing),
  `HotShim.jsx` (the Handsontable-style API that DH code calls),
  `editors.jsx`, `columns.js`, `grid.css`. `lib/grid/README.md` describes it.
- `lib/form/` shows any schema's class as a form: `model.js` reads the
  class and its form layout in `extensions.forms.<form name>` (sections,
  question wording, follow-ups, exclusive values, messages, rules), `engine.js`
  runs the rules, `validate.js` checks answers with `Validator.js`,
  `FormApp.jsx` is the form page (it reuses the grid's editors), `FormTab.js`
  is Schema Editor's Form tab (tables in `formTables.js`, their columns and
  help from the LinkML schema `form_editor.schema.yaml`, WYSIWYG dialog in
  `htmlEditor.js`). `FORM_ENGINE_HELP.md` is the guide for people filling
  in a form, shown inside the form; `FORM_SETUP_HELP.md` is the authors' guide,
  shown by the Form tab's Help button. `web/form.html` builds to `web/dist/form.html` (last step
  of `yarn build:web`; `yarn build:form` alone). `form.html?schema=<template
  folder>&form=<form name>` runs a template's form from
  `dist-schemas/<folder>_schema.yaml.js`, also from disk; the Form tab's
  "Demo form" opens `form.html?from=schema-builder` and hands it the edited
  schema by window message; the page's "Save as one page" writes itself with
  the schema embedded (`lib/form/load.js`). The visual form editor,
  `web/form_editor.html` (built to `web/dist/form_editor.html`, `yarn
  build:form-editor` alone), is `lib/form/FormEditorApp.jsx` with helpers in
  `lib/form/formEdit.js`: it draws the form with `FormApp.jsx` (`reveal`
  shows every element), edits the Form tab's tables and writes them back with
  `tablesToVariation()`. It is also the Form tab's Visual view (Visual /
  Tables switch): `FormTab.js` frames `form_editor.html?from=schema-builder&embedded=1`,
  answers its `FORM_READY` with the schema, and takes each edit from its
  `FORM_EDITOR_CHANGE` message (`lib/form/load.js`); the tab's bar holds the
  editor's controls (`FORM_EDITOR_STATE` up, `FORM_EDITOR_COMMAND` down), so
  the framed editor has no bar of its own. Visual / Tables is chosen at the
  bottom of the tab's Menu; the tab opens on Visual. The Tables view's second
  row (Form details, Sections, Question choices, Rules, Messages) can be
  hidden with `SECOND_TIER = false` in `FormTab.js` (on now); hidden, a
  problem there opens the Visual view and sends `{cmd: 'select', value: id}`.
  In Visual, Menu > Form details… lends the details panel to a dialog. Inside the frame, scroll with
  `scrollToElement()` (FormApp.jsx), never `scrollIntoView()`, which also
  scrolls Schema Builder's page. Tests are in `tests/form/`.
  `SHOW_FORM_TAB` at the top of `lib/SchemaEditor.js` turns the Form tab off
  while forms in `extensions.forms` are still loaded, kept in step with
  renames and deletes (`lib/form/formSync.js`), and saved.
- `web/templates/bail_options/` is the Bail Options form as a schema plus
  `extensions.forms`, converted by `script/form_template_to_schema.py` from
  the JSON of the earlier Form template (1-many tables of sections, elements,
  choices and rules; removed in favour of the Form tab).
- `docs/README_developer.md` covers the app's code and the grid's page
  structure for writing Playwright selectors.
- The `grid` branch of this repository holds the same grid as a demo in
  `grid-prototype/src`. Keep shared grid files the same on both branches.

## Playwright tests and the grid

Most specs in `tests/playwright` were written for Handsontable and still use
its selectors. When fixing one, use the helpers and the `GRID` selector map in
`tests/playwright/playwright_utils.js`. The helpers there (`hotCellLocator`,
`slotCellLocator`, `findSlotRowIndex`, `scrollToSlotRow`, `dhColIndex` and the
rest) already work on the grid with the same arguments.

| Handsontable selector in the specs | Grid selector |
|---|---|
| `.ht_master.handsontable tbody tr`, `.ht_master .htCore tbody tr` | `.dhg-scroll tbody tr[data-r]` |
| `.ht_clone_left.handsontable tbody tr` (frozen part of a row) | the same row: `.dhg-scroll tbody tr[data-r]` |
| `.ht_clone_left.handsontable tbody td` | `td.dhg-frozen` |
| `.htCore tbody td`, `td:nth-of-type(n)` | `td.dhg-cell`; the nth `td` is still the nth shown column; `td[data-c="N"]` picks column-list index N |
| `tr:nth-child(n)` | `.nth(n - 1)` on `tr[data-r]` (a spacer row without `data-r` may come first) |
| `.htCore tbody td.current` | `td.dhg-focus` |
| `.htCore th span`, `.ht_master .htCore thead tr:last-child` | `.dhg-colhead-label`, `.dhg-scroll thead tr:last-child` |
| `.ht_master .wtHolder` (scrolling) | `.dhg-scroll` |
| `div.handsontableEditor.listbox`, `… .listbox td` | `.dhg-dropdown`, `.dhg-dropdown .dhg-option` (placed in `<body>`) |
| `textarea.handsontableInput` | `.dhg-editor .dhg-input`, or `textarea.dhg-longtext` for multi-line text |
| `.htContextMenu td`, `.htItemWrapper` | `.dhg-menu .dhg-menu-item` |

Calls through `hot` (`getSourceDataAtCell`, `countSourceRows`,
`setDataAtCell`, `selectCell`, `getPlugin('hiddenColumns')` and so on) go to
`HotShim` and need no change. A menu cell's ▾ is drawn by CSS, so it is not in
the cell's text. Scope every query to `.tab-pane.show`.
