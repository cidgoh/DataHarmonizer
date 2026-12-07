/**
 * Save and load DataHarmonizer data as SQLite databases.
 *
 * Uses sql.js (a WebAssembly port of SQLite), loaded on demand via dynamic
 * import so the WASM cost is only paid when the user opens/saves a .sqlite file.
 *
 * The WASM binary is stored as a pre-encoded base64 string in sql-wasm-b64.js
 * (a plain JS module) to avoid webpack 5's WASM magic-byte processing, which
 * fires before loaders/rules and cannot be suppressed without experiments flags.
 * This also works on file:// (websolo) origins where fetch() is blocked.
 *
 * To regenerate sql-wasm-b64.js after upgrading sql.js run from the repo root:
 *   node -e "const fs=require('fs');const w=fs.readFileSync('node_modules/sql.js/dist/sql-wasm.wasm');fs.writeFileSync('lib/utils/sql-wasm-b64.js','export default \''+w.toString('base64')+'\';\\n');"
 */

import { saveAs } from 'file-saver';
import { MULTIVALUED_DELIMITER } from './fields';

/**
 * Lazily load sql.js and its WASM binary.
 * Both are dynamic imports so they land in a separate chunk, not the main bundle.
 */
async function getSqlJs() {
  const { default: initSqlJs } = await import('sql.js');
  const { default: sqlWasmB64 } = await import('./sql-wasm-b64.js');
  // Decode base64 → Uint8Array and pass directly to sql.js via wasmBinary,
  // bypassing sql.js's own fetch() call (which fails on file:// origins).
  const wasmBinary = Uint8Array.from(atob(sqlWasmB64), c => c.charCodeAt(0));
  return initSqlJs({ wasmBinary });
}

// ---------------------------------------------------------------------------
// Column-definition helpers
// ---------------------------------------------------------------------------

/**
 * Map a slot's LinkML datatype URI to a SQLite type affinity.
 * Any type not explicitly numeric falls back to TEXT (SQLite has no native
 * date, URI, or boolean type).
 */
function _sqliteType(datatype) {
  if (!datatype) return 'TEXT';
  const d = String(datatype).toLowerCase();
  if (d.includes('integer') || d.includes(':int') || d.includes('long')
      || d.includes('nonnegativeinteger') || d.includes('positiveinteger')) return 'INTEGER';
  if (d.includes('float') || d.includes('double')) return 'REAL';
  if (d.includes('decimal')) return 'NUMERIC';
  return 'TEXT';
}

/**
 * Return the name of the SQLite temporal function that validates a given
 * datatype, or null if the type is not a date/time type.
 * Check 'datetime' before 'date' and 'time' to avoid prefix false-matches.
 */
function _temporalFn(datatype) {
  if (!datatype) return null;
  const d = String(datatype).toLowerCase();
  if (d.includes('datetime')) return 'datetime';
  if (d.includes('date'))     return 'date';
  if (d.includes('time'))     return 'time';
  return null;
}

/**
 * Convert a LinkML `ifabsent` expression to a SQL literal suitable for
 * use in a DEFAULT clause.  Returns null if the format is unrecognised.
 *
 * Mirrors DataHarmonizer._evaluateIfAbsent() but produces SQL-quoted output.
 */
function _ifabsentToDefault(ifabsent) {
  if (!ifabsent) return null;
  const s = String(ifabsent).trim();
  const q = v => "'" + String(v).replace(/'/g, "''") + "'";
  let m;
  m = s.match(/^string\((.+)\)$/);            if (m) return q(m[1]);
  m = s.match(/^int\((-?\d+)\)$/);             if (m) return m[1];
  m = s.match(/^float\((-?\d+(?:\.\d+)?)\)$/); if (m) return m[1];
  if (s === 'True')  return '1';
  if (s === 'False') return '0';
  m = s.match(/^date\("(.+)"\)$/);             if (m) return q(m[1]);
  m = s.match(/^datetime\("(.+)"\)$/);         if (m) return q(m[1]);
  m = s.match(/^[A-Z][A-Za-z0-9]*\((.+)\)$/); if (m) return q(m[1]); // EnumName(choice)
  return null;
}

/**
 * Build a single SQLite column definition string for `colName`.
 * Encodes type affinity, DEFAULT (from ifabsent), CHECK constraints, and
 * PRIMARY KEY / UNIQUE (from identifier).  When `isPK` is true the column
 * carries the table's single-column PRIMARY KEY.
 *
 * CHECK constraints added per type:
 *   • Multivalued      — json_valid(col) AND json_type(col) = 'array'
 *                        (values stored as JSON arrays; per-element range/
 *                        temporal/URI checks are skipped — they'd apply to
 *                        the whole JSON string, not individual elements)
 *                      — json_array_length(col) >= minimum_cardinality
 *                      — json_array_length(col) <= maximum_cardinality
 *   • Numeric min/max  — from slot.minimum_value / maximum_value (or any_of)
 *   • Temporal         — date()/datetime()/time() IS NOT NULL rejects values
 *                        that SQLite cannot parse as the declared type
 *
 * All checks are wrapped in a NULL guard ("col" IS NULL OR …) so that empty
 * DH cells (stored as SQL NULL) always pass — without it, date(NULL) IS NOT
 * NULL evaluates to FALSE and would reject every empty temporal cell.
 */
function _colDef(colName, slot, isPK) {
  const type = _sqliteType(slot?.datatype);
  let def = `"${colName}" ${type}`;

  if (slot) {
    const dflt = _ifabsentToDefault(slot.ifabsent);
    if (dflt !== null) def += ` DEFAULT ${dflt}`;

    const checks = [];

    if (slot.multivalued) {
      // Multivalued fields are stored as JSON arrays.  Validate structure only;
      // per-element constraints (range, format) are not enforced at the SQL level.
      checks.push(`json_valid("${colName}")`);
      checks.push(`json_type("${colName}") = 'array'`);
      // Cardinality bounds — json_array_length() returns NULL for NULL input,
      // but the outer NULL guard already bypasses all checks for NULL cells.
      if (slot.minimum_cardinality != null)
        checks.push(`json_array_length("${colName}") >= ${slot.minimum_cardinality}`);
      if (slot.maximum_cardinality != null)
        checks.push(`json_array_length("${colName}") <= ${slot.maximum_cardinality}`);
    } else {
      // Scalar field checks.

      // Numeric range constraints (top-level or inside any_of).
      const minVal = slot.minimum_value
        ?? slot.any_of?.find(a => a.minimum_value != null)?.minimum_value;
      const maxVal = slot.maximum_value
        ?? slot.any_of?.find(a => a.maximum_value != null)?.maximum_value;
      if (minVal != null) checks.push(`"${colName}" >= ${minVal}`);
      if (maxVal != null) checks.push(`"${colName}" <= ${maxVal}`);

      // Temporal format validation: SQLite returns NULL for unparseable values.
      const tempFn = _temporalFn(slot.datatype);
      if (tempFn) checks.push(`${tempFn}("${colName}") IS NOT NULL`);
    }

    // NULL guard: empty DH cells are stored as SQL NULL and must always pass.
    if (checks.length) {
      def += ` CHECK ("${colName}" IS NULL OR (${checks.join(' AND ')}))`;
    }

    if (isPK)                 def += ' PRIMARY KEY';
    else if (slot.identifier) def += ' UNIQUE';
  }

  return def;
}

// ---------------------------------------------------------------------------

/**
 * Save container data to a SQLite file and trigger a download.
 *
 * Column definitions are enriched from the loaded schema (via `dhs`):
 *   • Type affinity — INTEGER / REAL / NUMERIC / TEXT from slot.datatype
 *   • DEFAULT       — from slot.ifabsent
 *   • CHECK         — from slot.minimum_value / maximum_value (or any_of entries)
 *   • PRIMARY KEY   — single-column identifier; UNIQUE for composite identifiers
 *
 * @param {Object}  containerDatasets  Return value of Toolbar.getContainerData() —
 *                                     { table_name: [ {col: val, …}, … ] }
 * @param {string}  baseName           Filename base (without extension).
 * @param {?FileSystemFileHandle} saveTarget  File System Access API handle, or null.
 * @param {Object}  dhs                context.dhs — map of template_name → DH instance.
 */
export async function saveSQLiteDataFile(containerDatasets, baseName, saveTarget = null, dhs = {}) {
  const SQL = await getSqlJs();
  const db  = new SQL.Database();

  for (const [tableName, rows] of Object.entries(containerDatasets)) {
    if (!rows.length) continue;  // no column info available for empty tables

    const colNames = Object.keys(rows[0]);

    // Build a slot lookup for this table (keyed by slot.name).
    const dh = Object.values(dhs).find(d => d.container_name === tableName);
    const slotByName = {};
    for (const slot of dh?.slots ?? []) {
      slotByName[slot.name] = slot;
    }

    // Identifier column(s): single → PRIMARY KEY on column, multiple → table-level.
    const identifierCols = colNames.filter(c => slotByName[c]?.identifier);
    const useSinglePK    = identifierCols.length === 1;

    const colDefs = colNames.map(c =>
      _colDef(c, slotByName[c], useSinglePK && slotByName[c]?.identifier)
    );
    // Composite primary key as a table-level constraint.
    if (identifierCols.length > 1) {
      colDefs.push(`PRIMARY KEY (${identifierCols.map(c => `"${c}"`).join(', ')})`);
    }

    db.run(`CREATE TABLE IF NOT EXISTS "${tableName}" (${colDefs.join(', ')});`);

    // In robot mode, row 0 contains ROBOT directive strings (not data) and must
    // be excluded from the SQLite output — those values would fail CHECK constraints.
    const dataRows = dh?._application === 'robot' ? rows.slice(1) : rows;
    const placeholders = colNames.map(() => '?').join(', ');
    const stmt = db.prepare(`INSERT INTO "${tableName}" VALUES (${placeholders});`);
    for (const row of dataRows) {
      stmt.run(colNames.map(c => {
        const v = row[c];
        if (v === null || v === undefined || v === '') return null;
        if (slotByName[c]?.multivalued) {
          // HOT cells always store multivalued data with MULTIVALUED_DELIMITER ('|').
          const parts = String(v).split(MULTIVALUED_DELIMITER).filter(p => p !== '');
          return JSON.stringify(parts);
        }
        return String(v);
      }));
    }
    stmt.free();
  }

  const bytes = db.export();
  db.close();

  const blob = new Blob([bytes], { type: 'application/x-sqlite3' });

  if (saveTarget) {
    const writable = await saveTarget.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }

  saveAs(blob, `${baseName}.sqlite`);
}

/**
 * Load a SQLite file and return raw_data for Toolbar.loadTabularData().
 *
 * Table names in the SQLite file are matched to DH templates by checking
 * dh.container_name, dh.template.name, and dh.template.title in that order.
 *
 * @param {ArrayBuffer} arrayBuffer  Contents of the .sqlite file.
 * @param {Object}      context      DataHarmonizer AppContext instance.
 * @returns {Object} raw_data keyed by template_name, compatible with loadTabularData.
 */
export async function openSQLiteDataFile(arrayBuffer, context) {
  const SQL = await getSqlJs();
  const db  = new SQL.Database(new Uint8Array(arrayBuffer));

  // Read every table from the SQLite file.
  const sqliteTables = {};
  const listResult = db.exec("SELECT name FROM sqlite_master WHERE type='table';");
  if (listResult.length) {
    for (const [tableName] of listResult[0].values) {
      const result = db.exec(`SELECT * FROM "${tableName}";`);
      if (!result.length) {
        sqliteTables[tableName] = { columns: [], rows: [] };
      } else {
        const { columns, values } = result[0];
        sqliteTables[tableName] = { columns, rows: values };
      }
    }
  }
  db.close();

  // Match each DH template to a SQLite table.
  const raw_data = {};
  for (const [template_name, dh] of Object.entries(context.dhs)) {
    // Try container_name first (the name used when saving), then template identifiers.
    const candidates = [
      dh.container_name,
      dh.template?.name,
      dh.template?.title,
    ].filter(Boolean);

    let match = null;
    let matchedName = null;
    for (const candidate of candidates) {
      if (sqliteTables[candidate]) {
        match = sqliteTables[candidate];
        matchedName = candidate;
        break;
      }
    }
    if (!match || !match.columns.length) continue;

    const { columns, rows } = match;
    const matches = columns.filter(col =>
      dh.slot_names.includes(col) || dh.slot_titles.includes(col)
    ).length;

    // Identify which column indices hold multivalued slots so that JSON arrays
    // stored by saveSQLiteDataFile are converted back to MULTIVALUED_DELIMITER-
    // separated strings that DH expects internally.
    const slotByColName = {};
    for (const slot of dh?.slots ?? []) slotByColName[slot.name] = slot;
    const multivaluedCols = new Set(
      columns.reduce((acc, col, i) => {
        if (slotByColName[col]?.multivalued) acc.push(i);
        return acc;
      }, [])
    );

    raw_data[template_name] = {
      header: columns,
      data: rows.map(row =>
        row.map((v, i) => {
          if (v === null) return '';
          const s = String(v);
          if (multivaluedCols.has(i)) {
            try {
              const parsed = JSON.parse(s);
              if (Array.isArray(parsed)) return parsed.join(MULTIVALUED_DELIMITER);
            } catch (_) { /* not valid JSON — return as-is */ }
          }
          return s;
        })
      ),
      matches,
      table_name: matchedName,
    };
  }

  return raw_data;
}
