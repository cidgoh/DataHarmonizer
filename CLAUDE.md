# DataHarmonizer: notes for Claude

DataHarmonizer (DH) is a browser-based tool for entering and validating tabular
data against a LinkML schema. It has two apps: the data entry page
(`web/index.html`) and the Schema Builder (`web/schema_builder.html`).

This branch (grid-beta) replaces Handsontable with DH's own React grid in
`lib/grid`, so DH can be used without a commercial licence. No Handsontable
code or CSS should come back.

## Commands

Yarn is the package manager.

- `yarn build:web` builds both apps into `web/dist` (one self-contained
  `index.html` and `schema_builder.html`, plus schema script files in
  `web/dist/dist-schemas`). `web/dist` is not committed, so rebuild after each pull.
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
- `docs/README_developer.md` covers the app's code and the grid's page
  structure for writing Playwright selectors.
- The `grid` branch of this repository holds the same grid as a demo in
  `grid-prototype/src`. Keep shared grid files the same on both branches.
