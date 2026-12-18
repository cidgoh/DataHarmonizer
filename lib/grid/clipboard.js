/** Tab-separated text as Excel and Google Sheets put it on the clipboard. */

export function toTSV(lines) {
  return lines
    .map((line) =>
      line
        .map((v) => {
          const s = v === null || v === undefined ? '' : String(v);
          return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        })
        .join('\t')
    )
    .join('\r\n');
}

export function parseTSV(text) {
  if (!text) return [];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  // Excel ends a copied block with a line break: drop the empty last line.
  if (rows.length > 1 && rows.at(-1).length === 1 && rows.at(-1)[0] === '') rows.pop();
  return rows;
}
