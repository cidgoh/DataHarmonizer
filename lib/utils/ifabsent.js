// LinkML `ifabsent` defaults, shared by the DataHarmonizer grid and the form.
// https://linkml.io/linkml/schemas/slots.html#default-values
//   string(text), int(N), float(N.M), True / False, date("YYYY-MM-DD"),
//   datetime("ISO8601"), EnumName(choice)

/** The value an `ifabsent` expression gives, as text, or null when unrecognised. */
export function evaluateIfAbsent(expr) {
  if (!expr) return null;
  const s = String(expr).trim();
  let m;
  if ((m = s.match(/^string\((.+)\)$/))) return m[1];
  if ((m = s.match(/^int\((-?\d+)\)$/))) return m[1];
  if ((m = s.match(/^float\((-?\d+(?:\.\d+)?)\)$/))) return m[1];
  if (s === 'True' || s === 'False') return s;
  if ((m = s.match(/^date\("(.+)"\)$/))) return m[1];
  if ((m = s.match(/^datetime\("(.+)"\)$/))) return m[1];
  if ((m = s.match(/^[A-Z][A-Za-z0-9]*\((.+)\)$/))) return m[1];
  return null;
}
