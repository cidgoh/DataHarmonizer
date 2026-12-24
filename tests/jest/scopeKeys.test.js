import { readFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { induceAllClasses } from '../../lib/utils/schema_induction';
import { addScopeSlot } from '../../lib/utils/scopeKeys';

const SCOPE = {
  root: 'Schema',
  slot: 'schema_id',
  target: 'name',
  title: 'Schema ID',
  slot_group: 'key',
  description: 'The script-compatible name of the {{schema}} this record is contained in.',
};

const loadDhLinkml = () => {
  const file = path.resolve(__dirname, '../../web/templates/schema_editor/schema.yaml');
  const schema = YAML.parse(readFileSync(file, 'utf-8'));
  induceAllClasses(schema);
  return schema;
};

describe('scope slot added at load', () => {
  test('DH_LinkML declares no schema_id of its own', () => {
    const schema = loadDhLinkml();
    expect(schema.slots.schema_id).toBeUndefined();
    for (const cls of Object.values(schema.classes))
      expect(cls.attributes.schema_id).toBeUndefined();
  });

  test('every keyed table gets schema_id first, linked to Schema.name', () => {
    const schema = loadDhLinkml();
    const added = addScopeSlot(schema, SCOPE);
    expect(added.sort()).toEqual([
      'Annotation', 'Class', 'ClassSlotList', 'Enum', 'EnumSource', 'Extension',
      'PermissibleValue', 'Prefix', 'Setting', 'Slot', 'UniqueKey',
    ]);
    for (const name of added) {
      const cls = schema.classes[name];
      expect(Object.keys(cls.attributes)[0]).toBe('schema_id');
      expect(cls.attributes.schema_id).toMatchObject({
        required: true,
        rank: 1,
        slot_group: 'key',
        range: 'Schema',
        annotations: { foreign_key: { value: 'Schema.name' } },
      });
      for (const key of Object.values(cls.unique_keys))
        expect(key.unique_key_slots[0]).toBe('schema_id');
    }
    // The root, Container and the unkeyed Rule table are left alone.
    for (const name of ['Schema', 'Container', 'Rule'])
      expect(schema.classes[name].attributes.schema_id).toBeUndefined();
  });

  test('adding it twice changes nothing', () => {
    const schema = loadDhLinkml();
    addScopeSlot(schema, SCOPE);
    const once = JSON.stringify(schema);
    expect(addScopeSlot(schema, SCOPE)).toEqual([]);
    expect(JSON.stringify(schema)).toBe(once);
  });

  test('target defaults to the root class identifier', () => {
    const schema = {
      classes: {
        Study: { attributes: { study_id: { identifier: true } } },
        Sample: {
          attributes: { sample_id: {} },
          unique_keys: { sample_key: { unique_key_slots: ['sample_id'] } },
        },
      },
    };
    expect(addScopeSlot(schema, { root: 'Study', slot: 'study_ref' })).toEqual(['Sample']);
    expect(schema.classes.Sample.attributes.study_ref.annotations.foreign_key.value)
      .toBe('Study.study_id');
    expect(schema.classes.Sample.unique_keys.sample_key.unique_key_slots)
      .toEqual(['study_ref', 'sample_id']);
  });
});
