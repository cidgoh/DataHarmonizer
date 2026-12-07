/**
 * robot.js — OWL Functional Notation (OFN) export for robot-mode DataHarmonizer.
 *
 * generateRobotOfn(containerDatasets, schema, dhs, baseName) → OFN string
 * saveRobotOfnDataFile(containerDatasets, schema, dhs, baseName, saveTarget) → Promise
 *
 * Input expectations:
 *   containerDatasets  – from Toolbar.getContainerData('json', {headerFormat:'name'}):
 *                        { attribute_name: [ robotDirectiveRow, ...dataRows ] }
 *                        Row 0 (the robot directive row) is skipped automatically.
 *                        Multivalued slots are JS arrays (json mode).
 *   schema             – the loaded LinkML schema object (schema.prefixes, schema.id, …)
 *   dhs                – context.dhs { template_name: DH instance } for slot annotations
 *   baseName           – filename base; used to build the ontology component IRI
 *
 * Component IRI derivation:
 *   schema.id  =  "http://…/swo.owl"
 *   component  =  "http://…/swo/components/<baseName>.owl"
 *                 (strip trailing .owl from schema.id, append /components/<baseName>.owl)
 *
 * Labels table:
 *   The Container attribute named 'labels' (case-insensitive) holds a property
 *   label registry used to resolve quoted property labels in ROBOT SC directives.
 *   Each row has: ontology_id (CURIE), label (string), and optionally
 *   property_type ('ObjectProperty' | 'DataProperty' | 'AnnotationProperty').
 *
 *   If property_type is omitted:
 *   - Properties used in 'A ...' directives → AnnotationProperty.
 *   - Properties used in 'SC some %' → ObjectProperty.
 *   - Properties used in 'SC value %': ObjectHasValue when the cell value resolves
 *     to an IRI via the entity table; DataHasValue otherwise (literal string).
 *
 *   Entity resolution for SC values uses a cross-table lookup (all container tables
 *   except labels are indexed by their label field).  Values that cannot be
 *   resolved produce a WARNING comment in the OFN output.
 *
 * HOT 16.1 / future note:
 *   This module reads containerDatasets in JSON dict-of-rows form.
 *   If HOT ever switches to native array cells, adapt buildEntityTable / processRow
 *   to consume the new native format rather than MULTIVALUED_DELIMITER strings.
 */

import { saveAs } from 'file-saver';
import { getAnnotationValue } from './general';
import { MULTIVALUED_DELIMITER } from './fields';

// ---------------------------------------------------------------------------
// Standard OFN prefixes always present in every output file.
// 'terms' maps dcterms (consistent with ROBOT's OFN output convention).
// ---------------------------------------------------------------------------
const OFN_PREFIXES = {
  dc:    'http://purl.org/dc/elements/1.1/',
  obo:   'http://purl.obolibrary.org/obo/',
  owl:   'http://www.w3.org/2002/07/owl#',
  rdf:   'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  xml:   'http://www.w3.org/XML/1998/namespace',
  xsd:   'http://www.w3.org/2001/XMLSchema#',
  rdfs:  'http://www.w3.org/2000/01/rdf-schema#',
  terms: 'http://purl.org/dc/terms/',
};

// ---------------------------------------------------------------------------
// IRI utilities
// ---------------------------------------------------------------------------

/**
 * Expand a CURIE (e.g. 'SWO:1100001', 'rdfs:label', 'IAO:0000115') to a full
 * IRI string using the given prefix map.  Passes through strings that are
 * already full IRIs (http:// / https://).  Returns the input unchanged when
 * no matching prefix is found.
 */
function expandCurie(curie, prefixes) {
  if (!curie || typeof curie !== 'string') return curie;
  if (curie.startsWith('http://') || curie.startsWith('https://')) return curie;
  const ci = curie.indexOf(':');
  if (ci === -1) return curie;
  const pfx   = curie.slice(0, ci);
  const local = curie.slice(ci + 1);
  if (Object.prototype.hasOwnProperty.call(prefixes, pfx)) {
    return prefixes[pfx] + local;
  }
  return curie;
}

/**
 * Compact a full IRI to OFN prefixed form (e.g. 'obo:SWO_1100001'), or
 * return '<full-iri>' if no prefix matches.
 *
 * The local part must not contain path separators ('/') or whitespace, because
 * OFN prefix expansion does not support multi-segment local names.  IRIs like
 * http://purl.obolibrary.org/obo/swo/has_license cannot be expressed as
 * obo:swo/has_license and fall through to the full <…> form.
 */
function iriToOfn(iri, ofnPrefixes) {
  if (!iri) return '';
  if (!iri.startsWith('http://') && !iri.startsWith('https://')) {
    return iri; // already compact or unknown
  }
  for (const [pfx, base] of Object.entries(ofnPrefixes)) {
    if (!base || !iri.startsWith(base)) continue;
    const local = iri.slice(base.length);
    if (local && !/[/\s<>"{}|\\^`]/.test(local)) {
      return `${pfx}:${local}`;
    }
  }
  return `<${iri}>`;
}

/**
 * Escape a value for use inside an OFN double-quoted string literal.
 */
function escapeOfnLiteral(val) {
  return String(val)
    .replace(/\\/g, '\\\\')
    .replace(/"/g,  '\\"')
    .replace(/\r?\n/g, '\\n');
}

/**
 * Unescape a value extracted from an OFN double-quoted string literal.
 */
function unescapeOfnLiteral(val) {
  if (!val) return '';
  return String(val)
    .replace(/\\n/g,  '\n')
    .replace(/\\"/g,  '"')
    .replace(/\\\\/g, '\\');
}

/**
 * Expand an OFN IRI reference (angle-bracket or compact CURIE) to a full IRI.
 *   "<http://…>"  →  "http://…"
 *   "obo:IAO_…"  →  "http://purl.obolibrary.org/obo/IAO_…"
 * Falls back to the input string when no prefix matches.
 */
function expandFromOfn(iriStr, filePrefixes) {
  if (!iriStr) return '';
  const s = String(iriStr).trim();
  if (s.startsWith('<') && s.endsWith('>')) return s.slice(1, -1);
  const ci = s.indexOf(':');
  if (ci !== -1) {
    const pfx   = s.slice(0, ci);
    const local = s.slice(ci + 1);
    if (Object.prototype.hasOwnProperty.call(filePrefixes, pfx)) {
      return filePrefixes[pfx] + local;
    }
  }
  return s;
}

/**
 * Compact a full http(s):// IRI to a schema CURIE using the schema's prefix map.
 * Picks the most specific prefix (longest base URL) to avoid spurious matches.
 * Falls back to the full IRI string when no prefix matches.
 */
function compactForSchema(fullIri, schemaPrefixes) {
  if (!fullIri) return '';
  if (!fullIri.startsWith('http://') && !fullIri.startsWith('https://')) return fullIri;
  const candidates = Object.entries(schemaPrefixes)
    .filter(([, base]) => base && fullIri.startsWith(base))
    .sort((a, b) => b[1].length - a[1].length);
  if (candidates.length) {
    const [pfx, base] = candidates[0];
    return `${pfx}:${fullIri.slice(base.length)}`;
  }
  return fullIri;
}

// ---------------------------------------------------------------------------
// IRI sort helpers
// ---------------------------------------------------------------------------

/**
 * Expand an OFN IRI string to a plain http(s):// IRI for sorting.
 *   "<http://...>"  →  "http://..."   (strip angle brackets)
 *   "obo:IAO_..."   →  "http://purl.obolibrary.org/obo/IAO_..."
 *   "rdfs:label"    →  "http://www.w3.org/2000/01/rdf-schema#label"
 * Falls back to the input string when no expansion is possible.
 */
function ofnToFullIri(ofnIri) {
  if (!ofnIri) return '';
  if (ofnIri.startsWith('<') && ofnIri.endsWith('>')) return ofnIri.slice(1, -1);
  const exp = expandCurie(ofnIri, OFN_PREFIXES);
  return (exp && (exp.startsWith('http://') || exp.startsWith('https://'))) ? exp : ofnIri;
}

/** Sort an iterable of OFN IRI strings by their expanded full IRI. */
function sortByFullIri(iris) {
  return [...iris].sort((a, b) => {
    const fa = ofnToFullIri(a);
    const fb = ofnToFullIri(b);
    return fa < fb ? -1 : fa > fb ? 1 : 0;
  });
}

/**
 * Sort OFN axioms within a class block to match ROBOT/OWL API ordering:
 *   1. AnnotationAssertion  — sorted by expanded property IRI
 *   2. SubClassOf (simple)  — sorted by expanded parent IRI
 *   3. SubClassOf ObjectSomeValuesFrom — sorted by expanded property IRI
 *   4. SubClassOf ObjectHasValue       — sorted by expanded property IRI
 *   5. SubClassOf DataHasValue         — sorted by expanded property IRI
 *   6. WARNING comments — preserved at end
 */
function sortAxioms(axioms) {
  const annotations  = [];
  const simpleParents = [];
  const someValues   = [];
  const hasValues    = [];
  const dataValues   = [];
  const warnings     = [];

  for (const ax of axioms) {
    if (ax.startsWith('#')) { warnings.push(ax); continue; }

    let m;
    m = ax.match(/^AnnotationAssertion\((\S+)/);
    if (m) { annotations.push([ofnToFullIri(m[1]), ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+ObjectSomeValuesFrom\((\S+)/);
    if (m) { someValues.push([ofnToFullIri(m[1]), ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+ObjectHasValue\((\S+)/);
    if (m) { hasValues.push([ofnToFullIri(m[1]), ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+DataHasValue\((\S+)/);
    if (m) { dataValues.push([ofnToFullIri(m[1]), ax]); continue; }

    // Simple SubClassOf(SUBJ PARENT) — no nested constructor
    m = ax.match(/^SubClassOf\(\S+\s+(\S+)\)$/);
    if (m) { simpleParents.push([ofnToFullIri(m[1]), ax]); continue; }

    warnings.push(ax);
  }

  const byKey = (arr) => arr.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return  1;
    // Same property IRI: secondary sort by full axiom string (matches ROBOT's behaviour
    // for same-property multiple annotations, e.g. two IAO_0000119 entries).
    return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  }).map(([, a]) => a);

  return [
    ...byKey(annotations),
    ...byKey(simpleParents),
    ...byKey(someValues),
    ...byKey(hasValues),
    ...byKey(dataValues),
    ...warnings,
  ];
}

// Built-in OWL/RDF prefixes whose properties ROBOT never re-declares.
const BUILTIN_PREFIXES = new Set(['owl', 'rdf', 'rdfs', 'xsd', 'xml']);

// ---------------------------------------------------------------------------
// ROBOT directive parser
// ---------------------------------------------------------------------------

/**
 * Parse a ROBOT template string into a structured directive descriptor.
 *
 * Supported patterns (from https://robot.obolibrary.org/template):
 *   ID                             → { type:'ID' }
 *   A <prop> [SPLIT=<sep>]         → { type:'A', prop, split }
 *   SC % [SPLIT=<sep>]             → { type:'SC', split }
 *   SC '<label>' some % [SPLIT=…]  → { type:'SC_PROP', propLabel, restriction:'some', split }
 *   SC '<label>' value % [SPLIT=…] → { type:'SC_PROP', propLabel, restriction:'value', split }
 *
 * Returns null for unrecognised / empty strings.
 */
function parseRobotDirective(robotStr) {
  if (!robotStr || typeof robotStr !== 'string') return null;
  const s = robotStr.trim();
  if (!s) return null;
  if (s === 'ID') return { type: 'ID' };

  // Strip trailing SPLIT= clause to get the base directive.
  const splitRx = /\s+SPLIT=(\S+)$/;
  const splitM  = s.match(splitRx);
  const split   = splitM ? splitM[1] : null;
  const base    = split ? s.slice(0, s.length - splitM[0].length).trim() : s;

  let m;
  // SC 'quoted-label' some|value %
  m = base.match(/^SC\s+'([^']+)'\s+(some|value)\s+%$/);
  if (m) return { type: 'SC_PROP', propLabel: m[1], restriction: m[2], split };

  // SC %  (simple parent)
  m = base.match(/^SC\s+%$/);
  if (m) return { type: 'SC', split };

  // A <prop>
  m = base.match(/^A\s+(\S+)$/);
  if (m) return { type: 'A', prop: m[1], split };

  return null;
}

// ---------------------------------------------------------------------------
// Lookup table builders
// ---------------------------------------------------------------------------

/**
 * Build an entity lookup table from all container tables.
 * Maps label → full IRI string (case-sensitive and lowercase entries).
 *
 * Entity-table rows come from two sources:
 *   1. All non-labels data tables (every row is an entity).
 *   2. The labels table — but only rows whose property_type is "Class" or is
 *      absent (rows with an explicit ObjectProperty / DataProperty /
 *      AnnotationProperty type are properties, not class entities).
 *      This lets owl_to_schema.py emit root/external class labels into the
 *      labels table with property_type:"Class" to eliminate WARNING comments
 *      for unresolvable parent classes and restriction fillers.
 *
 * @param {Object} containerDatasets
 * @param {Object} schema
 * @param {string[]} labelsAttrNames - labels-table attribute names (special treatment)
 * @returns {Object}  label → IRI string
 */
function buildEntityTable(containerDatasets, schema, labelsAttrNames = []) {
  const table    = {};
  const prefixes = schema.prefixes || {};

  const PROP_TYPES = new Set(['ObjectProperty', 'DataProperty', 'AnnotationProperty']);

  for (const [attrName, rows] of Object.entries(containerDatasets)) {
    if (!Array.isArray(rows)) continue;

    const isLabels = labelsAttrNames.some(n => n.toLowerCase() === attrName.toLowerCase());

    // Skip row 0 (robot directive row) — start at 1.
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;

      // For the labels table, only include class-typed (or untyped) entries.
      if (isLabels) {
        const pt = row.property_type ? String(row.property_type).trim() : '';
        if (PROP_TYPES.has(pt)) continue;  // skip property entries
      }

      const idVal    = row.ontology_id ?? row['Ontology ID'] ?? null;
      const labelVal = row.label        ?? row['Label']       ?? null;
      if (!idVal || !labelVal) continue;
      const iri = expandCurie(String(idVal).trim(), prefixes);
      if (!iri) continue;
      table[String(labelVal)]               = iri;
      table[String(labelVal).toLowerCase()] = iri;
    }
  }
  return table;
}

/**
 * Build a property lookup table from the labels table attribute.
 * Maps property label → full IRI string.
 * Also records optional property_type per IRI.
 *
 * @returns {{ byLabel: Object, typeByIri: Object }}
 */
function buildPropertyTable(containerDatasets, schema, labelsAttrName) {
  const byLabel   = {};
  const typeByIri = {};
  const prefixes  = schema.prefixes || {};

  let labelsRows = null;
  for (const [k, v] of Object.entries(containerDatasets)) {
    if (k.toLowerCase() === labelsAttrName.toLowerCase()) { labelsRows = v; break; }
  }
  if (!labelsRows || !labelsRows.length) return { byLabel, typeByIri };

  for (let i = 1; i < labelsRows.length; i++) {  // skip row 0 (directive row)
    const row = labelsRows[i];
    if (!row || typeof row !== 'object') continue;
    const idVal    = row.ontology_id  ?? row['Ontology ID'] ?? null;
    const labelVal = row.label        ?? row['Label']       ?? null;
    const typeVal  = row.property_type ?? null;
    if (!idVal || !labelVal) continue;
    const iri = expandCurie(String(idVal).trim(), prefixes);
    if (!iri) continue;
    byLabel[String(labelVal)]               = iri;
    byLabel[String(labelVal).toLowerCase()] = iri;
    if (typeVal) typeByIri[iri] = String(typeVal).trim();
  }
  return { byLabel, typeByIri };
}

// ---------------------------------------------------------------------------
// Value resolver
// ---------------------------------------------------------------------------

/**
 * Resolve a cell value to an OFN IRI reference string for use as a class
 * filler (ObjectSomeValuesFrom / ObjectHasValue).
 *
 * Resolution order:
 *   1. Entity table lookup (label → IRI)
 *   2. Explicit non-URL CURIE (prefix:local that is not http://…)
 *
 * URL-like strings (http://…) that are NOT in the entity table are intentionally
 * NOT treated as IRIs here — they are most likely literal strings meant for
 * DataHasValue restrictions.  Return null so the caller falls back to DataHasValue.
 *
 * @returns {string|null}  OFN IRI string (compact or <full>), or null
 */
function resolveToIri(val, entityTable, prefixes, ofnPrefixes) {
  if (!val || typeof val !== 'string' || !val.trim()) return null;
  const v = val.trim();

  // 1. Entity table lookup (most reliable — exact then lowercase)
  const entityIri = entityTable[v] ?? entityTable[v.toLowerCase()];
  if (entityIri) return iriToOfn(entityIri, ofnPrefixes);

  // 2. Explicit CURIE (non-URL prefix:local — not http://)
  if (!v.startsWith('http://') && !v.startsWith('https://') && v.includes(':')) {
    const expanded = expandCurie(v, prefixes);
    if (expanded && (expanded.startsWith('http://') || expanded.startsWith('https://'))) {
      return iriToOfn(expanded, ofnPrefixes);
    }
  }

  // URL-like strings not in entity table → caller decides (DataHasValue fallback).
  return null;
}

/**
 * Resolve a property CURIE or quoted label to an OFN IRI reference string.
 *
 * Resolution order:
 *   1. OFN prefixes (rdfs:, dc:, obo:, …)
 *   2. Schema prefixes (dcterms: → terms:, IAO: → obo:IAO_…)
 *   3. Property label lookup (property table)
 *
 * @returns {string|null}  OFN IRI string, or null
 */
function resolvePropertyToIri(propRef, propByLabel, prefixes, ofnPrefixes) {
  if (!propRef) return null;
  const v = propRef.trim();

  if (v.startsWith('http://') || v.startsWith('https://')) {
    return iriToOfn(v, ofnPrefixes);
  }

  if (v.includes(':')) {
    // Try OFN prefixes first (rdfs:, dc:, obo:, …)
    const ofnExpanded = expandCurie(v, ofnPrefixes);
    if (ofnExpanded && (ofnExpanded.startsWith('http://') || ofnExpanded.startsWith('https://'))) {
      return iriToOfn(ofnExpanded, ofnPrefixes);
    }
    // Try schema prefixes (handles dcterms: → terms: etc.)
    const schemaExpanded = expandCurie(v, prefixes);
    if (schemaExpanded && (schemaExpanded.startsWith('http://') || schemaExpanded.startsWith('https://'))) {
      return iriToOfn(schemaExpanded, ofnPrefixes);
    }
  }

  // Label lookup
  const propIri = propByLabel[v] ?? propByLabel[v.toLowerCase()];
  if (propIri) return iriToOfn(propIri, ofnPrefixes);

  return null;
}

// ---------------------------------------------------------------------------
// Row processor
// ---------------------------------------------------------------------------

/**
 * Process one data row into OFN axioms.
 *
 * @param {Object} row          - { slot_name: value } (multivalued = JS array)
 * @param {Array}  slots        - DH slot array
 * @param {Object} schema       - loaded LinkML schema
 * @param {Object} entityTable  - label → full IRI
 * @param {Object} propByLabel  - property label → full IRI
 * @param {Object} propTypeByIri- IRI → 'ObjectProperty'|'DataProperty'|'AnnotationProperty'
 * @returns {{ subjectIri, subjectLabel, axioms: string[], propTypes: Object }}
 *          or null if no ID value is found.
 */
function processRow(row, slots, schema, entityTable, propByLabel, propTypeByIri) {
  const prefixes    = schema.prefixes || {};
  const ofnPrefixes = { ...OFN_PREFIXES };

  // ---- Find subject IRI from the ID slot ----
  let subjectIri   = null;
  let subjectLabel = null;

  for (const slot of slots) {
    const robotStr  = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
    const directive = parseRobotDirective(robotStr);
    if (!directive || directive.type !== 'ID') continue;
    const val = row[slot.name];
    if (!val || val === '') continue;
    const expanded = expandCurie(String(val).trim(), prefixes);
    subjectIri = iriToOfn(expanded || String(val).trim(), ofnPrefixes);
    break;
  }
  if (!subjectIri) return null;

  // ---- Collect the rdfs:label value for the class comment header ----
  for (const slot of slots) {
    const robotStr  = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
    const dir = parseRobotDirective(robotStr);
    if (!dir || dir.type !== 'A') continue;
    const propIri = resolvePropertyToIri(dir.prop, propByLabel, prefixes, ofnPrefixes);
    if (propIri === 'rdfs:label') {
      const v = row[slot.name];
      if (v && v !== '') { subjectLabel = String(v); break; }
    }
  }

  const axioms    = [];
  const propTypes = {}; // IRI → 'ObjectProperty'|'DataProperty'|'AnnotationProperty'

  const isKnownAnnotProp = (iri) => {
    if (['rdfs:label', 'rdfs:comment'].includes(iri)) return true;
    const annotPropPfx = ['dc:', 'terms:'];
    if (annotPropPfx.some(p => iri.startsWith(p))) return true;
    // obo:IAO_*, obo:dcterms_*, etc.
    const oboAnnotBases = [
      'obo:IAO_', 'obo:dcterms_',
    ];
    return oboAnnotBases.some(b => iri.startsWith(b));
  };

  const markProp = (iri, type) => {
    if (!iri) return;
    if (propTypeByIri[expandCurie(iri, ofnPrefixes)] ?? null) {
      propTypes[iri] = propTypeByIri[expandCurie(iri, ofnPrefixes)];
    } else if (!propTypes[iri]) {
      propTypes[iri] = type;
    }
    // AnnotationProperty wins over Object/Data once set
    if (type === 'AnnotationProperty') propTypes[iri] = 'AnnotationProperty';
  };

  // ---- Generate axioms for each slot ----
  for (const slot of slots) {
    const robotStr  = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
    const dir = parseRobotDirective(robotStr);
    if (!dir || dir.type === 'ID') continue;

    const rawVal = row[slot.name];
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;

    // JSON format: multivalued slots → arrays; scalar slots → primitives.
    const values = Array.isArray(rawVal) ? rawVal : [rawVal];
    const nonEmpty = values.map(v => String(v).trim()).filter(v => v.length > 0);
    if (!nonEmpty.length) continue;

    if (dir.type === 'A') {
      const propIri = resolvePropertyToIri(dir.prop, propByLabel, prefixes, ofnPrefixes);
      if (!propIri) {
        axioms.push(`# WARNING: could not resolve annotation property "${dir.prop}"`);
        continue;
      }
      markProp(propIri, isKnownAnnotProp(propIri) ? 'AnnotationProperty' : 'AnnotationProperty');
      for (const v of nonEmpty) {
        axioms.push(`AnnotationAssertion(${propIri} ${subjectIri} "${escapeOfnLiteral(v)}")`);
      }

    } else if (dir.type === 'SC') {
      for (const v of nonEmpty) {
        const parentIri = resolveToIri(v, entityTable, prefixes, ofnPrefixes);
        if (parentIri) {
          axioms.push(`SubClassOf(${subjectIri} ${parentIri})`);
        } else {
          axioms.push(`# WARNING: could not resolve parent class "${v}"`);
        }
      }

    } else if (dir.type === 'SC_PROP') {
      const propIri = resolvePropertyToIri(dir.propLabel, propByLabel, prefixes, ofnPrefixes);
      if (!propIri) {
        axioms.push(`# WARNING: could not resolve property "${dir.propLabel}"`);
        continue;
      }

      // Look up explicit property type from labels table
      const explicitPropIriExpanded = expandCurie(propIri, ofnPrefixes) || propIri;
      const explicitType = propTypeByIri[explicitPropIriExpanded] ?? null;

      for (const v of nonEmpty) {
        if (dir.restriction === 'some') {
          const valueIri = resolveToIri(v, entityTable, prefixes, ofnPrefixes);
          if (valueIri) {
            axioms.push(`SubClassOf(${subjectIri} ObjectSomeValuesFrom(${propIri} ${valueIri}))`);
            markProp(propIri, explicitType || 'ObjectProperty');
          } else {
            axioms.push(`# WARNING: could not resolve "${v}" for ObjectSomeValuesFrom(${propIri} …)`);
          }

        } else { // 'value'
          const valueIri = resolveToIri(v, entityTable, prefixes, ofnPrefixes);
          if (explicitType === 'DataProperty' || (!explicitType && !valueIri)) {
            // DataHasValue — string literal
            axioms.push(`SubClassOf(${subjectIri} DataHasValue(${propIri} "${escapeOfnLiteral(v)}"))`);
            markProp(propIri, 'DataProperty');
          } else if (valueIri) {
            axioms.push(`SubClassOf(${subjectIri} ObjectHasValue(${propIri} ${valueIri}))`);
            markProp(propIri, explicitType || 'ObjectProperty');
          } else {
            axioms.push(`# WARNING: could not resolve "${v}" for ObjectHasValue(${propIri} …)`);
          }
        }
      }
    }
  }

  return { subjectIri, subjectLabel, axioms, propTypes };
}

// ---------------------------------------------------------------------------
// Main OFN generator
// ---------------------------------------------------------------------------

/**
 * Generate the full OWL Functional Notation string from container data.
 *
 * @param {Object} containerDatasets - from getContainerData('json', {headerFormat:'name'})
 * @param {Object} schema            - loaded LinkML schema object
 * @param {Object} dhs               - context.dhs { template_name: DH instance }
 * @param {string} baseName          - filename base for the component IRI
 * @returns {string}  OFN text
 */
export function generateRobotOfn(containerDatasets, schema, dhs, baseName, options = {}) {
  const { includeLinkedLabels = false } = options;
  // Derive component IRI from schema.id
  const schemaId      = schema.id ?? '';
  const iriBase       = schemaId.replace(/\.owl$/, '');
  const componentIri  = `${iriBase}/components/${baseName}.owl`;

  const prefixes    = schema.prefixes || {};
  const ofnPrefixes = { ...OFN_PREFIXES };

  // Find the labels attribute name (case-insensitive)
  const containerAttrs = schema.classes?.Container?.attributes ?? {};
  let labelsAttrName = 'labels';
  for (const attrName of Object.keys(containerAttrs)) {
    if (attrName.toLowerCase() === 'labels') { labelsAttrName = attrName; break; }
  }

  // Build cross-table entity lookup (all tables; labels table filtered to Class entries only)
  const entityTable = buildEntityTable(containerDatasets, schema, [labelsAttrName]);

  // Build property label lookup from the labels table
  const { byLabel: propByLabel, typeByIri: propTypeByIri } =
    buildPropertyTable(containerDatasets, schema, labelsAttrName);

  // ---- Accumulate all axiom blocks across all container tables ----
  const classBlocks    = [];   // [ { subjectIri, subjectLabel, axioms } ]
  const allPropTypes   = {};   // IRI → 'ObjectProperty'|'DataProperty'|'AnnotationProperty'
  const allClassIris   = new Set();
  const allFillerIris  = new Set();  // ObjectSomeValuesFrom + SubClassOf parent fillers (Classes)
  const allNamedIndivIris = new Set(); // ObjectHasValue targets (NamedIndividuals)
  const allWarnings    = [];   // { message, containerAttr, subjectLabel } — for pre-save dialog
  const iriToContainerAxioms = new Map(); // subjectIri → [{containerAttr, subjectLabel, axioms}]
  const labelToIriSet         = new Map(); // subjectLabel → Set<subjectIri>

  for (const [attrName, rows] of Object.entries(containerDatasets)) {
    if (!Array.isArray(rows)) continue;
    // Skip the labels lookup table
    if (attrName.toLowerCase() === labelsAttrName.toLowerCase()) continue;

    const range = containerAttrs[attrName]?.range;
    if (!range) continue;

    const dh = dhs[range];
    if (!dh?._application || dh._application !== 'robot') continue;

    const slots = dh.slots ?? [];
    if (!slots.length) continue;

    // Skip row 0 (robot directive row included by getContainerData('json', …))
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;

      const result = processRow(row, slots, schema, entityTable, propByLabel, propTypeByIri);
      if (!result) continue;

      const { subjectIri, subjectLabel, axioms, propTypes } = result;

      allClassIris.add(subjectIri);

      // Merge property type info (AnnotationProperty wins)
      for (const [iri, type] of Object.entries(propTypes)) {
        if (!allPropTypes[iri] || type === 'AnnotationProperty') {
          allPropTypes[iri] = type;
        }
      }

      const sorted = sortAxioms(axioms);

      // Collect WARNING lines with tab + entity context for the pre-save dialog.
      for (const ax of sorted) {
        if (ax.startsWith('# WARNING:')) {
          allWarnings.push({
            message:       ax.replace(/^# WARNING:\s*/, ''),
            containerAttr: attrName,
            subjectLabel:  subjectLabel || subjectIri,
          });
        }
      }

      if (sorted.length) {
        classBlocks.push({ subjectIri, subjectLabel, axioms: sorted, attrName });

        // Track per-container entries for duplicate/conflict detection.
        if (!iriToContainerAxioms.has(subjectIri)) iriToContainerAxioms.set(subjectIri, []);
        iriToContainerAxioms.get(subjectIri).push({ containerAttr: attrName, subjectLabel, axioms: sorted });
        if (subjectLabel) {
          if (!labelToIriSet.has(subjectLabel)) labelToIriSet.set(subjectLabel, new Set());
          labelToIriSet.get(subjectLabel).add(subjectIri);
        }
      }

      // Collect filler IRIs for Declaration generation
      for (const ax of axioms) {
        // ObjectHasValue targets are NamedIndividuals
        const ovM = ax.match(/ObjectHasValue\([^\s)]+\s+([^\s)]+)\)/);
        if (ovM) allNamedIndivIris.add(ovM[1]);
        // ObjectSomeValuesFrom targets are Classes
        const svfM = ax.match(/ObjectSomeValuesFrom\([^\s)]+\s+([^\s)]+)\)/);
        if (svfM) allFillerIris.add(svfM[1]);
        // Simple SubClassOf parent is a Class
        const parentM = ax.match(/^SubClassOf\([^\s)]+\s+([^\s)]+)\)$/);
        if (parentM) allFillerIris.add(parentM[1]);
      }
    }
  }

  // ---- Detect same-label → different-IRI conflicts (hard error — cannot save) ----
  const labelConflicts = [];
  for (const [label, iriSet] of labelToIriSet) {
    if (iriSet.size > 1) {
      const iris = sortByFullIri([...iriSet]);
      const iriTabs = Object.fromEntries(
        iris.map(iri => [
          iri,
          (iriToContainerAxioms.get(iri) ?? []).map(e => e.containerAttr),
        ])
      );
      labelConflicts.push({ label, iris, iriTabs });
    }
  }

  // ---- Detect same-IRI appearing in multiple containers (soft warning — axions merged) ----
  const duplicateIris = [];
  for (const [subjectIri, entries] of iriToContainerAxioms) {
    if (entries.length < 2) continue;
    const subjectLabel = entries.find(e => e.subjectLabel)?.subjectLabel ?? subjectIri;
    const tabs = entries.map(e => e.containerAttr);
    // Compare AnnotationAssertion lines only (metadata); ignore SubClassOf lines (parent).
    const annotSets = entries.map(e =>
      new Set(e.axioms.filter(ax => ax.startsWith('AnnotationAssertion')))
    );
    const first = annotSets[0];
    const metadataDiffers = annotSets.slice(1).some(s => {
      if (s.size !== first.size) return true;
      for (const ax of s) if (!first.has(ax)) return true;
      return false;
    });
    duplicateIris.push({ subjectIri, subjectLabel, tabs, metadataDiffers });
  }

  // ---- Inject rdfs:label annotations for Labels-table class entries ----
  // When includeLinkedLabels is set, every class-type row in the Labels lookup
  // table gets an AnnotationAssertion(rdfs:label ...) block.  These are pushed
  // into classBlocks so the merge step below can combine them with any existing
  // block for the same IRI (e.g. a data row that already carries the label).
  if (includeLinkedLabels) {
    const PROP_TYPES_L = new Set(['ObjectProperty', 'DataProperty', 'AnnotationProperty']);
    let labelsRows = null;
    for (const [k, v] of Object.entries(containerDatasets)) {
      if (k.toLowerCase() === labelsAttrName.toLowerCase()) { labelsRows = v; break; }
    }
    if (labelsRows) {
      for (let i = 1; i < labelsRows.length; i++) {
        const row = labelsRows[i];
        if (!row || typeof row !== 'object') continue;
        const pt       = row.property_type ? String(row.property_type).trim() : '';
        const idVal    = row.ontology_id ?? row['Ontology ID'] ?? null;
        const labelVal = row.label       ?? row['Label']       ?? null;
        if (!idVal || !labelVal) continue;
        const fullIri = expandCurie(String(idVal).trim(), prefixes);
        if (!fullIri) continue;
        const subjectIri   = iriToOfn(fullIri, ofnPrefixes);
        const subjectLabel = String(labelVal).trim();
        const axiom = `AnnotationAssertion(rdfs:label ${subjectIri} "${escapeOfnLiteral(subjectLabel)}")`;
        classBlocks.push({ subjectIri, subjectLabel, axioms: [axiom], attrName: null });
        allClassIris.add(subjectIri);
        // Property-typed rows: ensure Declaration(PropType(iri)) is emitted so that
        // round-trip load can reconstruct propLabelToIri from Declaration + rdfs:label.
        if (PROP_TYPES_L.has(pt) && !allPropTypes[subjectIri]) {
          allPropTypes[subjectIri] = pt;
        }
      }
    }
  }

  // ---- Scan AnnotationAssertion axioms to collect annotation properties ----
  for (const { axioms } of classBlocks) {
    for (const ax of axioms) {
      const m = ax.match(/^AnnotationAssertion\(([^\s)]+)\s/);
      if (m && !allPropTypes[m[1]]) allPropTypes[m[1]] = 'AnnotationProperty';
    }
  }

  // ---- Merge class blocks that share the same subjectIri ----
  // The same entity may appear as a row in multiple container tables; combine
  // all their axioms into one block, deduplicate by string equality, re-sort.
  // Track which container tabs contributed to each merged block (for DH-Tab comments).
  {
    const byIri = new Map();
    for (const { subjectIri, subjectLabel, axioms, attrName } of classBlocks) {
      if (!byIri.has(subjectIri)) {
        byIri.set(subjectIri, {
          subjectIri,
          subjectLabel: subjectLabel || '',
          axioms: new Set(axioms),
          tabs: attrName ? new Set([attrName]) : new Set(),
        });
      } else {
        const entry = byIri.get(subjectIri);
        if (!entry.subjectLabel && subjectLabel) entry.subjectLabel = subjectLabel;
        for (const ax of axioms) entry.axioms.add(ax);
        if (attrName) entry.tabs.add(attrName);
      }
    }
    classBlocks.length = 0;
    for (const { subjectIri, subjectLabel, axioms, tabs } of byIri.values()) {
      classBlocks.push({ subjectIri, subjectLabel, axioms: sortAxioms([...axioms]), tabs });
    }
  }

  // ---- Build class / named-individual declaration sets ----
  const propIriSet       = new Set(Object.keys(allPropTypes));
  const namedIndivIriSet = new Set(allNamedIndivIris);
  for (const iri of propIriSet) namedIndivIriSet.delete(iri);

  const classIriSet = new Set(allClassIris);
  for (const iri of allFillerIris) {
    if (!propIriSet.has(iri) && !namedIndivIriSet.has(iri)) classIriSet.add(iri);
  }
  for (const iri of propIriSet) classIriSet.delete(iri);
  for (const iri of namedIndivIriSet) classIriSet.delete(iri);

  // Sort by expanded full IRI — matches ROBOT/OWL API serialisation order.
  // (OFN compact sort is wrong: obo: = http://purl... sorts after http://www... by full IRI
  //  but before it by compact string because '<' < 'o' in ASCII.)
  const sortedClasses     = sortByFullIri(classIriSet);
  const sortedObjProps    = sortByFullIri(Object.entries(allPropTypes).filter(([,t]) => t === 'ObjectProperty').map(([i]) => i));
  const sortedDataProps   = sortByFullIri(Object.entries(allPropTypes).filter(([,t]) => t === 'DataProperty').map(([i]) => i));
  const sortedNamedIndivs = sortByFullIri(namedIndivIriSet);
  // Exclude built-in OWL/RDF vocabulary (rdfs:, owl:, rdf:, xsd:) — ROBOT never re-declares those.
  const sortedAnnotProps  = sortByFullIri(
    Object.entries(allPropTypes)
      .filter(([iri, t]) => t === 'AnnotationProperty' && !BUILTIN_PREFIXES.has(iri.split(':')[0]))
      .map(([i]) => i)
  );

  // ---- Assemble the OFN output ----
  const lines = [];

  // Prefix declarations
  lines.push(`Prefix(:=<${componentIri}#>)`);
  for (const [pfx, base] of Object.entries(OFN_PREFIXES)) {
    lines.push(`Prefix(${pfx}:=<${base}>)`);
  }
  lines.push('');
  lines.push('');
  lines.push(`Ontology(<${componentIri}>`);
  lines.push('');

  // Declaration blocks — no blank lines between groups (matches ROBOT OFN output).
  for (const iri of sortedClasses) {
    lines.push(`Declaration(Class(${iri}))`);
  }
  for (const iri of sortedObjProps) {
    lines.push(`Declaration(ObjectProperty(${iri}))`);
  }
  for (const iri of sortedDataProps) {
    lines.push(`Declaration(DataProperty(${iri}))`);
  }
  // NamedIndividuals: targets of ObjectHasValue restrictions
  for (const iri of sortedNamedIndivs) {
    lines.push(`Declaration(NamedIndividual(${iri}))`);
  }
  for (const iri of sortedAnnotProps) {
    lines.push(`Declaration(AnnotationProperty(${iri}))`);
  }

  // 4 blank lines then section header box (matches ROBOT OFN format)
  lines.push('');
  lines.push('');
  lines.push('');
  lines.push('');
  lines.push('############################');
  lines.push('#   Classes');
  lines.push('############################');
  lines.push('');

  // Sort class blocks by expanded full IRI (same ordering as the Declaration section)
  classBlocks.sort((a, b) => {
    const fa = ofnToFullIri(a.subjectIri);
    const fb = ofnToFullIri(b.subjectIri);
    return fa < fb ? -1 : fa > fb ? 1 : 0;
  });

  for (const { subjectIri, subjectLabel, axioms, tabs } of classBlocks) {
    // Emit DH-Tab comments so a round-trip load can assign blocks back to the
    // correct container tab.  Blocks from the Labels lookup table have no tabs.
    if (tabs && tabs.size > 0) {
      for (const tab of tabs) lines.push(`# DH-Tab: ${tab}`);
    }
    const hdr = subjectLabel ? `${subjectIri} (${subjectLabel})` : subjectIri;
    lines.push(`# Class: ${hdr}`);
    lines.push('');
    for (const ax of axioms) {
      lines.push(ax);
    }
    lines.push('');
  }

  // 2 extra blank lines (3 total with the one from the last class block)
  lines.push('');
  lines.push('');
  lines.push(')'); // close Ontology(

  return { ofnString: lines.join('\n'), warnings: allWarnings, labelConflicts, duplicateIris };
}

// ---------------------------------------------------------------------------
// OFN parser (round-trip load)
// ---------------------------------------------------------------------------

/**
 * Parse OFN text into a prefix map, a list of class blocks, and property declarations.
 *
 * Returns:
 *   filePrefixes:       { prefix: baseIri }  — from Prefix() declarations in the file
 *   blocks:             [{ dhTabs, subjectIri, axioms }]
 *     dhTabs     — string[] of all "# DH-Tab: X" values before this block (DH files);
 *                  empty array for ROBOT-generated files or blocks with no DH-Tab
 *     subjectIri — raw OFN IRI token from "# Class:" (angle-bracket or compact)
 *     axioms     — non-comment OFN axiom strings inside the block
 *   propDeclarationIris: Map<fullIri, propType>
 *     fullIri  — full http(s):// IRI for each declared property
 *     propType — 'AnnotationProperty' | 'ObjectProperty' | 'DataProperty'
 *     Used to build propLabelToIri in parseRobotOfn.
 */
function _parseOfnBlocks(ofnText) {
  const filePrefixes = {};
  const blocks = [];
  // Map of full property IRI → property type, populated from Declaration() lines.
  const propDeclarationIris = new Map();
  const lines = ofnText.split(/\r?\n/);
  let state = 'header'; // 'header' | 'body' | 'in_block' | 'done'
  let currentBlock = null;
  let pendingDhTabs = []; // collects ALL DH-Tab lines before the next # Class:

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (state === 'done') break;

    if (state === 'header') {
      const prefixM = line.match(/^Prefix\((\w+):=<([^>]*)>\)$/);
      if (prefixM) { filePrefixes[prefixM[1]] = prefixM[2]; continue; }
      if (line.startsWith('Ontology(')) { state = 'body'; continue; }
      continue;
    }

    if (state === 'body') {
      if (line === ')') { state = 'done'; break; }

      // Accumulate all DH-Tab values before the next # Class: header.
      // Multiple DH-Tab lines mean the entity was merged from several container tabs.
      const dhTabM = line.match(/^#\s*DH-Tab:\s*(.+)$/);
      if (dhTabM) { pendingDhTabs.push(dhTabM[1].trim()); continue; }

      // Parse property type declarations for round-trip propLabelToIri reconstruction.
      // Prefix() lines appear before Ontology(...) so filePrefixes is complete here.
      const declM = line.match(/^Declaration\((AnnotationProperty|ObjectProperty|DataProperty)\(([^)]+)\)\)$/);
      if (declM) {
        const iriToken = declM[2].trim();
        const fullIri = expandFromOfn(iriToken, { ...OFN_PREFIXES, ...filePrefixes });
        if (fullIri && (fullIri.startsWith('http://') || fullIri.startsWith('https://'))) {
          propDeclarationIris.set(fullIri, declM[1]);
        }
        continue;
      }

      // "# Class: <iri> (label)"  or  "# Class: pfx:local (label)"
      const classM = line.match(/^#\s*Class:\s*(\S+)/);
      if (classM) {
        currentBlock = { dhTabs: pendingDhTabs, subjectIri: classM[1], axioms: [] };
        pendingDhTabs = [];
        state = 'in_block';
        continue;
      }
      // All other lines in body (Declarations, section headers, blank lines) — skip
      continue;
    }

    if (state === 'in_block') {
      if (line === ')') {
        // Closing paren = end of ontology
        if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
        state = 'done';
        break;
      }
      if (line === '') {
        // Blank line after "# Class:" (before first axiom) is OFN formatting — skip.
        // Blank line after at least one axiom ends the block.
        if (currentBlock && currentBlock.axioms.length > 0) {
          blocks.push(currentBlock);
          currentBlock = null;
          state = 'body';
        }
        continue;
      }
      // Skip WARNING/comment lines; keep real axiom lines.
      if (!line.startsWith('#')) currentBlock.axioms.push(line);
      continue;
    }
  }

  // Handle file that lacks a closing ")" (edge case)
  if (currentBlock) blocks.push(currentBlock);
  return { filePrefixes, blocks, propDeclarationIris };
}

/**
 * Reconstruct a DH data row object from a parsed OFN class block.
 *
 * @param {string}  subjectIri       Raw OFN IRI string (angle-bracket or compact)
 * @param {string}  subjectExpanded  Full http(s):// IRI
 * @param {Array}   axioms           OFN axiom strings from the block
 * @param {Array}   slots            DH slot array for the target template
 * @param {Object}  schema           Loaded LinkML schema
 * @param {Object}  filePrefixes     { prefix: base } from the file's Prefix() lines
 * @param {Object}  iriToLabel       Map of full IRI → rdfs:label string
 * @param {Object}  propLabelToIri   Map of property label → full IRI
 * @returns {Object}  { slot_name: value, … }
 */
function _extractOfnRow(subjectIri, subjectExpanded, axioms, slots, schema, filePrefixes, iriToLabel, propLabelToIri) {
  const schemaPrefixes = schema.prefixes || {};
  // Combined prefix map for expanding OFN IRI tokens (file + standard OFN prefixes)
  const allPrefixes = { ...OFN_PREFIXES, ...filePrefixes };
  // Prefix map for expanding schema CURIEs (slot robot annotations use schema prefixes)
  const schemaAndOfn  = { ...OFN_PREFIXES, ...schemaPrefixes };
  const row = {};

  for (const slot of slots) {
    const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
    const dir = parseRobotDirective(robotStr);
    if (!dir) continue;

    if (dir.type === 'ID') {
      row[slot.name] = compactForSchema(subjectExpanded, schemaPrefixes) || subjectIri;
      continue;
    }

    if (dir.type === 'A') {
      // Expand the slot's property CURIE using schema + OFN prefixes
      const propFullIri = expandCurie(dir.prop, schemaAndOfn);
      const values = [];
      for (const ax of axioms) {
        // AnnotationAssertion(prop subj "lit")  — literal may contain escaped chars
        const m = ax.match(/^AnnotationAssertion\((\S+)\s+(\S+)\s+"((?:[^"\\]|\\.)*)"\)$/);
        if (!m) continue;
        if (expandFromOfn(m[1], allPrefixes) !== propFullIri) continue;
        if (expandFromOfn(m[2], allPrefixes) !== subjectExpanded) continue;
        values.push(unescapeOfnLiteral(m[3]));
      }
      if (values.length) {
        row[slot.name] = dir.split ? values.join(MULTIVALUED_DELIMITER) : values[0];
      }
      continue;
    }

    if (dir.type === 'SC') {
      // SubClassOf(subj parent)  — simple parent IRI, no nested constructor
      const values = [];
      for (const ax of axioms) {
        const m = ax.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
        if (!m) continue;
        if (expandFromOfn(m[1], allPrefixes) !== subjectExpanded) continue;
        const parentExp = expandFromOfn(m[2], allPrefixes);
        const label = iriToLabel[parentExp] || compactForSchema(parentExp, schemaPrefixes) || m[2];
        values.push(label);
      }
      if (values.length) {
        row[slot.name] = dir.split ? values.join(MULTIVALUED_DELIMITER) : values[0];
      }
      continue;
    }

    if (dir.type === 'SC_PROP') {
      const propIri = propLabelToIri[dir.propLabel] || propLabelToIri[dir.propLabel.toLowerCase()];
      if (!propIri) continue;
      const values = [];

      if (dir.restriction === 'some') {
        for (const ax of axioms) {
          const m = ax.match(/^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+(\S+)\)\)$/);
          if (!m) continue;
          if (expandFromOfn(m[1], allPrefixes) !== subjectExpanded) continue;
          if (expandFromOfn(m[2], allPrefixes) !== propIri) continue;
          const fillerExp = expandFromOfn(m[3], allPrefixes);
          values.push(iriToLabel[fillerExp] || compactForSchema(fillerExp, schemaPrefixes) || m[3]);
        }
      } else { // 'value'
        for (const ax of axioms) {
          // ObjectHasValue
          let m = ax.match(/^SubClassOf\((\S+)\s+ObjectHasValue\((\S+)\s+(\S+)\)\)$/);
          if (m && expandFromOfn(m[1], allPrefixes) === subjectExpanded
                && expandFromOfn(m[2], allPrefixes) === propIri) {
            const indivExp = expandFromOfn(m[3], allPrefixes);
            values.push(iriToLabel[indivExp] || compactForSchema(indivExp, schemaPrefixes) || m[3]);
            continue;
          }
          // DataHasValue
          m = ax.match(/^SubClassOf\((\S+)\s+DataHasValue\((\S+)\s+"((?:[^"\\]|\\.)*)"\)\)$/);
          if (m && expandFromOfn(m[1], allPrefixes) === subjectExpanded
                && expandFromOfn(m[2], allPrefixes) === propIri) {
            values.push(unescapeOfnLiteral(m[3]));
          }
        }
      }

      if (values.length) {
        row[slot.name] = dir.split ? values.join(MULTIVALUED_DELIMITER) : values[0];
      }
    }
  }

  return row;
}

/**
 * Parse an OWL Functional Notation file back into DH tabular data.
 *
 * Returns raw_data compatible with Toolbar.loadTabularData():
 *   { [template_name]: { header, data, matches, table_name } }
 *
 * Template assignment for each class block:
 *   An entity that appeared in multiple container tabs on save (e.g. Mac OS in both
 *   Softwares and OperatingSystems) will have multiple "# DH-Tab:" lines and is
 *   routed to ALL of them so each tab gets its own row.
 *
 *   Per-block routing (union of all matches):
 *   1. ALL DH-Tab comments: authoritative for DH-generated files; each named tab
 *      receives this entity's merged axioms.
 *   2. Enum-based routing: match SubClassOf parent IRI against each template's SC %
 *      slot range-enum meaning CURIEs. Supplements DH-Tab; primary for ROBOT files.
 *   3. No matches: rdfs:label-only axioms → Labels; anything else → first robot tab.
 *
 * Property label reconstruction (propLabelToIri):
 *   Built from Declaration(AnnotationProperty/ObjectProperty/DataProperty(iri)) lines
 *   intersected with rdfs:label blocks in the file.  Supplemented by any currently-
 *   loaded Labels DH data.
 *
 * @param {string} ofnText  Full OFN file text
 * @param {Object} schema   Loaded LinkML schema object
 * @param {Object} dhs      { template_name: DH instance }
 * @returns {Object}  raw_data
 */
export function parseRobotOfn(ofnText, schema, dhs) {
  const { filePrefixes, blocks, propDeclarationIris } = _parseOfnBlocks(ofnText);
  const schemaPrefixes = schema.prefixes || {};
  const allPrefixes    = { ...OFN_PREFIXES, ...filePrefixes };
  const schemaAndOfn   = { ...OFN_PREFIXES, ...schemaPrefixes };

  // ---- Build iriToLabel from all rdfs:label axioms in the file ----
  const iriToLabel = {};
  for (const { subjectIri, axioms } of blocks) {
    const subjectExp = expandFromOfn(subjectIri, allPrefixes);
    for (const ax of axioms) {
      const m = ax.match(/^AnnotationAssertion\(rdfs:label\s+(\S+)\s+"((?:[^"\\]|\\.)*)"\)$/);
      if (!m) continue;
      if (expandFromOfn(m[1], allPrefixes) === subjectExp) {
        iriToLabel[subjectExp] = unescapeOfnLiteral(m[2]);
      }
    }
  }

  // ---- Build propLabelToIri from Declaration lines + their rdfs:label in iriToLabel ----
  // Property IRIs declared as ObjectProperty/DataProperty/AnnotationProperty whose
  // rdfs:label is known from the class-block scan above can be resolved by label.
  // This works for both ROBOT-generated files (which include Declaration lines for all
  // properties) and DH-generated files (after removing the PROP_TYPES_L skip in
  // includeLinkedLabels so property labels are written as rdfs:label blocks).
  const propLabelToIri = {};
  for (const [propIri] of propDeclarationIris) {
    const lbl = iriToLabel[propIri];
    if (lbl) {
      propLabelToIri[lbl]               = propIri;
      propLabelToIri[lbl.toLowerCase()] = propIri;
    }
  }

  const PROP_TYPES = new Set(['ObjectProperty', 'DataProperty', 'AnnotationProperty']);

  // ---- Supplement iriToLabel from loaded Labels DH (entity entries) ----
  // ---- Supplement propLabelToIri from loaded Labels DH (property entries) ----
  for (const [, dh] of Object.entries(dhs)) {
    if (!dh.container_name || dh.container_name.toLowerCase() !== 'labels') continue;
    const hot   = dh.hot;
    const idCol = dh.slot_name_to_column['ontology_id'];
    const lbCol = dh.slot_name_to_column['label'];
    const ptCol = dh.slot_name_to_column['property_type'];
    if (idCol === undefined || lbCol === undefined) break;
    for (let r = 1; r < hot.countSourceRows(); r++) {
      const pt    = ptCol !== undefined ? String(hot.getSourceDataAtCell(r, ptCol) ?? '') : '';
      const idVal = hot.getSourceDataAtCell(r, idCol);
      const lbVal = hot.getSourceDataAtCell(r, lbCol);
      if (!idVal || !lbVal) continue;
      const iri = expandCurie(String(idVal).trim(), schemaPrefixes);
      if (!iri) continue;
      if (PROP_TYPES.has(pt)) {
        propLabelToIri[String(lbVal)]               = iri;
        propLabelToIri[String(lbVal).toLowerCase()] = iri;
      } else if (!iriToLabel[iri]) {
        iriToLabel[iri] = String(lbVal).trim();
      }
    }
    break;
  }

  // ---- Identify labels template and first non-labels robot-mode template ----
  let labelsTemplateName  = null;
  let firstRobotTabName   = null;
  for (const [tname, dh] of Object.entries(dhs)) {
    const cn = dh.container_name ?? '';
    if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') {
      labelsTemplateName = tname;
    } else if (!firstRobotTabName && dh._application === 'robot') {
      firstRobotTabName = tname;
    }
  }

  // ---- Build parentIriToTemplate from SC % slot enum meanings ----
  // For each non-labels robot-mode template, find the slot with robot:'SC %',
  // get its range enum, expand meaning CURIEs → map fullParentIri → templateName.
  // This lets class blocks be routed to the correct tab by their SubClassOf parent IRI
  // rather than by DH-Tab comments (which may not survive external OWL tool saves).
  const parentIriToTemplate = {};
  for (const [tname, dh] of Object.entries(dhs)) {
    const cn = dh.container_name ?? '';
    if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
    if (dh._application !== 'robot') continue;
    const slots = dh.slots ?? [];
    for (const slot of slots) {
      const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
      const dir = parseRobotDirective(robotStr);
      if (!dir || dir.type !== 'SC') continue;
      const enumName = slot.range;
      if (!enumName) break;
      const enumDef = schema.enums?.[enumName];
      if (!enumDef) break;
      for (const [, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
        const meaning = pvDef?.meaning;
        if (!meaning) continue;
        const expanded = expandCurie(meaning, schemaAndOfn);
        if (expanded && (expanded.startsWith('http://') || expanded.startsWith('https://'))) {
          parentIriToTemplate[expanded] = tname;
        }
      }
      break; // Only one SC % slot per template
    }
  }

  // ---- Build child→parents map for transitive ancestor lookup ----
  // Covers every simple SubClassOf(A, B) axiom across all blocks so that routing
  // can walk up the hierarchy and find the nearest tab enum match even when the
  // direct parent is itself an intermediate class (e.g. Mac OS → operating system
  // → software → SoftwareMenu → Softwares tab).
  const childToParents = new Map();
  for (const { subjectIri, axioms: allAxioms } of blocks) {
    const subjectExp = expandFromOfn(subjectIri, allPrefixes);
    for (const ax of allAxioms) {
      const m = ax.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
      if (!m) continue;
      if (expandFromOfn(m[1], allPrefixes) !== subjectExp) continue;
      const parentExp = expandFromOfn(m[2], allPrefixes);
      if (!childToParents.has(subjectExp)) childToParents.set(subjectExp, new Set());
      childToParents.get(subjectExp).add(parentExp);
    }
  }

  // ---- Assign blocks to templates ----
  // An entity may belong to multiple container tabs when its OWL ancestors appear
  // in the SC % enum meanings of more than one tab, or when its OWL hierarchy
  // places it under multiple tab roots.  Walk the ancestor chain (BFS) for each
  // class and collect every tab whose SC % enum meaning appears in that chain.
  const blocksByTemplate = {}; // template_name → [{ subjectIri, subjectExpanded, axioms }]

  for (const { dhTabs, subjectIri, axioms } of blocks) {
    const subjectExpanded = expandFromOfn(subjectIri, allPrefixes);
    const targetTemplates = new Set();

    // 1. DH-Tab routing: kept for backward compatibility with existing DH-saved files.
    //    Each DH-Tab line names one container tab that contributed to this merged block.
    for (const dhTab of dhTabs) {
      for (const [tname, dh] of Object.entries(dhs)) {
        if (tname === dhTab || (dh.container_name && dh.container_name === dhTab)) {
          targetTemplates.add(tname); break;
        }
      }
    }

    // 2. Transitive ancestor routing: BFS up the SubClassOf hierarchy from this class.
    //    Finds all ancestors whose IRI appears as an SC % enum meaning in some tab,
    //    routing the class to every such tab.  This handles multi-level hierarchies
    //    (e.g. Mac OS → operating system → software → SoftwareMenu → Softwares tab)
    //    and makes DH-Tab markers unnecessary for routing purposes.
    {
      const visited = new Set();
      const queue   = [subjectExpanded];
      while (queue.length) {
        const iri = queue.shift();
        if (visited.has(iri)) continue;
        visited.add(iri);
        if (parentIriToTemplate[iri]) {
          targetTemplates.add(parentIriToTemplate[iri]);
        }
        const parents = childToParents.get(iri);
        if (parents) for (const p of parents) queue.push(p);
      }
    }

    // 3. Last resort: rdfs:label-only blocks → Labels; anything else → first robot tab.
    if (targetTemplates.size === 0) {
      const hasOnlyLabel = axioms.length > 0 && axioms.every(
        ax => ax.startsWith('AnnotationAssertion(rdfs:label ')
      );
      const fallback = hasOnlyLabel ? labelsTemplateName : firstRobotTabName;
      if (fallback) targetTemplates.add(fallback);
    }

    for (const targetTemplate of targetTemplates) {
      if (!blocksByTemplate[targetTemplate]) blocksByTemplate[targetTemplate] = [];
      blocksByTemplate[targetTemplate].push({ subjectIri, subjectExpanded, axioms });
    }
  }

  // ---- Build raw_data for each template ----
  const raw_data = {};

  for (const [template_name, templateBlocks] of Object.entries(blocksByTemplate)) {
    const dh = dhs[template_name];
    if (!dh) continue;
    const slots     = dh.slots ?? [];
    const slotNames = slots.map(s => s?.name).filter(Boolean);
    if (!slotNames.length) continue;

    const header = slotNames;
    const data   = [];

    // Row 0: robot directive row (required by _validateRobotRows / _ensureRobotRow)
    data.push(slots.map(slot =>
      String(getAnnotationValue(slot?.annotations, 'robot') ?? '') || null
    ));

    // Data rows
    for (const { subjectIri, subjectExpanded, axioms } of templateBlocks) {
      const rowObj = _extractOfnRow(
        subjectIri, subjectExpanded, axioms, slots, schema,
        filePrefixes, iriToLabel, propLabelToIri
      );
      data.push(header.map(name => rowObj[name] ?? null));
    }

    const matches = header.filter(h => dh.slot_names.includes(h)).length;
    raw_data[template_name] = {
      header,
      data,
      matches,
      table_name: dh.container_name,
    };
  }

  return raw_data;
}

// ---------------------------------------------------------------------------
// Save entry point
// ---------------------------------------------------------------------------

/**
 * Write a pre-generated OFN string to a file.
 * Used by Toolbar after the warning dialog is resolved.
 *
 * @param {string} ofnString  - output of generateRobotOfn().ofnString
 * @param {string} baseName
 * @param {?FileSystemFileHandle} saveTarget
 */
export async function writeOwlFile(ofnString, baseName, saveTarget = null, ext = 'owl') {
  const blob = new Blob([ofnString], { type: 'text/plain;charset=utf-8' });
  if (saveTarget) {
    const writable = await saveTarget.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }
  saveAs(blob, `${baseName}.${ext}`);
}

/**
 * Generate and save an OFN (.owl) file (convenience wrapper; no warning dialog).
 *
 * @param {Object} containerDatasets - from getContainerData('json', {headerFormat:'name'})
 * @param {Object} schema            - loaded LinkML schema
 * @param {Object} dhs               - context.dhs { template_name: DH instance }
 * @param {string} baseName          - filename base
 * @param {?FileSystemFileHandle} saveTarget - File System Access API handle, or null
 */
export async function saveRobotOfnDataFile(containerDatasets, schema, dhs, baseName, saveTarget = null) {
  const { ofnString } = generateRobotOfn(containerDatasets, schema, dhs, baseName);
  await writeOwlFile(ofnString, baseName, saveTarget);
}
