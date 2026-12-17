# DHGrid: a Handsontable-free grid prototype for DataHarmonizer

A React grid with a Handsontable-compatible adapter (`HotShim`) so that
`lib/DataHarmonizer.js` can swap `new Handsontable(root, settings)` for
`new HotShim(root, settings)` with few other changes. Scope: one schema, one
tab, one class.

## Layout

- `src/GridModel.js` raw record rows plus a derived view (hidden rows removed,
  sort applied). Every public API uses physical (record) row numbers.
- `src/HotShim.jsx` the subset of the Handsontable API that DataHarmonizer calls
  (settings, hooks, getData/setDataAtCell, alter, hiddenRows/hiddenColumns
  plugins, selection, undo/redo, context menu).
- `src/DHGrid.jsx` React view: virtual rows, sticky nested header, frozen
  columns, keyboard, TSV copy/paste, column resize, header-click sort.
- `src/PagedModel.js` the same model over a paged source (count/fetch/save),
  for very large tables or a database API.
- `src/editors.jsx` text, key-value select (shows label, stores value),
  multi-select, date/datetime/time editors (Flatpickr).
- `src/columns.js` column definitions from DataHarmonizer's getColumns() output.
- `demo/` the Influenza class with a mini validator and toolbar;
  `demo/simServer.js` a simulated million-record server.
- `scripts/export_class.py` exports one class of a schema.json for the demo.

## Commands

    npm install
    npm run dev      # demo at http://localhost:5173
    npm test         # Vitest + jsdom
    npm run build    # static demo in ../dist
