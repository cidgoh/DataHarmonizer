/**
 * FoodOn_templates export.js
 *
 * Export formats (File > Export):
 *   - "Compiled Organism as OWL (.ofn)": the generated Compiled Organism rows as OWL
 *     Functional Syntax, written by lib/utils/robot.js from the slots' ROBOT
 *     directives, with the Label tab resolving outside terms' names.
 *   - "Compiled Organism as ROBOT template (.tsv)": the same rows as a ROBOT template
 *     (header row, directive row, data), as organism_parts.py writes it.
 *
 * javascript section: functions that a class annotation `javascript: <name>`
 * runs when the class's tab is created.
 *   - addRefreshButton (Compiled Organism): a Refresh button that rebuilds the
 *     Compiled Organism rows from the Animal and Plant tabs and their parts tabs.
 */
import { generateAnimalTerms, generatePlantTerms, mergeIntoMapping, ID_RANGE }
  from './organism_parts.js';

const ONTOLOGY_IRI = 'http://purl.obolibrary.org/obo/foodon/imports/organism_parts.owl';
const CONTRIBUTOR_KEY = 'foodon_templates.contributor';

// Organism modules that FoodOn compiles, with their tabs (Container attribute
// names).  Seafood and Fungi have no compile rule yet.
const MODULES = {
  animal: { organisms: 'Animals', parts: 'AnimalParts', partsClass: 'AnimalPart', path: 'animal' },
  plant: { organisms: 'Plants', parts: 'PlantParts', partsClass: 'PlantPart', path: 'plant' },
};
const NOT_COMPILED = ['Seafood', 'Fungi'];

const isTrue = (v) => v === true || String(v ?? '').trim().toUpperCase() === 'TRUE';

/** All tabs as records keyed by slot name, without ROBOT directive rows. */
function readTables(context) {
  const container = context.toolbar.getContainerData('json',
    { headerFormat: 'name', picklistFormat: 'code' });
  const tables = {};
  for (const [attr, rows] of Object.entries(container)) {
    tables[attr] = rows.length && rows[0]?.ontology_id === 'ID' ? rows.slice(1) : rows;
  }
  return { container, tables };
}

/** Run organism_parts.py's term generation on the tabs. */
function generateAll(context, tables) {
  const schema = context.template.default.schema;
  const generated = {};
  const skipped = [];
  const missing = new Set();
  for (const [module, m] of Object.entries(MODULES)) {
    const organisms = tables[m.organisms] ?? [];
    const parts = tables[m.parts] ?? [];
    const r = m.path === 'plant'
      ? generatePlantTerms(organisms, parts, schema.enums ?? {}, { module, organism: module })
      : generateAnimalTerms(organisms, parts, context.dhs[m.partsClass]?.slots ?? [],
        { module, organism: module });
    generated[module] = r.terms;
    skipped.push(...r.skipped.map(s => `${module}: ${s}`));
    r.missing.forEach(k => missing.add(`{${k}}`));
  }
  return { generated, skipped, missing: [...missing] };
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function summary(report, skipped, missing) {
  const lines = [];
  for (const [module, r] of Object.entries(report.modules)) {
    lines.push(`<li><b>${module}</b>: ${r.terms} terms, ${r.reused} with an id already, `
      + `${r.added} new; ${r.changed} rows change; ${r.notGenerated} older rows are no longer `
      + `generated (generated = FALSE, their ids stay reserved).</li>`);
  }
  let html = `<ul>${lines.join('')}</ul>`;
  if (report.newIds.length) {
    html += `<p>New ids: ${report.newIds[0]} to ${report.newIds[report.newIds.length - 1]}, `
      + `the next free ids in the shared range FOODON:0${ID_RANGE.start} to FOODON:0${ID_RANGE.end}.</p>`;
  }
  if (report.overRange) html += '<p><b>The shared id range is used up; some terms got no id.</b></p>';
  if (skipped.length) {
    html += `<p>${skipped.length} picks could not be compiled:</p><ul>`
      + skipped.slice(0, 12).map(s => `<li>${escapeHtml(s)}</li>`).join('')
      + (skipped.length > 12 ? `<li>… and ${skipped.length - 12} more (see the browser console)</li>` : '')
      + '</ul>';
    console.info('Compiled Organism refresh: picks not compiled', skipped);
  }
  if (missing.length) html += `<p>Placeholders with no value: ${escapeHtml(missing.join(', '))}</p>`;
  html += `<p>${NOT_COMPILED.join(' and ')} have no compile rule yet, so their rows are left as they are.</p>`;
  return html;
}

/** Write Compiled Organism records back into the Compiled Organism tab. */
function writeMapping(dh, records) {
  const rows = records.map(rec => dh.slot_names.map((name) => {
    const v = rec[name];
    if (v === undefined || v === null) return '';
    return Array.isArray(v) ? v.join('|') : String(v);
  }));
  const idCol = dh.slot_names.indexOf('ontology_id');
  const src = dh.hot.getSourceData();
  if (src.length && idCol >= 0 && String(src[0]?.[idCol] ?? '') === 'ID') rows.unshift(src[0]);
  dh.hot.loadData(rows);
  if (typeof dh._ensureRobotRow === 'function') dh._ensureRobotRow();
  dh.hot.render();
}

async function refreshCompiledOrganisms(dh, { context, dialogs }) {
  const { tables } = readTables(context);
  const mapping = tables.CompiledOrganisms ?? [];
  const { generated, skipped, missing } = generateAll(context, tables);
  let { rows, report } = mergeIntoMapping(mapping, generated);
  let contributor = '';
  if (report.newIds.length) {
    contributor = window.prompt(
      `${report.newIds.length} new terms need a contributor (usually an ORCID URL):`,
      localStorage.getItem(CONTRIBUTOR_KEY) ?? '') ?? null;
    if (contributor === null) return;
    localStorage.setItem(CONTRIBUTOR_KEY, contributor);
    ({ rows, report } = mergeIntoMapping(mapping, generated, { contributor }));
  }
  const changes = Object.values(report.modules).reduce((n, r) => n + r.changed + r.added, 0);
  if (!changes) {
    await dialogs.dhAlert(`Compiled Organism already matches the organism and parts tabs.${summary(report, skipped, missing)}`,
      { title: 'Refresh Compiled Organism', html: true });
    return;
  }
  const ok = await dialogs.dhConfirm(`Refresh Compiled Organism from the Animal and Plant tabs?${summary(report, skipped, missing)}`,
    { title: 'Refresh Compiled Organism', html: true, okLabel: 'Refresh' });
  if (!ok) return;
  writeMapping(dh, rows);
}

/** Generated Compiled Organism rows, or null when the person cancels. */
async function generatedRows(context, dialogs) {
  const { container, tables } = readTables(context);
  const mapping = tables.CompiledOrganisms ?? [];
  const { generated } = generateAll(context, tables);
  const { report } = mergeIntoMapping(mapping, generated);
  const pending = Object.values(report.modules).reduce((n, r) => n + r.changed + r.added, 0);
  if (pending) {
    const ok = await dialogs.dhConfirm(
      `Compiled Organism doesn't match the organism and parts tabs: ${pending} rows would change or be added. `
      + 'Press Refresh on the Compiled Organism tab to update it first. Export Compiled Organism as it is?',
      { title: 'Compiled Organism is out of date', okLabel: 'Export as it is' });
    if (!ok) return null;
  }
  const directive = container.CompiledOrganisms?.[0]?.ontology_id === 'ID' ? [container.CompiledOrganisms[0]] : [];
  return { container, directive, rows: mapping.filter(r => isTrue(r.generated)) };
}

export default {
  'Compiled Organism as OWL (.ofn)': {
    fileType: 'ofn',
    status: 'published',
    pertains_to: undefined,
    method: async function (dh, { context, baseName, dialogs, robot }) {
      const got = await generatedRows(context, dialogs);
      if (!got) return null;
      const container = { ...got.container, CompiledOrganisms: [...got.directive, ...got.rows] };
      const { ofnString, warnings, labelConflicts } = robot.generateRobotOfn(
        container, context.template.default.schema, context.dhs, baseName,
        { emitAttrs: ['CompiledOrganisms'], ontologyIri: ONTOLOGY_IRI });
      const problems = [
        ...labelConflicts.map(c => `label "${c.label}" names ${c.iris.join(' and ')}`),
        ...warnings.map(w => `${w.subjectLabel}: ${w.message}`),
      ];
      if (problems.length) {
        console.info('Compiled Organism as OWL: problems', problems);
        const ok = await dialogs.dhConfirm(
          `${problems.length} cells could not be written (they show as # WARNING lines in the file; `
          + `add missing names to the Label tab):<ul>${problems.slice(0, 12)
            .map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>Save anyway?`,
          { title: 'Compiled Organism as OWL', html: true, okLabel: 'Save' });
        if (!ok) return null;
      }
      return ofnString;
    },
  },

  'Compiled Organism as ROBOT template (.tsv)': {
    fileType: 'tsv',
    status: 'published',
    method: async function (dh, { context, dialogs }) {
      const got = await generatedRows(context, dialogs);
      if (!got) return null;
      const idm = context.dhs.CompiledOrganism;
      const robotOf = (slot) => {
        const a = slot.annotations?.robot;
        return String(a?.value ?? a ?? '');
      };
      const slots = idm.slots.filter(s => robotOf(s));
      const cell = (v) => (Array.isArray(v) ? v.join('|') : (v ?? ''));
      return [
        slots.map(s => s.title ?? s.name),
        slots.map(robotOf),
        ...got.rows.map(r => slots.map(s => cell(r[s.name]))),
      ];
    },
  },

  javascript: {
    /** Compiled Organism tab: a Refresh button beside the tab's name. */
    addRefreshButton(dh, hooks) {
      if (!hooks.tab) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-outline-secondary py-0 ms-1';
      btn.textContent = 'Refresh';
      btn.title = 'Rebuild Compiled Organism rows from the Animal and Plant tabs and their parts tabs';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        refreshCompiledOrganisms(dh, hooks).catch(err => {
          console.error(err);
          hooks.dialogs.dhAlert(`Refresh failed: ${err.message}`);
        });
      });
      hooks.tab.classList.add('d-flex', 'align-items-center');
      hooks.tab.appendChild(btn);
    },
  },
};
