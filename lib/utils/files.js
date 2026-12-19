import { utils as XlsxUtils, writeFile, write } from 'xlsx/xlsx.js';
import { saveAs } from 'file-saver';
import { dhAlert } from './dialog';

const DEFAULT_SHEETNAME = 'Sheet1';

// ---------------------------------------------------------------------------
// File System Access API helpers
// ---------------------------------------------------------------------------

/** Map of bare extension → { MIME type, file extension array } for pickers. */
const _PICKER_TYPES = {
  csv:  { desc: 'CSV file',          mime: 'text/csv',                                                                   exts: ['.csv']  },
  tsv:  { desc: 'TSV file',          mime: 'text/tab-separated-values',                                                  exts: ['.tsv']  },
  json: { desc: 'JSON file',         mime: 'application/json',                                                           exts: ['.json'] },
  xlsx: { desc: 'Excel spreadsheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',         exts: ['.xlsx'] },
  xls:  { desc: 'Excel spreadsheet', mime: 'application/vnd.ms-excel',                                                  exts: ['.xls']  },
  yaml: { desc: 'YAML file',         mime: 'text/yaml',                                                                  exts: ['.yaml', '.yml'] },
  yml:  { desc: 'YAML file',         mime: 'text/yaml',                                                                  exts: ['.yaml', '.yml'] },
  html: { desc: 'HTML file',         mime: 'text/html',                                                                  exts: ['.html'] },
};

/**
 * Prompt the user to pick a save location using the File System Access API.
 *
 * Returns a FileSystemFileHandle (single file, via showSaveFilePicker) or a
 * FileSystemDirectoryHandle (multiple files, via showDirectoryPicker), or
 * null when:
 *   - the API is unavailable (Firefox, Safari, file:// origin), or
 *   - the user dismisses the OS dialog.
 * Callers treat null as "fall back to the existing saveAs() behaviour."
 *
 * IMPORTANT: must be called while still inside the user-gesture call stack.
 * runBehindLoadingScreen() delays via setTimeout and breaks the gesture chain.
 *
 * @param {string} suggestedName  Suggested filename for the OS dialog.
 * @param {string} ext            File extension string (may include variant
 *                                label, e.g. "csv (UTF-8, no BOM)").
 * @param {number} fileCount      Number of files that will be written.
 */
export async function pickSaveTarget(suggestedName, ext, fileCount = 1, startIn = null) {
  const base = ext.split(' ')[0];  // strip " (UTF-8, no BOM)" etc.

  if (fileCount > 1) {
    if (!('showDirectoryPicker' in window)) return null;
    try {
      return await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch (e) {
      if (e.name === 'AbortError') return null;   // user cancelled → fallback
      throw e;
    }
  }

  if (typeof window.showSaveFilePicker !== 'function') return null;
  const t = _PICKER_TYPES[base];
  const types = t
    ? [{ description: t.desc, accept: { [t.mime]: t.exts } }]
    : [{ description: 'Data file', accept: { 'application/octet-stream': [`.${base}`] } }];
  const opts = { suggestedName, types };
  if (startIn) opts.startIn = startIn;
  try {
    return await window.showSaveFilePicker(opts);
  } catch (e) {
    if (e.name === 'AbortError') return null;
    throw e;
  }
}

/**
 * Write a Blob to a FileSystemFileHandle obtained from the File System
 * Access API.  Used by exportWorkbook and exportJsonFile.
 */
async function _writeToHandle(handle, blob) {
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

/**
 * Asynchronously accesses and imports a module from a specified folder path.
 *
 * This function dynamically imports a module from a given folder path using
 * the provided `folder_path`. It returns the default export of the module.
 * If the import fails, an error message is logged, and an optional default
 * or fallback value is returned.
 *
 * NOTE: relies on webpack to have made the files
 *
 * @param {string} folder_path - The relative path to the folder containing the module.
 * @returns {Promise<any>} - A promise that resolves with the module's default export
 *                          or the specified default/fallback value on failure.
 */
export async function fetchFileAsync(filePath) {
  try {
    const response = await fetch(filePath);

    if (!response.ok) {
      dhAlert(`Error: Unable to load file: "${filePath}" - received error: ${response.status}`);
      return false;
      //throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const contentType = response.headers.get('Content-Type');
    if (contentType.includes('json')) return await response.json();
    if (contentType.includes('text')) return await response.text();
    if (contentType.includes('image')) return await response.blob();

    return await response.text();

  } catch (error) {
    console.error(`Failed to load ${filePath}: ${error}`);
    throw error;
  }
}

// const binaryToUtf8 = (binaryString) => {
//   // Create a Uint8Array from the binary string
//   const byteArray = new Uint8Array(binaryString.length);
//   for (let i = 0; i < binaryString.length; i++) {
//     byteArray[i] = binaryString.charCodeAt(i);
//   }

//   // Use TextDecoder to convert the Uint8Array to a UTF-8 string
//   const utf8String = new TextDecoder().decode(byteArray);

//   return utf8String;
// };

const arrayBufferToUtf8 = (arrayBuffer) => {
  // Create a Uint8Array from the ArrayBuffer
  const byteArray = new Uint8Array(arrayBuffer);

  // Use TextDecoder to convert the Uint8Array to a UTF-8 string
  const utf8String = new TextDecoder().decode(byteArray);

  return utf8String;
};

// reads file from local location
export function readFileAsync(file) {
  return new Promise((resolve, reject) => {
    let reader = new FileReader();

    reader.onload = () => {
      resolve({
        binary: reader.result,
        text: arrayBufferToUtf8(reader.result),
      });
    };

    reader.onerror = reject;

    reader.readAsArrayBuffer(file); // replace deprecated
    // reader.readAsText(file, 'UTF-8');  // special char loading
    // reader.readAsBinaryString(file);
  });
}

/**
 * Ensures sheet range is accurate. See
 * https://github.com/SheetJS/sheetjs/issues/764 for more detail.
 * @param {Object} worksheet SheetJs object.
 * @returns {Object} SheetJs worksheet with correct range.
 */
export function updateSheetRange(worksheet) {
  const range = { s: { r: 20000000, c: 20000000 }, e: { r: 0, c: 0 } };
  Object.keys(worksheet)
    .filter((x) => {
      return x.charAt(0) !== '!';
    })
    .map(XlsxUtils.decode_cell)
    .forEach((x) => {
      range.s.c = Math.min(range.s.c, x.c);
      range.s.r = Math.min(range.s.r, x.r);
      range.e.c = Math.max(range.e.c, x.c);
      range.e.r = Math.max(range.e.r, x.r);
    });
  worksheet['!ref'] = XlsxUtils.encode_range(range);
  return worksheet;
}

// Take the struct of arrays and convert to a set of sheets
/*
export function createWorkbookFromJSON(jsonData) {
  const workbook = XlsxUtils.book_new();

  // Loop through each sheet in the data object
  for (const sheetName in jsonData) {
    const sheetData = jsonData[sheetName];

    // Convert data to an array of arrays for xlsx
    const worksheet = XlsxUtils.json_to_sheet(sheetData);

    // Add the worksheet to the workbook
    XlsxUtils.book_append_sheet(workbook, worksheet, sheetName);
  }

  return workbook;
}
*/

/**
 * Download matrix to file.
 * Note that BOM and UTF-8 can create problems on some systems when importing
 * file.  See "Supported Output Formats" and "UTF-16 Unicode Text" sections of
 * and https://github.com/SheetJS/sheetjs
 * Solution at bottom of: https://github.com/SheetJS/sheetjs/issues/943
 * The "Comma Separated Values" format is actually UTF-8 with BOM prefix.
 * A “U+” designation refers to a character, and in this case that would be
 * U+FEFF; the start of the file is the three-byte sequence EF BB BF which is
 * how U+FEFF is represented in UTF-8.
 * @param {Workbook} workbook workboox to download.
 * @param {String} baseName Basename of downloaded file.
 * @param {String} ext Extension of downloaded file.
 * @param {String|null} [saveTarget] File System Access API target.
 * @param {String} [sheetPrefix] Optional prefix prepended to each per-sheet
 *   filename in a multi-sheet TSV/CSV export.  Should already include the
 *   separator (e.g. "swo_" so the result is "swo_Software.tsv").
 */
export async function exportWorkbook(workbook, baseName, ext, saveTarget = null, sheetPrefix = '') {

  // Spreadsheets get saved in one file with different tabs.
  if (ext == 'xlsx' || ext == 'xls') {
    if (saveTarget) {
      // saveTarget is a FileSystemFileHandle from showSaveFilePicker.
      // SheetJS write() returns an ArrayBuffer; wrap in Blob and stream it.
      const data = write(workbook, { type: 'array', bookType: ext });
      await _writeToHandle(saveTarget, new Blob([data]));
      return;
    }
    writeFile(workbook, `${baseName}.${ext}`);
    return;
  }

  // For TSV/CSV: single sheet uses the session base name; multiple sheets
  // (multi-class Container) each save as "{sheetPrefix}{sheetName}" where
  // sheetPrefix is already "{defaultPrefix}_" or "{schemaName}_".
  const sheets = workbook.SheetNames;
  for (const sheetName of sheets) {
    const worksheet = workbook.Sheets[sheetName];
    const multiName = sheetPrefix ? `${sheetPrefix}${sheetName}` : sheetName;
    const fileName = `${sheets.length > 1 ? multiName : baseName}.${ext.split(' ')[0]}`;
    let data, mimeType;
    switch (ext) {

      /* Notes:
       See
       - https://docs.sheetjs.com/docs/api/write-options/
       - https://docs.sheetjs.com/docs/api/utilities/csv#csv-output
       saveBlob() enables more accurate mimeTypes?
       * writeFile(bookType: 'csv'...) output includes the UTF-8 byte order
       * mark ("BOM").
       * sheet_to_csv() will return JavaScript strings without the UTF-8 BOM.

      */

      /* Phasing this out.  UTF-8 doesn't need a BOM
      case 'csv': // UTF-8
        // writeFile(workbook, fileName, {bookType: 'csv', FS: ','});
        data = XlsxUtils.sheet_to_csv(worksheet, {FS: ','});
        data = '\uFEFF' + data; //BOM
        mimeType = 'text/plain;charset=UTF-8';
        break;
      */

      /* This case won't work until we convert data to UTF-16
      case 'csv (UTF-16)':
        //writeFile(workbook, fileName, {bookType: 'txt', FS: ','});
        data = XlsxUtils.sheet_to_csv(worksheet, {FS: ','});
        data = '\uFEFF' + data; //BOM
        mimeType = 'text/plain;charset=UTF-16LE';
        break;
      */

      case 'csv':
      case 'csv (UTF-8, no BOM)':
        data = XlsxUtils.sheet_to_csv(worksheet, { FS: ',' });
        // SheetJS quotes the plain string 'ID' to prevent CSV files from being
        // misidentified as SYLK format (which starts with 'ID;'). Strip these
        // protective quotes — a cell that actually contains a literal "ID" value
        // (with embedded double-quotes) would have been serialized as """ID""".
        data = data.replace(/"ID"/g, 'ID');
        mimeType = 'text/plain;charset=UTF-8';
        break;

      /* This case won't work until we convert data to ASCII
      case 'csv (ASCII)': // no BOM
        data = XlsxUtils.sheet_to_csv(worksheet, {FS: ','});
        mimeType = 'text/plain;charset=us-ascii';
        break;
      */

      /*
       * https://stackoverflow.com/questions/8336355/what-exactly-is-unicode-codepage-1200
       * sheet_to_txt(): sheetjs notes: "If encoding support is available, the
       * output will be encoded in CP1200 and the UTF-16 BOM will be added. If
       * encoding support is not available, the output will be encoded as a
       * standard string."  In DH tests it seems "encoding support" is not
       * available, and resulting file is UTF-8 +BOM anyways.
       */
      case 'tsv': // UTF-8 BOM version
        // SheetJS note: For compatibility with Excel, writeFile() csv output
        // will always include the UTF-8 byte order mark ("BOM").
        //writeFile(workbook, fileName, {bookType: 'csv', FS: '\t'});
        data = XlsxUtils.sheet_to_csv(worksheet, { FS: '\t' });
        // Same SYLK-prevention quote-stripping as the CSV case above.
        data = data.replace(/"ID"/g, 'ID');
        //data = '\uFEFF' + data; //BOM
        mimeType = 'text/plain;charset=UTF-8';
        break;

      /* Not working, produces hexidecimal file - is charset="UTF-16LE" recognized?
       * See Table 2-4: unicode.org/versions/Unicode6.0.0/ch02.pdf"
       * UTF-16 little endian, aka code page 1200, is not permitted to have a BOM,
       * according to the Unicode standard.
       * DATA NEEDS TO BE CONVERTED TO UTF-16
      *
      case 'tsv (UTF-16)': // no BOM
        // See: https://localizely.com/character-encodings/utf16le/
        //writeFile(workbook, fileName, {bookType: 'tsv', FS: '\t'});
        data = XlsxUtils.sheet_to_txt(worksheet, {FS: '\t'});
        mimeType = 'text/plain;charset=UTF-16LE';
        break;
      */

      default:
        continue;  // unknown format — skip sheet
    }

    if (saveTarget) {
      // saveTarget.kind === 'directory' for multi-sheet (showDirectoryPicker),
      // or 'file' for single-sheet (showSaveFilePicker).
      const fh = saveTarget.kind === 'directory'
        ? await saveTarget.getFileHandle(fileName, { create: true })
        : saveTarget;
      await _writeToHandle(fh, new Blob([data], { type: mimeType }));
    } else {
      saveBlob(data, fileName, mimeType);
    }
  }
}


// Saves workbook which may have multiple sheets into one or more files.
// ext:        csv, csv (UTF-16), tsv, tsv (UTF-16)
// ext no BOM: csv (UTF-8, no BOM), csv (ASCII)
// This script can enhance file type with mimeType - but is that something sheetJS can't do?
function saveBlob(data, fileName, mimeType) {
  /*
    const sheetData = XlsxUtils.sheet_to_json(worksheet, { header: 1 });

    const formattedData = sheetData
      .map((row) => row.join(delimiter))
      .join('\n');
    data += formattedData + '\n';

    // Insert BOM character.
    if (includeBOM && mimeType.includes('UTF-8')) {
      data = '\uFEFF' + data;
    }
    */

  // Enhancing with mimeType
  const blob = new Blob([data], { type: mimeType });
  saveAs(blob, fileName);
}

// TODO: refactor to export matrix
export async function exportFile(matrix, baseName, ext, saveTarget = null) {
  const worksheet = XlsxUtils.aoa_to_sheet(matrix);
  const workbook = XlsxUtils.book_new();
  XlsxUtils.book_append_sheet(workbook, worksheet, DEFAULT_SHEETNAME);
  return exportWorkbook(workbook, baseName, ext, saveTarget);
}

/**
 * JSON serializer that pretty-prints objects/arrays of objects with 2-space
 * indentation but collapses arrays of primitive values (strings, numbers,
 * booleans, null) onto a single line.
 *
 * Example — a multivalued slot value:
 *   "organism": ["Salmonella enterica", "E. coli"]
 * instead of the multi-line form produced by JSON.stringify(val, null, 2).
 */
function stringifyCompactArrays(val, depth = 0) {
  if (val === null) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  const pad   = '  '.repeat(depth);
  const inner = '  '.repeat(depth + 1);
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    // Collapse arrays whose elements are all primitives onto one line.
    const allPrimitive = val.every(item => item === null || typeof item !== 'object');
    if (allPrimitive) {
      return '[' + val.map(item => JSON.stringify(item)).join(', ') + ']';
    }
    return (
      '[\n' +
      val.map(item => inner + stringifyCompactArrays(item, depth + 1)).join(',\n') +
      '\n' + pad + ']'
    );
  }
  // Plain object
  const keys = Object.keys(val);
  if (keys.length === 0) return '{}';
  return (
    '{\n' +
    keys.map(key =>
      inner + JSON.stringify(key) + ': ' + stringifyCompactArrays(val[key], depth + 1)
    ).join(',\n') +
    '\n' + pad + '}'
  );
}

/**
 * Download Object to file as JSON.
 * @param {Object} data Object to download as JSON.
 * @param {String} baseName Basename of downloaded file.
 * @param {Object|null} saveTarget FileSystemFileHandle, or null for fallback.
 */
export async function exportJsonFile(data, baseName, saveTarget = null) {
  const blob = new Blob([stringifyCompactArrays(data)], {
    type: 'application/json',
  });
  if (saveTarget) {
    await _writeToHandle(saveTarget, blob);
    return;
  }
  saveAs(blob, `${baseName}.json`);
}

/* OBSOLETING: DH experimental data format was tabular.
For conversion load tabular json dataset in 1.6.5 and resave.
A function that processes JSON data based on its type (Array or Object)

function processJsonBasedOnType(jsonData, handleObject, handleArray) {
  if (Array.isArray(jsonData)) {
    return handleArray(jsonData);
  } else if (typeof jsonData === 'object' && jsonData !== null) {
    return handleObject(jsonData);
  } else {
    throw new Error(
      'Unexpected JSON type: JSON is neither an object nor an array'
    );
  }
}
*/ 

/* Function to import and process a JSON data file
// Only pertains to DH files, not DH templates
export function importJsonFile(jsonData) {
  return processJsonBasedOnType(jsonData,
    (data) => {
      // Validate whether data file has necessary components.
      // DD note 2025-01-17 Is this doing anything?
      const requiredFields = []; // ['schema', 'version', 'in_language', 'Container'];
      const requiredFieldTest = (field) => typeof data[field] !== 'undefined';
      const requiredFieldsFilterArray = requiredFields.map(requiredFieldTest);
      if (!requiredFieldsFilterArray.every((id) => id)) {
        const missingFields = requiredFieldsFilterArray.reduce(
          (acc, test, idx) => {
            return !test ? acc.concat(requiredFields[idx]) : acc;
          },
          []
        );
        throw new Error(
          `The JSON file's schema is not compatible for loading! Missing fields: ${missingFields}`
        );
      }
      return {
        container: data.Container,
        schema_uri: data.schema,
        in_language: data.in_language,
      };
    },
    (data) => ({ data, in_language: 'en' }) // Handling JSON arrays
  );
}
*/

// ONLY USED IN Toolbar.js saveTabularDataFile().
// Main function to handle the entire process of prepending row to sheets
// Useful for custom binning headers like sections
export function modifySheetRow (workbook, sheetName, valueCellPairs, targetRow) {

  const worksheet = workbook.Sheets[sheetName];
  const data = XlsxUtils.sheet_to_json(worksheet, { header: 1 });
  // -1 signals to insert a new line
  if (targetRow !== undefined && targetRow === -1) {
    data.unshift([]); // Adds new first row
    targetRow = 0;
  }
  if (targetRow === undefined || targetRow >= data.length) {
    data.push([]); // Adds new last row
    targetRow = data.length-1;
  }

  for (const [colIndex, value] of Object.entries(valueCellPairs)) {
    data[targetRow][Number(colIndex)] = value;
  }
  workbook.Sheets[sheetName] = XlsxUtils.aoa_to_sheet(data);

};

// Main function to handle the entire process across all sheets
/*
export function prependRowWithValuesAcrossSheets(workbook, valueCellPairs) {
  const newWorkbook = structuredClone(workbook);
  newWorkbook.SheetNames.forEach((sheetName) => {
    modifySheetRow(newWorkbook, sheetName, valueCellPairs[sheetName], -1);
  });
  return newWorkbook;
}
*/
