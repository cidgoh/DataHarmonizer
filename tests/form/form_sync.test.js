import fs from 'node:fs';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';
import { applySchemaEdits, renameSlot, removeSlot } from '@/lib/form/formSync.js';

// Schema Builder renames and deletes carried into a schema's forms.

const load = () => schemaFromText(fs.readFileSync('web/templates/bail_options/schema.yaml', 'utf8'), 'schema.yaml');
const formsOf = (s) => s.extensions.forms.value ?? s.extensions.forms;
const problems = (s) => buildFormModel(s, { variation: 'bail_options' }).problems.map((p) => p.text);
const renameKey = (o, a, b) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k === a ? b : k, v]));

// The busiest question in the rules: renaming it touches conditions, targets and sections.
function busiestSlot(s) {
  const text = JSON.stringify(formsOf(s).bail_options.rules);
  const cls = s.classes[formsOf(s).bail_options.class];
  let best = null;
  for (const n of Object.keys(cls.attributes)) {
    const hits = text.split(`"${n}`).length - 1;
    if (!best || hits > best[1]) best = [n, hits];
  }
  return best[0];
}

describe('Schema Builder edits carry into forms', () => {
  test('renaming a field renames it everywhere the form uses it', () => {
    const s = load();
    const before = problems(s);
    const slot = busiestSlot(s);
    const cls = s.classes[formsOf(s).bail_options.class];
    // The schema after the rename on the Field tab.
    cls.attributes = renameKey(cls.attributes, slot, 'renamed_slot');
    cls.attributes.renamed_slot.name = 'renamed_slot';
    const forms = formsOf(s);
    expect(applySchemaEdits(forms, s, [{ type: 'rename', what: 'slot', from: slot, to: 'renamed_slot' }])).toEqual(['bail_options']);
    const { rules, sections, slots, status } = forms.bail_options;
    const text = JSON.stringify([rules, sections, slots, status]);
    expect(text).not.toMatch(new RegExp(`"${slot}["=]`));
    expect(text).toContain('renamed_slot');
    expect(problems(s)).toEqual(before);
  });

  test('a rename that did not happen in the schema changes nothing', () => {
    const s = load();
    const forms = formsOf(s);
    const was = JSON.stringify(forms);
    expect(applySchemaEdits(forms, s, [{ type: 'rename', what: 'slot', from: busiestSlot(s), to: 'nope' }])).toEqual([]);
    expect(JSON.stringify(forms)).toBe(was);
  });

  test('renaming a menu value renames its choices in conditions, targets and settings', () => {
    const s = load();
    const before = problems(s);
    const spec = formsOf(s).bail_options;
    const cls = s.classes[spec.class];
    // A menu value that rules use as slot=value.
    const text = JSON.stringify(spec.rules);
    let pick = null;
    for (const [n, a] of Object.entries(cls.attributes)) {
      const en = s.enums?.[a.range];
      if (!en) continue;
      for (const v of Object.keys(en.permissible_values ?? {})) if (text.includes(`"${n}=${v}"`)) { pick = { n, e: a.range, v }; break; }
      if (pick) break;
    }
    expect(pick).not.toBeNull();
    s.enums[pick.e].permissible_values = renameKey(s.enums[pick.e].permissible_values, pick.v, 'NEW_VALUE');
    s.enums[pick.e].permissible_values.NEW_VALUE = { ...s.enums[pick.e].permissible_values.NEW_VALUE, text: 'NEW_VALUE' };
    const forms = formsOf(s);
    applySchemaEdits(forms, s, [{ type: 'rename', what: 'pv', enum: pick.e, from: pick.v, to: 'NEW_VALUE' }]);
    const after = JSON.stringify(forms.bail_options);
    expect(after).not.toContain(`"${pick.n}=${pick.v}"`);
    expect(after).toContain(`"${pick.n}=NEW_VALUE"`);
    expect(problems(s)).toEqual(before);
  });

  test('renaming a table or enumeration follows through', () => {
    const s = load();
    const forms = formsOf(s);
    const old = forms.bail_options.class;
    s.classes = renameKey(s.classes, old, 'NewTable');
    applySchemaEdits(forms, s, [{ type: 'rename', what: 'class', from: old, to: 'NewTable' }]);
    expect(forms.bail_options.class).toBe('NewTable');
    const spec = { enums: { A: { ordered: true } } };
    const f2 = { x: spec };
    applySchemaEdits(f2, { classes: {}, enums: { B: {} } }, [{ type: 'rename', what: 'enum', from: 'A', to: 'B' }]);
    expect(f2.x.enums).toEqual({ B: { ordered: true } });
  });

  test('deleting a field drops its own settings; rules that mention it are left for Validate', () => {
    const s = load();
    const slot = busiestSlot(s);
    const spec = formsOf(s).bail_options;
    const cls = s.classes[spec.class];
    delete cls.attributes[slot];
    const forms = formsOf(s);
    const rulesBefore = JSON.stringify(forms.bail_options.rules);
    applySchemaEdits(forms, s, [{ type: 'delete', what: 'slot', from: slot }]);
    expect(forms.bail_options.slots?.[slot]).toBeUndefined();
    expect(JSON.stringify(forms.bail_options.sections)).not.toContain(`"${slot}"`);
    expect(JSON.stringify(forms.bail_options.rules)).toBe(rulesBefore);
    const after = problems(s);
    expect(after.some((t) => t.includes(`"${slot}`) && t.includes('not in the form'))).toBe(true);
    expect(after.some((t) => t.includes('not a slot'))).toBe(false);
  });

  test('field helpers work on nested sections and locales', () => {
    const spec = {
      slots: { a: { follows: 'b=x' }, b: {} },
      sections: [{ name: 's', items: ['a', { slot: 'b' }, { section: { name: 't', items: ['b'] } }] }],
      locales: { fr: { slots: { b: { prompt: 'B' } } } },
      rules: [{ name: 'r', preconditions: { any_of: [{ slot_conditions: { b: { equals_string: 'x' } } }, { form_conditions: { 'finished:b': true } }] }, then: [{ show: ['b=x', 'a'] }], triggers: ['b'] }],
    };
    const r = renameSlot(spec, 'b', 'c');
    expect(JSON.stringify(r)).not.toMatch(/"b[="]|finished:b/);
    expect(r.locales.fr.slots).toEqual({ c: { prompt: 'B' } });
    const d = removeSlot(spec, 'b');
    expect(d.sections[0].items).toEqual(['a', { section: { name: 't', items: [] } }]);
    expect(d.slots).toEqual({ a: { follows: 'b=x' } });
    expect(d.rules).toEqual(spec.rules);
  });
});
