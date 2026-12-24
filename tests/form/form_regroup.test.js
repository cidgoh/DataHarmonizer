import fs from 'node:fs';
import YAML from 'yaml';
import { regroupSlot, reconcileGroups, applySchemaEdits } from '@/lib/form/formSync.js';
import { schemaFromText } from '@/lib/form/load.js';

// A question's section follows its slot group.

const form = () => ({
  class: 'T',
  sections: [
    { name: 'ids', title: 'Database Identifiers', items: ['a', { slot: 'b', help: ['h'] }, { text: '<p>note</p>' }] },
    { name: 'sample', title: 'Sample Collection and Processing', items: ['c', 'e', { text: '<p>end</p>' }] },
  ],
});

test('a field moves to the section named or titled by its new slot group, in field order', () => {
  const out = regroupSlot(form(), 'b', 'Sample Collection and Processing', ['a', 'b', 'c', 'd', 'e']);
  expect(out.sections[0].items).toEqual(['a', { text: '<p>note</p>' }]);
  expect(out.sections[1].items).toEqual([{ slot: 'b', help: ['h'] }, 'c', 'e', { text: '<p>end</p>' }]);
  const out2 = regroupSlot(form(), 'd', 'sample', ['a', 'b', 'c', 'd', 'e']);
  expect(out2.sections[1].items).toEqual(['c', 'd', 'e', { text: '<p>end</p>' }]); // a field not placed yet joins its group's section
});

test('a slot group with no section gets a new section; no slot group leaves the sections', () => {
  const out = regroupSlot(form(), 'a', 'Host Information', ['a', 'b', 'c']);
  expect(out.sections[2]).toEqual({ name: 'Host_Information', title: 'Host Information', items: ['a'] });
  const out2 = regroupSlot(form(), 'c', '', ['a', 'b', 'c']);
  expect(out2.sections[1].items).toEqual(['e', { text: '<p>end</p>' }]);
});

test('reconcileGroups moves questions whose slot group changed; follow-ups stay', () => {
  const schema = { classes: { T: { attributes: {
    a: { slot_group: 'Database Identifiers' }, b: { slot_group: 'Sample Collection and Processing' },
    c: { slot_group: 'Sample Collection and Processing' }, e: { slot_group: 'Database Identifiers' },
  } } } };
  const spec = { ...form(), slots: { e: { follows: 'c=x' } } };
  const out = reconcileGroups(spec, schema);
  expect(out.sections[0].items.map((i) => i.slot ?? i)).toEqual(['a', { text: '<p>note</p>' }]);
  expect(out.sections[1].items.map((i) => i.slot ?? i)).toEqual(['b', 'c', 'e', { text: '<p>end</p>' }]);
});

test('a Schema Builder slot_group change moves the question (regroup event)', () => {
  const text = fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8');
  const raw = YAML.parse(text);
  const forms = { f: { class: 'CanCOGeNCovid19', sections: [
    { name: 'Database Identifiers', items: ['specimen_collector_sample_id', 'bioproject_accession'] },
    { name: 'Sample collection and processing', items: ['sample_collected_by'] },
  ] } };
  raw.slots.specimen_collector_sample_id.slot_group = 'Sample collection and processing';
  delete raw.classes.CanCOGeNCovid19.slot_usage?.specimen_collector_sample_id?.slot_group;
  const schema = schemaFromText(YAML.stringify(raw), 'schema.yaml');
  const changed = applySchemaEdits(forms, schema, [{ type: 'regroup', what: 'slot', from: 'specimen_collector_sample_id' }]);
  expect(changed).toEqual(['f']);
  expect(forms.f.sections[0].items).toEqual(['bioproject_accession']);
  expect(forms.f.sections[1].items).toContain('specimen_collector_sample_id');
});
