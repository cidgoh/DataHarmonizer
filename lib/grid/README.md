# Grid reference

DataHarmonizer's spreadsheet grid. It replaced Handsontable, and answers the
same settings, calls and hooks that DataHarmonizer and Schema Builder used, so
most code reads as it did. This page lists what the grid supports and where it
differs. Code comments point here instead of to Handsontable's documentation.

    import HotShim from './grid/HotShim.jsx';
    const hot = new HotShim(rootElement, settings);   // was: new Handsontable(rootElement, settings)

Files: `HotShim.jsx` (the API on this page), `DHGrid.jsx` (the React view),
`GridModel.js` (rows and the shown view), `PagedModel.js` (a paged row source),
`editors.jsx`, `FilterMenu.jsx`, `columns.js`, `clipboard.js`, `grid.css`.
Tests are in `tests/grid/`. The stand-alone demo page is in `grid-prototype/`.

## Rows: physical and visual

A physical row is a record's place in the data. A visual row is its place on
screen, after sorting, moved rows and filters. Hidden rows keep their visual
number, as in Handsontable.

- `rowIndexing: 'visual'` (DataHarmonizer's setting) follows Handsontable 15:
  `getDataAtCell`, `setDataAtCell`, `selectCell`, `getSelected`,
  `getCellMeta`, `alter`, the `hiddenRows` plugin and the row arguments of
  hooks take visual rows; `getSourceDataAtCell`, `setSourceDataAtCell`,
  `getSourceDataAtRow` and `cells()` take physical rows.
- `rowIndexing: 'physical'` (the default) uses physical rows everywhere.
- `toPhysicalRow(row)` and `toVisualRow(row)` convert. Columns are never
  reordered, so `toPhysicalColumn` and `toVisualColumn` return their argument.

## Settings

Given to the constructor or to `updateSettings()`. Settings not listed are
stored and ignored.

- `data`, `columns`: rows as arrays (or objects, when every column's `data` is
  a property name) and column definitions. A column takes `data`, `title`,
  `type`, `source`, `readOnly`, `className`, `renderer`, `width`, `editor`,
  `filter` and DataHarmonizer's own keys (`datatype`, `multivalued`,
  `flatpickrConfig`, `meta`).
- `colHeaders` (true, an array or a function of the column), `nestedHeaders`
  (two rows: section groups and column titles), `rowHeaders` (true, false or
  `'physical'` to number by record).
- `fixedColumnsLeft` / `fixedColumnsStart`: frozen columns. The header rows are
  always frozen.
- `colWidths`, `manualColumnResize`, `height`, `width`, `minRows`,
  `minSpareRows`, `readOnly`, `cells(physicalRow, col, prop)`,
  `cellClassName(physicalRow, col)`.
- `hiddenColumns: {columns: [...]}`, `hiddenRows: {rows: [...]}`.
- `columnSorting` / `multiColumnSorting` (with `compareFunctionFactory`),
  `manualRowMove`, `filters`, `contextMenu`, `search`.
- `dateFormat`, `datetimeFormat`, `timeFormat`: picker formats.
- Any setting named like a hook (`beforeChange`, `afterSelection`...) is a
  hook. Giving it again in `updateSettings()` replaces the earlier one;
  hooks added with `addHook()` stay.

Handsontable settings that do nothing here: `manualRowResize`,
`rowHeights`, `viewportRowRenderingOffset`, `invalidCellClassName`,
`outsideClickDeselects`, `copyPaste` (copy and paste are always on, as
tab-separated text) and `licenseKey`.

## Loading data

- `loadData(data)` and `updateData(data)` replace all rows, clear the sort,
  hidden rows and the selection, and run `afterLoadData`. Like Handsontable,
  they do not run `beforeChange`/`afterChange`, and cell meta stored with
  `setCellMeta()` is dropped with the old rows.
- `getData()`, `getSourceData()`, `getDataAtRow()`, `getDataAtCol()`,
  `getSourceDataAtRow()`, `countRows()`, `countSourceRows()`,
  `countVisibleRows()`, `countEmptyRows()`, `isEmptyRow()`, `clear()`.
- `alter('insert_row_above' | 'insert_row_below' | 'remove_row', row, amount, source)`.
- `setDataSource(source)` switches to a paged source (`PagedModel`) for very
  large tables or a database API; `setDataSource(null)` switches back.

## Batching: suspendExecution

`suspendExecution()` / `resumeExecution()` (also `suspendRender()` /
`resumeRender()`, `batch(fn)`) hold redraws and hook-driven updates until the
outermost resume, then redraw once. Calls nest.

## Hooks

`addHook(name, fn)`, `addHookOnce`, `removeHook`, `hasHook`, `runHooks`. Hooks
are called with `this` as the grid. Row arguments follow `rowIndexing`.

- Data: `beforeChange(changes, source)` (return false to cancel; changes can be
  edited in place, or set to null to drop one), `afterChange`,
  `afterLoadData`, `afterCreateRow`, `beforeRemoveRow`, `afterRemoveRow`,
  `afterUndo`, `afterRedo`, `afterSaveRefused`.
- Selection and editing: `afterSelection(row, col, row2, col2)`,
  `afterSelectionEnd`, `afterDeselect`, `afterBeginEditing`,
  `afterEditorClose`, `beforeKeyDown(event)`,
  `beforeOnCellMouseDown(event, coords, td)`, `afterOnCellMouseDown`.
- Drawing: `beforeRender`, `afterRender`,
  `afterRenderer(td, row, col, prop, value, cellProperties)`,
  `afterGetColHeader(col, th, level)`, `afterScrollVertically`,
  `afterScrollHorizontally`, `afterColumnResize`.
- Rows and columns: `afterColumnSort`, `beforeFilter`, `afterFilter`,
  `beforeRowMove(rows, finalIndex, dropIndex, movePossible)`, `afterRowMove`.

### Change sources

The `source` given to `beforeChange` and `afterChange`:

- `'edit'`: typed in a cell, or picked in an editor.
- `'CopyPaste.paste'`, `'CopyPaste.cut'`.
- `'UndoRedo.undo'`, `'UndoRedo.redo'`. Undo and redo run `beforeChange`, so
  checks there apply to them too.
- `'ContextMenu.removeRow'` (for row removal hooks).
- Any string passed to `setDataAtCell(..., source)`, such as DataHarmonizer's
  `'upload'`, `'robot_init'` and `'locale_confirm'`.

## Cell types and editors

A column's `type`, `source` and `datatype` pick its editor (`columns.js`):

- `source` with `type: 'key-value-list'` (or any other type): a single-choice
  menu that shows each choice's label and stores its value. Menu names show as
  headings that cannot be picked.
- `source` with `type: 'autocomplete'` or `multivalued`: a multiple-choice menu,
  values joined with the multivalued delimiter.
- `type: 'dh.date' | 'dh.datetime' | 'dh.time'`: a Flatpickr calendar or time
  picker, with the slot's menu beside it when the column has one.
- `type: 'checkbox'`: a tick box storing `checkedTemplate` /
  `uncheckedTemplate`.
- `type: 'numeric'` or a numeric `datatype`, or `type: 'text'`: a one-line box.
- Anything else: a multi-line text box.

Menus of more than 100 choices draw only the rows in view. A click selects a
cell; a second click, a double click, Enter or F2 edits it.

`getActiveEditor()` gives the open editor (`row`, `col`, `TD`,
`getBoxes()` for placing messages beside it, `close()` /
`finishEditing()` to close it without saving), or null.

## Cell meta and read-only cells

- `getCellMeta(row, col)` returns a new object each call: the column's
  settings, then what `cells()` returns, then anything stored with
  `setCellMeta()`. Changing that object changes nothing; use
  `setCellMeta(row, col, key, value)`, `setCellMetaObject()` or
  `removeCellMeta()`.
- Stored meta stays with its record through sorting, filtering, hiding,
  moving and inserting rows, and goes with it when the row is removed or the
  data reloaded.
- Do not call `getCellMeta()` inside `cells()`: it calls `cells()` again.
- `getColumnMeta(col)`: the column's settings.
- A read-only cell (column or `cells()` `readOnly`, or the `readOnly` setting)
  gets the class `htDimmed`, as in Handsontable, and cannot be edited.

## Plugins

`getPlugin(name)` returns:

- `hiddenRows`: `hideRows(rows)`, `showRows(rows)`, `hideRow()`, `showRow()`,
  `getHiddenRows()`, `isHidden(row)`, and `setHiddenRows(rows)` to replace the
  hidden set in one step. Hidden rows stay in the data.
- `hiddenColumns`: `hideColumns(cols)`, `showColumns(cols)`, `hideColumn()`,
  `showColumn()`, `getHiddenColumns()`, `isHidden(col)`.
  `updateSettings({hiddenColumns: {columns: [...]}})` replaces the hidden set;
  `showColumns()` unhides without touching other settings.
- `columnSorting` / `multiColumnSorting`: `sort({column, sortOrder})` (or an
  array of them), `clearSort()`, `getSortConfig(column)`, `isSorted()`.
- `manualRowMove`: `moveRow(row, finalIndex)`, `moveRows(rows, finalIndex)`.
- `undoRedo` / `UndoRedo`: `undo()`, `redo()`, `isUndoAvailable()`,
  `isRedoAvailable()`, `clear()`. Also `hot.undo()` and `hot.redo()`.
- `search`: `query(text, callback, queryMethod)` searches the raw records,
  hidden ones included, and marks hits with `htSearchResult`; `clear()`,
  `getQuery()`, `results()`, `rows()`, `shown(opts)`, `next(opts)`,
  `previous(opts)` (step to the next hit, by row or by column).
- `filters`: `addCondition(col, name, args, operation)`,
  `removeConditions(col)`, `clearConditions(col)`, `getConditions()`,
  `exportConditions()`, `filter()`. Conditions: `empty`, `not_empty`, `eq`,
  `neq`, `begins_with`, `ends_with`, `contains`, `not_contains`, `by_value`.
  Filtered rows leave the visual rows; they are not hidden rows. A column's
  header filter menu (`filter: true` on the column) uses the same conditions.

## Context menu

`contextMenu: true` gives Insert row above, Insert row below and Remove row(s).
`contextMenu: {items: {key: item}}` or an array of keys and items sets the
menu. An item takes `name` (text or a function), `hidden()`, `disabled()`,
`callback(key, selection)` and `'---------'` for a separator; `row_above`,
`row_below` and `remove_row` without a callback do the default action.
Functions are called with `this` as the grid.

## Selection and scrolling

- `selectCell(row, col, row2, col2, scrollToCell)`, `selectCells()`,
  `selectRows()`, `selectColumns()`, `selectAll()`, `deselectCell()`,
  `getSelected()`, `getSelectedLast()`, `getSelectedRange()`,
  `getSelectedRangeLast()`, `isListening()`.
- `scrollViewportTo(row, col)` or `scrollViewportTo({row, col,
  verticalSnap, horizontalSnap})`, with `'top' | 'bottom' | 'center'` and
  `'start' | 'end' | 'center'`.
- `scrollToCell(row, col, {align: 'auto' | 'center' | 'nearest', smooth})`:
  `'auto'` centers the cell when it is not fully in view; `'center'` always
  centers its row.
- `stepThrough(cells, dir, {byColumn, scope, align, smooth})` steps through a
  list of cells (such as validation errors), showing a hidden row before
  selecting it when `scope` is `'all'`. `rowsIn('shown' | 'all')` gives the
  rows to check.
- `getCell(row, col)`, `getCoords(td)`, `getViewportRect()`,
  `getFrozenWidth()`, `getScrollElement()`, `getContentWidth()`,
  `getFirstFullyVisibleRow()` and the other `...FullyVisible...` calls.

## Columns and headers

`propToCol(prop)`, `colToProp(col)`, `countCols()`,
`getColHeader(col, level)`, `getColWidth(col)`, `getSettings()`,
`render()`, `refreshDimensions()`, `destroy()`.

## DOM structure

One table, so a cell has one element, frozen columns included:

- `.dhg-root` > `.dhg-scroll` (the scrolling box) > `table.dhg-table`.
- Header: `thead` with a section row (`th.dhg-group`) and a title row
  (`th.dhg-colhead[data-c]`).
- Body: `tr[data-r]` per drawn row (`data-r` is the physical row), starting
  with `th.dhg-rowhead`, then `td.dhg-cell[data-c]` per shown column
  (`data-c` is the column index, so hidden columns don't shift it). A cell's
  text is in `.dhg-text`.
- Frozen cells have `dhg-frozen`; the selected cell `dhg-focus`; read-only
  cells `htDimmed`; menu cells `dhg-has-menu` (the ▾ is drawn by CSS, not
  text); search hits `htSearchResult`.
- An open editor is inside its cell, in `.dhg-editor`; menus open in
  `.dhg-dropdown`.
- Rows are drawn only near the view (row virtualization), so a far-off row has
  no element until scrolled to.

For tests, a cell is
`page.locator('.tab-pane.show .dhg-scroll tbody tr').nth(row).locator(`td[data-c="${col}"]`)`.
