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
import YAML from 'yaml';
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
      const m = ax.match(/^AnnotationAssertion\(rdfs:label\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(?:@[a-zA-Z-]+)?\)$/);
      if (!m) continue;
      if (expandFromOfn(m[1], allPrefixes) === subjectExp) {
        iriToLabel[subjectExp] = unescapeOfnLiteral(m[2]);
      }
    }
  }

  // ---- Build iriToOwlType from Declaration(...) lines ----
  // Used to populate the rdf:type / "type" column in the Labels tab.
  const OWL_DECL_TYPE = {
    Class:              'owl:Class',
    ObjectProperty:     'owl:ObjectProperty',
    DataProperty:       'owl:DataProperty',
    AnnotationProperty: 'owl:AnnotationProperty',
    NamedIndividual:    'owl:NamedIndividual',
  };
  const iriToOwlType = {};
  for (const rawLine of ofnText.split('\n')) {
    const dm = rawLine.trim().match(/^Declaration\((\w+)\(([^)]+)\)\)$/);
    if (dm && OWL_DECL_TYPE[dm[1]]) {
      const iri = expandFromOfn(dm[2].trim(), allPrefixes);
      if (iri) iriToOwlType[iri] = OWL_DECL_TYPE[dm[1]];
    }
  }

  // Second pass: infer ObjectProperty from structural axioms.
  // Some OWL files (e.g. DH-generated OFN) declare inverse properties only as
  // Declaration(Class(...)), but their structural axioms reveal the true type.
  // InverseObjectProperties(A B) → both A and B must be ObjectProperties.
  // SubObjectPropertyOf, ObjectPropertyDomain, ObjectPropertyRange also imply ObjectProperty.
  for (const rawLine of ofnText.split('\n')) {
    const line = rawLine.trim();
    // InverseObjectProperties(A B)
    const im = line.match(/^InverseObjectProperties\((\S+)\s+(\S+)\)$/);
    if (im) {
      for (const tok of [im[1], im[2]]) {
        const iri = expandFromOfn(tok, allPrefixes);
        if (iri) iriToOwlType[iri] = 'owl:ObjectProperty';
      }
      continue;
    }
    // Other property characteristic axioms whose first argument is the property IRI
    const pm = line.match(
      /^(?:SubObjectPropertyOf|ObjectPropertyDomain|ObjectPropertyRange|FunctionalObjectProperty|InverseFunctionalObjectProperty|SymmetricObjectProperty|AsymmetricObjectProperty|TransitiveObjectProperty|ReflexiveObjectProperty|IrreflexiveObjectProperty)\((\S+)/
    );
    if (pm) {
      const iri = expandFromOfn(pm[1], allPrefixes);
      if (iri && iriToOwlType[iri] !== 'owl:ObjectProperty') {
        iriToOwlType[iri] = 'owl:ObjectProperty';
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

    // Does this template have a "type" slot backed by rdf:type?
    const hasTypeSlot = slots.some(
      s => s?.name === 'type' && s?.slot_uri === 'rdf:type'
    );

    // Data rows
    for (const { subjectIri, subjectExpanded, axioms } of templateBlocks) {
      const rowObj = _extractOfnRow(
        subjectIri, subjectExpanded, axioms, slots, schema,
        filePrefixes, iriToLabel, propLabelToIri
      );
      // Populate rdf:type from Declaration statements (not an axiom, so
      // _extractOfnRow cannot handle it directly).
      if (hasTypeSlot && rowObj.type === undefined && iriToOwlType[subjectExpanded]) {
        rowObj.type = iriToOwlType[subjectExpanded];
      }
      data.push(header.map(name => rowObj[name] ?? null));
    }

    // Sort data rows for the Labels tab alphabetically by label, so JSON/XLSX
    // exports are consistently ordered regardless of OWL block order.
    if (dh.container_name?.toLowerCase() === 'labels' && data.length > 1) {
      const labelIdx = header.indexOf('label');
      const sortIdx  = labelIdx >= 0 ? labelIdx : header.indexOf('ontology_id');
      if (sortIdx >= 0) {
        const dirRow  = data[0];
        const dataRows = data.slice(1).sort((a, b) => {
          const la = (a[sortIdx] ?? '').toLowerCase();
          const lb = (b[sortIdx] ?? '').toLowerCase();
          return la < lb ? -1 : la > lb ? 1 : 0;
        });
        data.splice(0, data.length, dirRow, ...dataRows);
      }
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

// ---------------------------------------------------------------------------
// OWL-to-Schema import
// ---------------------------------------------------------------------------

/**
 * Convert a label string to UpperCamelCase for use as a LinkML class/enum name.
 * e.g. "software environment" → "SoftwareEnvironment"
 */
function toCamelCase(str) {
  if (!str) return 'Unknown';
  return str
    .replace(/[_\-\s]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))
    .replace(/^(.)/, c => c.toUpperCase());
}

/**
 * Escape HTML special chars for use inside dialog innerHTML content.
 */
function _escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Scan the OFN file header (up to the first Declaration() line) for ontology
 * metadata. Returns { id, title, version, defaultNamespace }.
 *
 * Version is taken from the last path segment of the versionIRI (the second
 * IRI argument of Ontology(...), which may appear on the same line or the next
 * non-empty line), falling back to the owl:versionInfo annotation string.
 *
 * defaultNamespace — base IRI from the bare Prefix(:=<uri>) declaration, used
 * to populate the schema's own prefix entry.
 */
function _parseOntologyMeta(ofnText, allPrefixes) {
  let id                = '';
  let title             = '';
  let version           = '';
  let defaultNamespace  = '';
  let seeAlso           = [];
  let expectVersionIri  = false; // set after Ontology(<id>) when no inline versionIRI

  for (const rawLine of ofnText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Stop when class/property declarations begin — metadata section is over.
    if (/^Declaration\((Class|ObjectProperty|DataProperty|AnnotationProperty)\(/.test(line)) break;

    // If the previous non-empty line was Ontology(<id>) with no inline versionIRI,
    // this line may be the versionIRI: <http://…/1.9.0>
    if (expectVersionIri) {
      expectVersionIri = false;
      const vm = line.match(/^<([^>]+)>/);
      if (vm && !version) {
        const tail = vm[1].split('/').filter(Boolean).pop() ?? '';
        if (tail) version = tail;
        continue;
      }
      // Not a versionIRI line — fall through to parse normally
    }

    // Bare default namespace: Prefix(:=<uri>)
    if (!defaultNamespace) {
      const m = line.match(/^Prefix\(:=<([^>]*)>\)$/);
      if (m) { defaultNamespace = m[1]; continue; }
    }

    // Ontology IRI and optional version IRI on the same line:
    //   Ontology(<id>)  or  Ontology(<id> <versionIRI>
    if (!id) {
      const m = line.match(/^Ontology\(<([^>]+)>(?:\s+<([^>]+)>)?/);
      if (m) {
        id = m[1];
        if (m[2] && !version) {
          // versionIRI on same line — last path segment is the version string
          const tail = m[2].split('/').filter(Boolean).pop() ?? '';
          if (tail) version = tail;
        } else if (!m[2]) {
          // versionIRI may appear on the very next non-empty line
          expectVersionIri = true;
        }
        continue;
      }
    }

    // Annotation(dcterms:title "...") or Annotation(terms:title "...")
    if (!title) {
      const m = line.match(/^Annotation\((?:dcterms:|terms:)title\s+"([^"]+)"\)/);
      if (m) { title = m[1]; continue; }
    }

    // Annotation(owl:versionInfo "...") — fallback when no versionIRI was present
    if (!version) {
      const m = line.match(/^Annotation\(owl:versionInfo\s+"([^"]+)"\)/);
      if (m) { version = m[1]; continue; }
    }

    // Annotation(rdfs:seeAlso <iri>) or Annotation(rdfs:seeAlso "string")
    // Both <iri> and "string" forms: strip the surrounding delimiters.
    {
      const m = line.match(/^Annotation\(rdfs:seeAlso\s+(<[^>]+>|"[^"]*")\)$/);
      if (m) { seeAlso.push(m[1].slice(1, -1)); continue; }
    }
  }

  return { id, title, version, defaultNamespace, seeAlso };
}

/**
 * Parse an OFN file into a reusable model for schema building.
 *
 * Returns:
 *   prefixes         — combined OFN_PREFIXES + file prefixes
 *   filePrefixes     — { prefix: baseIri } from the file's Prefix() lines only
 *   hierarchy        — Map<childIri, Set<parentIri>>   (simple SubClassOf)
 *   iriToLabel       — Map<iri, label>                 (rdfs:label)
 *   propDeclarationIris — Map<fullIri, propType>
 *   propLabels       — Map<propIri, label>             (intersection of decl + iriToLabel)
 *   restrictions     — Map<subjectIri, [{propIri, type, fillerIri}]>
 *   ontologyMeta     — { id, title, version }
 */
export function parseOwlOfnForSchema(ofnText) {
  const { filePrefixes, blocks, propDeclarationIris } = _parseOfnBlocks(ofnText);
  const allPrefixes = { ...OFN_PREFIXES, ...filePrefixes };

  const iriToLabel           = new Map();  // IRI → rdfs:label string
  const iriToDefinition      = new Map();  // IRI → IAO:0000115 textual definition
  const iriToComment         = new Map();  // IRI → rdfs:comment string (fallback description)
  const iriToSeeAlso         = new Map();  // IRI → string[]  (rdfs:seeAlso values)
  const hierarchy            = new Map();  // childIri → Set<parentIri>
  const restrictions         = new Map();  // subjectIri → [{propIri, type, fillerIri}]
  const classDeclarationIris = new Set();  // IRIs from Declaration(Class(...)) lines
  const deprecatedIris       = new Set();  // IRIs with owl:deprecated true
  const propRanges           = new Map();  // propIri → Set<rangeIri>  (from ObjectPropertyRange)

  for (const { subjectIri, axioms } of blocks) {
    const subjectExp = expandFromOfn(subjectIri, allPrefixes);

    for (const ax of axioms) {
      let m;

      // rdfs:label — match the subject IRI token to the block's subject.
      // Prefer @en-tagged labels over plain ones when both are present.
      m = ax.match(/^AnnotationAssertion\(rdfs:label\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(@[a-zA-Z-]+)?\)$/);
      if (m) {
        const iri = expandFromOfn(m[1], allPrefixes);
        if (iri === subjectExp) {
          const isEnTagged = m[3] === '@en';
          if (!iriToLabel.has(subjectExp) || isEnTagged) {
            iriToLabel.set(subjectExp, unescapeOfnLiteral(m[2]));
          }
        }
        continue;
      }

      // Simple SubClassOf(A, B) — no nested constructor
      m = ax.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
      if (m) {
        const child = expandFromOfn(m[1], allPrefixes);
        const par   = expandFromOfn(m[2], allPrefixes);
        if (!hierarchy.has(child)) hierarchy.set(child, new Set());
        hierarchy.get(child).add(par);
        continue;
      }

      // SubClassOf(A, ObjectSomeValuesFrom(P, C))
      m = ax.match(/^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+(\S+)\)\)$/);
      if (m) {
        const subj   = expandFromOfn(m[1], allPrefixes);
        const prop   = expandFromOfn(m[2], allPrefixes);
        const filler = expandFromOfn(m[3], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'some', fillerIri: filler });
        continue;
      }

      // SubClassOf(A, ObjectHasValue(P, I))
      m = ax.match(/^SubClassOf\((\S+)\s+ObjectHasValue\((\S+)\s+(\S+)\)\)$/);
      if (m) {
        const subj = expandFromOfn(m[1], allPrefixes);
        const prop = expandFromOfn(m[2], allPrefixes);
        const val  = expandFromOfn(m[3], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'value', fillerIri: val });
        continue;
      }

      // SubClassOf(A, DataSomeValuesFrom(P, xsd:TYPE))
      m = ax.match(/^SubClassOf\((\S+)\s+DataSomeValuesFrom\((\S+)\s+(\S+)\)\)$/);
      if (m) {
        const subj    = expandFromOfn(m[1], allPrefixes);
        const prop    = expandFromOfn(m[2], allPrefixes);
        const xsdType = expandFromOfn(m[3], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'data', fillerIri: xsdType });
        continue;
      }

      // SubClassOf(A, DataHasValue(P, "lit"^^xsd:TYPE))
      m = ax.match(/^SubClassOf\((\S+)\s+DataHasValue\((\S+)\s+/);
      if (m) {
        const subj = expandFromOfn(m[1], allPrefixes);
        const prop = expandFromOfn(m[2], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'data_value', fillerIri: null });
        continue;
      }
    }
  }

  // Raw text scan: capture everything that may live outside # Class: comment
  // blocks — which is the case for ROBOT-generated OFN files.  For
  // DH-generated files the blocks loop has already populated hierarchy and
  // restrictions, so re-adding the same axioms here is harmless (Sets/Maps
  // deduplicate automatically).
  for (const rawLine of ofnText.split(/\r?\n/)) {
    const line = rawLine.trim();

    // Declaration(Class(...))
    const dc = line.match(/^Declaration\(Class\(([^)]+)\)\)$/);
    if (dc) {
      const iri = expandFromOfn(dc[1].trim(), allPrefixes);
      if (iri) classDeclarationIris.add(iri);
      continue;
    }

    // AnnotationAssertion(rdfs:label <iri> "label")
    // AnnotationAssertion(rdfs:label <iri> "label") or "label"@en
    // Prefer @en-tagged labels; overwrite a plain label if a tagged one arrives.
    const ml = line.match(
      /^AnnotationAssertion\(rdfs:label\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(@[a-zA-Z-]+)?\)$/
    );
    if (ml) {
      const iri = expandFromOfn(ml[1], allPrefixes);
      const isEnTagged = ml[3] === '@en';
      if (iri && (!iriToLabel.has(iri) || isEnTagged)) {
        iriToLabel.set(iri, unescapeOfnLiteral(ml[2]));
      }
      continue;
    }

    // AnnotationAssertion with generic predicate — capture IAO:0000115 (textual definition),
    // rdfs:comment, and rdfs:seeAlso (literal form).  Handles all prefix forms by expanding
    // the predicate.  For text fields an @en-tagged literal is preferred over any untagged
    // one already stored; this mirrors the rdfs:label handling above.  Future work will
    // extend this to a full multi-locale map (iriToDefinitionByLang etc.).
    const ma = line.match(
      /^AnnotationAssertion\((\S+)\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(@[a-zA-Z-]+)?\)$/
    );
    if (ma) {
      const pred      = expandFromOfn(ma[1], allPrefixes);
      const iri       = expandFromOfn(ma[2], allPrefixes);
      const isEnTagged = ma[4] === '@en';
      if (iri && pred === 'http://purl.obolibrary.org/obo/IAO_0000115') {
        if (!iriToDefinition.has(iri) || isEnTagged) iriToDefinition.set(iri, unescapeOfnLiteral(ma[3]));
      }
      if (iri && pred === 'http://www.w3.org/2000/01/rdf-schema#comment') {
        if (!iriToComment.has(iri) || isEnTagged) iriToComment.set(iri, unescapeOfnLiteral(ma[3]));
      }
      if (iri && pred === 'http://www.w3.org/2000/01/rdf-schema#seeAlso') {
        if (!iriToSeeAlso.has(iri)) iriToSeeAlso.set(iri, []);
        iriToSeeAlso.get(iri).push(unescapeOfnLiteral(ma[3]));
      }
      continue;
    }

    // AnnotationAssertion with IRI value: AnnotationAssertion(pred subject <value>)
    // Covers the common rdfs:seeAlso <uri> form.
    const maI = line.match(/^AnnotationAssertion\((\S+)\s+(\S+)\s+(<[^>]+>)\)$/);
    if (maI) {
      const pred  = expandFromOfn(maI[1], allPrefixes);
      const iri   = expandFromOfn(maI[2], allPrefixes);
      const value = expandFromOfn(maI[3], allPrefixes);
      if (iri && value && pred === 'http://www.w3.org/2000/01/rdf-schema#seeAlso') {
        if (!iriToSeeAlso.has(iri)) iriToSeeAlso.set(iri, []);
        iriToSeeAlso.get(iri).push(value);
      }
      continue;
    }

    // AnnotationAssertion(owl:deprecated <iri> "true"^^xsd:boolean)
    const dep = line.match(
      /^AnnotationAssertion\(owl:deprecated\s+(\S+)\s+"true"\^\^xsd:boolean\)$/
    );
    if (dep) {
      const iri = expandFromOfn(dep[1], allPrefixes);
      if (iri) deprecatedIris.add(iri);
      continue;
    }

    // Simple SubClassOf(A B) — class hierarchy
    const sc = line.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
    if (sc) {
      const child = expandFromOfn(sc[1], allPrefixes);
      const par   = expandFromOfn(sc[2], allPrefixes);
      if (child && par) {
        if (!hierarchy.has(child)) hierarchy.set(child, new Set());
        hierarchy.get(child).add(par);
      }
      continue;
    }

    // SubClassOf(A ObjectSomeValuesFrom(P C))
    const osv = line.match(
      /^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+(\S+)\)\)$/
    );
    if (osv) {
      const subj   = expandFromOfn(osv[1], allPrefixes);
      const prop   = expandFromOfn(osv[2], allPrefixes);
      const filler = expandFromOfn(osv[3], allPrefixes);
      if (subj && prop && filler) {
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'some', fillerIri: filler });
      }
      continue;
    }

    // SubClassOf(A ObjectHasValue(P I))
    const ohv = line.match(
      /^SubClassOf\((\S+)\s+ObjectHasValue\((\S+)\s+(\S+)\)\)$/
    );
    if (ohv) {
      const subj = expandFromOfn(ohv[1], allPrefixes);
      const prop = expandFromOfn(ohv[2], allPrefixes);
      const val  = expandFromOfn(ohv[3], allPrefixes);
      if (subj && prop && val) {
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'value', fillerIri: val });
      }
      continue;
    }

    // SubClassOf(A DataSomeValuesFrom(P T))
    const dsv = line.match(
      /^SubClassOf\((\S+)\s+DataSomeValuesFrom\((\S+)\s+(\S+)\)\)$/
    );
    if (dsv) {
      const subj    = expandFromOfn(dsv[1], allPrefixes);
      const prop    = expandFromOfn(dsv[2], allPrefixes);
      const xsdType = expandFromOfn(dsv[3], allPrefixes);
      if (subj && prop && xsdType) {
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'data', fillerIri: xsdType });
      }
      continue;
    }

    // ObjectPropertyRange(P C) — declared rdfs:range (simple class only; skip complex)
    const opr = line.match(/^ObjectPropertyRange\((\S+)\s+(\S+)\)$/);
    if (opr) {
      const prop  = expandFromOfn(opr[1], allPrefixes);
      const range = expandFromOfn(opr[2], allPrefixes);
      if (prop && range) {
        if (!propRanges.has(prop)) propRanges.set(prop, new Set());
        propRanges.get(prop).add(range);
      }
      continue;
    }
  }

  // Property label map — all declared properties that now have a label.
  const propLabels = new Map();
  for (const [propIri] of propDeclarationIris) {
    if (iriToLabel.has(propIri)) propLabels.set(propIri, iriToLabel.get(propIri));
  }

  const ontologyMeta = _parseOntologyMeta(ofnText, allPrefixes);

  return {
    prefixes: allPrefixes,
    filePrefixes,
    hierarchy,
    iriToLabel,
    iriToDefinition,
    iriToComment,
    iriToSeeAlso,
    classDeclarationIris,
    deprecatedIris,
    propDeclarationIris,
    propLabels,
    propRanges,
    restrictions,
    ontologyMeta,
  };
}

/**
 * Map an xsd: type IRI to a LinkML range string.
 */
function _xsdToLinkml(xsdIri) {
  const xsdBase = 'http://www.w3.org/2001/XMLSchema#';
  const local = xsdIri.startsWith(xsdBase) ? xsdIri.slice(xsdBase.length) : xsdIri;
  switch (local) {
    case 'integer': case 'int': case 'long': case 'short': return 'integer';
    case 'float': case 'double': case 'decimal': return 'float';
    case 'boolean': return 'boolean';
    case 'date': return 'date';
    case 'dateTime': return 'datetime';
    default: return 'string';
  }
}

/**
 * BFS collect all descendants of rootIri using parentToChildren map.
 */
function _allDescendants(rootIri, parentToChildren) {
  const result = new Set();
  const queue = [rootIri];
  while (queue.length) {
    const iri = queue.shift();
    const children = parentToChildren.get(iri);
    if (children) {
      for (const child of children) {
        if (!result.has(child)) {
          result.add(child);
          queue.push(child);
        }
      }
    }
  }
  return result;
}

/**
 * Build ordered enum items for a set of class IRIs.
 * Returns [{ text, meaning, is_a? }] sorted: parent before children, siblings alpha by label.
 *
 * @param {string}  rootIri         - top IRI (not included in result)
 * @param {Set}     classIris       - full set including root
 * @param {Map}     iriToLabel
 * @param {Map}     hierarchy       - childIri → Set<parentIri>
 * @param {Object}  filePrefixes
 * @returns {Array}
 */
function _buildEnumItems(rootIri, classIris, iriToLabel, hierarchy, filePrefixes) {
  const allPrefixes = { ...OFN_PREFIXES, ...filePrefixes };
  const items = [];

  // Returns the CURIE when the IRI compacts to a prefix:local form; otherwise
  // falls back to the rdfs:label (old behaviour).  This ensures that annotation
  // properties whose values are unresolvable external IRIs (e.g. ORCID) still
  // use a human-readable label as the permissible_values key rather than a bare
  // http://… URL, while well-known ontology classes get stable CURIE keys.
  const iriKey = (iri) => {
    const compact = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
    const isCurie = compact && !compact.startsWith('http://') && !compact.startsWith('https://') && compact.includes(':');
    return isCurie ? compact : (iriToLabel.get(iri) ?? compact);
  };

  // Build a local child→parents restricted to classIris
  const childToParentsLocal = new Map();
  for (const iri of classIris) {
    if (iri === rootIri) continue;
    const parents = hierarchy.get(iri);
    if (parents) {
      const inSet = [...parents].filter(p => classIris.has(p));
      if (inSet.length) childToParentsLocal.set(iri, inSet);
    }
  }

  // Find IRIs whose only parents (within the set) are rootIri → first-level children
  const roots = [...classIris].filter(iri => {
    if (iri === rootIri) return false;
    const parents = childToParentsLocal.get(iri);
    if (!parents) return true;  // no in-set parents → direct child of root
    return parents.every(p => p === rootIri);
  });

  // DFS emit parent before children
  const visited = new Set();
  const dfs = (iri) => {
    if (visited.has(iri)) return;
    visited.add(iri);
    const label = iriToLabel.get(iri) ?? compactForSchema(iri, allPrefixes);
    const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);

    // Nearest in-set parent that is not root
    const parents = childToParentsLocal.get(iri);
    const nearestParent = parents ? parents.find(p => p !== rootIri) : null;
    const parentKey = nearestParent ? iriKey(nearestParent) : null;

    // text = CURIE when IRI is resolvable, rdfs:label otherwise (annotation props / external IRIs)
    // title = rdfs:label for dropdown display
    const item = { text: iriKey(iri), title: label, meaning };
    if (parentKey) item.is_a = parentKey;
    items.push(item);

    // Children sorted case-insensitively by label (parent always precedes children per DFS)
    const children = [...classIris]
      .filter(c => {
        if (c === rootIri || visited.has(c)) return false;
        const pars = childToParentsLocal.get(c);
        return pars && pars.includes(iri);
      })
      .sort((a, b) => {
        const la = (iriToLabel.get(a) ?? a).toLowerCase();
        const lb = (iriToLabel.get(b) ?? b).toLowerCase();
        return la < lb ? -1 : la > lb ? 1 : 0;
      });
    for (const child of children) dfs(child);
  };

  // Sort roots case-insensitively by label
  roots.sort((a, b) => {
    const la = (iriToLabel.get(a) ?? a).toLowerCase();
    const lb = (iriToLabel.get(b) ?? b).toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  });
  for (const r of roots) dfs(r);

  // Catch any remaining (disconnected within the set) — sort case-insensitively as a batch
  const disconnected = [...classIris].filter(iri => iri !== rootIri && !visited.has(iri));
  disconnected.sort((a, b) => {
    const la = (iriToLabel.get(a) ?? a).toLowerCase();
    const lb = (iriToLabel.get(b) ?? b).toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  });
  for (const iri of disconnected) {
    const label = iriToLabel.get(iri) ?? compactForSchema(iri, allPrefixes);
    const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
    items.push({ text: iriKey(iri), title: label, meaning });
  }

  return items;
}

/**
 * Build a LinkML schema YAML from parsed OWL data.
 *
 * @param {Object}   owlData           - result of parseOwlOfnForSchema()
 * @param {string[]} selectedRootIris  - IRIs of classes to become schema tabs
 * @param {Object}   options           - { schemaId, schemaName, schemaTitle, schemaVersion, listDelimiter }
 * @returns {{ yaml: string, warnings: string[] }}
 */
export function buildSchemaFromOwlData(owlData, selectedRootIris, options = {}) {
  const { filePrefixes, hierarchy, iriToLabel, iriToDefinition = new Map(),
          iriToComment = new Map(), iriToSeeAlso = new Map(),
          propDeclarationIris, propLabels,
          restrictions, ontologyMeta, deprecatedIris = new Set(),
          propRanges = new Map() } = owlData;
  const allPrefixes = owlData.prefixes;
  const warnings = [];

  const listDelimiter = options.listDelimiter ?? '|';

  // ---- Standard prefixes for the generated schema ----
  const standardPrefixes = {
    linkml:   'https://w3id.org/linkml/',
    IAO:      'http://purl.obolibrary.org/obo/IAO_',
    obo:      'http://purl.obolibrary.org/obo/',
    owl:      'http://www.w3.org/2002/07/owl#',
    rdf:      'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    rdfs:     'http://www.w3.org/2000/01/rdf-schema#',
    xsd:      'http://www.w3.org/2001/XMLSchema#',
    dcterms:  'http://purl.org/dc/terms/',
  };
  const schemaPrefixes = { ...standardPrefixes, ...filePrefixes };

  // ---- Standard slots (match owl_to_schema.py _STANDARD_SLOTS) ----
  const STANDARD_SLOTS = [
    { name: 'ontology_id',       slot_uri: 'dcterms:identifier',  robot: 'ID',                                  multivalued: false, range: 'string' },
    { name: 'label',             slot_uri: 'rdfs:label',           robot: 'A rdfs:label',                        multivalued: false, range: 'string',  slot_group: 'Metadata' },
    { name: 'exact_synonym',     slot_uri: 'IAO:0000118',          robot: `A IAO:0000118 SPLIT=${listDelimiter}`, multivalued: true,  range: 'string',  slot_group: 'Metadata' },
    { name: 'parent',            slot_uri: 'rdfs:subClassOf',      robot: `SC % SPLIT=${listDelimiter}`,         multivalued: true,  range: 'string' },
    { name: 'definition',        slot_uri: 'IAO:0000115',          robot: 'A IAO:0000115',                       multivalued: false, range: 'string',  slot_group: 'Metadata' },
    { name: 'definition_source', slot_uri: 'IAO:0000119',          robot: `A IAO:0000119 SPLIT=${listDelimiter}`,multivalued: true,  range: 'string',  slot_group: 'Metadata' },
    { name: 'comment',           slot_uri: 'rdfs:comment',         robot: 'A rdfs:comment',                      multivalued: false, range: 'string',  slot_group: 'Metadata' },
    { name: 'term_creator',      slot_uri: 'dcterms:creator',      robot: `A dcterms:creator SPLIT=${listDelimiter}`, multivalued: true, range: 'string', slot_group: 'Metadata' },
  ];

  // ---- Build parentToChildren by inverting hierarchy ----
  const parentToChildren = new Map();
  for (const [child, parents] of hierarchy) {
    for (const par of parents) {
      if (!parentToChildren.has(par)) parentToChildren.set(par, new Set());
      parentToChildren.get(par).add(child);
    }
  }

  // ---- Determine whether IRIs are properties or classes ----
  const propIriSet = new Set(propDeclarationIris.keys());

  // ---- Collect property restrictions across all descendant classes ----
  // propUsage: Map<propIri, { kind, fillers: Set<IRI>, xsdTypes: Set<string> }>
  // rootClassStats: Map<rootIri, { totalCount, perProp: Map<propIri, count> }>
  const propUsage = new Map();
  const rootClassStats = new Map();

  for (const rootIri of selectedRootIris) {
    const classIris = new Set(
      [rootIri, ..._allDescendants(rootIri, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri))
    );
    const perProp = new Map();
    rootClassStats.set(rootIri, { totalCount: classIris.size, perProp });

    for (const classIri of classIris) {
      const rests = restrictions.get(classIri);
      if (!rests) continue;
      const seenPropsForClass = new Set();
      for (const { propIri, type, fillerIri } of rests) {
        if (!propUsage.has(propIri)) {
          propUsage.set(propIri, { kind: null, fillers: new Set(), xsdTypes: new Set() });
        }
        const entry = propUsage.get(propIri);
        if (type === 'some' || type === 'value') {
          entry.kind = 'object';
          if (fillerIri) entry.fillers.add(fillerIri);
        } else {
          // data or data_value
          if (entry.kind !== 'object') entry.kind = 'data';
          if (type === 'data' && fillerIri) entry.xsdTypes.add(fillerIri);
        }
        // Count each property once per class (not once per restriction)
        if (!seenPropsForClass.has(propIri)) {
          seenPropsForClass.add(propIri);
          perProp.set(propIri, (perProp.get(propIri) ?? 0) + 1);
        }
      }
    }
  }

  // ---- Build slots object (standard + property) and enums ----
  const slotsObj = {};
  const enumsObj = {};

  // Add standard slots
  for (const ss of STANDARD_SLOTS) {
    const slotDef = {
      name: ss.name,
      slot_uri: ss.slot_uri,
      annotations: { robot: { tag: 'robot', value: ss.robot } },
    };
    if (ss.multivalued)  slotDef.multivalued  = true;
    if (ss.range && ss.range !== 'string') slotDef.range = ss.range;
    if (ss.slot_group)   slotDef.slot_group   = ss.slot_group;
    // Carry over the OWL definition/comment for this slot's property IRI as the
    // LinkML slot description (e.g. the OWL definition of IAO:0000115 becomes
    // the description of the generated `definition` slot).
    const ssFullIri = expandFromOfn(ss.slot_uri, schemaPrefixes);
    const ssDesc = iriToDefinition.get(ssFullIri) || iriToComment.get(ssFullIri);
    if (ssDesc) slotDef.description = ssDesc;
    slotsObj[ss.name] = slotDef;
  }

  // ---- Build class definitions ----
  const classesObj = {};
  const containerAttrs = {};

  for (const rootIri of selectedRootIris) {
    const rootLabel  = iriToLabel.get(rootIri) ?? 'Root';
    const className  = toCamelCase(rootLabel);
    const parentMenuName = className + 'Menu';
    const containerAttr  = className + 's'; // pluralise naively

    // Build parent enum for this root class (exclude deprecated entries)
    const classIris = new Set(
      [rootIri, ..._allDescendants(rootIri, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri))
    );
    const enumItems = _buildEnumItems(rootIri, classIris, iriToLabel, hierarchy, filePrefixes);

    const pvMap = {};
    for (const item of enumItems) {
      const pvDef = {};
      if (item.title)   pvDef.title   = item.title;
      if (item.meaning) pvDef.meaning = item.meaning;
      if (item.is_a)    pvDef.is_a    = item.is_a;
      pvMap[item.text] = pvDef;
    }
    enumsObj[parentMenuName] = { permissible_values: pvMap };

    // class definition — use slot_usage (not slots array) so SchemaEditor's
    // ClassSlot view shows all columns.  Empty {} entries inherit their full
    // definition from schema.slots via induceClass / SchemaEditor inheritance.
    const slotUsageObj = {};
    for (const ss of STANDARD_SLOTS) {
      slotUsageObj[ss.name] = ss.name === 'parent' ? { range: parentMenuName } : {};
    }
    const classObj = {
      name: className,
      class_uri: compactForSchema(rootIri, schemaPrefixes),
      slot_usage: slotUsageObj,
    };
    if (rootLabel) classObj.title = rootLabel;
    const rootDef     = iriToDefinition.get(rootIri) || iriToComment.get(rootIri);
    if (rootDef) classObj.description = rootDef;
    const rootSeeAlso = iriToSeeAlso.get(rootIri);
    if (rootSeeAlso?.length) classObj.see_also = rootSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
    classesObj[className] = classObj;

    containerAttrs[containerAttr] = {
      range: className,
      multivalued: true,
      inlined_as_list: true,
    };
  }

  // ---- Add property slots ----
  for (const [propIri, usage] of propUsage) {
    // Use rdfs:label when available; fall back to compact CURIE so the slot is
    // always included (labels come from imported ontologies that may not be
    // merged into the loaded file).
    const propCurie = compactForSchema(propIri, schemaPrefixes);
    const propLabel = propLabels.get(propIri) || propCurie || propIri;

    if (usage.kind === 'object') {
      // Build a combined enum for all filler classes (exclude deprecated)
      const enumName = toCamelCase(propLabel) + 'Menu';
      const allFillerIris = new Set();
      for (const fillerIri of usage.fillers) {
        if (!deprecatedIris.has(fillerIri)) allFillerIris.add(fillerIri);
        for (const desc of _allDescendants(fillerIri, parentToChildren)) {
          if (!deprecatedIris.has(desc)) allFillerIris.add(desc);
        }
      }

      if (allFillerIris.size > 0 && usage.fillers.size > 0) {
        // Build enum items — use first filler as root if single, else build flat list
        const fillerArr = [...usage.fillers].filter(iri => !deprecatedIris.has(iri));
        let enumItems;
        if (fillerArr.length === 1) {
          const fillerRoot = fillerArr[0];
          const fillerClassSet = new Set(
            [fillerRoot, ..._allDescendants(fillerRoot, parentToChildren)]
              .filter(iri => !deprecatedIris.has(iri))
          );
          enumItems = _buildEnumItems(fillerRoot, fillerClassSet, iriToLabel, hierarchy, filePrefixes);
        } else {
          // Multiple fillers: flat list
          enumItems = [];
          for (const iri of allFillerIris) {
            const lbl = iriToLabel.get(iri) ?? compactForSchema(iri, allPrefixes);
            const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
            const isCurie = meaning && !meaning.startsWith('http://') && !meaning.startsWith('https://') && meaning.includes(':');
            const itemKey = isCurie ? meaning : lbl;
            enumItems.push({ text: itemKey, title: lbl, meaning });
          }
          // Sort flat list by title (rdfs:label) so dropdown order is alphabetical by label
          enumItems.sort((a, b) => (a.title ?? a.text) < (b.title ?? b.text) ? -1 : (a.title ?? a.text) > (b.title ?? b.text) ? 1 : 0);
        }
        const pvMap = {};
        for (const item of enumItems) {
          const pvDef = {};
          if (item.title)   pvDef.title   = item.title;
          if (item.meaning) pvDef.meaning = item.meaning;
          if (item.is_a)    pvDef.is_a    = item.is_a;
          pvMap[item.text] = pvDef;
        }
        enumsObj[enumName] = { permissible_values: pvMap };
      }

      const robotAnnot = `SC '${propLabel}' some % SPLIT=${listDelimiter}`;
      const objSlot = {
        name: propLabel,
        slot_uri: propCurie,
        annotations: { robot: { tag: 'robot', value: robotAnnot } },
        multivalued: true,
        range: enumName,
      };
      const objDef     = iriToDefinition.get(propIri) || iriToComment.get(propIri);
      if (objDef) objSlot.description = objDef;
      const objSeeAlso = iriToSeeAlso.get(propIri);
      if (objSeeAlso?.length) objSlot.see_also = objSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
      if (propDeclarationIris.get(propIri) === 'AnnotationProperty') objSlot.slot_group = 'Metadata';
      slotsObj[propLabel] = objSlot;

      // Add slot_usage entry to each main class so SchemaEditor shows the column
      for (const className of Object.keys(classesObj)) {
        if (!classesObj[className].slot_usage[propLabel]) {
          classesObj[className].slot_usage[propLabel] = {};
        }
      }

    } else {
      // data property
      const xsdTypes = [...usage.xsdTypes];
      const range = xsdTypes.length ? _xsdToLinkml(xsdTypes[0]) : 'string';
      const datSlot = {
        name: propLabel,
        slot_uri: propCurie,
        annotations: { robot: { tag: 'robot', value: `A ${propCurie}` } },
        range,
      };
      const datDef     = iriToDefinition.get(propIri) || iriToComment.get(propIri);
      if (datDef) datSlot.description = datDef;
      const datSeeAlso = iriToSeeAlso.get(propIri);
      if (datSeeAlso?.length) datSlot.see_also = datSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
      if (propDeclarationIris.get(propIri) === 'AnnotationProperty') datSlot.slot_group = 'Metadata';
      slotsObj[propLabel] = datSlot;

      for (const className of Object.keys(classesObj)) {
        if (!classesObj[className].slot_usage[propLabel]) {
          classesObj[className].slot_usage[propLabel] = {};
        }
      }
    }
  }

  // ---- Scope 1: for each object property with a single declared rdfs:range,
  //              promote that range class to a full annotatable tab. ----
  //
  // Uses ObjectPropertyRange(P C) declarations only.  Restriction fillers are
  // often specific sub-instances, not categorical range roots, so they are not
  // used as a scope-class source.
  if ((options.scopeDepth ?? 0) >= 1) {
    // rangeRoot IRI → scopeEnumName — deduplicate when multiple props share a range
    const rootToScopeEnum = new Map();

    const _buildScopeClass = (rangeRoot, propIri) => {
      if (deprecatedIris.has(rangeRoot)) return;
      if (selectedRootIris.includes(rangeRoot)) return; // already a main tab
      const rangeLabel = iriToLabel.get(rangeRoot);
      if (!rangeLabel) return;

      const scopeClassName = toCamelCase(rangeLabel);
      const scopeEnumName  = scopeClassName + 'Menu';

      // Build canonical enum once per range root
      if (!rootToScopeEnum.has(rangeRoot)) {
        rootToScopeEnum.set(rangeRoot, scopeEnumName);
        if (!enumsObj[scopeEnumName]) {
          const rangeClassSet = new Set(
            [rangeRoot, ..._allDescendants(rangeRoot, parentToChildren)]
              .filter(iri => !deprecatedIris.has(iri))
          );
          const scopeItems = _buildEnumItems(
            rangeRoot, rangeClassSet, iriToLabel, hierarchy, filePrefixes
          );
          const pvMap = {};
          for (const item of scopeItems) {
            const pvDef = {};
            if (item.title)   pvDef.title   = item.title;
            if (item.meaning) pvDef.meaning = item.meaning;
            if (item.is_a)    pvDef.is_a    = item.is_a;
            pvMap[item.text] = pvDef;
          }
          enumsObj[scopeEnumName] = { permissible_values: pvMap };
        }
      }

      // Create scope class once
      if (!classesObj[scopeClassName]) {
        const slotUsageScopeObj = {};
        for (const ss of STANDARD_SLOTS) {
          slotUsageScopeObj[ss.name] = ss.name === 'parent' ? { range: scopeEnumName } : {};
        }
        const scopeClassObj = {
          name: scopeClassName,
          class_uri: compactForSchema(rangeRoot, schemaPrefixes),
          slot_usage: slotUsageScopeObj,
        };
        const rangeLabel    = iriToLabel.get(rangeRoot);
        if (rangeLabel) scopeClassObj.title = rangeLabel;
        const rangeDef      = iriToDefinition.get(rangeRoot) || iriToComment.get(rangeRoot);
        if (rangeDef) scopeClassObj.description = rangeDef;
        const rangeSeeAlso  = iriToSeeAlso.get(rangeRoot);
        if (rangeSeeAlso?.length) scopeClassObj.see_also = rangeSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
        classesObj[scopeClassName] = scopeClassObj;
        containerAttrs[scopeClassName + 's'] = {
          range: scopeClassName,
          multivalued: true,
          inlined_as_list: true,
        };
      }

      // Re-point the property slot to the canonical class-named enum
      const propCurie2   = compactForSchema(propIri, schemaPrefixes);
      const propLabel2   = propLabels.get(propIri) || propCurie2 || propIri;
      const propEnumName = toCamelCase(propLabel2) + 'Menu';
      if (slotsObj[propLabel2]) {
        slotsObj[propLabel2].range = scopeEnumName;
        if (propEnumName !== scopeEnumName) delete enumsObj[propEnumName];
      }
    };

    for (const [propIri, usage] of propUsage) {
      if (usage.kind !== 'object') continue;

      // Use declared ObjectPropertyRange(P C) only — single non-deprecated range.
      // Restriction fillers are often specific sub-instances, not categorical range
      // roots, so they are not used as a fallback here.
      const declaredRanges = [...(propRanges.get(propIri) ?? [])]
        .filter(iri => !deprecatedIris.has(iri));
      if (declaredRanges.length === 1) {
        _buildScopeClass(declaredRanges[0], propIri);
      }
    }
  }

  // ---- OwlTypeMenu enum (fixed OWL entity types) ----
  enumsObj['OwlTypeMenu'] = {
    permissible_values: {
      'owl:Class':              { meaning: 'owl:Class' },
      'owl:ObjectProperty':     { meaning: 'owl:ObjectProperty' },
      'owl:DataProperty':       { meaning: 'owl:DataProperty' },
      'owl:AnnotationProperty': { meaning: 'owl:AnnotationProperty' },
      'owl:NamedIndividual':    { meaning: 'owl:NamedIndividual' },
    },
  };

  // The type slot is shared; add it to the top-level slots object.
  slotsObj['type'] = {
    name: 'type',
    title: 'TYPE',
    description:
      'OWL entity type for the row (rdf:type). ' +
      'Populated automatically from Declaration(...) statements when loading an OWL file.',
    slot_uri: 'rdf:type',
    range: 'OwlTypeMenu',
  };

  // ---- LabelEntry class (standard labels table with OWL type column) ----
  classesObj['LabelEntry'] = {
    name: 'LabelEntry',
    slot_usage: { ontology_id: {}, label: {}, type: {}, parent: {}, definition: {}, comment: {} },
  };
  containerAttrs['Labels'] = {
    range: 'LabelEntry',
    multivalued: true,
    inlined_as_list: true,
  };

  // Add slots array to each class (mirrors slot_usage key order) for standard
  // LinkML compliance.  class.slots and class.slot_usage are kept in sync so
  // the generated YAML is usable both in SchemaEditor and as standalone LinkML.
  for (const classObj of Object.values(classesObj)) {
    if (classObj.slot_usage && Object.keys(classObj.slot_usage).length > 0) {
      classObj.slots = Object.keys(classObj.slot_usage);
    }
  }

  // ---- Container class ----
  classesObj['Container'] = {
    name: 'Container',
    tree_root: true,
    attributes: containerAttrs,
  };

  // ---- Schema metadata ----
  const schemaId = (() => {
    if (options.schemaId) return options.schemaId;
    if (!ontologyMeta.id) return 'http://example.org/schema';
    // Derive component IRI from ontology base IRI.
    // e.g. http://purl.obolibrary.org/obo/swo.owl
    //   → http://purl.obolibrary.org/obo/swo/components/swo_software.owl
    const _baseNoExt  = ontologyMeta.id.replace(/\.owl$/, '');
    const _ontPfx     = (_baseNoExt.split('/').pop() || 'schema').toLowerCase();
    const _firstLabel = iriToLabel.get(selectedRootIris[0]) ?? _ontPfx;
    // Convert label to snake_case: lower-case, spaces → underscores, strip non-alnum
    const _classSnake = _firstLabel.trim().toLowerCase()
      .replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || _ontPfx;
    return `${_baseNoExt}/components/${_ontPfx}_${_classSnake}.owl`;
  })();
  const schemaName     = options.schemaName    || (schemaId.split('/').pop().replace(/\.owl$/, '') || 'schema');
  const schemaTitle    = options.schemaTitle   || ontologyMeta.title   || schemaName;
  const schemaVersion  = options.schemaVersion || ontologyMeta.version || '';
  const defaultPrefix  = schemaName;

  // Add the ontology's own namespace to schemaPrefixes (bare Prefix(:=<uri>) in the OFN)
  if (ontologyMeta.defaultNamespace && !Object.prototype.hasOwnProperty.call(schemaPrefixes, schemaName)) {
    schemaPrefixes[schemaName] = ontologyMeta.defaultNamespace;
  }

  // Build a human-readable description
  const ontologyDisplayName = ontologyMeta.title || schemaTitle;
  const primaryClassNames   = selectedRootIris.map(iri => iriToLabel.get(iri) ?? iri);
  const primaryClassSet     = new Set(primaryClassNames.map(n => toCamelCase(n)));
  // Scope:1 (related-property) tabs: everything in classesObj that isn't a primary class or LabelEntry
  const scopeClassNames     = Object.keys(classesObj)
    .filter(name => !primaryClassSet.has(name) && name !== 'LabelEntry')
    .map(name => classesObj[name].title || name)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const primaryStr = primaryClassNames.join(', ');
  const schemaDescription = scopeClassNames.length > 0
    ? `This is an OWL component file for ${ontologyDisplayName} which covers data entry tables for ${primaryStr} and related property (${scopeClassNames.join(', ')}) classes.`
    : `This is an OWL component file for ${ontologyDisplayName} which covers data entry tables for ${primaryStr} classes.`;

  const schema = {
    id:             schemaId,
    name:           schemaName,
    title:          schemaTitle,
    description:    schemaDescription,
    default_prefix: defaultPrefix,
  };
  if (schemaVersion) schema.version = schemaVersion;
  if (ontologyMeta.seeAlso?.length) schema.see_also = ontologyMeta.seeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
  schema.annotations = { application: { tag: 'application', value: 'robot' }, list_delimiter: { tag: 'list_delimiter', value: listDelimiter } };
  if (options.idrangeStart) schema.annotations.idrange_start = { tag: 'idrange_start', value: options.idrangeStart };
  if (options.idrangeEnd)   schema.annotations.idrange_end   = { tag: 'idrange_end',   value: options.idrangeEnd };

  // ---- Filter prefixes to only those referenced in the generated content ----
  // Scan every field that may hold a CURIE: slot_uri, robot annotation, class_uri,
  // permissible_value meanings, and see_also entries.
  const _usedPfxNames = new Set(['linkml']); // always needed for imports: ['linkml:types']
  if (schemaPrefixes[defaultPrefix]) _usedPfxNames.add(defaultPrefix); // own namespace

  const _addPfx = (str) => {
    if (!str) return;
    for (const word of str.split(/[\s()']+/)) {
      const ci = word.indexOf(':');
      if (ci > 0) {
        const pfx = word.slice(0, ci);
        if (Object.prototype.hasOwnProperty.call(schemaPrefixes, pfx)) _usedPfxNames.add(pfx);
      }
    }
  };
  for (const slot of Object.values(slotsObj)) {
    _addPfx(slot.slot_uri);
    _addPfx(slot.annotations?.robot?.value);
    (slot.see_also ?? []).forEach(_addPfx);
  }
  for (const cls of Object.values(classesObj)) {
    _addPfx(cls.class_uri);
    (cls.see_also ?? []).forEach(_addPfx);
  }
  for (const enumDef of Object.values(enumsObj)) {
    for (const pvDef of Object.values(enumDef.permissible_values ?? {})) {
      _addPfx(pvDef.meaning);
    }
  }
  (ontologyMeta.seeAlso ?? []).forEach(_addPfx);

  const filteredPrefixes = {};
  for (const [name, uri] of Object.entries(schemaPrefixes)) {
    if (_usedPfxNames.has(name)) filteredPrefixes[name] = uri;
  }

  schema.prefixes    = filteredPrefixes;
  schema.imports     = ['linkml:types'];
  schema.classes     = classesObj;
  schema.slots       = slotsObj;
  schema.enums       = enumsObj;

  // ---- Build property usage stats for the coverage report dialog ----
  // propUsageStats: { columns: [{rootIri, className, totalCount}], rows: [{propLabel, kind, counts: {className: {count, pct}}}] }
  const statsColumns = selectedRootIris.map(rootIri => {
    const rootLabel = iriToLabel.get(rootIri) ?? 'Root';
    return {
      rootIri,
      className: toCamelCase(rootLabel),
      totalCount: rootClassStats.get(rootIri)?.totalCount ?? 0,
    };
  });

  const statsRows = [];
  for (const [propIri, usage] of propUsage) {
    const propLabel = propLabels.get(propIri) || compactForSchema(propIri, schemaPrefixes) || propIri;
    const counts = {};
    for (const col of statsColumns) {
      const perProp = rootClassStats.get(col.rootIri)?.perProp;
      const count = perProp?.get(propIri) ?? 0;
      const pct   = col.totalCount > 0 ? Math.round((count / col.totalCount) * 100) : 0;
      counts[col.className] = { count, pct };
    }
    statsRows.push({ propLabel, kind: usage.kind ?? 'object', counts });
  }
  // Sort by total count across all columns descending, then alphabetically
  statsRows.sort((a, b) => {
    const sumA = statsColumns.reduce((s, col) => s + (a.counts[col.className]?.count ?? 0), 0);
    const sumB = statsColumns.reduce((s, col) => s + (b.counts[col.className]?.count ?? 0), 0);
    return sumB - sumA || (a.propLabel < b.propLabel ? -1 : a.propLabel > b.propLabel ? 1 : 0);
  });

  const propUsageStats = { columns: statsColumns, rows: statsRows };

  const yamlStr = YAML.stringify(schema, { singleQuote: true, lineWidth: 0 });
  return { yaml: yamlStr, warnings, propUsageStats };
}

/**
 * Escape HTML for use in dialog bodies (re-exported for Toolbar.js).
 */
export { _escHtml as escHtmlForOwlDialog };
