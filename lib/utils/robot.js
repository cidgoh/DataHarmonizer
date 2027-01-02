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
// Labels-tab mechanism switch (annotation:application:robot schemas only).
// When false, the Labels tab is neither populated on OWL read nor written on
// OWL save.  Instead, rdfs:label annotations for enum permissible_values are
// written directly from the enum titles.  Set to true to restore the old
// behaviour (e.g. if round-trip completeness regresses for edge cases).
// ---------------------------------------------------------------------------
const USE_LABELS_TAB = false;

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
  const equivalents  = [];
  const expressions  = [];
  const warnings     = [];

  for (const ax of axioms) {
    if (ax.startsWith('#')) { warnings.push(ax); continue; }

    let m;
    const { ctor, body } = splitAxiomAnnotations(ax);
    if (ctor === 'AnnotationAssertion') {
      annotations.push([ofnToFullIri(body.match(/^(\S+)/)[1]), ax]);
      continue;
    }
    if (ctor === 'EquivalentClasses') { equivalents.push([ax, ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+ObjectSomeValuesFrom\((\S+)/);
    if (m) { someValues.push([ofnToFullIri(m[1]), ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+ObjectHasValue\((\S+)/);
    if (m) { hasValues.push([ofnToFullIri(m[1]), ax]); continue; }

    m = ax.match(/^SubClassOf\(\S+\s+DataHasValue\((\S+)/);
    if (m) { dataValues.push([ofnToFullIri(m[1]), ax]); continue; }

    // Simple SubClassOf(SUBJ PARENT) — no nested constructor
    m = ax.match(/^SubClassOf\(\S+\s+(\S+)\)$/);
    if (m) { simpleParents.push([ofnToFullIri(m[1]), ax]); continue; }

    // Other class expressions (ObjectIntersectionOf, ObjectUnionOf, …)
    if (ctor === 'SubClassOf') { expressions.push([ax, ax]); continue; }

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
    ...byKey(equivalents),
    ...byKey(simpleParents),
    ...byKey(expressions),
    ...byKey(someValues),
    ...byKey(hasValues),
    ...byKey(dataValues),
    ...warnings,
  ];
}

// Built-in OWL/RDF prefixes whose properties ROBOT never re-declares.
const BUILTIN_PREFIXES = new Set(['owl', 'rdf', 'rdfs', 'xsd', 'xml']);

// Annotation property CURIEs (and full IRI equivalents) whose literal values
// should carry a language tag in ROBOT template output and OWL AnnotationAssertion.
// CURIEs are matched against slot.slot_uri; full IRIs against expanded propIri.
const _LANG_TAGGED_SLOT_URIS = new Set([
  'rdfs:label',   'rdfs:comment',
  'IAO:0000115',  'IAO:0000116',  'IAO:0000111',
  'IAO:0000600',  'IAO:0000112',  'IAO:0000118',
  'http://www.w3.org/2000/01/rdf-schema#label',
  'http://www.w3.org/2000/01/rdf-schema#comment',
  'http://purl.obolibrary.org/obo/IAO_0000115',   // definition
  'http://purl.obolibrary.org/obo/IAO_0000116',   // editor note
  'http://purl.obolibrary.org/obo/IAO_0000111',   // editor preferred label
  'http://purl.obolibrary.org/obo/IAO_0000600',   // elucidation
  'http://purl.obolibrary.org/obo/IAO_0000112',   // example of usage
  'http://purl.obolibrary.org/obo/IAO_0000118',   // alternative label / exact synonym
]);

// ---------------------------------------------------------------------------
// ROBOT directive parser
// ---------------------------------------------------------------------------

/**
 * Parse a ROBOT template string into a structured directive descriptor.
 *
 * Supported patterns (from https://robot.obolibrary.org/template):
 *   ID                             → { type:'ID' }
 *   A <prop> [SPLIT=<sep>]         → { type:'A', prop, split }
 *   AL <prop>@<lang>               → { type:'AL', prop, lang, split }
 *   AT <prop>^^<datatype>          → { type:'AT', prop, datatype, split }
 *   AI <prop>                      → { type:'AI', prop, split }
 *   SC % [SPLIT=<sep>]             → { type:'SC', split }  (a class or a Manchester expression)
 *   EC %                           → { type:'EC', split }  (a class or a Manchester expression)
 *   SC '<label>' some % [SPLIT=…]  → { type:'SC_PROP', propLabel, restriction:'some', split }
 *   SC '<label>' value % [SPLIT=…] → { type:'SC_PROP', propLabel, restriction:'value', split }
 *   >A / >AL / >AT / >AI <prop>    → { type:'AXIOM_ANNOT', kind, prop, … }  (annotates the
 *                                    axiom(s) written by the previous column)
 *
 * Returns null for unrecognised / empty strings.
 */
function parseRobotDirective(robotStr) {
  if (!robotStr || typeof robotStr !== 'string') return null;
  const s = robotStr.trim();
  if (!s) return null;
  if (s === 'ID')   return { type: 'ID' };
  if (s === 'TYPE') return { type: 'TYPE' };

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

  // AL <prop>@<lang>  (language-tagged annotation)
  m = base.match(/^AL\s+(\S+?)@(\S+)$/);
  if (m) return { type: 'AL', prop: m[1], lang: m[2], split };

  // A <prop>
  m = base.match(/^A\s+(\S+)$/);
  if (m) return { type: 'A', prop: m[1], split };

  // AI <prop>  (annotation IRI — value is an IRI reference, not a quoted literal)
  m = base.match(/^AI\s+(\S+)$/);
  if (m) return { type: 'AI', prop: m[1], split };

  // EC %  (equivalent class: a class label, CURIE or Manchester expression)
  m = base.match(/^EC\s+%$/);
  if (m) return { type: 'EC', split };

  // AT <prop>^^<datatype>  (typed literal annotation, e.g. AT dc:date^^xsd:dateTime)
  m = base.match(/^AT\s+(\S+?)\^\^(\S+)$/);
  if (m) return { type: 'AT', prop: m[1], datatype: m[2], split };

  // >A / >AL / >AT / >AI <prop>  (annotation on the previous column's axiom)
  m = base.match(/^>(A|AL|AT|AI)\s+(\S+)$/);
  if (m) {
    const inner = parseRobotDirective(`${m[1]} ${m[2]}`);
    if (inner) return { ...inner, type: 'AXIOM_ANNOT', kind: inner.type, split };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Manchester class expressions (ROBOT 'SC %' / 'EC %' cells)
// ---------------------------------------------------------------------------

const MANCHESTER_KEYWORDS = new Set(['and', 'or', 'not', 'some', 'only', 'value',
  'min', 'max', 'exactly', 'that']);

/** True when a cell value is a class expression rather than one class name. */
function looksLikeManchester(v) {
  return /['()<]/.test(v)
    || /\s(and|or|not|some|only|value|that|min|max|exactly)\s/i.test(` ${v} `);
}

function _tokenizeManchester(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(' || c === ')') { toks.push({ t: c }); i++; continue; }
    if (c === "'") {
      // As ROBOT reads them: a quote left open runs to the end of the
      // expression ('has quality' some 'raw), and spaces just inside the
      // quotes don't count ('beef brisket flat half ').
      let j = s.indexOf("'", i + 1);
      if (j < 0) j = s.length;
      toks.push({ t: 'name', v: s.slice(i + 1, j).trim() });
      i = j + 1;
      continue;
    }
    if (c === '<') {
      const j = s.indexOf('>', i + 1);
      if (j < 0) throw new Error(`unclosed < in "${s}"`);
      toks.push({ t: 'iri', v: s.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < s.length && !/[\s()']/.test(s[j])) j++;
    const w = s.slice(i, j);
    if (MANCHESTER_KEYWORDS.has(w.toLowerCase())) toks.push({ t: 'kw', v: w.toLowerCase() });
    else if (/^\d+$/.test(w)) toks.push({ t: 'num', v: w });
    else toks.push({ t: 'name', v: w });
    i = j;
  }
  return toks;
}

/**
 * Translate a Manchester class expression, as ROBOT templates write them
 * ('in taxon' some NCBITaxon:9913 and 'has quality' some raw), into OFN.
 *
 * Supports and / that, or, not, some, only, value, min / max / exactly with an
 * optional filler, parentheses, 'quoted labels', bare labels, CURIEs and <IRIs>.
 * Names resolve through the given callbacks, which return an OFN IRI or null.
 *
 * @returns {{ ofn: ?string, classes: Set, props: Set, individuals: Set,
 *             unresolved: string[], error: ?string }}
 */
export function manchesterToOfn(expr, resolveClass, resolveProp, resolveIndividual = resolveClass) {
  const out = { ofn: null, classes: new Set(), props: new Set(), individuals: new Set(),
    unresolved: [], error: null };
  let toks;
  try { toks = _tokenizeManchester(expr); } catch (e) { out.error = e.message; return out; }
  let pos = 0;
  const peek = (k = 0) => toks[pos + k];
  const fail = (msg) => { throw new Error(msg); };
  const nameRef = (tok, kind) => {
    const v = tok.v;
    let iri = null;
    if (tok.t === 'iri') iri = `<${v}>`;
    else if (kind === 'prop') iri = resolveProp(v);
    else if (kind === 'indiv') iri = resolveIndividual(v);
    else iri = resolveClass(v);
    if (!iri) { out.unresolved.push(`${kind === 'prop' ? 'property' : kind === 'indiv' ? 'individual' : 'class'} "${v}"`); return `'${v}'`; }
    (kind === 'prop' ? out.props : kind === 'indiv' ? out.individuals : out.classes).add(iri);
    return iri;
  };
  const isName = (t) => t && (t.t === 'name' || t.t === 'iri');

  const parseOr = () => {
    const parts = [parseAnd()];
    while (peek()?.t === 'kw' && peek().v === 'or') { pos++; parts.push(parseAnd()); }
    return parts.length > 1 ? `ObjectUnionOf(${parts.join(' ')})` : parts[0];
  };
  const parseAnd = () => {
    const parts = [parseUnary()];
    while (peek()?.t === 'kw' && (peek().v === 'and' || peek().v === 'that')) {
      pos++; parts.push(parseUnary());
    }
    return parts.length > 1 ? `ObjectIntersectionOf(${parts.join(' ')})` : parts[0];
  };
  const parseUnary = () => {
    const t = peek();
    if (!t) fail('expression ends too early');
    if (t.t === 'kw' && t.v === 'not') { pos++; return `ObjectComplementOf(${parseUnary()})`; }
    if (isName(t) && peek(1)?.t === 'kw'
        && ['some', 'only', 'value', 'min', 'max', 'exactly'].includes(peek(1).v)) {
      pos++;
      const prop = nameRef(t, 'prop');
      const op = toks[pos++].v;
      if (op === 'some') return `ObjectSomeValuesFrom(${prop} ${parseUnary()})`;
      if (op === 'only') return `ObjectAllValuesFrom(${prop} ${parseUnary()})`;
      if (op === 'value') {
        const it = toks[pos++];
        if (!isName(it)) fail(`expected an individual after "value"`);
        return `ObjectHasValue(${prop} ${nameRef(it, 'indiv')})`;
      }
      const n = toks[pos++];
      if (n?.t !== 'num') fail(`expected a number after "${op}"`);
      const ctor = { min: 'ObjectMinCardinality', max: 'ObjectMaxCardinality',
        exactly: 'ObjectExactCardinality' }[op];
      const nx = peek();
      const filler = (nx && (isName(nx) || nx.t === '(' || (nx.t === 'kw' && nx.v === 'not')))
        ? ` ${parseUnary()}` : '';
      return `${ctor}(${n.v} ${prop}${filler})`;
    }
    return parsePrimary();
  };
  const parsePrimary = () => {
    const t = toks[pos++];
    if (!t) fail('expression ends too early');
    if (t.t === '(') {
      const e = parseOr();
      if (toks[pos++]?.t !== ')') fail('missing )');
      return e;
    }
    if (isName(t)) return nameRef(t, 'class');
    fail(`unexpected "${t.v ?? t.t}"`);
  };

  try {
    const ofn = parseOr();
    if (pos < toks.length) fail(`unexpected "${toks[pos].v ?? toks[pos].t}"`);
    out.ofn = ofn;
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

/**
 * Split an axiom into its leading OWL axiom annotations and the rest, e.g.
 *   AnnotationAssertion(Annotation(terms:license "x") schema:image S O)
 *   → { ctor: 'AnnotationAssertion', annotationProps: ['terms:license'],
 *       body: 'schema:image S O)' }
 * Quoted literals may hold brackets, so brackets are counted outside quotes only.
 */
function splitAxiomAnnotations(ax) {
  const m = ax.match(/^(\w+)\(/);
  if (!m) return { ctor: null, annotationProps: [], body: ax };
  let i = m[0].length;
  const annotationProps = [];
  while (ax.startsWith('Annotation(', i)) {
    const start = i + 'Annotation('.length;
    const prop = ax.slice(start).match(/^(\S+)/)[1];
    annotationProps.push(prop);
    let depth = 1, j = start, inStr = false;
    for (; j < ax.length && depth > 0; j++) {
      const c = ax[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    i = j;
    while (ax[i] === ' ') i++;
  }
  return { ctor: m[1], annotationProps, body: ax.slice(i) };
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
  // Two separate maps so case-only label differences don't clobber exact-match entries.
  //
  // exact: key is the original label string.  Null sentinel only when the SAME
  //        capitalisation appears with two different IRIs (a true exact conflict).
  // lower: key is label.toLowerCase().  Null sentinel when two labels that differ
  //        only in case (e.g. "cosmo" vs "Cosmo") each map to different IRIs, making
  //        the case-insensitive fallback genuinely ambiguous.
  //
  // resolveToIri checks exact[v] first, then lower[v.toLowerCase()], so an exact
  // match always wins even when the lowercase fallback is ambiguous.
  const exact    = {};
  const lower    = {};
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
      const key    = String(labelVal);
      const keyLow = key.toLowerCase();

      // ---- Exact-case map ----
      // Null only when the identical capitalisation maps to two different IRIs.
      if (key in exact) {
        if (exact[key] !== null && exact[key] !== iri) exact[key] = null;
        // else: same IRI again, or already conflicted — leave as-is
      } else {
        exact[key] = iri;
      }

      // ---- Lowercase-fallback map ----
      // Null when any two labels that share the same lowercase form (whether same
      // or different capitalisation) map to different IRIs.
      if (keyLow in lower) {
        if (lower[keyLow] !== null && lower[keyLow] !== iri) lower[keyLow] = null;
      } else {
        lower[keyLow] = iri;
      }
    }
  }
  return { exact, lower };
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

  // 1. Entity table lookup: exact-case first (never ambiguous for case-only conflicts),
  //    then lowercase fallback (may be null when multiple case forms exist).
  const { exact, lower } = entityTable;
  const entityIri = (exact[v] ?? lower[v.toLowerCase()]) || null;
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
    // A prefix the schema declares itself wins (FoodOn declares dc: as
    // http://purl.org/dc/terms/, not the dc elements namespace).
    const pfx = v.slice(0, v.indexOf(':'));
    if (Object.prototype.hasOwnProperty.call(prefixes, pfx)) {
      const own = expandCurie(v, prefixes);
      if (own && (own.startsWith('http://') || own.startsWith('https://'))) {
        return iriToOfn(own, ofnPrefixes);
      }
    }
    // Then OFN prefixes (rdfs:, dc:, obo:, …)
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
function processRow(row, slots, schema, entityTable, propByLabel, propTypeByIri, slotEnumLookups = {}) {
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
    if (!dir || (dir.type !== 'A' && dir.type !== 'AL')) continue;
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

  // Classes, object properties and individuals named inside class
  // expressions, so the caller can declare them as ROBOT does.
  const refClasses = new Set();
  const refIndividuals = new Set();
  // Axiom annotations (>A columns): axiom index → ['Annotation(p v)', …]
  const axiomAnnotations = new Map();
  // Axioms written by the last column that was not itself a >A column.
  let prevRange = [0, 0];
  let pendingStart = null;

  const enumIri = (slot, v) => {
    const lookup = slotEnumLookups[slot.name];
    return (lookup && (lookup[v] ?? lookup[v.toLowerCase()])) || null;
  };
  const classOrExpression = (slot, v) => {
    const named = enumIri(slot, v) || resolveToIri(v, entityTable, prefixes, ofnPrefixes);
    if (named) { refClasses.add(named); return { ofn: named }; }
    if (!looksLikeManchester(v)) return { error: `could not resolve class "${v}"` };
    const r = manchesterToOfn(
      v,
      (name) => resolveToIri(name, entityTable, prefixes, ofnPrefixes),
      (name) => resolvePropertyToIri(name, propByLabel, prefixes, ofnPrefixes),
    );
    if (r.error && !/'/.test(v)) return { error: `could not resolve class "${v}"` };
    if (r.error) return { error: `could not read class expression "${v}": ${r.error}` };
    if (r.unresolved.length) {
      return { error: `could not resolve ${r.unresolved.join(', ')} in "${v}"` };
    }
    r.classes.forEach(iri => refClasses.add(iri));
    r.individuals.forEach(iri => refIndividuals.add(iri));
    r.props.forEach(iri => markProp(iri, 'ObjectProperty'));
    return { ofn: r.ofn };
  };
  const literalFor = (d, v) => {
    if (d.kind === 'AL' || d.type === 'AL') return `"${escapeOfnLiteral(v)}"@${d.lang}`;
    if (d.kind === 'AT' || d.type === 'AT') {
      const dt = iriToOfn(expandCurie(d.datatype, { ...OFN_PREFIXES, ...prefixes }), ofnPrefixes);
      return `"${escapeOfnLiteral(v)}"^^${dt}`;
    }
    return `"${escapeOfnLiteral(v)}"`;
  };
  const annotationIri = (slot, v) => {
    const iri = enumIri(slot, v) || resolveToIri(v, entityTable, prefixes, ofnPrefixes);
    if (iri) return iri;
    if (/^https?:\/\/\S+$/.test(v)) return `<${v}>`;
    // A CURIE whose prefix nobody declares (e.g. MSW3:14200776): ROBOT writes
    // it as an IRI as it stands.
    if (/^[A-Za-z][\w.+-]*:\S+$/.test(v)) return `<${v}>`;
    return null;
  };

  // ---- Generate axioms for each slot ----
  for (const slot of slots) {
    const robotStr  = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
    const dir = parseRobotDirective(robotStr);
    if (!dir || dir.type === 'ID') continue;
    if (pendingStart !== null) { prevRange = [pendingStart, axioms.length]; pendingStart = null; }
    if (dir.type !== 'AXIOM_ANNOT') { prevRange = [axioms.length, axioms.length]; pendingStart = axioms.length; }

    const rawVal = row[slot.name];
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;

    // JSON format: multivalued slots → arrays; scalar slots → primitives.
    // A single-valued slot whose directive has SPLIT= is split as ROBOT would.
    const values = Array.isArray(rawVal)
      ? rawVal
      : (dir.split ? String(rawVal).split(dir.split) : [rawVal]);
    const nonEmpty = values.map(v => String(v).trim()).filter(v => v.length > 0);
    if (!nonEmpty.length) continue;

    if (dir.type === 'AXIOM_ANNOT') {
      const propIri = resolvePropertyToIri(dir.prop, propByLabel, prefixes, ofnPrefixes);
      if (!propIri) {
        axioms.push(`# WARNING: could not resolve annotation property "${dir.prop}"`);
        continue;
      }
      const targets = [];
      for (let k = prevRange[0]; k < prevRange[1]; k++) {
        if (!axioms[k].startsWith('#')) targets.push(k);
      }
      if (!targets.length) {
        axioms.push(`# WARNING: "${nonEmpty.join('|')}" (${dir.prop}) has no axiom in the previous column to annotate`);
        continue;
      }
      markProp(propIri, 'AnnotationProperty');
      for (const v of nonEmpty) {
        let val;
        if (dir.kind === 'AI') {
          val = annotationIri(slot, v);
          if (!val) {
            axioms.push(`# WARNING: could not resolve "${v}" for axiom annotation (${propIri} …)`);
            continue;
          }
        } else {
          val = literalFor(dir, v);
        }
        for (const k of targets) {
          if (!axiomAnnotations.has(k)) axiomAnnotations.set(k, []);
          axiomAnnotations.get(k).push([ofnToFullIri(propIri), `Annotation(${propIri} ${val})`]);
        }
      }
      continue;
    }

    if (dir.type === 'A' || dir.type === 'AL' || dir.type === 'AT') {
      const propIri = resolvePropertyToIri(dir.prop, propByLabel, prefixes, ofnPrefixes);
      if (!propIri) {
        axioms.push(`# WARNING: could not resolve annotation property "${dir.prop}"`);
        continue;
      }
      markProp(propIri, isKnownAnnotProp(propIri) ? 'AnnotationProperty' : 'AnnotationProperty');
      for (const v of nonEmpty) {
        axioms.push(`AnnotationAssertion(${propIri} ${subjectIri} ${literalFor(dir, v)})`);
      }

    } else if (dir.type === 'AI') {
      // IRI-valued annotation — emit AnnotationAssertion without quotes around the value.
      const propIri = resolvePropertyToIri(dir.prop, propByLabel, prefixes, ofnPrefixes);
      if (!propIri) {
        axioms.push(`# WARNING: could not resolve annotation property "${dir.prop}"`);
        continue;
      }
      markProp(propIri, 'AnnotationProperty');
      for (const v of nonEmpty) {
        const valueIri = annotationIri(slot, v);
        if (valueIri) {
          axioms.push(`AnnotationAssertion(${propIri} ${subjectIri} ${valueIri})`);
        } else {
          axioms.push(`# WARNING: could not resolve "${v}" for annotation IRI (${propIri} …)`);
        }
      }

    } else if (dir.type === 'SC' || dir.type === 'EC') {
      for (const v of nonEmpty) {
        // A per-slot enum lookup first (unambiguous within enum scope), then the
        // global entity table / CURIE expansion, then a Manchester expression.
        const r = classOrExpression(slot, v);
        if (!r.ofn) {
          axioms.push(`# WARNING: ${dir.type === 'SC' && !looksLikeManchester(v)
            ? `could not resolve parent class "${v}"` : r.error}`);
        } else if (dir.type === 'SC') {
          axioms.push(`SubClassOf(${subjectIri} ${r.ofn})`);
        } else {
          axioms.push(`EquivalentClasses(${subjectIri} ${r.ofn})`);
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
          // Try per-slot enum lookup first (unambiguous), then entity table / CURIE.
          const enumLookup = slotEnumLookups[slot.name];
          const valueIri = (enumLookup && (enumLookup[v] ?? enumLookup[v.toLowerCase()]))
            || resolveToIri(v, entityTable, prefixes, ofnPrefixes);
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

  // Attach >A axiom annotations, ordered by property IRI as the OWL API writes them.
  for (const [k, anns] of axiomAnnotations) {
    anns.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : 1)));
    axioms[k] = axioms[k].replace(/^(\w+)\(/, `$1(${anns.map(a => a[1]).join(' ')} `);
  }

  return { subjectIri, subjectLabel, axioms, propTypes, refClasses, refIndividuals };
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
  // emitAttrs: when given, only these Container attributes are written; the
  //   other tables still serve as label lookups (e.g. a Labels tab or tabs
  //   whose terms the written rows refer to).
  // ontologyIri: the ontology IRI to write, instead of the schema id.
  const { includeLinkedLabels = false, emitAttrs = null, ontologyIri = null } = options;
  // The component IRI is the schema's own id — it was established when the schema
  // was created (either by buildSchemaFromOwlData or by the user in Schema Builder)
  // and must stay constant across load/save cycles.  baseName is used only for
  // the saved filename; it must not alter the ontology's IRI.
  const schemaId     = schema.id ?? '';
  const componentIri = ontologyIri || schemaId || `http://example.org/${baseName}.owl`;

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

  // Seed propByLabel from schema SC_PROP slot_uri values so that DH-generated
  // OWL files (which carry no rdfs:label annotations for object properties)
  // can still resolve SC_PROP property labels on save.  Labels-table entries
  // take precedence (they are already in propByLabel from buildPropertyTable).
  for (const [, dh] of Object.entries(dhs)) {
    if (!dh._application || dh._application !== 'robot') continue;
    for (const slot of (dh.slots ?? [])) {
      const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
      const dir = parseRobotDirective(robotStr);
      if (!dir || dir.type !== 'SC_PROP') continue;
      if (!slot.slot_uri) continue;
      const propIri = expandCurie(slot.slot_uri, prefixes);
      if (!propIri) continue;
      if (!propByLabel[dir.propLabel]) {
        propByLabel[dir.propLabel]               = propIri;
        propByLabel[dir.propLabel.toLowerCase()] = propIri;
      }
    }
  }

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
    if (emitAttrs && !emitAttrs.includes(attrName)) continue;

    const range = containerAttrs[attrName]?.range;
    if (!range) continue;

    const dh = dhs[range];
    if (!dh?._application || dh._application !== 'robot') continue;

    const slots = dh.slots ?? [];
    if (!slots.length) continue;

    // Build per-slot enum lookups for this class so that SC / SC_PROP values
    // that are permissible_value texts (e.g. "Affymetrix") resolve correctly even
    // when the same label appears with a different IRI in another tab (which
    // would leave a null sentinel in the global entityTable).
    const classSlotUsage = schema.classes?.[range]?.slot_usage ?? {};
    const slotEnumLookups = {};
    for (const slot of slots) {
      const slotRangeName = classSlotUsage[slot.name]?.range ?? slot.range;
      if (!slotRangeName) continue;
      const enumDef = schema.enums?.[slotRangeName];
      if (!enumDef) continue;
      const pvMap = enumDef.permissible_values ?? {};
      const lookup = {};
      for (const [text, pvDef] of Object.entries(pvMap)) {
        const meaning = pvDef?.meaning;
        if (!meaning) continue;
        const expandedMeaning = expandCurie(meaning, prefixes);
        if (!expandedMeaning) continue;
        const ofnForm = iriToOfn(expandedMeaning, ofnPrefixes);
        if (!ofnForm) continue;
        lookup[text]               = ofnForm;
        lookup[text.toLowerCase()] = ofnForm;
      }
      if (Object.keys(lookup).length > 0) slotEnumLookups[slot.name] = lookup;
    }

    // Skip row 0 (robot directive row included by getContainerData('json', …))
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;

      const result = processRow(row, slots, schema, entityTable, propByLabel, propTypeByIri, slotEnumLookups);
      if (!result) continue;

      const { subjectIri, subjectLabel, axioms, propTypes } = result;
      // Classes and individuals named inside class expressions get declared too.
      for (const iri of result.refClasses ?? []) allFillerIris.add(iri);
      for (const iri of result.refIndividuals ?? []) allNamedIndivIris.add(iri);

      // Check if this row is an instance (owl:NamedIndividual) via the 'type' slot.
      // Instance rows get Declaration(NamedIndividual) + ClassAssertion instead of
      // Declaration(Class).
      const typeSlotDef = slots.find(s => s?.name === 'type' && s?.slot_uri === 'rdf:type');
      const rowTypeVal  = typeSlotDef ? String(row[typeSlotDef.name] ?? '').trim() : '';
      const isIndividual = rowTypeVal === 'owl:NamedIndividual';

      if (isIndividual) {
        allNamedIndivIris.add(subjectIri);
        // Inject ClassAssertion so ROBOT knows which class this individual belongs to.
        const classUri  = schema.classes?.[range]?.class_uri;
        const classPfx  = schema.prefixes || {};
        if (classUri) {
          const classExpanded = classUri.includes(':') && !classUri.startsWith('http')
            ? expandCurie(classUri, classPfx)
            : classUri;
          const classOfn = iriToOfn(classExpanded || classUri, { ...OFN_PREFIXES });
          if (classOfn) axioms.push(`ClassAssertion(${classOfn} ${subjectIri})`);
        }
      } else {
        allClassIris.add(subjectIri);
      }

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
  // Disabled when USE_LABELS_TAB=false; enum-based writing below replaces this.
  if (USE_LABELS_TAB && includeLinkedLabels) {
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

  // ---- Emit rdfs:label for enum permissible_values members (replaces Labels tab) ----
  // Writes AnnotationAssertion(rdfs:label ...) for every enum member that has a
  // title.  The merge step deduplicates any that are also emitted by managed-tab
  // class blocks (e.g. a Software row whose IRI is also in SoftwareMenu).
  if (!USE_LABELS_TAB) {
    for (const enumDef of Object.values(schema.enums ?? {})) {
      for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
        const title = pvDef?.title;
        if (!title) continue;
        const meaning  = pvDef?.meaning || pvKey;
        const fullIri  = expandCurie(String(meaning), prefixes);
        if (!fullIri) continue;
        const subjectIri   = iriToOfn(fullIri, ofnPrefixes);
        const subjectLabel = String(title).trim();
        const axiom = `AnnotationAssertion(rdfs:label ${subjectIri} "${escapeOfnLiteral(subjectLabel)}")`;
        classBlocks.push({ subjectIri, subjectLabel, axioms: [axiom], attrName: null });
        allClassIris.add(subjectIri);
      }
    }
  }

  // ---- Scan AnnotationAssertion axioms to collect annotation properties ----
  for (const { axioms } of classBlocks) {
    for (const ax of axioms) {
      const { ctor, annotationProps, body } = splitAxiomAnnotations(ax);
      const props = [...annotationProps];
      if (ctor === 'AnnotationAssertion') props.push(body.match(/^(\S+)/)[1]);
      for (const p of props) if (!allPropTypes[p]) allPropTypes[p] = 'AnnotationProperty';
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

/**
 * Returns true when string s has an unclosed (odd-count) sequence of unescaped
 * double-quote characters — i.e. we are currently inside an OFN string literal.
 * Used by _parseOfnBlocks to detect axioms that span multiple lines.
 */
function _hasOpenString(s) {
  let open = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }   // skip escaped character
    if (s[i] === '"') open = !open;
  }
  return open;
}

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
        currentBlock = { dhTabs: pendingDhTabs, subjectIri: classM[1], axioms: [], _inMultiLine: false };
        pendingDhTabs = [];
        state = 'in_block';
        continue;
      }
      // "# Individual: <iri> (label)" — ROBOT-generated OFN uses this for NamedIndividuals
      const indivM = line.match(/^#\s*Individual:\s*(\S+)/);
      if (indivM) {
        currentBlock = { dhTabs: pendingDhTabs, subjectIri: indivM[1], axioms: [], _inMultiLine: false };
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
        // Blank line before first axiom (OFN formatting after # Class:/#Individual:) — skip.
        // Blank line after at least one axiom ends the block...
        // UNLESS we are inside a multi-line string literal, in which case the blank
        // line is a literal newline embedded in the annotation value.
        if (currentBlock && currentBlock.axioms.length > 0) {
          if (currentBlock._inMultiLine) {
            currentBlock.axioms[currentBlock.axioms.length - 1] += '\n';
          } else {
            blocks.push(currentBlock);
            currentBlock = null;
            state = 'body';
          }
        }
        continue;
      }
      // Skip WARNING/comment lines; keep real axiom lines.
      if (!line.startsWith('#')) {
        if (currentBlock._inMultiLine) {
          // Continuation of a multi-line string — append to the in-progress axiom.
          const updated = currentBlock.axioms[currentBlock.axioms.length - 1] + '\n' + line;
          currentBlock.axioms[currentBlock.axioms.length - 1] = updated;
          if (!_hasOpenString(updated)) currentBlock._inMultiLine = false;
        } else {
          currentBlock.axioms.push(line);
          if (_hasOpenString(line)) currentBlock._inMultiLine = true;
        }
      }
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
function _extractOfnRow(subjectIri, subjectExpanded, axioms, slots, schema, filePrefixes, iriToLabel, propLabelToIri, parentIriToTemplate = {}) {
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

    if (dir.type === 'A' || dir.type === 'AL') {
      // Expand the slot's property CURIE using schema + OFN prefixes
      const propFullIri = expandCurie(dir.prop, schemaAndOfn);
      const targetLang = dir.type === 'AL' ? dir.lang : null;
      const matches = [];
      for (const ax of axioms) {
        // AnnotationAssertion(prop subj "lit") or "lit"@lang — literal may contain escaped chars
        const m = ax.match(/^AnnotationAssertion\((\S+)\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(@\S+)?\)$/);
        if (!m) continue;
        if (expandFromOfn(m[1], allPrefixes) !== propFullIri) continue;
        if (expandFromOfn(m[2], allPrefixes) !== subjectExpanded) continue;
        const axLang = m[4] ? m[4].slice(1) : null; // e.g. 'en', or null for plain literal
        // For AL: skip literals tagged in a different language; accept untagged as fallback
        if (targetLang && axLang && axLang !== targetLang) continue;
        matches.push({ text: unescapeOfnLiteral(m[3]), lang: axLang });
      }
      if (matches.length) {
        // For AL: prefer target-language-tagged values over untagged fallbacks
        const best = targetLang && matches.some(v => v.lang === targetLang)
          ? matches.filter(v => v.lang === targetLang).map(v => v.text)
          : matches.map(v => v.text);
        row[slot.name] = dir.split ? best.join(MULTIVALUED_DELIMITER) : best[0];
      }
      continue;
    }

    if (dir.type === 'AI') {
      // AnnotationAssertion(prop subj iriValue) — IRI-valued annotation (no quotes).
      // Used for curation status (IAO:0000114) and similar properties whose values
      // are NamedIndividuals rather than string literals.
      const propFullIri = expandCurie(dir.prop, schemaAndOfn);
      const matches = [];
      for (const ax of axioms) {
        const m = ax.match(/^AnnotationAssertion\((\S+)\s+(\S+)\s+(\S+)\)$/);
        if (!m || m[3].startsWith('"')) continue;
        if (expandFromOfn(m[1], allPrefixes) !== propFullIri) continue;
        if (expandFromOfn(m[2], allPrefixes) !== subjectExpanded) continue;
        const valueExp = expandFromOfn(m[3], allPrefixes);
        // Prefer CURIE form so resolveToIri can expand it on save without entity table.
        matches.push(compactForSchema(valueExp, schemaPrefixes) || iriToLabel[valueExp] || m[3]);
      }
      if (matches.length) {
        // Normalize each extracted IRI/CURIE to the enum's actual permissible_value key.
        // A schema may define two prefix shortcuts for the same namespace (e.g. both
        // "IAO: http://…/obo/IAO_" and "obo: http://…/obo/"), so compactForSchema can
        // return "IAO:0000120" while the stored enum key is "obo:IAO_0000120".
        // Bridge the gap by comparing expanded meaning IRIs when the compact form
        // is not directly a key in permissible_values.
        const pvs = schema.enums?.[slot.range]?.permissible_values;
        if (pvs) {
          for (let i = 0; i < matches.length; i++) {
            const v = matches[i];
            if (!Object.prototype.hasOwnProperty.call(pvs, v)) {
              const vExp = expandFromOfn(v, schemaPrefixes);
              for (const [key, pv] of Object.entries(pvs)) {
                // When meaning is absent the key itself is the CURIE (ontology_id).
                const meaningIri = pv?.meaning
                  ? expandFromOfn(pv.meaning, schemaPrefixes)
                  : expandFromOfn(key, schemaPrefixes);
                if (meaningIri && meaningIri === vExp) {
                  matches[i] = key;
                  break;
                }
              }
            }
          }
        }
        row[slot.name] = dir.split ? matches.join(MULTIVALUED_DELIMITER) : matches[0];
      }
      continue;
    }

    if (dir.type === 'SC') {
      // SubClassOf(subj parent)  — simple parent IRI, no nested constructor.
      // Resolution order for each parent IRI:
      //   1. rdfs:label from the OWL file (or schema class title seeded into iriToLabel).
      //   2. CURIE compaction fallback.
      // Only parents that are themselves members of a DH-managed enum tab are kept;
      // external parents (outside any tab's SC % enum) are skipped.  This clears the
      // parent field for the root class of each enum tab, whose superclass lives in
      // the upstream ontology and is not managed by DH.
      // Additionally, the resolved value must be a valid key in the slot's range enum
      // (or its CURIE must be) — this filters out cross-tab root parents (e.g. "software"
      // appearing in an OperatingSystem row's parent column when "software" is not in
      // OperatingSystemMenu).
      const pvs = schema.enums?.[slot.range]?.permissible_values;
      const values = [];
      for (const ax of axioms) {
        const m = ax.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
        if (!m) continue;
        if (expandFromOfn(m[1], allPrefixes) !== subjectExpanded) continue;
        const parentExp = expandFromOfn(m[2], allPrefixes);
        if (!parentIriToTemplate[parentExp]) continue;
        const label = iriToLabel[parentExp]
                   || compactForSchema(parentExp, schemaPrefixes)
                   || m[2];
        const curie = compactForSchema(parentExp, schemaPrefixes);
        // Prefer the key form that actually exists in the enum.
        const pvKey = pvs
          ? (Object.prototype.hasOwnProperty.call(pvs, label) ? label
            : Object.prototype.hasOwnProperty.call(pvs, curie) ? curie
            : null)
          : label;
        if (pvKey === null) continue; // not a valid choice in this tab's enum
        values.push(pvKey);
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
          // ObjectSomeValuesFrom: property relates subject to a class (normal case)
          let m = ax.match(/^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+(\S+)\)\)$/);
          if (m && expandFromOfn(m[1], allPrefixes) === subjectExpanded
                && expandFromOfn(m[2], allPrefixes) === propIri) {
            const fillerExp = expandFromOfn(m[3], allPrefixes);
            values.push(iriToLabel[fillerExp] || compactForSchema(fillerExp, schemaPrefixes) || m[3]);
            continue;
          }
          // ObjectHasValue fallback: ROBOT uses ObjectHasValue when the filler is a
          // NamedIndividual even if the template says "some".  Accept both so that
          // existing OWL files (e.g. ROBOT-generated swo_software.owl) round-trip
          // correctly for slots like "has version" whose range is VersionNumber.
          m = ax.match(/^SubClassOf\((\S+)\s+ObjectHasValue\((\S+)\s+(\S+)\)\)$/);
          if (m && expandFromOfn(m[1], allPrefixes) === subjectExpanded
                && expandFromOfn(m[2], allPrefixes) === propIri) {
            const indivExp = expandFromOfn(m[3], allPrefixes);
            values.push(iriToLabel[indivExp] || compactForSchema(indivExp, schemaPrefixes) || m[3]);
          }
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
        // Normalize values to match the enum's actual key format (label or CURIE).
        // Old schemas may use CURIE keys (e.g. "obo:SWO_0000787") while the extracted
        // value is a label ("Maintained"); new schemas use label keys.  Try the value
        // as-is first; if it is not a key in permissible_values, search by meaning.
        const pvs = schema.enums?.[slot.range]?.permissible_values;
        if (pvs) {
          for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (!Object.prototype.hasOwnProperty.call(pvs, v)) {
              // Scan for a permissible_value whose meaning IRI matches the filler IRI
              // or whose key is the CURIE of the filler IRI.
              for (const [key, pv] of Object.entries(pvs)) {
                // When meaning is absent the key itself is the CURIE (ontology_id).
                const meaningIri = pv?.meaning
                  ? expandFromOfn(pv.meaning, schemaPrefixes)
                  : expandFromOfn(key, schemaPrefixes);
                if (meaningIri && meaningIri === expandFromOfn(v, schemaPrefixes)) {
                  values[i] = key;
                  break;
                }
              }
            }
          }
        }
        row[slot.name] = dir.split ? values.join(MULTIVALUED_DELIMITER) : values[0];
      }
    }
  }

  return row;
}

/**
 * Inner sort worker: DFS hierarchy sort on a homogeneous slice of rows.
 * Extracted so _robotHierarchySort can call it twice (owl:Class + owl:NamedIndividual).
 */
function _hierarchySortRows(rows, labelIdx, parentIdx) {
  if (rows.length === 0) return rows;

  // No parent column → plain alphabetical by label (or stable if no label col).
  if (parentIdx < 0) {
    if (labelIdx < 0) return rows;
    return [...rows].sort((a, b) => {
      const la = String(a[labelIdx] ?? '').toLowerCase();
      const lb = String(b[labelIdx] ?? '').toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    });
  }

  // Build label → first row-index map (lowercase; first occurrence wins on duplicates).
  const labelToIdx = new Map();
  for (let i = 0; i < rows.length; i++) {
    const lbl = String(rows[i][labelIdx] ?? '').trim().toLowerCase();
    if (lbl && !labelToIdx.has(lbl)) labelToIdx.set(lbl, i);
  }

  // Build children map and mark rows that have a parent in this tab.
  const childrenOf = new Map(); // parentLabel (lowercase) → [row indices]
  const isChild    = new Set();

  for (let i = 0; i < rows.length; i++) {
    const raw = String(rows[i][parentIdx] ?? '').trim();
    if (!raw) continue;
    // Parent slot is multivalued (SPLIT=|); take first value only.
    const firstParent = raw.split(MULTIVALUED_DELIMITER)[0].trim().toLowerCase();
    if (!firstParent || !labelToIdx.has(firstParent)) continue;
    if (!childrenOf.has(firstParent)) childrenOf.set(firstParent, []);
    childrenOf.get(firstParent).push(i);
    isChild.add(i);
  }

  // Sort each children list by label, case-insensitive.
  const sortByLabel = (indices) => {
    if (labelIdx < 0) return;
    indices.sort((a, b) => {
      const la = String(rows[a][labelIdx] ?? '').toLowerCase();
      const lb = String(rows[b][labelIdx] ?? '').toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    });
  };
  for (const children of childrenOf.values()) sortByLabel(children);

  // Root rows: not a child of any in-data row.
  const roots = [];
  for (let i = 0; i < rows.length; i++) {
    if (!isChild.has(i)) roots.push(i);
  }
  sortByLabel(roots);

  // DFS: emit parent then its children, recursively.
  const result  = [];
  const visited = new Set();

  const dfs = (idx) => {
    if (visited.has(idx)) return; // cycle guard
    visited.add(idx);
    result.push(rows[idx]);
    const lbl = labelIdx >= 0 ? String(rows[idx][labelIdx] ?? '').trim().toLowerCase() : '';
    for (const childIdx of (childrenOf.get(lbl) ?? [])) dfs(childIdx);
  };

  for (const rootIdx of roots) dfs(rootIdx);

  // Append anything unvisited (empty-label rows, cycles, etc.) at the end.
  for (let i = 0; i < rows.length; i++) {
    if (!visited.has(i)) result.push(rows[i]);
  }

  return result;
}

/**
 * Hierarchical sort for robot-mode data rows.
 *
 * Children appear immediately after their parent, siblings are sorted
 * case-insensitively by label.  For tabs without a parent column the
 * function degrades to a plain alphabetical-by-label sort.
 *
 * When typeIdx >= 0, rows are split into two groups before sorting:
 * all owl:Class rows first, then all owl:NamedIndividual rows.
 *
 * @param {Array[]} rows       - data rows (directive row already excluded)
 * @param {number}  labelIdx   - column index of the 'label' slot  (-1 = none)
 * @param {number}  parentIdx  - column index of the 'parent' slot (-1 = none)
 * @param {number}  typeIdx    - column index of the 'type' slot   (-1 = none)
 * @returns {Array[]} sorted rows (new array, same row references)
 */
function _robotHierarchySort(rows, labelIdx, parentIdx, typeIdx = -1) {
  if (rows.length === 0) return rows;

  // Split by OWL entity type: owl:Class rows first, then owl:NamedIndividual rows.
  if (typeIdx >= 0) {
    const classRows    = rows.filter(r => String(r[typeIdx] ?? '').trim().toLowerCase() !== 'owl:namedindividual');
    const instanceRows = rows.filter(r => String(r[typeIdx] ?? '').trim().toLowerCase() === 'owl:namedindividual');
    if (instanceRows.length > 0) {
      return [
        ..._hierarchySortRows(classRows,    labelIdx, parentIdx),
        ..._hierarchySortRows(instanceRows, labelIdx, parentIdx),
      ];
    }
  }

  return _hierarchySortRows(rows, labelIdx, parentIdx);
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

  // ---- Supplement iriToLabel from schema class titles ----
  // A schema class with both class_uri and title provides the display label for
  // the root concept of its enum hierarchy.  This handles the case where the
  // master ontology (not the component file) defines the rdfs:label — e.g.
  // obo:SWO_0000001 is labelled "software" only in swo.owl, not swo_software.owl.
  // We seed iriToLabel here (before _extractOfnRow runs) so that SubClassOf
  // axioms that reference these root IRIs resolve to their human-readable title
  // rather than falling back to a raw CURIE.  OWL-file rdfs:labels take precedence.
  for (const cls of Object.values(schema.classes ?? {})) {
    if (!cls.class_uri || !cls.title) continue;
    const expanded = expandCurie(String(cls.class_uri), schemaAndOfn);
    if (expanded && !iriToLabel[expanded]) {
      iriToLabel[expanded] = String(cls.title);
    }
  }

  // ---- Supplement iriToLabel from enum permissible_values titles ----
  // Enum entries whose meaning IRI has no rdfs:label block in the OFN file
  // (e.g. NamedIndividual version numbers that are declared but never given their
  // own axiom block) still need a display label for the label column.  Schema enum
  // titles provide this fallback; OWL-file rdfs:labels always take precedence.
  for (const enumDef of Object.values(schema.enums ?? {})) {
    for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
      // When meaning is absent the key itself is the CURIE (ontology_id).
      const meaning = pvDef?.meaning || pvKey;
      const expanded = expandCurie(String(meaning), schemaAndOfn);
      if (!expanded || iriToLabel[expanded]) continue;
      iriToLabel[expanded] = String(pvDef?.title ?? pvKey);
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

  // ---- Build deprecatedIris from owl:deprecated annotations ----
  // Scan raw text to catch deprecated annotations regardless of block ordering.
  const deprecatedIris = new Set();
  for (const rawLine of ofnText.split('\n')) {
    const line = rawLine.trim();
    const dm = line.match(/^AnnotationAssertion\(owl:deprecated\s+(\S+)\s+"true"\^\^xsd:boolean\)$/);
    if (dm) {
      const iri = expandFromOfn(dm[1], allPrefixes);
      if (iri) deprecatedIris.add(iri);
    }
  }

  // ---- Build propLabelToIri: schema slot_uri is the primary source ----
  // SC_PROP slots (SC '<label>' some/value %) use dir.propLabel to look up the
  // property IRI at load time.  DH-generated OFN files include Declaration lines
  // for each ObjectProperty but do NOT emit rdfs:label annotations for them (the
  // property labels live only in the schema).  Seed propLabelToIri from the
  // schema's SC_PROP slot_uri values first so round-trip load always works,
  // even without includeLinkedLabels.  ROBOT-generated / full-ontology files that
  // DO carry rdfs:label blocks for properties will override below.
  const propLabelToIri = {};
  for (const [, dh] of Object.entries(dhs)) {
    if (dh._application !== 'robot') continue;
    for (const slot of (dh.slots ?? [])) {
      const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
      const dir = parseRobotDirective(robotStr);
      if (!dir || dir.type !== 'SC_PROP') continue;
      if (!slot.slot_uri) continue;
      const propIri = expandCurie(slot.slot_uri, schemaAndOfn);
      if (propIri) {
        propLabelToIri[dir.propLabel]               = propIri;
        propLabelToIri[dir.propLabel.toLowerCase()] = propIri;
      }
    }
  }

  // ---- Override propLabelToIri from Declaration lines + rdfs:label in iriToLabel ----
  // ROBOT-generated and full-source-ontology files carry rdfs:label annotations for
  // properties.  These take precedence over the schema seed above.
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
  //
  // Routing priority: smallest enum wins (most-specific-first).
  // SWO example: OperatingSystemMenu (50 entries) is processed before
  // SoftwareMenu (550 entries) which is processed before
  // InformationContentEntityMenu (1432 entries).
  // Result: OS instances route to OperatingSystem, non-OS software to Software,
  // non-software ICE items to InformationContentEntity — each IRI goes to the
  // most specific tab.  Original Container rank order is used as a tiebreaker
  // when two enums have equal size.
  const parentIriToTemplate = {};
  {
    // Collect enum info for all robot-mode non-labels tabs.
    const enumInfos = []; // { tname, enumDef, pvCount }
    for (const [tname, dh] of Object.entries(dhs)) {
      const cn = dh.container_name ?? '';
      if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
      if (dh._application !== 'robot') continue;
      const slots = dh.slots ?? [];
      for (const slot of slots) {
        const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
        const dir = parseRobotDirective(robotStr);
        if (!dir || dir.type !== 'SC') continue;
        // dh.slots[*].range may be the schema-level range (e.g. 'uriorcurie') rather
        // than the class-specific enum name (e.g. 'SoftwareMenu') because useTemplate
        // applies deepMerge(classAttributes, schema.slots[name]) which overwrites the
        // slot_usage range override.  Look up the induced class attributes directly —
        // induceAllClasses has already applied slot_usage on top of schema.slots there.
        const enumName = schema.classes?.[tname]?.attributes?.[slot.name]?.range ?? slot.range;
        if (!enumName) break;
        const enumDef = schema.enums?.[enumName];
        if (!enumDef) break;
        const pvCount = Object.keys(enumDef.permissible_values ?? {}).length;
        enumInfos.push({ tname, enumDef, pvCount });
        break; // Only one SC % slot per template
      }
    }

    // Sort by enum size ascending so the most specific (smallest) enum claims
    // each IRI first.  Stable sort preserves original Container rank order as
    // a tiebreaker for equal-size enums.
    enumInfos.sort((a, b) => a.pvCount - b.pvCount);

    // First-claim: once an IRI is mapped it cannot be overwritten by a larger,
    // less-specific enum processed later in the sorted order.
    for (const { tname, enumDef } of enumInfos) {
      for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
        // When meaning is absent the key itself is the CURIE (ontology_id).
        const meaning = pvDef?.meaning || pvKey;
        const expanded = expandCurie(meaning, schemaAndOfn);
        if (expanded && (expanded.startsWith('http://') || expanded.startsWith('https://'))) {
          if (!parentIriToTemplate[expanded]) parentIriToTemplate[expanded] = tname;
        }
      }
    }
  }

  // ---- Build schemaIriSet: all IRIs directly referenced by the schema ----
  // Used to restrict the last-resort Labels fallback so that loading a broad
  // OWL file (e.g. the full merged ontology) does not flood the Labels tab
  // with thousands of terms that are outside the current schema's scope.
  // Includes: enum permissible_value meanings, class class_uri values,
  // schema slot slot_uri values, and class attribute slot_uri values.
  const schemaIriSet = new Set();
  // enum permissible_value meanings
  for (const enumDef of Object.values(schema.enums ?? {})) {
    for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
      // When meaning is absent the key itself is the CURIE (ontology_id).
      const meaning = pvDef?.meaning || pvKey;
      const exp = expandCurie(String(meaning), schemaAndOfn);
      if (exp) schemaIriSet.add(exp);
    }
  }
  // class class_uri values and class attribute slot_uri values
  for (const cls of Object.values(schema.classes ?? {})) {
    if (cls.class_uri) {
      const exp = expandCurie(String(cls.class_uri), schemaAndOfn);
      if (exp) schemaIriSet.add(exp);
    }
    for (const attr of Object.values(cls.attributes ?? {})) {
      if (attr.slot_uri) {
        const exp = expandCurie(String(attr.slot_uri), schemaAndOfn);
        if (exp) schemaIriSet.add(exp);
      }
    }
  }
  // schema-level slot slot_uri values
  for (const slot of Object.values(schema.slots ?? {})) {
    if (slot.slot_uri) {
      const exp = expandCurie(String(slot.slot_uri), schemaAndOfn);
      if (exp) schemaIriSet.add(exp);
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
      // SubClassOf(A B) — class hierarchy edge
      const m = ax.match(/^SubClassOf\((\S+)\s+(\S+)\)$/);
      if (m && expandFromOfn(m[1], allPrefixes) === subjectExp) {
        const parentExp = expandFromOfn(m[2], allPrefixes);
        if (!childToParents.has(subjectExp)) childToParents.set(subjectExp, new Set());
        childToParents.get(subjectExp).add(parentExp);
        continue;
      }
      // ClassAssertion(C I) — treat as class-membership edge so individuals are
      // routed to the same tab as their class (e.g. version number instances → VersionNumber tab).
      const ca = ax.match(/^ClassAssertion\((\S+)\s+(\S+)\)$/);
      if (ca && expandFromOfn(ca[2], allPrefixes) === subjectExp) {
        const classExp = expandFromOfn(ca[1], allPrefixes);
        if (classExp) {
          if (!childToParents.has(subjectExp)) childToParents.set(subjectExp, new Set());
          childToParents.get(subjectExp).add(classExp);
        }
      }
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
    // Skip blocks for deprecated entities — they should not appear in any tab.
    if (deprecatedIris.has(subjectExpanded)) continue;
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

    // 3. Last resort: route labeled unrouted blocks to Labels only when their
    //    subject IRI is directly referenced by the schema (as an enum meaning,
    //    class_uri, or slot_uri).  Restricting to schemaIriSet prevents loading
    //    a broad OWL file (e.g. the full merged ontology) from flooding the
    //    Labels tab with thousands of terms that are outside the current schema's
    //    scope.  The Phase 3 supplement below independently adds any missing
    //    enum-meaning entries, so all round-trip-critical terms are still covered.
    //    Blocks with no rdfs:label are still skipped regardless.
    // Disabled when USE_LABELS_TAB=false: unrouted blocks are simply dropped
    // rather than sent to a Labels tab.  Label updates for existing enum members
    // still happen via the iriToLabel supplement (line ~1557).
    if (USE_LABELS_TAB && targetTemplates.size === 0 && labelsTemplateName) {
      const hasLabel = axioms.some(ax => ax.startsWith('AnnotationAssertion(rdfs:label '));
      if (hasLabel && schemaIriSet.has(subjectExpanded)) {
        targetTemplates.add(labelsTemplateName);
      }
    }

    for (const targetTemplate of targetTemplates) {
      if (!blocksByTemplate[targetTemplate]) blocksByTemplate[targetTemplate] = [];
      blocksByTemplate[targetTemplate].push({ subjectIri, subjectExpanded, axioms });
    }
  }

  // ---- Synthesize stub blocks for declared NamedIndividuals without axiom blocks ----
  // ROBOT-generated OFN files sometimes declare NamedIndividuals (e.g. version number
  // instances) only via Declaration(NamedIndividual(...)) lines, giving them no axiom
  // block.  _parseOfnBlocks produces no block for these, so they would never appear in
  // any tab.  If the IRI is a permissible_value meaning in a tab's SC % enum it belongs
  // in that tab: create a minimal stub block so it still gets a row.
  {
    const alreadyPlaced = new Set();
    for (const tblocks of Object.values(blocksByTemplate)) {
      for (const { subjectExpanded } of tblocks) alreadyPlaced.add(subjectExpanded);
    }
    for (const [iri, owlType] of Object.entries(iriToOwlType)) {
      if (owlType !== 'owl:NamedIndividual') continue;
      if (deprecatedIris.has(iri) || alreadyPlaced.has(iri)) continue;
      const targetTemplate = parentIriToTemplate[iri];
      if (!targetTemplate) continue;
      const curie = compactForSchema(iri, filePrefixes)
                 || compactForSchema(iri, schemaAndOfn)
                 || iri;
      if (!blocksByTemplate[targetTemplate]) blocksByTemplate[targetTemplate] = [];
      blocksByTemplate[targetTemplate].push({ subjectIri: curie, subjectExpanded: iri, axioms: [] });
      alreadyPlaced.add(iri);
    }
  }

  // ---- Synthesize stub blocks for enum root classes not yet placed in any tab ----
  // When loading a component OWL file (DH-generated slice), the root class of
  // each tab's SC % enum (e.g. obo:SWO_0000001 "software", obo:IAO_0000027 "data
  // item") typically has no axiom block — it only appears in Declaration() lines
  // and as a SubClassOf target.  Synthesise a minimal stub block and PREPEND it
  // to the template's block list so it appears as the first data row in its tab
  // with its label and ontology_id populated.  Its parent field stays empty
  // (no axioms → SC handler finds nothing) so the DFS sort keeps it first as
  // the only parentless root.
  {
    const alreadyPlaced2 = new Set();
    for (const tblocks of Object.values(blocksByTemplate)) {
      for (const { subjectExpanded } of tblocks) alreadyPlaced2.add(subjectExpanded);
    }
    for (const [tname, dh] of Object.entries(dhs)) {
      if (dh._application !== 'robot') continue;
      const cn2 = dh.container_name ?? '';
      if (cn2.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
      const slots2 = dh.slots ?? [];
      for (const slot2 of slots2) {
        const robotStr2 = String(getAnnotationValue(slot2?.annotations, 'robot') ?? '');
        const dir2 = parseRobotDirective(robotStr2);
        if (!dir2 || dir2.type !== 'SC') continue;
        const enumName2 = schema.classes?.[tname]?.attributes?.[slot2.name]?.range ?? slot2.range;
        const enumDef2 = schema.enums?.[enumName2];
        if (!enumDef2) break;
        // Permissible values with no is_a are enum roots.
        for (const [pvKey2, pvDef2] of Object.entries(enumDef2.permissible_values ?? {})) {
          if (pvDef2?.is_a) continue;
          // When meaning is absent the key itself is the CURIE (ontology_id).
          const meaning2 = pvDef2?.meaning || pvKey2;
          const expanded2 = expandCurie(meaning2, schemaAndOfn);
          if (!expanded2 || alreadyPlaced2.has(expanded2)) continue;
          const curie2 = compactForSchema(expanded2, filePrefixes)
                      || compactForSchema(expanded2, schemaAndOfn)
                      || meaning2;
          if (!blocksByTemplate[tname]) blocksByTemplate[tname] = [];
          // Prepend so the root is first; DFS sort keeps it first (no parent).
          blocksByTemplate[tname].unshift({ subjectIri: curie2, subjectExpanded: expanded2, axioms: [] });
          alreadyPlaced2.add(expanded2);
        }
        break; // only one SC % slot per tab
      }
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
    // Upgrade legacy "A prop" robot annotations on known language-tagged properties
    // to "AL prop@en" so ROBOT emits language-tagged literals even for schemas built
    // before this annotation form was introduced.
    data.push(slots.map(slot => {
      let robotVal = String(getAnnotationValue(slot?.annotations, 'robot') ?? '') || null;
      if (robotVal && _LANG_TAGGED_SLOT_URIS.has(slot?.slot_uri)) {
        const aMatch = robotVal.match(/^A (\S+)( SPLIT=\S+)?$/);
        if (aMatch) robotVal = `AL ${aMatch[1]}@en${aMatch[2] ?? ''}`;
      }
      return robotVal;
    }));

    // Does this template have a "type" slot backed by rdf:type?
    const hasTypeSlot = slots.some(
      s => s?.name === 'type' && s?.slot_uri === 'rdf:type'
    );

    // Data rows
    for (const { subjectIri, subjectExpanded, axioms } of templateBlocks) {
      const rowObj = _extractOfnRow(
        subjectIri, subjectExpanded, axioms, slots, schema,
        filePrefixes, iriToLabel, propLabelToIri, parentIriToTemplate
      );
      // Populate rdf:type from Declaration statements (not an axiom, so
      // _extractOfnRow cannot handle it directly).
      if (hasTypeSlot && rowObj.type === undefined && iriToOwlType[subjectExpanded]) {
        rowObj.type = iriToOwlType[subjectExpanded];
      }
      // For stub blocks (no axioms) whose IRI is in iriToLabel (seeded from enum
      // titles or class titles), fill the label column from that map.
      if (rowObj.label === undefined && iriToLabel[subjectExpanded]) {
        rowObj.label = iriToLabel[subjectExpanded];
      }
      data.push(header.map(name => rowObj[name] ?? null));
    }

    // Sort data rows hierarchically: children immediately follow their parent,
    // siblings ordered case-insensitively by label.  For the Labels tab (no
    // parent slot) this degrades to plain alphabetical by label — preserving the
    // previous behaviour while extending it to all robot-mode tabs.
    if (data.length > 1) {
      const labelIdx  = header.indexOf('label');
      const parentIdx = header.indexOf('parent');
      const typeIdx   = header.indexOf('type');
      if (labelIdx >= 0 || parentIdx >= 0) {
        const dirRow = data[0];
        const sorted = _robotHierarchySort(data.slice(1), labelIdx, parentIdx, typeIdx);
        data.splice(0, data.length, dirRow, ...sorted);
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

  // ---- Attach enumRootOntIds to each class tab's raw_data ----
  // A permissible_value with no is_a is the root of its enum hierarchy.  Its
  // compact ontology_id (as _extractOfnRow would produce via compactForSchema
  // against schemaPrefixes) is stored in a Set so DataHarmonizer can disable
  // only the parent cell for these rows — preventing circular parent entries.
  {
    const schemaPrefixes = schema.prefixes || {};
    const schemaAndOfnExpand = { ...OFN_PREFIXES, ...schemaPrefixes };
    for (const [tname, dh] of Object.entries(dhs)) {
      if (dh._application !== 'robot') continue;
      const cn = dh.container_name ?? '';
      if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
      const slots = dh.slots ?? [];
      for (const slot of slots) {
        const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
        const dir = parseRobotDirective(robotStr);
        if (!dir || dir.type !== 'SC') continue;
        const enumNameR = schema.classes?.[tname]?.attributes?.[slot.name]?.range ?? slot.range;
        const enumDef = schema.enums?.[enumNameR];
        if (!enumDef) break;
        const roots = new Set();
        for (const [pvKeyR, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
          if (pvDef?.is_a) continue;
          // When meaning is absent the key itself is the CURIE (ontology_id).
          const meaning = pvDef?.meaning || pvKeyR;
          const expanded = expandCurie(meaning, schemaAndOfnExpand);
          // Use the same compact form _extractOfnRow would produce for ontology_id.
          const compact = expanded
            ? (compactForSchema(expanded, schemaPrefixes) || meaning)
            : meaning;
          roots.add(compact);
        }
        if (roots.size && raw_data[tname]) {
          raw_data[tname].enumRootOntIds = roots;
        }
        break; // only one SC % slot per tab
      }
    }
  }

  // ---- Supplement Labels tab with enum items not assigned to any class tab ----
  // Enum permissible_values entries whose meaning IRI doesn't appear as a row in
  // any class tab (e.g. the root/top-level concept that is a parent to everything
  // but isn't itself entered as a data row) still need an ontology_id + label in
  // the Labels tab so that generateRobotOfn can emit rdfs:label annotations for
  // them via includeLinkedLabels — keeping the saved OWL file complete/viewable
  // as a standalone ontology.
  // Disabled when USE_LABELS_TAB=false: generateRobotOfn writes labels directly
  // from enum permissible_values titles, so a Labels tab intermediary is not needed.
  if (USE_LABELS_TAB && labelsTemplateName) {
    // 1. Collect all meaning IRIs from every SC % slot enum across all class tabs.
    const enumMeaningData = new Map(); // expanded IRI → { label, curie }
    for (const [tname, dh] of Object.entries(dhs)) {
      const cn = dh.container_name ?? '';
      if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
      if (dh._application !== 'robot') continue;
      for (const slot of (dh.slots ?? [])) {
        const robotStr = String(getAnnotationValue(slot?.annotations, 'robot') ?? '');
        const dir = parseRobotDirective(robotStr);
        if (!dir || dir.type !== 'SC') continue;
        const enumNameL = schema.classes?.[tname]?.attributes?.[slot.name]?.range ?? slot.range;
        const enumDef = schema.enums?.[enumNameL];
        if (!enumDef) break;
        for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
          // When meaning is absent the key itself is the CURIE (ontology_id).
          const meaning = pvDef?.meaning || pvKey;
          const expanded = expandCurie(meaning, schemaAndOfn);
          if (!expanded) continue;
          if (enumMeaningData.has(expanded)) continue;
          // Label: prefer rdfs:label from the OWL file; fall back to title / pvKey.
          const label = iriToLabel[expanded] ?? pvDef.title ?? pvKey;
          const curie = compactForSchema(expanded, filePrefixes)
            || compactForSchema(expanded, schemaAndOfn)
            || meaning;
          enumMeaningData.set(expanded, { label, curie });
        }
        break; // only one SC % slot per tab
      }
    }

    // 1b. Also add schema class root IRIs (class_uri + title/iriToLabel).
    // These are the root/top-level concepts of each class tab's enum hierarchy.
    // They are referenced as SubClassOf parents in imported terms but do not
    // appear in the enum permissible_values themselves (they ARE the root).
    // Adding them to the Labels tab ensures the entity-table reverse-lookup can
    // resolve their display label back to an IRI when re-saving to OWL.
    for (const cls of Object.values(schema.classes ?? {})) {
      if (!cls.class_uri || !cls.title) continue;
      const expanded = expandCurie(String(cls.class_uri), schemaAndOfn);
      if (!expanded || enumMeaningData.has(expanded)) continue;
      const label = iriToLabel[expanded] ?? String(cls.title);
      const curie = compactForSchema(expanded, filePrefixes)
        || compactForSchema(expanded, schemaAndOfn)
        || String(cls.class_uri);
      enumMeaningData.set(expanded, { label, curie });
    }

    // 2. Collect expanded IRIs already present as rows in class tabs.
    const classTabIris = new Set();
    for (const [tname, rd] of Object.entries(raw_data)) {
      if (tname === labelsTemplateName) continue;
      const idIdx = (rd.header ?? []).indexOf('ontology_id');
      if (idIdx < 0) continue;
      for (let r = 1; r < (rd.data ?? []).length; r++) {
        const val = rd.data[r][idIdx];
        if (!val) continue;
        const exp = expandCurie(String(val).trim(), schemaAndOfn);
        if (exp) classTabIris.add(exp);
      }
    }

    // 3. Collect expanded IRIs already in the Labels tab (from the OWL file itself).
    const labelsIris = new Set();
    if (raw_data[labelsTemplateName]) {
      const lrd = raw_data[labelsTemplateName];
      const idIdx = (lrd.header ?? []).indexOf('ontology_id');
      for (let r = 1; r < (lrd.data ?? []).length; r++) {
        const val = idIdx >= 0 ? lrd.data[r][idIdx] : null;
        if (val) {
          const exp = expandCurie(String(val).trim(), schemaAndOfn);
          if (exp) labelsIris.add(exp);
        }
      }
    }

    // 4. Determine which enum IRIs are absent from both class tabs and the Labels tab.
    const toAdd = [];
    for (const [iri, entry] of enumMeaningData) {
      if (!classTabIris.has(iri) && !labelsIris.has(iri)) toAdd.push({ iri, ...entry });
    }

    if (toAdd.length > 0) {
      const labelsDh = dhs[labelsTemplateName];
      if (labelsDh) {
        const labelsSlots  = labelsDh.slots ?? [];
        const labelsHeader = labelsSlots.map(s => s?.name).filter(Boolean);

        // Create the Labels raw_data entry if the OWL file had no Labels blocks.
        if (!raw_data[labelsTemplateName]) {
          raw_data[labelsTemplateName] = {
            header:     labelsHeader,
            data:       [labelsSlots.map(slot =>
              String(getAnnotationValue(slot?.annotations, 'robot') ?? '') || null
            )],
            matches:    labelsHeader.filter(h => labelsDh.slot_names.includes(h)).length,
            table_name: labelsDh.container_name,
          };
        }

        const lrd      = raw_data[labelsTemplateName];
        const idIdx    = lrd.header.indexOf('ontology_id');
        const labelIdx = lrd.header.indexOf('label');
        const typeIdx  = lrd.header.indexOf('type');

        for (const { iri, label, curie } of toAdd) {
          const row = lrd.header.map(() => null);
          if (idIdx    >= 0) row[idIdx]    = curie;
          if (labelIdx >= 0) row[labelIdx] = label;
          if (typeIdx  >= 0) row[typeIdx]  = iriToOwlType[iri] ?? 'owl:Class';
          lrd.data.push(row);
        }

        // Re-sort the Labels tab (directive row first, data rows alpha by label).
        if (lrd.data.length > 1) {
          const sortIdx = labelIdx >= 0 ? labelIdx : idIdx;
          if (sortIdx >= 0) {
            const dirRow   = lrd.data[0];
            const dataRows = lrd.data.slice(1).sort((a, b) => {
              const la = (a[sortIdx] ?? '').toLowerCase();
              const lb = (b[sortIdx] ?? '').toLowerCase();
              return la < lb ? -1 : la > lb ? 1 : 0;
            });
            lrd.data.splice(0, lrd.data.length, dirRow, ...dataRows);
          }
        }
      }
    }
  }

  // ---- Detect duplicate labels across all loaded data tabs ----
  // A "duplicate label" is a label (case-insensitive) that maps to two or more
  // different IRIs in the loaded data.  These are ontology label collisions that
  // need to be resolved in the source ontology before saving clean OWL.
  //
  // Detection is case-insensitive: "cosmo" (IRI A) and "Cosmo" (IRI B) are
  // treated as duplicates because the entity table lookup is case-insensitive.
  {
    const labelsTabLc = labelsTemplateName?.toLowerCase() ?? 'labels';
    const lmap = new Map(); // labelLc → { label, iriToEntries: Map<expandedIri, {curie,tabs}> }
    for (const [tname, rd] of Object.entries(raw_data)) {
      if (!rd || !rd.header || !rd.data) continue;
      if (tname.toLowerCase() === labelsTabLc) continue; // skip the labels lookup table
      const idIdx    = rd.header.indexOf('ontology_id');
      const labelIdx = rd.header.indexOf('label');
      if (idIdx < 0 || labelIdx < 0) continue;
      for (let i = 1; i < rd.data.length; i++) {  // row 0 is the directive row
        const row    = rd.data[i];
        const idVal  = row?.[idIdx];
        const lblVal = row?.[labelIdx];
        if (!idVal || !lblVal) continue;
        const curie    = String(idVal).trim();
        const label    = String(lblVal).trim();
        const lc       = label.toLowerCase();
        const expanded = expandCurie(curie, schemaPrefixes) || curie;
        if (!lmap.has(lc)) lmap.set(lc, { label, iriToEntries: new Map() });
        const slot = lmap.get(lc);
        if (!slot.iriToEntries.has(expanded)) slot.iriToEntries.set(expanded, { curie, label, tabs: new Set() });
        slot.iriToEntries.get(expanded).tabs.add(tname);
      }
    }
    const duplicateLabels = [...lmap.values()]
      .filter(({ iriToEntries }) => iriToEntries.size > 1)
      .map(({ label, iriToEntries }) => ({
        label,
        entries: [...iriToEntries.values()]
          .map(({ curie, label: entryLabel, tabs }) => ({ iri: curie, label: entryLabel, tabs: [...tabs].sort() }))
      }))
      .map(group => ({
        ...group,
        // caseOnly: true when every entry has a unique exact-case label (labels
        // conflict only in capitalisation) — a warning rather than a hard error,
        // because exact-case lookups in the entity table still resolve correctly.
        // false when any two entries share the exact same label (true IRI collision).
        caseOnly: new Set(group.entries.map(e => (e.label ?? ''))).size === group.entries.length,
      }))
      .sort((a, b) => (a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1));
    if (duplicateLabels.length > 0) raw_data.__owl_meta = { duplicateLabels };
  }

  // ---- Check NamedIndividual type consistency ----
  // For NamedIndividuals referenced via ObjectHasValue by loaded class tab rows:
  //   'no_type':      individual has no ClassAssertion (rdf:type declaration)
  //   'out_of_range': individual's type is not within ObjectPropertyRange of the property
  {
    // Build classAssertions from blocks (ClassAssertion(C I) where block subject = I)
    const classAssertions = new Map(); // indivIri → Set<classIri>
    for (const { subjectIri: sIri, axioms: allAxs } of blocks) {
      const sExp = expandFromOfn(sIri, allPrefixes);
      for (const ax of allAxs) {
        const ca = ax.match(/^ClassAssertion\((\S+)\s+(\S+)\)$/);
        if (ca && expandFromOfn(ca[2], allPrefixes) === sExp) {
          const classIri = expandFromOfn(ca[1], allPrefixes);
          if (classIri) {
            if (!classAssertions.has(sExp)) classAssertions.set(sExp, new Set());
            classAssertions.get(sExp).add(classIri);
          }
        }
      }
    }

    // Build propRanges from ObjectPropertyRange lines in raw OFN text
    const propRanges = new Map(); // propIri → Set<rangeIri>
    for (const rawLine of ofnText.split('\n')) {
      const m = rawLine.trim().match(/^ObjectPropertyRange\((\S+)\s+(\S+)\)$/);
      if (!m) continue;
      const propIri  = expandFromOfn(m[1], allPrefixes);
      const rangeIri = expandFromOfn(m[2], allPrefixes);
      if (propIri && rangeIri) {
        if (!propRanges.has(propIri)) propRanges.set(propIri, new Set());
        propRanges.get(propIri).add(rangeIri);
      }
    }

    // Collect IRIs for all class tab rows (non-labels tabs) that are not NamedIndividuals.
    // These are the classes whose ObjectHasValue restrictions we care about.
    const loadedClassIris = new Set();
    for (const [tname, dh] of Object.entries(dhs)) {
      if (dh._application !== 'robot') continue;
      const cn = dh.container_name ?? '';
      if (cn.toLowerCase() === 'labels' || tname.toLowerCase() === 'labels') continue;
      for (const { subjectExpanded } of (blocksByTemplate[tname] ?? [])) {
        if (iriToOwlType[subjectExpanded] !== 'owl:NamedIndividual') {
          loadedClassIris.add(subjectExpanded);
        }
      }
    }

    // Collect ObjectHasValue usages: indivIri → Set<propIri>
    const ohvPairs = new Map();
    for (const { subjectIri: sIri, axioms: allAxs } of blocks) {
      const sExp = expandFromOfn(sIri, allPrefixes);
      if (!loadedClassIris.has(sExp)) continue;
      for (const ax of allAxs) {
        const m = ax.match(/^SubClassOf\((\S+)\s+ObjectHasValue\((\S+)\s+(\S+)\)\)$/);
        if (!m) continue;
        if (expandFromOfn(m[1], allPrefixes) !== sExp) continue;
        const propIri  = expandFromOfn(m[2], allPrefixes);
        const indivIri = expandFromOfn(m[3], allPrefixes);
        if (!propIri || !indivIri) continue;
        if (!ohvPairs.has(indivIri)) ohvPairs.set(indivIri, new Set());
        ohvPairs.get(indivIri).add(propIri);
      }
    }

    // Helper: get all ancestors of an IRI via childToParents BFS
    const getAncestors = (iri) => {
      const ancestors = new Set();
      const queue = [iri];
      while (queue.length) {
        const curr = queue.shift();
        const parents = childToParents.get(curr);
        if (!parents) continue;
        for (const p of parents) {
          if (!ancestors.has(p)) { ancestors.add(p); queue.push(p); }
        }
      }
      return ancestors;
    };

    // Build issue list
    const indivIssues = [];
    for (const [indivIri, propIris] of ohvPairs) {
      const issuesForIndiv = [];
      for (const propIri of propIris) {
        const ranges = propRanges.get(propIri);
        const types  = classAssertions.get(indivIri);

        if (!types || types.size === 0) {
          // No ClassAssertion — report 'no_type'
          issuesForIndiv.push({
            propIri,
            rangeIri: ranges ? [...ranges][0] : null,
            issue: 'no_type',
          });
        } else if (ranges && ranges.size > 0) {
          // Check if any declared type is a subtype of (or equal to) any declared range
          let compatible = false;
          for (const typeIri of types) {
            if (compatible) break;
            const ancestors = getAncestors(typeIri);
            for (const rangeIri of ranges) {
              if (typeIri === rangeIri || ancestors.has(rangeIri)) { compatible = true; break; }
            }
          }
          if (!compatible) {
            issuesForIndiv.push({
              propIri,
              rangeIri: [...ranges][0],
              issue: 'out_of_range',
              typeIri: [...types][0],
            });
          }
        }
        // If no declared range for the property, nothing to check — skip
      }
      if (issuesForIndiv.length > 0) indivIssues.push({ indivIri, issues: issuesForIndiv });
    }

    if (indivIssues.length > 0) {
      const typeIssueIndividuals = indivIssues
        .map(({ indivIri, issues }) => ({
          label:  iriToLabel[indivIri] || null,
          iri:    compactForSchema(indivIri, filePrefixes)
                || compactForSchema(indivIri, schemaAndOfn)
                || indivIri,
          issues: issues.map(({ propIri, rangeIri, issue, typeIri }) => ({
            propLabel:  iriToLabel[propIri]  || compactForSchema(propIri, filePrefixes)  || propIri,
            rangeLabel: rangeIri ? (iriToLabel[rangeIri] || compactForSchema(rangeIri, filePrefixes) || rangeIri) : null,
            typeLabel:  typeIri  ? (iriToLabel[typeIri]  || compactForSchema(typeIri, filePrefixes)  || typeIri)  : null,
            issue,
          })),
        }))
        .sort((a, b) => {
          const ka = a.label?.toLowerCase() ?? a.iri;
          const kb = b.label?.toLowerCase() ?? b.iri;
          return ka < kb ? -1 : ka > kb ? 1 : 0;
        });
      if (!raw_data.__owl_meta) raw_data.__owl_meta = {};
      raw_data.__owl_meta.typeIssueIndividuals = typeIssueIndividuals;
    }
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
// OWL/XML → OFN converter
// ---------------------------------------------------------------------------

/**
 * Auto-detect OWL/XML and convert to OFN if needed.
 * Returns the OFN string; if the input is already OFN (not XML), returns it unchanged.
 * Throws if the input looks like XML but cannot be parsed as OWL/XML.
 *
 * @param {string} text - raw file content
 * @returns {string}    - OFN text
 */
export function ensureOfn(text) {
  const t = text.trimStart();
  if (!t.startsWith('<') && !t.startsWith('<?')) return text; // already OFN
  return _convertOwlXmlToOfn(text);
}

/**
 * Convert OWL/XML serialization to OFN string.
 * Covers the axiom subset used by DataHarmonizer (SubClassOf, ObjectSomeValuesFrom,
 * AnnotationAssertion, Declaration, …) plus all common OWL 2 axiom types.
 *
 * @param {string} xmlText - OWL/XML file content
 * @returns {string}       - OFN text
 */
function _convertOwlXmlToOfn(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');

  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error(
      'XML parse error: ' + parseErr.textContent.replace(/\s+/g, ' ').trim().slice(0, 200)
    );
  }

  const root = doc.documentElement;
  if (root.localName !== 'Ontology') {
    throw new Error(
      `Root element is <${root.localName}> — expected <Ontology> (OWL/XML format).`
    );
  }

  // ---- Prefix map (name → full IRI) ----
  const prefixes = {
    owl:  'http://www.w3.org/2002/07/owl#',
    rdf:  'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
    xsd:  'http://www.w3.org/2001/XMLSchema#',
  };
  for (const el of root.childNodes) {
    if (el.nodeType !== 1 || el.localName !== 'Prefix') continue;
    const name = el.getAttribute('name') ?? '';
    const iri  = el.getAttribute('IRI')  ?? '';
    if (iri) prefixes[name] = iri;
  }

  // Ontology-level IRIs
  const ontIri     = root.getAttribute('ontologyIRI') || root.getAttribute('IRI') || '';
  const versionIri = root.getAttribute('versionIRI')  || '';
  const xmlBase    = root.getAttribute('xml:base')    || ontIri;

  // If no empty-prefix was declared, derive one from the base so that
  // IRI="#fragment" references resolve correctly.
  if (!prefixes[''] && xmlBase) {
    prefixes[''] = xmlBase.replace(/(#[^#]*)?$/, '#');
  }

  // ---- Helpers ----
  const childEls = (el) => [...el.childNodes].filter(n => n.nodeType === 1);

  // Compact a full IRI to a CURIE using known prefixes (longest prefix wins).
  const compact = (iri) => {
    if (!iri) return '<>';
    let best = null, bestLen = 0;
    for (const [pfx, pfxIri] of Object.entries(prefixes)) {
      if (!pfxIri || pfxIri.length <= bestLen) continue;
      if (iri.startsWith(pfxIri)) {
        const local = iri.slice(pfxIri.length);
        if (/^[A-Za-z0-9_.\-]+$/.test(local)) {
          best = pfx ? `${pfx}:${local}` : `:${local}`;
          bestLen = pfxIri.length;
        }
      }
    }
    return best ?? `<${iri}>`;
  };

  // Resolve an IRI attribute value (may be absolute or #-relative).
  const resolve = (iriAttr) => {
    if (!iriAttr) return '';
    if (iriAttr.startsWith('#')) return xmlBase.replace(/#.*$/, '') + iriAttr;
    return iriAttr;
  };

  // Expand an abbreviatedIRI like "owl:Thing".
  const expandAbbrev = (abbrev) => {
    const c = abbrev.indexOf(':');
    if (c < 0) return abbrev;
    const pfx = abbrev.slice(0, c), local = abbrev.slice(c + 1);
    return prefixes[pfx] ? compact(prefixes[pfx] + local) : abbrev;
  };

  // Escape a string for use inside OFN double-quoted literals.
  const escLit = (s) => s
    .replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');

  // Convert a <Literal> element to an OFN quoted literal.
  const literal = (el) => {
    if (!el) return '""';
    const val  = el.textContent;
    const lang = el.getAttribute('xml:lang')
              || el.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang');
    const dt   = el.getAttribute('datatypeIRI') || el.getAttribute('datatypeAbbreviatedIRI') || '';
    const esc  = escLit(val);
    if (lang) return `"${esc}"@${lang}`;
    if (dt) {
      const dtTerm = dt.startsWith('http') ? compact(dt) : expandAbbrev(dt);
      if (dtTerm === 'xsd:string') return `"${esc}"`;  // default datatype — omit
      return `"${esc}"^^${dtTerm}`;
    }
    return `"${esc}"`;
  };

  // Recursively convert a class-expression or entity element to OFN.
  const expr = (el) => {
    if (!el) return '';
    const tag  = el.localName;
    const iri  = el.getAttribute('IRI');
    const abbr = el.getAttribute('abbreviatedIRI');
    if (iri  !== null) return compact(resolve(iri));
    if (abbr !== null) return expandAbbrev(abbr);

    const ch = childEls(el);
    switch (tag) {
      case 'IRI':             return compact(resolve(el.textContent.trim()));
      case 'AbbreviatedIRI':  return expandAbbrev(el.textContent.trim());
      case 'Literal':         return literal(el);
      case 'AnonymousIndividual': return `_:${el.getAttribute('nodeID') ?? 'anon'}`;

      case 'ObjectSomeValuesFrom': return `ObjectSomeValuesFrom(${expr(ch[0])} ${expr(ch[1])})`;
      case 'ObjectAllValuesFrom':  return `ObjectAllValuesFrom(${expr(ch[0])} ${expr(ch[1])})`;
      case 'ObjectHasValue':       return `ObjectHasValue(${expr(ch[0])} ${expr(ch[1])})`;
      case 'ObjectHasSelf':        return `ObjectHasSelf(${expr(ch[0])})`;
      case 'DataSomeValuesFrom':   return `DataSomeValuesFrom(${expr(ch[0])} ${expr(ch[1])})`;
      case 'DataAllValuesFrom':    return `DataAllValuesFrom(${expr(ch[0])} ${expr(ch[1])})`;
      case 'DataHasValue':         return `DataHasValue(${expr(ch[0])} ${literal(ch[1])})`;

      case 'ObjectIntersectionOf': return `ObjectIntersectionOf(${ch.map(expr).join(' ')})`;
      case 'ObjectUnionOf':        return `ObjectUnionOf(${ch.map(expr).join(' ')})`;
      case 'ObjectComplementOf':   return `ObjectComplementOf(${expr(ch[0])})`;
      case 'ObjectOneOf':          return `ObjectOneOf(${ch.map(expr).join(' ')})`;
      case 'DataIntersectionOf':   return `DataIntersectionOf(${ch.map(expr).join(' ')})`;
      case 'DataUnionOf':          return `DataUnionOf(${ch.map(expr).join(' ')})`;
      case 'DataComplementOf':     return `DataComplementOf(${expr(ch[0])})`;
      case 'ObjectInverseOf':      return `ObjectInverseOf(${expr(ch[0])})`;

      case 'DatatypeRestriction': {
        const [dt, ...frs] = ch;
        const facets = frs.map(fr => { const [f, v] = childEls(fr); return `${expr(f)} ${literal(v)}`; });
        return `DatatypeRestriction(${expr(dt)} ${facets.join(' ')})`;
      }
      case 'ObjectExactCardinality': case 'ObjectMinCardinality': case 'ObjectMaxCardinality':
      case 'DataExactCardinality':   case 'DataMinCardinality':   case 'DataMaxCardinality': {
        const n = el.getAttribute('cardinality') ?? '0';
        return `${tag}(${n} ${expr(ch[0])}${ch[1] ? ' ' + expr(ch[1]) : ''})`;
      }
      case 'Annotation': return `Annotation(${expr(ch[0])} ${expr(ch[1])})`;
      default: return `<${tag}?>`;
    }
  };

  // Convert a top-level axiom element to an OFN line (null = skip).
  const axiom = (el) => {
    const tag  = el.localName;
    if (tag === 'Prefix') return null;

    const ch   = childEls(el);
    const anns = ch.filter(k => k.localName === 'Annotation');
    const ops  = ch.filter(k => k.localName !== 'Annotation');
    const aStr = anns.length ? '\n    ' + anns.map(a => expr(a)).join('\n    ') + '\n' : '';

    switch (tag) {
      case 'Declaration':
        return ops[0] ? `Declaration(${ops[0].localName}(${expr(ops[0])}))` : null;

      case 'SubClassOf':
        return ops.length >= 2 ? `SubClassOf(${aStr}${expr(ops[0])} ${expr(ops[1])})` : null;
      case 'EquivalentClasses':
        return `EquivalentClasses(${aStr}${ops.map(expr).join(' ')})`;
      case 'DisjointClasses':
        return `DisjointClasses(${aStr}${ops.map(expr).join(' ')})`;
      case 'DisjointUnion':
        return `DisjointUnion(${aStr}${ops.map(expr).join(' ')})`;

      case 'SubObjectPropertyOf':  case 'SubDataPropertyOf':
      case 'SubAnnotationPropertyOf':
        return ops.length >= 2 ? `${tag}(${aStr}${expr(ops[0])} ${expr(ops[1])})` : null;
      case 'EquivalentObjectProperties': case 'EquivalentDataProperties':
        return `${tag}(${aStr}${ops.map(expr).join(' ')})`;
      case 'InverseObjectProperties':
        return `InverseObjectProperties(${aStr}${expr(ops[0])} ${expr(ops[1])})`;
      case 'ObjectPropertyDomain': case 'ObjectPropertyRange':
      case 'DataPropertyDomain':   case 'DataPropertyRange':
      case 'AnnotationPropertyDomain': case 'AnnotationPropertyRange':
        return ops.length >= 2 ? `${tag}(${aStr}${expr(ops[0])} ${expr(ops[1])})` : null;
      case 'FunctionalObjectProperty':  case 'InverseFunctionalObjectProperty':
      case 'ReflexiveObjectProperty':   case 'IrreflexiveObjectProperty':
      case 'SymmetricObjectProperty':   case 'AsymmetricObjectProperty':
      case 'TransitiveObjectProperty':  case 'FunctionalDataProperty':
        return `${tag}(${aStr}${expr(ops[0])})`;

      case 'ClassAssertion':
        return ops.length >= 2 ? `ClassAssertion(${aStr}${expr(ops[0])} ${expr(ops[1])})` : null;
      case 'ObjectPropertyAssertion': case 'DataPropertyAssertion':
      case 'NegativeObjectPropertyAssertion': case 'NegativeDataPropertyAssertion':
        return ops.length >= 3
          ? `${tag}(${aStr}${expr(ops[0])} ${expr(ops[1])} ${expr(ops[2])})` : null;
      case 'SameIndividual': case 'DifferentIndividuals':
        return `${tag}(${aStr}${ops.map(expr).join(' ')})`;

      case 'AnnotationAssertion':
        return ops.length >= 3
          ? `AnnotationAssertion(${aStr}${expr(ops[0])} ${expr(ops[1])} ${expr(ops[2])})` : null;

      case 'Annotation':  // top-level ontology annotation
        return ops.length >= 2 ? `Annotation(${expr(ops[0])} ${expr(ops[1])})` : null;

      case 'HasKey':
        return `HasKey(${aStr}${ops.map(expr).join(' ')})`;
      case 'DatatypeDefinition':
        return ops.length >= 2 ? `DatatypeDefinition(${aStr}${expr(ops[0])} ${expr(ops[1])})` : null;

      default: return null; // skip unrecognised axiom types
    }
  };

  // ---- Assemble OFN output ----
  const lines = [];

  // Prefix declarations (before Ontology block, per OWL 2 spec)
  for (const [pfx, pfxIri] of Object.entries(prefixes)) {
    if (pfxIri) lines.push(`Prefix(${pfx}:=<${pfxIri}>)`);
  }

  // Ontology(...) opening line
  if (ontIri && versionIri) lines.push(`Ontology(<${ontIri}>\n<${versionIri}>`);
  else if (ontIri)           lines.push(`Ontology(<${ontIri}>`);
  else                       lines.push('Ontology(');

  // Axioms
  for (const child of root.childNodes) {
    if (child.nodeType !== 1) continue;
    const line = axiom(child);
    if (line) lines.push(line);
  }

  lines.push(')');
  return lines.join('\n');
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

function toSnakeCase(str) {
  if (!str) return 'unknown';
  return str
    .trim()
    .toLowerCase()
    .replace(/[\s\-]+/g, '_')
    .replace(/[^\w]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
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
  const classToInstances        = new Map();  // classIri → Set<individualIri>  (from ClassAssertion)
  const individualDeclarationIris = new Set(); // IRIs from Declaration(NamedIndividual(...)) lines
  // Unique literal values for "people" annotation properties (term creator/contributor/editor).
  // Map: expanded propIri → Set<string> of unique trimmed values across the whole file.
  const peopleAnnotValues    = new Map();

  // People property IRIs to collect values for (matches Python owl_to_schema.py _STANDARD_SLOTS).
  const PEOPLE_PROP_IRI_SET = new Set([
    'http://purl.org/dc/terms/creator',            // dcterms:creator / terms:creator
    'http://purl.org/dc/terms/contributor',        // dcterms:contributor / terms:contributor
    'http://purl.obolibrary.org/obo/IAO_0000117',  // IAO:0000117 / obo:IAO_0000117 (term editor)
  ]);

  // Helper: parse direct members of ObjectUnionOf(...) or ObjectIntersectionOf(...).
  // Tracks parenthesis depth so only top-level space-separated tokens are returned.
  // Returns { simpleMembers, hasExpression }:
  //   simpleMembers — plain IRI tokens (no parentheses) that are named classes
  //   hasExpression — true if any direct member is an anonymous class expression,
  //                   i.e. a nested constructor like ObjectSomeValuesFrom(…) or
  //                   ObjectAllValuesFrom(…).  When true the whole union/intersection
  //                   is considered too complex to yield a useful enum.
  const _parseConjDisjMembers = (tail) => {
    const start = tail.indexOf('(');
    if (start === -1) return { simpleMembers: [], hasExpression: false };
    const simpleMembers = [];
    let hasExpression = false;
    let depth = 0, tokenStart = -1, tokenHasParen = false;
    for (let i = start; i < tail.length; i++) {
      const ch = tail[i];
      if (ch === '(') {
        depth++;
        if (depth === 1) { tokenStart = i + 1; tokenHasParen = false; }
        else              { tokenHasParen = true; }
      } else if (ch === ')') {
        depth--;
        if (depth === 0) {
          if (tokenStart !== -1) {
            if (tokenHasParen) hasExpression = true;
            else { const t = tail.slice(tokenStart, i).trim(); if (t) simpleMembers.push(t); }
          }
          break;
        }
      } else if (depth === 1 && (ch === ' ' || ch === '\t')) {
        if (tokenStart !== -1) {
          if (tokenHasParen) hasExpression = true;
          else { const t = tail.slice(tokenStart, i).trim(); if (t) simpleMembers.push(t); }
        }
        tokenStart = i + 1;
        tokenHasParen = false;
      }
    }
    return { simpleMembers, hasExpression };
  };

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

      // SubClassOf(A, ObjectSomeValuesFrom(P, C-or-AnonExpr))
      // Try named-IRI filler first (the common case); fall back to anonymous-expression
      // handling so properties whose range is ObjectUnionOf / ObjectIntersectionOf /
      // a nested restriction are still counted in propUsage and their named class IRIs
      // are extracted as enum candidates.
      m = ax.match(/^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+(\S+)\)\)$/);
      if (m) {
        const subj   = expandFromOfn(m[1], allPrefixes);
        const prop   = expandFromOfn(m[2], allPrefixes);
        const filler = expandFromOfn(m[3], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        restrictions.get(subj).push({ propIri: prop, type: 'some', fillerIri: filler });
        continue;
      }
      // Anonymous filler — only ObjectUnionOf gives useful enum range alternatives.
      // IntersectionOf / qualified restrictions (e.g. C and (P value I)) are constraints,
      // not class lists; extracting IRIs from them yields misleading single-item menus.
      // Type 'some_union' tells buildSchemaFromOwlData to use the extracted IRIs directly
      // as range roots; null filler means: slot present in schema, no enum generated.
      m = ax.match(/^SubClassOf\((\S+)\s+ObjectSomeValuesFrom\((\S+)\s+/);
      if (m) {
        const subj = expandFromOfn(m[1], allPrefixes);
        const prop = expandFromOfn(m[2], allPrefixes);
        if (!restrictions.has(subj)) restrictions.set(subj, []);
        const tail = ax.slice(m[0].length);
        if (tail.startsWith('ObjectUnionOf') || tail.startsWith('ObjectIntersectionOf')) {
          // Parse only the direct named-class members of the union/intersection.
          // If any direct member is itself an anonymous class expression (e.g.
          // ObjectAllValuesFrom, ObjectSomeValuesFrom nested inside the union),
          // the whole expression is too complex — record null filler so the
          // property is counted but no enum is generated.
          const { simpleMembers, hasExpression } = _parseConjDisjMembers(tail);
          if (!hasExpression && simpleMembers.length > 0) {
            for (const token of simpleMembers) {
              const filler = expandFromOfn(token, allPrefixes);
              if (filler) restrictions.get(subj).push({ propIri: prop, type: 'some_union', fillerIri: filler });
            }
          } else {
            restrictions.get(subj).push({ propIri: prop, type: 'some_union', fillerIri: null });
          }
        } else {
          // Other complex expression (ObjectHasValue, nested restriction, etc.):
          // record null filler so the property is counted but no enum is generated.
          restrictions.get(subj).push({ propIri: prop, type: 'some_union', fillerIri: null });
        }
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
      // Collect unique literal values for people annotation properties.
      if (PEOPLE_PROP_IRI_SET.has(pred)) {
        const val = unescapeOfnLiteral(ma[3]).trim();
        if (val) {
          if (!peopleAnnotValues.has(pred)) peopleAnnotValues.set(pred, new Set());
          peopleAnnotValues.get(pred).add(val);
        }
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

    // Declaration(NamedIndividual(<iri>))
    const ni = line.match(/^Declaration\(NamedIndividual\(([^)]+)\)\)$/);
    if (ni) {
      const iri = expandFromOfn(ni[1].trim(), allPrefixes);
      if (iri) individualDeclarationIris.add(iri);
      continue;
    }

    // ClassAssertion(<classIri> <individualIri>) — simple two-token form only
    const ca = line.match(/^ClassAssertion\((\S+)\s+(\S+)\)$/);
    if (ca) {
      const classIri = expandFromOfn(ca[1], allPrefixes);
      const indivIri = expandFromOfn(ca[2], allPrefixes);
      if (classIri && indivIri) {
        if (!classToInstances.has(classIri)) classToInstances.set(classIri, new Set());
        classToInstances.get(classIri).add(indivIri);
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
    classToInstances,
    individualDeclarationIris,
    ontologyMeta,
    peopleAnnotValues,
  };
}

/**
 * Analyse a parsed OWL file for quality issues that should be flagged in
 * Schema Builder's Statistics tab after an "Import from OWL" operation.
 *
 * Returns:
 *   duplicateLabels        — labels (case-insensitive) shared by 2+ Classes/Individuals
 *   typeIssueIndividuals   — NamedIndividuals with missing/incompatible rdf:type for
 *                            ObjectHasValue restrictions
 *
 * @param {Object} owlData  - result of parseOwlOfnForSchema()
 * @returns {{ duplicateLabels: Array, typeIssueIndividuals: Array }}
 */
export function analyzeOwlQuality(owlData) {
  const {
    iriToLabel,
    classDeclarationIris,
    individualDeclarationIris,
    deprecatedIris = new Set(),
    filePrefixes,
    prefixes: allPrefixes,
    restrictions,
    propRanges = new Map(),
    classToInstances = new Map(),
    hierarchy,
  } = owlData;

  // ---- Duplicate Labels ----
  // A "duplicate" is a label (case-insensitive, ignoring @lang tags) that maps to
  // 2+ different Classes or NamedIndividuals.  Properties are intentionally excluded.
  const labelLcToEntries = new Map(); // labelLc → [{iri, label, type}]
  for (const [iri, label] of iriToLabel) {
    if (deprecatedIris.has(iri)) continue;
    const isClass = classDeclarationIris.has(iri);
    const isIndiv = individualDeclarationIris.has(iri);
    if (!isClass && !isIndiv) continue;
    const lc = label.toLowerCase();
    if (!labelLcToEntries.has(lc)) labelLcToEntries.set(lc, []);
    labelLcToEntries.get(lc).push({
      iri,
      label,
      type: isClass ? 'Class' : 'NamedIndividual',
    });
  }

  const duplicateLabels = [...labelLcToEntries.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([, entries]) => {
      const mappedEntries = entries.map(({ iri, label: entryLabel, type }) => ({
        iri:   compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes) || iri,
        label: entryLabel,
        // Reuse 'tabs' field to carry entity type for the Statistics table display.
        tabs:  [type],
      }));
      return {
        label: entries[0].label,
        entries: mappedEntries,
        // caseOnly: true when every entry has a unique exact-case label (purely
        // capitalisation conflict) → warning.  false when any two entries share
        // the same exact label (true IRI collision) → error.
        caseOnly: new Set(mappedEntries.map(e => (e.label ?? ''))).size === mappedEntries.length,
      };
    })
    .sort((a, b) => a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1);

  // ---- NamedIndividual Type Issues ----
  // Build individualToClasses: individual IRI → Set<classIri>
  // Covers both ClassAssertion and SubClassOf-as-membership patterns.
  const individualToClasses = new Map();
  for (const [classIri, indivSet] of classToInstances) {
    for (const indivIri of indivSet) {
      if (!individualToClasses.has(indivIri)) individualToClasses.set(indivIri, new Set());
      individualToClasses.get(indivIri).add(classIri);
    }
  }
  for (const indvIri of individualDeclarationIris) {
    const parents = hierarchy.get(indvIri);
    if (!parents) continue;
    for (const p of parents) {
      if (!individualToClasses.has(indvIri)) individualToClasses.set(indvIri, new Set());
      individualToClasses.get(indvIri).add(p);
    }
  }

  // Helper: get all superclasses of an IRI via hierarchy BFS
  const getAncestors = (iri) => {
    const ancestors = new Set();
    const queue = [iri];
    while (queue.length) {
      const curr = queue.shift();
      const parents = hierarchy.get(curr);
      if (!parents) continue;
      for (const p of parents) {
        if (!ancestors.has(p)) { ancestors.add(p); queue.push(p); }
      }
    }
    return ancestors;
  };

  // Collect ObjectHasValue usages across all non-deprecated Classes
  // indivIri → Set<propIri>
  const ohvPairs = new Map();
  for (const [classIri, restrictionList] of restrictions) {
    if (!classDeclarationIris.has(classIri)) continue;
    if (deprecatedIris.has(classIri)) continue;
    for (const { propIri, type, fillerIri } of restrictionList) {
      if (type !== 'value') continue;
      if (!fillerIri || !individualDeclarationIris.has(fillerIri)) continue;
      if (deprecatedIris.has(fillerIri)) continue;
      if (!ohvPairs.has(fillerIri)) ohvPairs.set(fillerIri, new Set());
      ohvPairs.get(fillerIri).add(propIri);
    }
  }

  // Build issue entries
  const indivIssues = [];
  for (const [indivIri, propIrisSet] of ohvPairs) {
    const issuesForIndiv = [];
    for (const propIri of propIrisSet) {
      const ranges = propRanges.get(propIri);
      const types  = individualToClasses.get(indivIri);
      if (!types || types.size === 0) {
        issuesForIndiv.push({
          propIri,
          rangeIri: ranges ? [...ranges][0] : null,
          issue: 'no_type',
        });
      } else if (ranges && ranges.size > 0) {
        let compatible = false;
        for (const typeIri of types) {
          if (compatible) break;
          const ancestors = getAncestors(typeIri);
          for (const rangeIri of ranges) {
            if (typeIri === rangeIri || ancestors.has(rangeIri)) { compatible = true; break; }
          }
        }
        if (!compatible) {
          issuesForIndiv.push({
            propIri,
            rangeIri: [...ranges][0],
            issue: 'out_of_range',
            typeIri: [...types][0],
          });
        }
      }
    }
    if (issuesForIndiv.length > 0) indivIssues.push({ indivIri, issues: issuesForIndiv });
  }

  const typeIssueIndividuals = indivIssues
    .map(({ indivIri, issues }) => ({
      label:  iriToLabel.get(indivIri) || null,
      iri:    compactForSchema(indivIri, filePrefixes)
            || compactForSchema(indivIri, allPrefixes)
            || indivIri,
      issues: issues.map(({ propIri, rangeIri, issue, typeIri }) => ({
        propLabel:  iriToLabel.get(propIri)  || compactForSchema(propIri, filePrefixes)  || propIri,
        rangeLabel: rangeIri ? (iriToLabel.get(rangeIri) || compactForSchema(rangeIri, filePrefixes) || rangeIri) : null,
        typeLabel:  typeIri  ? (iriToLabel.get(typeIri)  || compactForSchema(typeIri, filePrefixes)  || typeIri)  : null,
        issue,
      })),
    }))
    .sort((a, b) => {
      const ka = a.label?.toLowerCase() ?? a.iri;
      const kb = b.label?.toLowerCase() ?? b.iri;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

  return { duplicateLabels, typeIssueIndividuals };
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
 * @param {string}  rootIri         - top IRI (included as the first item)
 * @param {Set}     classIris       - full set including root
 * @param {Map}     iriToLabel
 * @param {Map}     hierarchy       - childIri → Set<parentIri>
 * @param {Object}  filePrefixes
 * @returns {Array}
 */
function _buildEnumItems(rootIri, classIris, iriToLabel, hierarchy, filePrefixes) {
  const allPrefixes = { ...OFN_PREFIXES, ...filePrefixes };
  const items = [];

  // Returns the CURIE (ontology ID) when the IRI compacts to a proper prefix:local
  // form — this becomes the stored key/value in cells while the rdfs:label is kept
  // as the `title` for display in picklists and cells.  Falls back to the full IRI
  // for IRIs that don't compact (e.g. EDAM terms when no edam: prefix is defined).
  // Never uses rdfs:label as a key — labels are not stable ontology identifiers.
  const iriKey = (iri) => {
    const curie = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
    if (curie && !curie.startsWith('http://') && !curie.startsWith('https://')) return curie;
    return curie ?? iri;
  };

  // Add root as first entry so its label is preserved in the schema YAML.
  // Calving a component ontology from a larger one means the root concept's
  // rdfs:label lives only in the master file; recording it here as title ensures
  // the label survives load/save cycles without needing an external lookup.
  const rootKey     = iriKey(rootIri);
  const rootLabel   = iriToLabel.get(rootIri) ?? compactForSchema(rootIri, allPrefixes);
  const rootMeaning = compactForSchema(rootIri, filePrefixes) || compactForSchema(rootIri, allPrefixes);
  items.push({ text: rootKey, title: rootLabel, meaning: rootMeaning });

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

  // DFS emit parent before children; root is already emitted above.
  const visited = new Set([rootIri]);
  const dfs = (iri) => {
    if (visited.has(iri)) return;
    visited.add(iri);
    const label = iriToLabel.get(iri) ?? compactForSchema(iri, allPrefixes);
    const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);

    // Nearest in-set non-root parent; direct children of root use rootKey.
    const parents = childToParentsLocal.get(iri);
    const nearestNonRoot = parents ? parents.find(p => p !== rootIri) : null;
    const parentKey = nearestNonRoot ? iriKey(nearestNonRoot) : rootKey;

    // text = CURIE when IRI compacts to prefix:local, full IRI otherwise (e.g. EDAM terms)
    // title = rdfs:label for dropdown display
    const item = { text: iriKey(iri), title: label, meaning, is_a: parentKey };
    items.push(item);

    // Children sorted case-insensitively by label (parent always precedes children per DFS)
    const children = [...classIris]
      .filter(c => {
        if (visited.has(c)) return false;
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
  const disconnected = [...classIris].filter(iri => !visited.has(iri));
  disconnected.sort((a, b) => {
    const la = (iriToLabel.get(a) ?? a).toLowerCase();
    const lb = (iriToLabel.get(b) ?? b).toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  });
  for (const iri of disconnected) {
    const label = iriToLabel.get(iri) ?? compactForSchema(iri, allPrefixes);
    const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
    items.push({ text: iriKey(iri), title: label, meaning, is_a: rootKey });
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
          propRanges = new Map(), classToInstances = new Map() } = owlData;
  const allPrefixes = owlData.prefixes;
  const warnings = [];

  const listDelimiter = options.listDelimiter ?? '|';
  // Map<propIri, overrideAncestorIri>: user-selected broader ancestor for 1RC range
  const rangeOverrides = (options.rangeOverrides instanceof Map) ? options.rangeOverrides : new Map();
  // Array of suggestion records for the range-suggestion dialog (populated during slot build).
  const rangeSuggestions = [];
  // Dedup: track propIris already added to rangeSuggestions so scope-1 and 1RC paths
  // don't create two entries for the same property.
  const suggestedPropIris = new Set();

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
    { name: 'ontology_id',            slot_uri: 'dcterms:identifier',  robot: 'ID',                                              multivalued: false, range: 'uriorcurie',                slot_group: 'Key',      description: 'A URL or curie for this term.' },
    { name: 'parent',                 slot_uri: 'rdfs:subClassOf',     robot: `SC % SPLIT=${listDelimiter}`,                     multivalued: true,  range: 'uriorcurie',                slot_group: 'Key',      description: 'The parent class or type of this term.' },
    { name: 'label',                  slot_uri: 'rdfs:label',          robot: 'AL rdfs:label@en',                                multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Key',      description: 'The rdfs:label of this term.' },
    { name: 'definition',             slot_uri: 'IAO:0000115',         robot: 'AL IAO:0000115@en',                               multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Key' },
    { name: 'definition_source',      slot_uri: 'IAO:0000119',         robot: `A IAO:0000119 SPLIT=${listDelimiter}`,            multivalued: true,  range: 'uri',                      slot_group: 'Metadata' },
    { name: 'comment',                slot_uri: 'rdfs:comment',        robot: 'AL rdfs:comment@en',                              multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'elucidation',            slot_uri: 'IAO:0000600',         robot: 'AL IAO:0000600@en',                               multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'editor_note',            slot_uri: 'IAO:0000116',         robot: `AL IAO:0000116@en SPLIT=${listDelimiter}`,        multivalued: true,  range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'example_of_usage',       slot_uri: 'IAO:0000112',         robot: `AL IAO:0000112@en SPLIT=${listDelimiter}`,        multivalued: true,  range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'editor_preferred_label', slot_uri: 'IAO:0000111',         robot: 'AL IAO:0000111@en',                               multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'exact_synonym',          slot_uri: 'IAO:0000118',         robot: `AL IAO:0000118@en SPLIT=${listDelimiter}`,        multivalued: true,  range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'term_editor',            slot_uri: 'IAO:0000117',         robot: 'A IAO:0000117',                                   multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'term_contributor',       slot_uri: 'dcterms:contributor', robot: 'A dcterms:contributor',                           multivalued: false, range: 'WhitespaceMinimizedString', slot_group: 'Metadata' },
    { name: 'term_creator',           slot_uri: 'dcterms:creator',     robot: `A dcterms:creator SPLIT=${listDelimiter}`,        multivalued: true,  range: 'string',                    slot_group: 'Metadata' },
    { name: 'curation_status',        slot_uri: 'IAO:0000114',         robot: 'AI IAO:0000114',                                  multivalued: false, range: 'string',                    slot_group: 'Metadata' },
  ];

  // Full IRIs for Metadata-section slots, used to classify AnnotationProperty
  // slots found in an OWL file as 'Metadata' (known) vs 'Annotations' (other).
  const metadataSlotIriSet = new Set(
    STANDARD_SLOTS
      .filter(s => s.slot_group === 'Metadata')
      .map(s => {
        const colonIdx = s.slot_uri.indexOf(':');
        if (colonIdx < 0 || s.slot_uri.startsWith('http')) return s.slot_uri;
        const prefix = s.slot_uri.slice(0, colonIdx);
        const local  = s.slot_uri.slice(colonIdx + 1);
        return schemaPrefixes[prefix] ? schemaPrefixes[prefix] + local : null;
      })
      .filter(Boolean)
  );

  // ---- Build parentToChildren by inverting hierarchy ----
  const parentToChildren = new Map();
  for (const [child, parents] of hierarchy) {
    for (const par of parents) {
      if (!parentToChildren.has(par)) parentToChildren.set(par, new Set());
      parentToChildren.get(par).add(child);
    }
  }

  // ---- Build instance → class(es) inverse of classToInstances ----
  const instanceToClasses = new Map();
  for (const [clsIri, instances] of classToInstances) {
    for (const inst of instances) {
      if (!instanceToClasses.has(inst)) instanceToClasses.set(inst, new Set());
      instanceToClasses.get(inst).add(clsIri);
    }
  }
  // Supplement with SubClassOf parents for NamedIndividuals.  Some ontologies
  // classify individuals via SubClassOf(individual class) rather than
  // ClassAssertion(class individual).  This covers the "range by example"
  // discovery path where ObjectHasValue fillers use SubClassOf as class
  // membership rather than ClassAssertion.
  for (const indIri of (owlData.individualDeclarationIris ?? [])) {
    const parents = hierarchy.get(indIri);
    if (!parents) continue;
    if (!instanceToClasses.has(indIri)) instanceToClasses.set(indIri, new Set());
    for (const par of parents) instanceToClasses.get(indIri).add(par);
  }

  // Helper: collect all instances (from ClassAssertion) for a class and its subclasses.
  // Does NOT include the class IRI itself, only its instance members.
  const _collectInstances = (classIri) => {
    const result = new Set();
    for (const iri of [classIri, ..._allDescendants(classIri, parentToChildren)]) {
      for (const inst of classToInstances.get(iri) ?? []) {
        if (!deprecatedIris.has(inst)) result.add(inst);
      }
    }
    return result;
  };

  // ---- Determine whether IRIs are properties or classes ----
  const propIriSet = new Set(propDeclarationIris.keys());

  // ---- Collect property restrictions across all descendant classes ----
  // propUsage: Map<propIri, { kind, fillers: Set<IRI>, unionFillers: Set<IRI>, xsdTypes: Set<string> }>
  //   fillers      — simple ObjectSomeValuesFrom/ObjectHasValue named-IRI fillers
  //   unionFillers — fillers extracted from anonymous expressions (ObjectUnionOf etc.)
  //                  These bypass the range-by-example antichain and are used directly
  //                  as range roots, one enum per member, combined via inherits: [...].
  // rootClassStats: Map<rootIri, { totalCount, perProp: Map<propIri, count> }>
  const propUsage = new Map();
  const rootClassStats = new Map();
  // prmtRootsMap: rootIri → { className, totalCount?, perProp? }
  // Populated as PRMTs are created (multi-root path + _buildScopeClass).
  // Filled out by the scope=2 loop after all schema classes are built.
  const prmtRootsMap = new Map();

  // Walk up the hierarchy from inferredRoot, collecting labelled ancestors
  // (including selectedRoot classes) with menuItemCount > 1.
  // Used to populate the range-suggestion dialog.
  // Returns array in closest-ancestor-first order.
  const _buildAncestorSuggestions = (inferredRoot) => {
    const ancestors = [];
    const visited   = new Set([inferredRoot]);
    const queue     = [...(hierarchy.get(inferredRoot) ?? [])];
    while (queue.length) {
      const iri = queue.shift();
      if (visited.has(iri)) continue;
      visited.add(iri);
      if (iri === 'http://www.w3.org/2002/07/owl#Thing') continue;
      if (deprecatedIris.has(iri)) continue;
      const label = iriToLabel.get(iri);
      if (label) {
        const descSet = new Set(
          [iri, ..._allDescendants(iri, parentToChildren)].filter(i => !deprecatedIris.has(i))
        );
        // Include instances so the count is comparable to the inferred-class count.
        for (const inst of _collectInstances(iri)) descSet.add(inst);
        if (descSet.size > 1) ancestors.push({ iri, label, menuItemCount: descSet.size });
      }
      for (const p of hierarchy.get(iri) ?? []) {
        if (!visited.has(p)) queue.push(p);
      }
    }
    return ancestors;
  };

  for (const rootIri of selectedRootIris) {
    const classIris = new Set(
      [rootIri, ..._allDescendants(rootIri, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri))
    );
    const perProp         = new Map(); // propIri → count of classes using this property
    const perPropRejected = new Map(); // propIri → count of null-filler (too-complex) restriction axioms
    rootClassStats.set(rootIri, { totalCount: classIris.size, perProp, perPropRejected });

    for (const classIri of classIris) {
      const rests = restrictions.get(classIri);
      if (!rests) continue;
      const seenPropsForClass = new Set();
      for (const { propIri, type, fillerIri } of rests) {
        if (!propUsage.has(propIri)) {
          propUsage.set(propIri, { kind: null, fillers: new Set(), unionFillers: new Set(), xsdTypes: new Set() });
        }
        const entry = propUsage.get(propIri);
        if (type === 'some' || type === 'value') {
          entry.kind = 'object';
          if (fillerIri) entry.fillers.add(fillerIri);
        } else if (type === 'some_union') {
          entry.kind = 'object';
          if (fillerIri) entry.unionFillers.add(fillerIri);
          else perPropRejected.set(propIri, (perPropRejected.get(propIri) ?? 0) + 1); // complex expression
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

  // ---- Build people menus from unique annotation literal values ----
  // Matches _build_people_menus() in owl_to_schema.py.
  // Maps each "people" property IRI to the enum name it should produce.
  {
    const PEOPLE_MENU_BY_IRI = new Map([
      ['http://purl.org/dc/terms/creator',           'TermCreatorMenu'],
      ['http://purl.org/dc/terms/contributor',       'TermContributorMenu'],
      ['http://purl.obolibrary.org/obo/IAO_0000117', 'TermEditorMenu'],
    ]);
    const pav = owlData.peopleAnnotValues;
    if (pav?.size) {
      for (const ss of STANDARD_SLOTS) {
        const propIri = expandCurie(ss.slot_uri, schemaPrefixes);
        const menuName = PEOPLE_MENU_BY_IRI.get(propIri);
        if (!menuName) continue;
        const values = pav.get(propIri);
        if (!values || values.size === 0) continue;
        // Build permissible_values map sorted case-insensitively.
        const pvMap = {};
        const sorted = [...values].sort((a, b) => {
          const la = a.toLowerCase(), lb = b.toLowerCase();
          return la < lb ? -1 : la > lb ? 1 : a < b ? -1 : a > b ? 1 : 0;
        });
        for (const val of sorted) pvMap[val] = {};
        enumsObj[menuName] = { permissible_values: pvMap };
        ss.range = menuName;
      }
    }
  }

  // ---- Build CurationStatusMenu (hardcoded, independent of loaded ontology) ----
  // The curation status menu is fully hardcoded with standard OBO IAO items so
  // that it is consistent regardless of which OWL file is imported.  Dynamically
  // discovering ClassAssertion(obo:IAO_0000078 …) instances from the imported OWL
  // would produce an incomplete or schema-dependent menu, so we don't do that.
  {
    const STANDARD_CS = [
      { label: 'metadata complete',                     curie: 'IAO:0000120' },
      { label: 'metadata incomplete',                   curie: 'IAO:0000123' },
      { label: 'organizational term',                   curie: 'IAO:0000121' },
      { label: 'pending final vetting',                 curie: 'IAO:0000125' },
      { label: 'ready for release',                     curie: 'IAO:0000122' },
      { label: 'to be replaced with external ontology term', curie: 'IAO:0000423' },
      { label: 'uncurated',                             curie: 'IAO:0000124' },
      { label: 'first order logic expression complete', curie: 'IAO:0000426' },
    ];

    const pvMap = {};
    for (const { label, curie } of STANDARD_CS) {
      pvMap[curie] = { title: label };
    }

    enumsObj['CurationStatusMenu'] = { permissible_values: pvMap };
    const ss = STANDARD_SLOTS.find(s => s.name === 'curation_status');
    if (ss) ss.range = 'CurationStatusMenu';
  }

  // Add standard slots
  for (const ss of STANDARD_SLOTS) {
    const ssTitle = ss.name.replace(/_/g, ' ');
    const slotDef = {
      name: ss.name,
      title: ssTitle,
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
    const ssDesc = iriToDefinition.get(ssFullIri) || iriToComment.get(ssFullIri) || ss.description;
    if (ssDesc) slotDef.description = ssDesc;
    slotsObj[ss.name] = slotDef;
  }

  // ---- Build class definitions ----
  const classesObj = {};
  const containerAttrs = {};
  // Track which selectedRoot IRIs actually received a parent menu.
  // Roots with only 1 member (no subclasses, no instances) are skipped — a
  // single-entry picklist is not useful and clutters the schema.
  const createdParentMenus = new Set();

  for (const rootIri of selectedRootIris) {
    const rootLabel  = iriToLabel.get(rootIri) ?? 'Root';
    const className  = toCamelCase(rootLabel);
    const parentMenuName = className + 'Menu';
    const containerAttr  = className + 's'; // pluralise naively

    // Build parent enum for this root class (exclude deprecated entries).
    // Include both subclass hierarchy members AND NamedIndividuals asserted via ClassAssertion.
    const classIris = new Set(
      [rootIri, ..._allDescendants(rootIri, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri))
    );
    for (const instIri of _collectInstances(rootIri)) classIris.add(instIri);

    // If this class has any NamedIndividual instances it needs a 'type' slot
    // in its slot_usage so ROBOT can distinguish owl:Class rows from
    // owl:NamedIndividual rows.  This applies to pure-instance classes (no
    // subclasses) AND to mixed classes that have both subclasses and instances.
    const rootSubclassCount = classIris.size - 1 - _collectInstances(rootIri).size;
    const rootInstanceCount = _collectInstances(rootIri).size;
    const hasInstances = rootInstanceCount > 0;

    const enumItems = _buildEnumItems(rootIri, classIris, iriToLabel, hierarchy, filePrefixes);

    const pvMap = {};
    for (const item of enumItems) {
      const pvDef = {};
      // Omit title when it duplicates the key — AppContext backfills text from the key on load.
      if (item.title && item.title !== item.text) pvDef.title = item.title;
      // Omit meaning when it equals the key — the key IS the ontology_id CURIE.
      if (item.meaning && item.meaning !== item.text) pvDef.meaning = item.meaning;
      if (item.is_a)    pvDef.is_a    = item.is_a;
      pvMap[item.text] = pvDef;
    }
    // Only create the parent menu when it has more than 1 member; a single-entry
    // picklist (root class only, no subclasses/instances) is not useful.
    const pvCount = Object.keys(pvMap).length;
    if (pvCount > 1) {
      enumsObj[parentMenuName] = { permissible_values: pvMap };
      createdParentMenus.add(rootIri);
    }

    // class definition — use slot_usage (not slots array) so SchemaEditor's
    // ClassSlot view shows all columns.  Empty {} entries inherit their full
    // definition from schema.slots via induceClass / SchemaEditor inheritance.
    const slotUsageObj = {};
    for (const ss of STANDARD_SLOTS) {
      slotUsageObj[ss.name] = (ss.name === 'parent' && createdParentMenus.has(rootIri))
        ? { range: parentMenuName } : {};
      // Insert 'type' immediately after 'ontology_id' (key insertion order = column order).
      if (ss.name === 'ontology_id' && hasInstances) slotUsageObj['type'] = {};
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
  // importLog: properties whose object range could not be mapped to a useful enum.
  const importLog = [];
  // Accumulate data-property and object-property slot defs separately so we can
  // insert them in declaration order but with all data properties before all
  // object properties (data first keeps free-text columns together, menus last).
  const dataPropSlotDefs   = {}; // slotName → slotDef
  const objectPropSlotDefs = {}; // slotName → slotDef
  for (const [propIri, usage] of propUsage) {
    // User elected to drop this slot via the range-suggestion dialog.
    if (rangeOverrides.get(propIri) === '__drop__') continue;
    // Use rdfs:label when available; fall back to compact CURIE so the slot is
    // always included (labels come from imported ontologies that may not be
    // merged into the loaded file).
    const propCurie = compactForSchema(propIri, schemaPrefixes);
    const propLabel = propLabels.get(propIri) || propCurie || propIri;

    if (usage.kind === 'object') {
      // Build a combined enum for all filler classes (exclude deprecated).
      // Fillers can be class IRIs (ObjectSomeValuesFrom) or individual IRIs (ObjectHasValue).
      // For individual fillers, expand to ALL instances of their declared class(es) so the
      // menu contains every available choice, not just the ones directly referenced.
      let enumName = toCamelCase(propLabel) + 'Menu';

      // Shortcut: when ObjectPropertyRange(P, C) explicitly names a management-tab
      // root as the range, skip range-by-example and use that root's canonical enum.
      // Range-by-example captures only the actual restriction fillers (a partial
      // subset of the declared range) so it cannot produce a complete picklist —
      // e.g. "uses software" may reference only 4 software families in restrictions
      // while ObjectPropertyRange declares the range as ALL software.
      const propDeclRanges = [...(propRanges.get(propIri) ?? [])].filter(iri => !deprecatedIris.has(iri));
      const propDeclRoot   = propDeclRanges.length === 1 && selectedRootIris.includes(propDeclRanges[0])
        ? propDeclRanges[0] : null;
      const propDeclLabel  = propDeclRoot ? iriToLabel.get(propDeclRoot) : null;
      // Only reuse a declared-range menu when it was actually created (selectedRoot
      // with >1 member).  A leaf selectedRoot has no menu — fall through to
      // range-by-example so the property either finds a useful range or gets none.
      if (propDeclLabel && createdParentMenus.has(propDeclRoot)) {
        enumName = toCamelCase(propDeclLabel) + 'Menu'; // e.g. 'SoftwareMenu'
      } else {
      // Default: no range.  The range-by-example logic below sets enumName only
      // when it successfully creates or identifies a useful enum.  If the property
      // has only complex/null-filler restrictions (e.g. P some (C and (Q some D)))
      // and no declared range, enumName stays null and the slot gets no range.
      // Save the label-based name before resetting so the paths that DO build an
      // enum can store it under the correct key (not under "null").
      const propEnumName = enumName; // e.g. "HasSpecifiedDataInputMenu"
      enumName = null;
      const allFillerIris = new Set();
      const fillerClassRoots = new Set(); // antichain of range-class root candidates

      // Maintain an antichain of range-class root candidates.
      // A new candidate P is added only if no existing candidate is an ancestor
      // of P; any existing candidate made redundant (descendant of P) is removed.
      const _addRangeCandidate = (iri) => {
        if (!iri || deprecatedIris.has(iri) || propIriSet.has(iri)) return;
        for (const existing of fillerClassRoots) {
          if (existing !== iri && _allDescendants(existing, parentToChildren).has(iri)) return;
        }
        const iriDesc = _allDescendants(iri, parentToChildren);
        for (const existing of [...fillerClassRoots]) {
          if (iriDesc.has(existing)) fillerClassRoots.delete(existing);
        }
        fillerClassRoots.add(iri);
      };

      // "Range by example" strategy: for `A ObjProp some B`, add B's direct
      // parent P to the range antichain — not B itself — so leaf-class terms
      // (e.g. RDFXML) do not become management-tab roots; the broader ancestor
      // (e.g. XML) is used instead.  Skip B entirely when it has no known
      // parent and no children in the parsed ontology: isolated cross-reference
      // terms with no structural context make poor range roots.
      // Range is domain-qualified: usage.fillers was collected exclusively from
      // the selected roots' descendant hierarchies, so only domain-relevant
      // usage of this property is reflected.
      const _addFillerClassToAntichain = (cls) => {
        if (!cls || deprecatedIris.has(cls) || propIriSet.has(cls)) return;
        const parents = hierarchy.get(cls);
        if (parents && parents.size > 0) {
          // Only climb to parent P when P is a labelled class in the parsed
          // ontology.  Skip owl:Thing and other abstract IRIs that carry no
          // rdfs:label — using them as range roots would produce a subtree
          // covering the entire file rather than the intended slice.
          let usedKnownParent = false;
          for (const par of parents) {
            if (iriToLabel.has(par)) {
              _addRangeCandidate(par);
              usedKnownParent = true;
            }
          }
          // No labelled parent found → fall back: use cls itself if it has
          // children in the ontology (genuine root, e.g. the software root
          // when its only declared parent is owl:Thing).
          if (!usedKnownParent && (parentToChildren.get(cls)?.size ?? 0) > 0) {
            _addRangeCandidate(cls);
          }
        } else if ((parentToChildren.get(cls)?.size ?? 0) > 0) {
          _addRangeCandidate(cls); // cls is a genuine root (has children in ontology)
        }
        // else: isolated leaf — no parent, no children → skip
      };

      // Apply parent-of-B antichain logic to each filler from the selected hierarchy.
      // ObjectSomeValuesFrom fillers are class IRIs; ObjectHasValue fillers are
      // individual IRIs resolved to their class(es) via instanceToClasses first.
      for (const fillerIri of usage.fillers) {
        if (deprecatedIris.has(fillerIri)) continue;
        if (propIriSet.has(fillerIri)) continue;
        const fillerClasses = instanceToClasses.get(fillerIri);
        if (fillerClasses && fillerClasses.size > 0) {
          for (const classIri of fillerClasses) _addFillerClassToAntichain(classIri);
        } else {
          _addFillerClassToAntichain(fillerIri);
        }
      }

      // Union fillers (from anonymous ObjectUnionOf / ObjectIntersectionOf expressions):
      // Named classes are added directly as range-class roots (preserving the explicit
      // union semantics — one enum per member, combined via inherits:[...]).
      // NamedIndividuals (e.g. organisation instances) are resolved to their class(es)
      // via instanceToClasses and routed through the normal antichain climb instead,
      // so they don't create spurious class-root tabs.
      for (const fillerIri of (usage.unionFillers ?? [])) {
        if (!fillerIri || deprecatedIris.has(fillerIri) || propIriSet.has(fillerIri)) continue;
        const fillerClasses = instanceToClasses.get(fillerIri);
        if (fillerClasses && fillerClasses.size > 0) {
          // NamedIndividual: resolve to its declared class(es) via antichain climb
          for (const classIri of fillerClasses) _addFillerClassToAntichain(classIri);
        } else {
          // Named class: add directly as a range root
          _addRangeCandidate(fillerIri);
        }
      }

      // Build allFillerIris from the final antichain candidates' full subtrees.
      for (const rootIri of fillerClassRoots) {
        allFillerIris.add(rootIri);
        for (const d of _allDescendants(rootIri, parentToChildren)) {
          if (!deprecatedIris.has(d)) allFillerIris.add(d);
        }
        for (const inst of _collectInstances(rootIri)) allFillerIris.add(inst);
      }

      // Extra fillers: original filler IRIs (from the selected hierarchy) that are
      // NOT covered by any antichain root's subtree in allFillerIris.  These are
      // typically isolated leaf terms (e.g. RDFXML when its SubClassOf to XML was
      // not parsed).  They must still appear as permissible_values in the enum so
      // that (a) existing data values validate, (b) OWL saves include their labels,
      // and (c) the Labels tab does not need to hold those entries separately.
      const extraFillers = new Set();
      for (const fillerIri of [...usage.fillers, ...(usage.unionFillers ?? [])]) {
        if (deprecatedIris.has(fillerIri) || propIriSet.has(fillerIri)) continue;
        const fillerClasses = instanceToClasses.get(fillerIri);
        if (fillerClasses && fillerClasses.size > 0) {
          for (const cls of fillerClasses) {
            if (!deprecatedIris.has(cls) && !allFillerIris.has(cls)) extraFillers.add(cls);
          }
        } else {
          if (!allFillerIris.has(fillerIri)) extraFillers.add(fillerIri);
        }
      }

      // Build a permissible_value entry {key, pvDef} for an extra (isolated) filler IRI.
      const _extraToPv = (iri) => {
        const lbl = iriToLabel.get(iri) ?? compactForSchema(iri, filePrefixes) ?? compactForSchema(iri, allPrefixes) ?? iri;
        const meaning = compactForSchema(iri, filePrefixes) || compactForSchema(iri, allPrefixes);
        const isCurie = meaning && !meaning.startsWith('http://') && !meaning.startsWith('https://') && meaning.includes(':');
        const key = isCurie ? meaning : lbl;
        if (!key) return null;
        const pvDef = {};
        // Omit meaning when it equals the key — the key IS the ontology_id CURIE.
        if (meaning && meaning !== key) pvDef.meaning = meaning;
        if (lbl && lbl !== key) pvDef.title = lbl;
        return { key, pvDef };
      };

      if (allFillerIris.size > 0 || extraFillers.size > 0) {
        const fillerArr = [...fillerClassRoots].filter(iri => !deprecatedIris.has(iri));

        // Shortcut: range-by-example antichain resolved to exactly one class that
        // is itself a selected management-tab root.  If that root has a canonical
        // {ClassName}Menu, reuse it rather than building a duplicate enum.
        // If the root has no menu (single-member, suppressed above) there is no
        // useful range to offer, so set enumName = null to omit range from the slot.
        if (fillerArr.length === 1 && selectedRootIris.includes(fillerArr[0])) {
          if (createdParentMenus.has(fillerArr[0])) {
            const reuseLabel = iriToLabel.get(fillerArr[0]);
            if (reuseLabel) enumName = toCamelCase(reuseLabel) + 'Menu';
          } else {
            enumName = null; // selectedRoot has no menu (leaf class) → no range
          }
        } else if (fillerArr.length === 1) {
          // 1RC: single class root — name the enum and PRMT tab after the range
          // class (e.g. ProgrammingLanguageMenu) rather than the property
          // (IsEncodedInMenu), mirroring the multi-root path.  Fall back to the
          // property-label name only when the range class has no rdfs:label.
          // If the user chose a broader ancestor via rangeOverrides, use that IRI.
          const originalFillerRoot = fillerArr[0];
          const overrideIri  = rangeOverrides.get(propIri);
          const fillerRoot   = overrideIri ?? originalFillerRoot;
          const fillerLabel  = iriToLabel.get(fillerRoot);
          const rangeClassName = fillerLabel ? toCamelCase(fillerLabel) : null;
          const rangeEnumName  = rangeClassName ? rangeClassName + 'Menu' : propEnumName;

          // Build enum once; reuse if already created by another property or the
          // multi-root path.  Capture builtFillerClassSet for suggestion use below.
          let builtFillerClassSet = null;
          if (!enumsObj[rangeEnumName]) {
            builtFillerClassSet = new Set(
              [fillerRoot, ..._allDescendants(fillerRoot, parentToChildren)]
                .filter(iri => !deprecatedIris.has(iri))
            );
            for (const inst of _collectInstances(fillerRoot)) builtFillerClassSet.add(inst);
            const enumItems1 = _buildEnumItems(fillerRoot, builtFillerClassSet, iriToLabel, hierarchy, filePrefixes);
            const pvMap1 = {};
            for (const item of enumItems1) {
              const pvDef = {};
              if (item.title && item.title !== item.text) pvDef.title = item.title;
              if (item.meaning && item.meaning !== item.text) pvDef.meaning = item.meaning;
              if (item.is_a)    pvDef.is_a    = item.is_a;
              pvMap1[item.text] = pvDef;
            }
            // Also include isolated filler terms not reachable from the structured root.
            for (const iri of extraFillers) {
              const pv = _extraToPv(iri);
              if (pv && !pvMap1[pv.key]) pvMap1[pv.key] = pv.pvDef;
            }
            if (Object.keys(pvMap1).length > 1) {
              enumsObj[rangeEnumName] = { permissible_values: pvMap1 };
            } else {
              enumName = null; // single-member — skip
              builtFillerClassSet = null;
            }
          }

          if (enumsObj[rangeEnumName]) {
            enumName = rangeEnumName; // signal: enum was created / reused

            // Collect a range suggestion when no override was applied.
            // Show in dialog when ancestors exist (broader choices available)
            // OR when usage is low (≤3 uses → likely too specific to be a tab).
            if (!overrideIri && !suggestedPropIris.has(propIri)) {
              const ancestors = _buildAncestorSuggestions(originalFillerRoot);
              // menuItemCount = size of the inferred class's subtree.
              const fcs = builtFillerClassSet ?? (() => {
                const s = new Set(
                  [originalFillerRoot, ..._allDescendants(originalFillerRoot, parentToChildren)]
                    .filter(i => !deprecatedIris.has(i))
                );
                for (const inst of _collectInstances(originalFillerRoot)) s.add(inst);
                return s;
              })();
              const menuItemCount = fcs.size;
              const usageCount = selectedRootIris.reduce(
                (s, r) => s + (rootClassStats.get(r)?.perProp?.get(propIri) ?? 0), 0
              );
              if (ancestors.length > 0 || usageCount <= 3) {
                const pLbl = propLabels.get(propIri) || compactForSchema(propIri, schemaPrefixes) || propIri;
                const ctxLabels = selectedRootIris
                  .filter(r => rootClassStats.get(r)?.perProp?.has(propIri))
                  .map(r => iriToLabel.get(r) ?? r);
                rangeSuggestions.push({
                  propIri,
                  propLabel: pLbl,
                  classContextLabels: ctxLabels,
                  inferred: {
                    iri:           originalFillerRoot,
                    label:         iriToLabel.get(originalFillerRoot) ?? originalFillerRoot,
                    menuItemCount,
                    usageCount,
                  },
                  ancestors, // closest-to-most-abstract order
                });
                suggestedPropIris.add(propIri);
              }
            }

            // Create a PRMT tab for the range class if it doesn't already exist
            // and is not one of the user-selected root classes.
            if (rangeClassName && !classesObj[rangeClassName] && !selectedRootIris.includes(fillerRoot)) {
              const rangeInstances = _collectInstances(fillerRoot);
              const hasRangeInst   = rangeInstances.size > 0;
              const slotUsageRange = {};
              for (const ss of STANDARD_SLOTS) {
                slotUsageRange[ss.name] = ss.name === 'parent' ? { range: rangeEnumName } : {};
                if (ss.name === 'ontology_id' && hasRangeInst) slotUsageRange['type'] = {};
              }
              const rangeClassObj = {
                name:      rangeClassName,
                class_uri: compactForSchema(fillerRoot, schemaPrefixes),
                slot_usage: slotUsageRange,
              };
              if (fillerLabel) rangeClassObj.title = fillerLabel;
              const rangeDef = iriToDefinition.get(fillerRoot) || iriToComment.get(fillerRoot);
              if (rangeDef) rangeClassObj.description = rangeDef;
              const rangeSeeAlso = iriToSeeAlso.get(fillerRoot);
              if (rangeSeeAlso?.length)
                rangeClassObj.see_also = rangeSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
              classesObj[rangeClassName] = rangeClassObj;
              containerAttrs[rangeClassName + 's'] = {
                range: rangeClassName, multivalued: true, inlined_as_list: true,
              };
              if (!prmtRootsMap.has(fillerRoot)) prmtRootsMap.set(fillerRoot, { className: rangeClassName });
            }
          }

        } else if (fillerArr.length >= 2) {
          // Multiple distinct range class roots — cases (a) range-by-example and
          // (b) range declared as a list of classes (multiple ObjectSomeValuesFrom
          // fillers resolving to different roots).
          //
          // For each root: build a structured enum + management tab so the range
          // class terms have their own editable tab (reducing Labels entries).
          // Then create a combined enum with `inherits: [E1Menu, E2Menu, ...]`.
          // The combined enum carries no permissible_values of its own; AppContext
          // resolves it by merging permissible_values from all inherited enums.
          const perRootEnumNames = [];
          for (const rootIri of fillerArr) {
            const rootLabel     = iriToLabel.get(rootIri);
            const displayLabel  = rootLabel ?? compactForSchema(rootIri, schemaPrefixes) ?? rootIri;
            const rangeClassName = toCamelCase(displayLabel);
            const rangeEnumName  = rangeClassName + 'Menu';

            // Build structured enum for this root if not already defined.
            // Skip roots whose enum would have only 1 member — a single-entry
            // picklist is not useful and clutters the schema.
            if (!enumsObj[rangeEnumName]) {
              const rangeClassSet = new Set(
                [rootIri, ..._allDescendants(rootIri, parentToChildren)]
                  .filter(iri => !deprecatedIris.has(iri))
              );
              for (const inst of _collectInstances(rootIri)) rangeClassSet.add(inst);
              const scopeItems = _buildEnumItems(rootIri, rangeClassSet, iriToLabel, hierarchy, filePrefixes);
              const pvScope = {};
              for (const item of scopeItems) {
                const pvDef = {};
                if (item.title && item.title !== item.text) pvDef.title = item.title;
                if (item.meaning && item.meaning !== item.text) pvDef.meaning = item.meaning;
                if (item.is_a)    pvDef.is_a    = item.is_a;
                pvScope[item.text] = pvDef;
              }
              if (Object.keys(pvScope).length <= 1) continue; // skip: single-member enum
              enumsObj[rangeEnumName] = { permissible_values: pvScope };
            }
            // Enum exists (newly created or pre-existing canonical menu) — include it.
            perRootEnumNames.push(rangeEnumName);

            // Build a management tab for this root if not already a selected root or class
            if (!classesObj[rangeClassName] && !selectedRootIris.includes(rootIri)) {
              const rangeInstances  = _collectInstances(rootIri);
              const hasRangeInst    = rangeInstances.size > 0;
              const slotUsageRange  = {};
              for (const ss of STANDARD_SLOTS) {
                slotUsageRange[ss.name] = ss.name === 'parent' ? { range: rangeEnumName } : {};
                if (ss.name === 'ontology_id' && hasRangeInst) slotUsageRange['type'] = {};
              }
              const rangeClassObj = {
                name:       rangeClassName,
                class_uri:  compactForSchema(rootIri, schemaPrefixes),
                slot_usage: slotUsageRange,
              };
              if (rootLabel) rangeClassObj.title = rootLabel;
              const rangeDef = iriToDefinition.get(rootIri) || iriToComment.get(rootIri);
              if (rangeDef) rangeClassObj.description = rangeDef;
              const rangeSeeAlso = iriToSeeAlso.get(rootIri);
              if (rangeSeeAlso?.length)
                rangeClassObj.see_also = rangeSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
              classesObj[rangeClassName] = rangeClassObj;
              containerAttrs[rangeClassName + 's'] = {
                range: rangeClassName, multivalued: true, inlined_as_list: true,
              };
              // Register as PRMT for scope=2 stats (className only; perProp filled later).
              if (!prmtRootsMap.has(rootIri)) prmtRootsMap.set(rootIri, { className: rangeClassName });
            }
          }

          // Combined enum: inherits from each per-root enum that had >1 members.
          if (perRootEnumNames.length === 0) {
            enumName = null; // all roots were single-member → no useful range
          } else if (perRootEnumNames.length === 1) {
            enumName = perRootEnumNames[0]; // only one valid root → use directly
            // No combined enum needed; extraFillers could be injected but are edge-cases.
          } else {
            // ≥2 valid roots: create combined enum with inherits + optional extra leaves.
            const combinedEnum = { inherits: perRootEnumNames };
            if (extraFillers.size > 0) {
              combinedEnum.permissible_values = {};
              for (const iri of extraFillers) {
                const pv = _extraToPv(iri);
                if (pv) combinedEnum.permissible_values[pv.key] = pv.pvDef;
              }
            }
            enumsObj[propEnumName] = combinedEnum;
            enumName = propEnumName; // signal: enum was created
          }

        } else {
          // fillerArr.length === 0: no class root identified (all fillers are isolated leaves).
          // Build a flat enum from extraFillers so the slot still gets an enum for validation.
          if (extraFillers.size > 0) {
            const flatItems = [...extraFillers].map(iri => _extraToPv(iri)).filter(Boolean);
            flatItems.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
            const pvMapFlat = {};
            for (const { key, pvDef } of flatItems) pvMapFlat[key] = pvDef;
            if (Object.keys(pvMapFlat).length > 1) {
              enumsObj[propEnumName] = { permissible_values: pvMapFlat };
              enumName = propEnumName; // signal: enum was created
            }
          }
        }
      }
      } // end else (range-by-example)

      // If no enum was found, log the property so the user can see what was skipped.
      if (!enumName) {
        const reason = (propDeclLabel && !createdParentMenus.has(propDeclRoot))
          ? 'Range class has no subclasses or instances'
          : (usage.fillers.size === 0 && (usage.unionFillers?.size ?? 0) === 0)
            ? 'Range expression too complex (anonymous node or no named-class range)'
            : 'Range class has no subclasses or instances';
        importLog.push({ propLabel, propCurie: propCurie || propIri, reason });
      }

      const propSnake   = toSnakeCase(propLabel);
      const robotAnnot = `SC '${propLabel}' some % SPLIT=${listDelimiter}`;
      const objSlot = {
        name: propSnake,
        title: propLabel,
        slot_uri: propCurie,
        annotations: { robot: { tag: 'robot', value: robotAnnot } },
        multivalued: true,
      };
      if (enumName) objSlot.range = enumName;
      const objDef     = iriToDefinition.get(propIri) || iriToComment.get(propIri);
      if (objDef) objSlot.description = objDef;
      const objSeeAlso = iriToSeeAlso.get(propIri);
      if (objSeeAlso?.length) objSlot.see_also = objSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
      const objPropKind = propDeclarationIris.get(propIri);
      objSlot.slot_group = objPropKind === 'AnnotationProperty'
        ? (metadataSlotIriSet.has(propIri) ? 'Metadata' : 'Annotations')
        : 'Properties';
      objectPropSlotDefs[propSnake] = objSlot;

    } else {
      // data property
      const xsdTypes = [...usage.xsdTypes];
      const range = xsdTypes.length ? _xsdToLinkml(xsdTypes[0]) : 'string';
      const isLangTagged =
        propDeclarationIris.get(propIri) === 'AnnotationProperty' &&
        _LANG_TAGGED_SLOT_URIS.has(propIri);
      const propSnakeDat  = toSnakeCase(propLabel);
      const datRobotAnnot = isLangTagged ? `AL ${propCurie}@en` : `A ${propCurie}`;
      const datSlot = {
        name: propSnakeDat,
        title: propLabel,
        slot_uri: propCurie,
        annotations: { robot: { tag: 'robot', value: datRobotAnnot } },
        range,
      };
      const datDef     = iriToDefinition.get(propIri) || iriToComment.get(propIri);
      if (datDef) datSlot.description = datDef;
      const datSeeAlso = iriToSeeAlso.get(propIri);
      if (datSeeAlso?.length) datSlot.see_also = datSeeAlso.map(v => compactForSchema(v, schemaPrefixes) || v);
      const datPropKind = propDeclarationIris.get(propIri);
      datSlot.slot_group = datPropKind === 'AnnotationProperty'
        ? (metadataSlotIriSet.has(propIri) ? 'Metadata' : 'Annotations')
        : 'Properties';
      dataPropSlotDefs[propSnakeDat] = datSlot;
    }
  }

  // ---- Flush property slots: data properties first, object properties second ----
  // This ordering keeps plain-text annotation columns together (before menus),
  // matching the expectation in application:robot mode schemas.
  for (const [name, slotDef] of Object.entries(dataPropSlotDefs)) {
    slotsObj[name] = slotDef;
  }
  for (const [name, slotDef] of Object.entries(objectPropSlotDefs)) {
    slotsObj[name] = slotDef;
  }
  // Mirror the same order in every class's slot_usage so DH column order matches.
  for (const className of Object.keys(classesObj)) {
    for (const name of Object.keys(dataPropSlotDefs)) {
      if (!classesObj[className].slot_usage[name]) {
        classesObj[className].slot_usage[name] = {};
      }
    }
    for (const name of Object.keys(objectPropSlotDefs)) {
      if (!classesObj[className].slot_usage[name]) {
        classesObj[className].slot_usage[name] = {};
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
      const rangeSubclassCount = [..._allDescendants(rangeRoot, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri)).length;
      const rangeInstances   = _collectInstances(rangeRoot);
      const rangeHasInstances = rangeInstances.size > 0;

      if (!rootToScopeEnum.has(rangeRoot)) {
        rootToScopeEnum.set(rangeRoot, scopeEnumName);
        if (!enumsObj[scopeEnumName]) {
          const rangeClassSet = new Set(
            [rangeRoot, ..._allDescendants(rangeRoot, parentToChildren)]
              .filter(iri => !deprecatedIris.has(iri))
          );
          // Include NamedIndividual instances in the enum (e.g. version numbers).
          for (const instIri of rangeInstances) rangeClassSet.add(instIri);
          const scopeItems = _buildEnumItems(
            rangeRoot, rangeClassSet, iriToLabel, hierarchy, filePrefixes
          );
          const pvMap = {};
          for (const item of scopeItems) {
            const pvDef = {};
            if (item.title && item.title !== item.text) pvDef.title = item.title;
            if (item.meaning && item.meaning !== item.text) pvDef.meaning = item.meaning;
            if (item.is_a)    pvDef.is_a    = item.is_a;
            pvMap[item.text] = pvDef;
          }
          // Skip scope class entirely when the enum would have only 1 member —
          // a single-entry picklist is not useful and clutters the schema.
          if (Object.keys(pvMap).length <= 1) return;
          enumsObj[scopeEnumName] = { permissible_values: pvMap };
        }
      }

      // Create scope class once
      if (!classesObj[scopeClassName]) {
        const slotUsageScopeObj = {};
        for (const ss of STANDARD_SLOTS) {
          slotUsageScopeObj[ss.name] = ss.name === 'parent' ? { range: scopeEnumName } : {};
          // Insert 'type' immediately after 'ontology_id' (key insertion order = column order).
          if (ss.name === 'ontology_id' && rangeHasInstances) slotUsageScopeObj['type'] = {};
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
        // Register as PRMT for scope=2 stats (className only; perProp filled later).
        prmtRootsMap.set(rangeRoot, { className: scopeClassName });
      }

      // Re-point the property slot to the canonical class-named enum
      const propCurie2   = compactForSchema(propIri, schemaPrefixes);
      const propLabel2   = propLabels.get(propIri) || propCurie2 || propIri;
      const propSnake2   = toSnakeCase(propLabel2);
      const propEnumName = toCamelCase(propLabel2) + 'Menu';
      if (slotsObj[propSnake2]) {
        slotsObj[propSnake2].range = scopeEnumName;
        if (propEnumName !== scopeEnumName) delete enumsObj[propEnumName];
      }

      // Collect a range suggestion for this explicitly-declared PRMT so the user
      // can drop it or broaden it via the wizard's range-suggestion dialog.
      // Uses suggestedPropIris to avoid duplicates when the 1RC path already
      // added an entry for the same property.
      if (!suggestedPropIris.has(propIri)) {
        suggestedPropIris.add(propIri);
        const menuItemCountScope = (() => {
          const s = new Set([rangeRoot, ..._allDescendants(rangeRoot, parentToChildren)].filter(i => !deprecatedIris.has(i)));
          for (const inst of _collectInstances(rangeRoot)) s.add(inst);
          return s.size;
        })();
        const usageCountScope = selectedRootIris.reduce(
          (s, r) => s + (rootClassStats.get(r)?.perProp?.get(propIri) ?? 0), 0
        );
        const ctxLabelsScope = selectedRootIris
          .filter(r => rootClassStats.get(r)?.perProp?.has(propIri))
          .map(r => iriToLabel.get(r) ?? r);
        const ancestorsScope = _buildAncestorSuggestions(rangeRoot);
        rangeSuggestions.push({
          propIri,
          propLabel:         propLabel2,
          classContextLabels: ctxLabelsScope,
          inferred: {
            iri:           rangeRoot,
            label:         rangeLabel,
            menuItemCount: menuItemCountScope,
            usageCount:    usageCountScope,
          },
          ancestors: ancestorsScope,
        });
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

  // ---- Scope=2: scan each PRMT hierarchy for property restrictions ----
  // Expands propUsage rows with any new properties found in PRMT classes, and
  // builds per-PRMT coverage counts (perProp) used by the Statistics columns.
  for (const [prmtRootIri, prmtEntry] of prmtRootsMap) {
    const classIris = new Set(
      [prmtRootIri, ..._allDescendants(prmtRootIri, parentToChildren)]
        .filter(iri => !deprecatedIris.has(iri))
    );
    prmtEntry.totalCount = classIris.size;
    const perProp         = new Map();
    const perPropRejected = new Map();
    for (const classIri of classIris) {
      const rests = restrictions.get(classIri);
      if (!rests) continue;
      const seenPropsForClass = new Set();
      for (const { propIri, type, fillerIri } of rests) {
        if (!propUsage.has(propIri)) {
          propUsage.set(propIri, { kind: null, fillers: new Set(), unionFillers: new Set(), xsdTypes: new Set() });
        }
        const entry = propUsage.get(propIri);
        if (type === 'some' || type === 'value') {
          entry.kind = 'object'; if (fillerIri) entry.fillers.add(fillerIri);
        } else if (type === 'some_union') {
          entry.kind = 'object';
          if (fillerIri) entry.unionFillers.add(fillerIri);
          else perPropRejected.set(propIri, (perPropRejected.get(propIri) ?? 0) + 1);
        } else {
          if (entry.kind !== 'object') entry.kind = 'data';
          if (type === 'data' && fillerIri) entry.xsdTypes.add(fillerIri);
        }
        if (!seenPropsForClass.has(propIri)) {
          seenPropsForClass.add(propIri);
          perProp.set(propIri, (perProp.get(propIri) ?? 0) + 1);
        }
      }
    }
    prmtEntry.perProp         = perProp;
    prmtEntry.perPropRejected = perPropRejected;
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
  // The 'TYPE' robot annotation tells ROBOT to use the value as the OWL entity type
  // (owl:Class, owl:NamedIndividual, etc.) when processing a template row.
  slotsObj['type'] = {
    name: 'type',
    title: 'TYPE',
    description:
      'OWL entity type for the row (rdf:type). ' +
      'Set to owl:NamedIndividual for instance rows; owl:Class is the default for class rows.',
    slot_uri: 'rdf:type',
    annotations: { robot: { tag: 'robot', value: 'TYPE' } },
    range: 'OwlTypeMenu',
    slot_group: 'Key',
  };

  // ---- Labels class (standard labels table with OWL type column) ----
  // Three columns only: ontology_id (CURIE), type (OWL entity type), label
  // (rdfs:label).  The Labels tab is a lookup table for ROBOT SC directives;
  // it does not need annotation metadata columns.
  // Disabled when USE_LABELS_TAB=false: rdfs:labels are instead written directly
  // from enum permissible_values titles in generateRobotOfn.  Re-enable by
  // setting USE_LABELS_TAB=true if round-trip label completeness regresses.
  if (USE_LABELS_TAB) {
    classesObj['Labels'] = {
      name: 'Labels',
      title: 'Labels',
      description: 'For robot lookup purposes, this provides rdfs:label annotations for any terms not covered by the other tabs.',
      slot_usage: { ontology_id: {}, type: {}, label: {} },
    };
    containerAttrs['Labels'] = {
      range: 'Labels',
      multivalued: true,
      inlined_as_list: true,
    };
  }

  // Set initial slots array for LinkML compliance; ordering is applied below
  // once schema.slots key order is finalised.
  for (const classObj of Object.values(classesObj)) {
    if (classObj.slot_usage && Object.keys(classObj.slot_usage).length > 0)
      classObj.slots = Object.keys(classObj.slot_usage);
  }

  // ---- Container class ----
  classesObj['Container'] = {
    name: 'Container',
    title: 'Container',
    description: 'This class provides guidance on which classes can be used from this schema to save data in.',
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
  // ---- Add title to all enums that don't already have one ----
  // Convert CamelCase enum name to lowercase word-form title (OBO foundry convention).
  for (const [enumKey, enumDef] of Object.entries(enumsObj)) {
    if (!enumDef.title) {
      enumDef.title = enumKey.replace(/([A-Z])/g, ' $1').trim().toLowerCase();
    }
  }

  const primaryClassNames   = selectedRootIris.map(iri => iriToLabel.get(iri) ?? iri);
  const primaryClassSet     = new Set(primaryClassNames.map(n => toCamelCase(n)));
  // Scope:1 (related-property) tabs: everything in classesObj that isn't a primary class or LabelEntry
  const scopeClassNames     = Object.keys(classesObj)
    .filter(name => !primaryClassSet.has(name) && name !== 'Labels')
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
    for (const [pvKey, pvDef] of Object.entries(enumDef.permissible_values ?? {})) {
      // When meaning is absent the key itself is the CURIE (ontology_id).
      _addPfx(pvDef.meaning || pvKey);
    }
  }
  (ontologyMeta.seeAlso ?? []).forEach(_addPfx);

  const filteredPrefixes = {};
  for (const [name, uri] of Object.entries(schemaPrefixes)) {
    if (_usedPfxNames.has(name)) filteredPrefixes[name] = uri;
  }

  schema.prefixes    = filteredPrefixes;
  // annotations immediately follows prefixes so the YAML section order is:
  // …prefixes → annotations → imports → classes…
  schema.annotations = { application: { tag: 'application', value: 'robot' }, list_delimiter: { tag: 'list_delimiter', value: listDelimiter } };
  if (options.idrangeStart) schema.annotations.idrange_start = { tag: 'idrange_start', value: options.idrangeStart };
  if (options.idrangeEnd)   schema.annotations.idrange_end   = { tag: 'idrange_end',   value: options.idrangeEnd };
  schema.imports     = ['linkml:types'];
  schema.classes     = classesObj;

  // Rebuild slotsObj: standard/Metadata/Annotations slots in defined order,
  // Properties slots sorted alphabetically for easier navigation.
  {
    const propEntries = Object.entries(slotsObj)
      .filter(([, s]) => s.slot_group === 'Properties')
      .sort(([a], [b]) => a.localeCompare(b));
    const otherEntries = Object.entries(slotsObj)
      .filter(([, s]) => s.slot_group !== 'Properties');
    schema.slots = Object.fromEntries([...otherEntries, ...propEntries]);
  }

  // Order each class's slot_usage (and slots array) to match schema.slots key order
  // so every slot_group's relative position is consistent between schema and class.
  // Slots absent from schema.slots (e.g. 'type', which is added later) sort last.
  {
    const slotOrder = new Map(Object.keys(schema.slots).map((k, i) => [k, i]));
    for (const classObj of Object.values(classesObj)) {
      if (!classObj.slot_usage || Object.keys(classObj.slot_usage).length === 0) continue;
      const sortedKeys = Object.keys(classObj.slot_usage)
        .sort((a, b) => (slotOrder.get(a) ?? Infinity) - (slotOrder.get(b) ?? Infinity));
      const sorted = {};
      for (const k of sortedKeys) sorted[k] = classObj.slot_usage[k];
      classObj.slot_usage = sorted;
      classObj.slots = sortedKeys;
    }
  }

  schema.enums       = enumsObj;

  // ---- Build property usage stats for the coverage report dialog ----
  // statsColumns: selected-root columns first, then PRMT columns sorted by totalCount desc.
  // Each column: { rootIri, className, totalCount, isPrmt, perProp? }
  const statsColumns = [
    ...selectedRootIris.map(rootIri => {
      const rootLabel = iriToLabel.get(rootIri) ?? 'Root';
      return {
        rootIri,
        className:  toCamelCase(rootLabel),
        totalCount: rootClassStats.get(rootIri)?.totalCount ?? 0,
        isPrmt:     false,
      };
    }),
    ...[...prmtRootsMap.entries()]
      .map(([rootIri, { className, totalCount, perProp, perPropRejected }]) => ({
        rootIri,
        className,
        totalCount:      totalCount ?? 0,
        isPrmt:          true,
        perProp,
        perPropRejected,
      }))
      .sort((a, b) => b.totalCount - a.totalCount || (a.className < b.className ? -1 : 1)),
  ];

  const statsRows = [];
  for (const [propIri, usage] of propUsage) {
    const propLabel = propLabels.get(propIri) || compactForSchema(propIri, schemaPrefixes) || propIri;
    const counts = {};
    for (const col of statsColumns) {
      const colStats   = col.isPrmt ? col : rootClassStats.get(col.rootIri);
      const count      = colStats?.perProp?.get(propIri)         ?? 0;
      const rejected   = colStats?.perPropRejected?.get(propIri) ?? 0;
      const pct        = col.totalCount > 0 ? Math.round((count / col.totalCount) * 100) : 0;
      counts[col.className] = { count, pct, rejected };
    }
    statsRows.push({ propLabel, kind: usage.kind ?? 'object', counts });
  }
  // Sort by total usage across selected-root columns desc (PRMTs don't affect priority),
  // then alphabetically.
  statsRows.sort((a, b) => {
    const sumA = statsColumns.filter(c => !c.isPrmt).reduce((s, col) => s + (a.counts[col.className]?.count ?? 0), 0);
    const sumB = statsColumns.filter(c => !c.isPrmt).reduce((s, col) => s + (b.counts[col.className]?.count ?? 0), 0);
    return sumB - sumA || (a.propLabel < b.propLabel ? -1 : a.propLabel > b.propLabel ? 1 : 0);
  });

  // Show PRMT columns that either have items (totalCount > 1 → non-trivial menu)
  // or have at least one object-property row with coverage.
  const activeColumns = statsColumns.filter(col =>
    !col.isPrmt ||
    col.totalCount > 1 ||
    statsRows.some(row => row.kind !== 'data' && (row.counts[col.className]?.count ?? 0) > 0)
  );

  const propUsageStats = { columns: activeColumns, rows: statsRows, rangeSuggestions };

  const yamlStr = YAML.stringify(schema, { singleQuote: true, lineWidth: 0 });
  return { yaml: yamlStr, warnings, propUsageStats };
}

/**
 * Escape HTML for use in dialog bodies (re-exported for Toolbar.js).
 */
export { _escHtml as escHtmlForOwlDialog };
