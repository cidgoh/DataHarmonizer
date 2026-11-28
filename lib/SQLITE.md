# SQLite Data File Format — Implementation Notes

## Overview

DataHarmonizer's JSON and XLSX formats both serialise a **Container** object whose
top-level keys are class (table) names and whose values are arrays of row objects.
The SQLite format follows the same model: each class becomes a table, each slot
becomes a column, and each data row becomes a row in that table.

The implementation is planned on a dedicated branch **`sqlite`** based on
`dh2-1m-rework`.

---

## Dependency: sql.js

[sql.js](https://github.com/sql-js/sql.js) is a port of SQLite compiled to
WebAssembly (WASM).  It runs entirely in the browser with no server component.

```
yarn add sql.js
```

The npm package ships two files that matter:

| File | Size | Purpose |
|------|------|---------|
| `sql-wasm.js` | ~200 KB | JS loader / API |
| `sql-wasm.wasm` | ~1 MB | WASM binary |

The JS loader needs to find the WASM binary at runtime via a `locateFile`
callback.  How that URL is supplied depends on the deployment mode (see below).

---

## Deployment Modes and WASM Serving

### HTTP (normal dev/production server)

The WASM file can be copied into `dist/scripts/` by webpack's `CopyPlugin` and
served over HTTP.  The `locateFile` callback returns a simple relative URL:

```javascript
// webpack.config.js — add to CopyPlugin patterns
{ from: 'node_modules/sql.js/dist/sql-wasm.wasm', to: 'scripts/sql-wasm.wasm' }

// At runtime
const SQL = await initSqlJs({
  locateFile: () => `${staticAssetPath}scripts/sql-wasm.wasm`,
});
```

### File:// Protocol (websolo / offline use)

`fetch()` is blocked on `file://` URLs, so serving the WASM from a relative path
does **not** work when the user opens `index.html` directly from disk.

The solution is to embed the WASM as a **base64 data URL** at build time using
webpack's `asset/inline` module type:

```javascript
// webpack.config.js
{
  test: /sql-wasm\.wasm$/,
  type: 'asset/inline',   // embeds the binary as a base64 data: URL
}
```

The `locateFile` callback then returns the inlined data URL directly:

```javascript
import sqlWasm from 'sql.js/dist/sql-wasm.wasm';  // resolved to data: URL by webpack

const SQL = await initSqlJs({ locateFile: () => sqlWasm });
```

This adds ~1.3 MB to the bundle but makes the format work with no server.

---

## Dynamic Import (keep base bundle lean)

SQLite is an optional format.  Wrapping the `sql.js` load in a dynamic `import()`
ensures the ~1.3 MB cost is only paid when the user actually opens or saves a
`.sqlite` file:

```javascript
async function getSqlJs() {
  const { default: initSqlJs } = await import('sql.js');
  const { default: sqlWasm }   = await import('sql.js/dist/sql-wasm.wasm');
  return initSqlJs({ locateFile: () => sqlWasm });
}
```

---

## Save: `saveSQLiteDataFile()`

Location: `lib/utils/files.js` (or a new `lib/utils/sqlite.js`)

```
Container  →  sql.js Database  →  Uint8Array  →  Blob download
```

Pseudocode:

```javascript
export async function saveSQLiteDataFile(context, filename) {
  const SQL = await getSqlJs();
  const db  = new SQL.Database();

  for (const [className, dh] of Object.entries(context.dhs)) {
    const slots    = dh.slots;
    const colNames = slots.map(s => s.name);
    const rows     = dh.hot.getSourceData();

    // CREATE TABLE
    const cols = colNames.map(c => `"${c}" TEXT`).join(', ');
    db.run(`CREATE TABLE IF NOT EXISTS "${className}" (${cols});`);

    // INSERT rows
    const placeholders = colNames.map(() => '?').join(', ');
    const stmt = db.prepare(
      `INSERT INTO "${className}" VALUES (${placeholders});`
    );
    for (const row of rows) {
      if (rowIsEmpty(row)) continue;
      stmt.run(colNames.map((_, i) => row[i] ?? null));
    }
    stmt.free();
  }

  const bytes = db.export();          // Uint8Array
  db.close();

  const blob = new Blob([bytes], { type: 'application/x-sqlite3' });
  triggerDownload(blob, filename);    // existing DH download helper
}
```

All values are stored as TEXT (matching DH's string-centric data model).
Multivalued cells use the schema's list delimiter unchanged.

---

## Load: `openSQLiteDataFile()`

Location: same as above

```
Blob / ArrayBuffer  →  sql.js Database  →  Container  →  DH hot.loadData()
```

Pseudocode:

```javascript
export async function openSQLiteDataFile(arrayBuffer, context) {
  const SQL = await getSqlJs();
  const db  = new SQL.Database(new Uint8Array(arrayBuffer));

  const container = {};
  for (const { name: tableName } of db.exec("SELECT name FROM sqlite_master WHERE type='table';")[0]?.values ?? []) {
    const result = db.exec(`SELECT * FROM "${tableName}";`);
    if (!result.length) { container[tableName] = []; continue; }
    const { columns, values } = result[0];
    container[tableName] = values.map(row =>
      Object.fromEntries(columns.map((col, i) => [col, row[i] ?? '']))
    );
  }
  db.close();

  return container;   // caller maps this into DH instances as with JSON load
}
```

---

## Toolbar Integration

### `lib/toolbar.html`

Add a **Save As** option and an **Open** option alongside the existing
JSON/XLSX entries:

```html
<!-- inside the Save As dropdown -->
<a class="dropdown-item" id="save-as-sqlite-item" href="#">SQLite (.sqlite)</a>

<!-- inside the Open / file input section -->
<!-- the existing file input accepts additional extension -->
```

The file input's `accept` attribute gains `.sqlite`:

```html
<input type="file" id="open-file-input" accept=".xlsx,.xls,.tsv,.csv,.json,.sqlite" …>
```

### `lib/Toolbar.js`

Wire the new menu item and file-type detection:

```javascript
// Save As
$('#save-as-sqlite-item').on('click', () =>
  saveSQLiteDataFile(this.context, this._currentBaseName() + '.sqlite')
);

// Open — extend the existing openDataFile() type switch
case 'sqlite':
  container = await openSQLiteDataFile(await file.arrayBuffer(), this.context);
  this._loadContainer(container);
  break;
```

---

## Edge Cases

| Scenario | Handling |
|----------|----------|
| Multivalued cells | Stored and read as delimited strings — no conversion needed |
| Numeric-looking values | Stored as TEXT (sql.js column affinity) to match DH's string model |
| Table name conflicts | Schema class names are used verbatim; quoted with `"…"` |
| Missing columns on load | Unmapped columns are ignored (same as JSON load) |
| `file://` WASM load | Base64 inline asset via `asset/inline` (see above) |
| Large files | sql.js operates entirely in memory; warn if `db.export()` > ~50 MB |

---

## TODO / Open Questions

- [ ] Add `.sqlite` to the `export_formats` map in `AppContext.js` so the
      Export-To dropdown can include it.
- [ ] Decide whether to store schema metadata (id, version) in a reserved
      `_dh_meta` table for round-trip fidelity.
- [ ] Confirm `asset/inline` size impact is acceptable for websolo builds
      (~1.3 MB addition to main bundle).
- [ ] Add Playwright test: save as SQLite → reload → verify row data matches.
