
/** 
 * Not a validator per se.  This simply determines if there is a value rather
 * than empty list, object, map, boolean, string.  All number data types are 
 * accepted.
 * FUTURE: perhaps drop null values too.
 */
const VARIABLE_TYPES = {
  boolean: (x) => x === false || x === true,
  string:  (x) => x.length > 0,
  array:   (x) => x.length > 0,
  map:     (x) => x.size > 0,
  object:  (x) => !isEmpty(x),
  number:  (x) => !Number.isNaN(x),
  undefined: () => false // Used?
}

export function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function isEmpty(obj) {
  for (var i in obj) {
    return false;
  }
  return true;
}

// This function removes all keys that have empty values "", {}, [].
export function deleteEmptyKeyVals(obj) {

  if (obj instanceof Map) { // Since delete obj.attr doesn't work with Maps.
    Array.from(obj).map((dt) => {
      const v = dt[1]; 
      //console.log("VARIABLE_TYPES", dt, v, typeof v, VARIABLE_TYPES[typeof v], VARIABLE_TYPES[typeof v](v)); 
      if (!(VARIABLE_TYPES[typeof v](v)) ) 
        obj.delete(dt[0])
    });
  }
  else {
    Object.keys(obj).forEach(key => {
      const v = obj[key]; 
      if (!(VARIABLE_TYPES[typeof v](v))) { 
        delete obj[key];
      }
    });
  }
}

export async function callIfFunction(value) {
  if (typeof value === 'function') {
    return await value();
  } else {
    return value;
  }
}

/**
 * Return true if all the values of the given array are null or an empty string
 * @param {Array} row
 */
export function rowIsEmpty(row) {
  return !row.some((col) => col != null && col !== '');
}

/**
 * Logging function used for debugging, it logs the supplied argument to the console.
 * @param {*} id - The item to be logged.
 * @returns {*} The same item passed in.
 */
export const tap = (id) => {
  console.log(id);
  return id;
};

export function stripDiv(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.innerText;
}

export const isEmptyUnitVal = (value) =>
  typeof value === 'undefined' || value === null || value === '';

/**
 * Get the value of a named annotation from a LinkML annotations object.
 * Handles both annotation forms:
 *   explicit:  { key: { tag: key, value: val } }  →  returns val
 *   shorthand: { key: val }                        →  returns val directly
 * Returns undefined if annotations is falsy or the key is absent.
 * @param {Object|undefined} annotations
 * @param {string} key
 * @return {*}
 */
export function getAnnotationValue(annotations, key) {
  const entry = annotations?.[key];
  if (entry === null || entry === undefined) return undefined;
  if (typeof entry === 'object' && 'value' in entry) return entry.value;
  return entry;
}

/**
 * Order for saving slots: by rank, then by name. A blank, 0 or non-numeric
 * rank counts as unranked; unranked slots are equal to each other and come
 * after ranked ones. Names compare by character code, not locale, so the
 * order is the same on every machine.
 */
export function compareRankThenName(rankA, nameA, rankB, nameB) {
  const rank = (r) => {
    const n = Number(r);
    return Number.isFinite(n) && n > 0 ? n : Infinity;
  };
  const rA = rank(rankA);
  const rB = rank(rankB);
  if (rA !== rB) return rA < rB ? -1 : 1;
  const a = String(nameA ?? '');
  const b = String(nameB ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
}

// UNUSED
export function pascalToLowerWithSpaces(str) {
  // Add a space before each uppercase letter, except the first one
  let result = str.replace(/([A-Z])/g, ' $1').trim();
  // Convert to lowercase
  return result.toLowerCase();
}

export const numberInRange =
  ([min, max], lowerInclusive = true, upperInclusive = true) =>
  (value) => {
    if (
      typeof min !== 'number' ||
      typeof max !== 'number' ||
      typeof value !== 'number'
    ) {
      throw new TypeError(
        `All arguments must be numbers. Received: ${min}:(${typeof min}), ${max}:(${typeof max}), ${value}:(${typeof value})`
      );
    }
    if (min > max) {
      throw new RangeError('min should be less than or equal to max.');
    }

    return (
      (lowerInclusive ? value >= min : value > min) &&
      (upperInclusive ? value <= max : value < max)
    );
  };

  // Cnverts appropriate string values to integer/decimal/boolean
  export function setJSON(value, datatype) {
    switch (datatype) {
      case 'xsd:integer': 
        value = parseInt(value);
        break;
      case 'xsd:decimal':
      case 'xsd:double':
      case 'xsd:float':
        value = parseFloat(value);
        break;
      case 'xsd:boolean':
        if (typeof value === "string")
          value = ['t','true','1','yes','y'].includes(value.toLowerCase());
        break;
    }
    return value;
  }


