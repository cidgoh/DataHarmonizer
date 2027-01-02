/**
 * organism_parts.js: FoodOn's organism_parts.py term generation, ported so the
 * Compiled Organism tab can be refreshed from the organism and parts tabs inside
 * DataHarmonizer.  Pure functions with no DataHarmonizer imports; export.js
 * reads the tabs and writes the result back.
 *
 * Each organism tab row (Compiled = TRUE) crossed with the parts tab rows it
 * selects gives one term.  Its Sheet_ID is "<parts row ID>-<species>", and the
 * Compiled Organism row with the same module and Sheet_ID keeps its FoodOn id and its
 * curator columns; a Sheet_ID with no row gets a new id.
 *
 * - animal: a parts row is selected when the organism's `template` names one of
 *   the parts tab's group columns and that column lists the species, its
 *   Alternative_name or ALL (template `top` selects every row), as
 *   organism_parts.py's animal / seafood / fungus path does.
 * - plant: each pick in the organism's six plant menus names a parts row
 *   through the menu item's meaning, as organism_parts.py's plant path does.
 *
 * Seafood and fungi have no run in FoodOn yet: their parts tabs have no group
 * columns matching the organism tabs' template values, so they are reported
 * and left as they are.
 */

// One shared range for new ids: the animal template block's start to the top
// of the fungal block (foodon-idranges.owl).  New id = highest id in use in
// the range + 1.
export const ID_RANGE = { start: 2020001, end: 2599999 };

export const PLANT_MENUS = ['PlantMaterialMenu', 'PlantFruitMenu', 'PlantSeedMenu',
  'PlantLeafMenu', 'ShootSystemMenu', 'RootSystemMenu'];

// Compiled Organism columns that the organism and parts tabs produce.
export const GENERATED_SLOTS = ['parent_class', 'label', 'equivalence_axiom',
  'subclass_axiom', 'definition', 'comment', 'exact_synonym', 'broad_synonym',
  'curation_status', 'alternative_label'];

const isTrue = (v) => v === true || String(v ?? '').trim().toUpperCase() === 'TRUE';
const str = (v) => (Array.isArray(v) ? v.join('|') : (v ?? '')).toString();
const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split('|'))
  .map(x => String(x).trim()).filter(Boolean);

/** Python str.format for the named fields organism_parts.py passes. */
function fmt(text, fields, missing) {
  return str(text).replace(/\{(\w+)\}/g, (whole, key) => {
    if (Object.prototype.hasOwnProperty.call(fields, key)) return fields[key];
    missing?.add(key);
    return whole;
  });
}

/** Python str.capitalize(): first character upper case, the rest lower case. */
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

const nowStamp = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

function ontologyNumber(id) {
  const m = String(id ?? '').match(/^FOODON:(\d+)$/);
  return m ? parseInt(m[1], 10) : null;
}

/** Highest FOODON id in use inside the shared range, or start - 1. */
export function highestIdInRange(mappingRows, range = ID_RANGE) {
  let max = range.start - 1;
  for (const r of mappingRows) {
    const n = ontologyNumber(r.ontology_id);
    if (n !== null && n >= range.start && n <= range.end && n > max) max = n;
  }
  return max;
}

/** Map a parts tab group column title (e.g. "Fish") to its slot name. */
function groupColumns(partsSlots) {
  const byTitle = {};
  for (const s of partsSlots ?? []) byTitle[s.title ?? s.name] = s.name;
  return byTitle;
}

/**
 * One term as organism_parts.py writes it, from an organism row and a parts row.
 * `plant` switches on the plant path's differences.
 */
function makeTerm(s, item, opts) {
  const { module, plant, organism, missing, templateId, organismInId } = opts;
  const species = str(s.species).trim();
  const altName = str(s.alternative_name).trim();
  const organismBase = plant ? (str(s.organism_base).trim() || species) : species;
  const taxon = plant ? str(s.taxon ?? s.taxon_id) : str(s.taxon_id);
  const anatomicalParent = str(s.anatomical_parent).trim();

  let speciesLabel = species;
  let altLabel = '';
  if (plant ? altName : opts.altSelected) {
    speciesLabel = altName;
    altLabel = fmt(item.label, { organism: species, organism_base: species }, missing);
  }
  const base = plant
    ? { organism: speciesLabel, organism_base: organismBase, anatomical_parent: anatomicalParent }
    : { organism: speciesLabel, organism_base: species };

  let parentClass;
  if (str(s.organism_parent) && item.ontology_id === 'FOODON:00003004') {
    parentClass = str(s.organism_parent);
  } else {
    parentClass = fmt(str(item.parent_class), base, missing);
  }
  const label = fmt(item.label, base, missing);
  if (label === parentClass) parentClass = '';

  // Plant seed fix (organism_parts.py, 2026-10-16): a species that also has the
  // whole-fruit item picked gets the generic seed axioms.
  if (plant && item.ontology_id === 'FOODON:00005762'
      && list(s.PlantFruitMenu).includes('{organism}')) {
    item = { ...item,
      equivalence_axiom: "'piece of {organism_base}' and 'derives from' some 'plant seed'",
      subclass_axiom: "'piece of {organism_base}' and 'derives from' some 'plant seed'",
      definition: 'A whole seed that derives from a{n} {organism}.' };
  }

  const taxonFields = plant ? { taxon, anatomical_parent: anatomicalParent } : { taxon };
  let equivalence;
  if (species === organism) {
    const override = str(item.equivalence_override);
    if (override === 'TRUE') equivalence = '';
    else if (override !== '') {
      equivalence = fmt(override, { organism: species, ...taxonFields }, missing);
    } else {
      equivalence = fmt(item.equivalence_axiom,
        { organism: species, organism_base: organismBase, ...taxonFields }, missing);
    }
  } else if (str(s.organism_parent) && item.ontology_id === 'FOODON:00003004') {
    equivalence = fmt(item.equivalence_axiom,
      { organism: species, organism_base: organismBase, ...taxonFields }, missing)
      .replaceAll('animal', str(s.organism_parent));
  } else {
    equivalence = fmt(item.equivalence_axiom,
      { organism: speciesLabel, organism_base: organismBase, ...taxonFields }, missing);
  }

  let subclass = plant
    ? fmt(item.subclass_axiom, { ...base, taxon }, missing)
    : fmt(item.subclass_axiom, base, missing);

  if (plant) {
    // plants.tsv 'logic': "only subclassOf" writes the subclass axiom instead.
    if (str(s.logic).trim().toLowerCase() === 'only subclassof') {
      if (equivalence && equivalence !== subclass) {
        subclass = subclass ? `${subclass} and ${equivalence}` : equivalence;
      }
      equivalence = '';
    } else {
      subclass = '';
    }
  }

  const article = /^[aeiou]/i.test(species) ? 'n' : '';
  const textFields = { ...base, n: article };
  const definition = capitalize(fmt(item.definition, textFields, missing));
  const comment = fmt(item.comment, textFields, missing);
  const exactSynonym = fmt(str(item.exact_synonym), base, missing);
  const broadSynonym = fmt(str(item.broad_synonym), base, missing);

  const sheetId = organismInId ? templateId : `${templateId ?? item.ontology_id}-${species}`;
  return {
    module, sheet_id: sheetId,
    parent_class: list(parentClass), label,
    equivalence_axiom: equivalence, subclass_axiom: subclass,
    definition, comment,
    exact_synonym: list(exactSynonym), broad_synonym: list(broadSynonym),
    curation_status: 'ready for release', alternative_label: altLabel,
  };
}

/** Terms of one animal-style module (organism_parts.py's generic path). */
export function generateAnimalTerms(organisms, parts, partsSlots, { module, organism }) {
  const terms = [];
  const skipped = [];
  const missing = new Set();
  const groupSlot = groupColumns(partsSlots);
  for (const s of organisms) {
    if (!isTrue(s.compiled)) continue;
    const template = str(s.template).trim();
    const species = str(s.species).trim();
    if (!template) { skipped.push(`${species || '(no species)'}: no template`); continue; }
    if (template !== 'top' && !groupSlot[template]) {
      skipped.push(`${species}: template "${template}" is not a parts tab column`);
      continue;
    }
    for (const item of parts) {
      const keep = template === 'top' ? [organism] : list(item[groupSlot[template]]);
      if (!keep.length) continue;
      const altName = str(s.alternative_name).trim();
      const altSelected = altName !== '' && keep.includes(altName);
      if (!(keep.includes(species) || altSelected || keep.includes('ALL'))) continue;
      if (isTrue(item.disabled)) continue;
      terms.push(makeTerm(s, item, { module, plant: false, organism, missing, altSelected }));
    }
  }
  return { terms, skipped, missing: [...missing] };
}

/** Terms of the plant module (organism_parts.py's plant path). */
export function generatePlantTerms(organisms, parts, menus, { module = 'plant', organism = 'plant' } = {}) {
  const terms = [];
  const skipped = [];
  const missing = new Set();
  const noComma = (t) => String(t).replace(/,/g, '');
  const live = parts.filter(p => !isTrue(p.disabled));
  const disabledIds = new Set(parts.filter(p => isTrue(p.disabled)).map(p => str(p.ontology_id).trim()));
  for (const s of organisms) {
    if (!isTrue(s.compiled)) continue;
    const species = str(s.species).trim() || '?';
    for (const menuName of PLANT_MENUS) {
      const pvs = menus[menuName]?.permissible_values ?? {};
      for (let ms of list(s[menuName])) {
        ms = ms.replace(/"/g, '').trim();
        if (!ms) continue;
        const key = Object.keys(pvs).find(k => noComma(k) === noComma(ms));
        if (!key) { skipped.push(`${species} ${menuName} "${ms}": not in the menu`); continue; }
        let templateId = str(pvs[key]?.meaning);
        const lookupId = templateId;
        if (!templateId || templateId === 'New FoodOn ID') {
          skipped.push(`${species} ${menuName} "${ms}": the menu item has no FoodOn id yet`);
          continue;
        }
        let organismInId = false;
        if (templateId.includes('{anatomical_parent}')) {
          const ap = str(s.anatomical_parent).trim();
          if (!ap) { skipped.push(`${species} ${menuName} "${ms}": anatomical_parent is blank`); continue; }
          if (/\/|,| or /.test(ap)) {
            skipped.push(`${species} ${menuName} "${ms}": anatomical_parent "${ap}" holds more than one value`);
            continue;
          }
          templateId = templateId.replaceAll('{anatomical_parent}', ap);
          if (templateId.includes('{organism}')) {
            templateId = templateId.replaceAll('{organism}', str(s.alternative_name).trim() || species);
            organismInId = true;
          }
        }
        const matches = live.filter(p => str(p.ontology_id).trim() === lookupId);
        if (!matches.length) {
          skipped.push(`${species} ${menuName} "${ms}": parts row ${lookupId} `
            + (disabledIds.has(lookupId) ? 'is DISABLED' : 'not found'));
          continue;
        }
        if (matches.length > 1) {
          skipped.push(`${species} ${menuName} "${ms}": ${matches.length} parts rows share ID ${lookupId}`);
          continue;
        }
        terms.push(makeTerm(s, matches[0],
          { module, plant: true, organism, missing, templateId, organismInId }));
      }
    }
  }
  return { terms, skipped, missing: [...missing] };
}

/**
 * Refresh Compiled Organism rows from generated terms.
 *
 * A new row gets `created` and `contributor`; an existing row keeps its own
 * (organism_parts.py stamps blank ones with the run's time in its output
 * only, so they are left blank here rather than given a made-up date).
 *
 * @param {Object[]} mapping   Compiled Organism records (no ROBOT directive row)
 * @param {Object}   generated { module: terms[] } for each module that ran
 * @param {Object}   options   { contributor, created, range }
 * @returns {{ rows, report }} rows: the new Compiled Organism records, in the old
 *   order with new terms after them; report: counts per module and new ids.
 */
export function mergeIntoMapping(mapping, generated, options = {}) {
  const { contributor = '', created = nowStamp(), range = ID_RANGE } = options;
  const rows = mapping.map(r => ({ ...r }));
  const index = new Map();
  rows.forEach((r, i) => {
    const k = `${str(r.module)}\t${str(r.sheet_id)}`;
    if (!index.has(k)) index.set(k, i);   // organism_parts.py takes the first match
  });
  let nextId = highestIdInRange(rows, range) + 1;
  const report = { modules: {}, newIds: [], overRange: false };
  const seen = new Set();

  for (const [module, terms] of Object.entries(generated)) {
    const rep = (report.modules[module] = { terms: terms.length, reused: 0, added: 0, changed: 0, notGenerated: 0 });
    for (const t of terms) {
      const k = `${module}\t${t.sheet_id}`;
      if (seen.has(k)) continue;   // a species listed twice gives the same term
      seen.add(k);
      let i = index.get(k);
      if (i === undefined) {
        if (nextId > range.end) { report.overRange = true; continue; }
        const id = `FOODON:${String(nextId++).padStart(8, '0')}`;
        rows.push({ ontology_id: id, module, sheet_id: t.sheet_id,
          sheet_label: t.label, foodon_label: t.label, mapping_type: 'Exact String Match',
          created, contributor });
        i = rows.length - 1;
        index.set(k, i);
        rep.added++;
        report.newIds.push(id);
      } else {
        rep.reused++;
      }
      const row = rows[i];
      const before = GENERATED_SLOTS.map(n => str(row[n])).join('\u0001');
      for (const n of GENERATED_SLOTS) {
        const v = t[n];
        if (Array.isArray(v) ? v.length : v) row[n] = v; else delete row[n];
      }
      if (before !== GENERATED_SLOTS.map(n => str(row[n])).join('\u0001') || !isTrue(row.generated)) {
        rep.changed++;
      }
      row.generated = 'TRUE';
    }
    // Rows of this module that the tabs no longer produce keep their id.
    for (const row of rows) {
      if (str(row.module) !== module || seen.has(`${module}\t${str(row.sheet_id)}`)) continue;
      if (isTrue(row.generated)) rep.changed++;
      row.generated = 'FALSE';
      rep.notGenerated++;
    }
  }
  return { rows, report };
}
