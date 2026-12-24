import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  addRangeForeignKeys,
  dropRangeForeignKeys,
  classHasForeignKey,
  classReferenceSlot,
} from '../../lib/utils/foreignKeys';

const grdiPath = path.resolve(__dirname, '../../web/templates/grdi_1m/schema.json');
const loadGrdi = () => JSON.parse(readFileSync(grdiPath, 'utf-8'));

// Map of "Class.slot" -> foreign_key annotation value over induced attributes.
const links = (schema) =>
  Object.fromEntries(
    Object.entries(schema.classes).flatMap(([c, cls]) =>
      Object.entries(cls.attributes ?? {})
        .filter(([, a]) => a.annotations?.foreign_key)
        .map(([n, a]) => [`${c}.${n}`, a.annotations.foreign_key.value])
    )
  );

const stripAnnotations = (schema) => {
  for (const cls of Object.values(schema.classes))
    for (const attr of Object.values(cls.attributes ?? {}))
      if (attr.annotations) delete attr.annotations.foreign_key;
  return schema;
};

describe('class range as a link between tables', () => {
  test('GRDI_1m ranges give the same links as its annotations', () => {
    const expected = links(loadGrdi());
    const schema = stripAnnotations(loadGrdi());
    expect(links(schema)).toEqual({});
    expect(addRangeForeignKeys(schema)).toEqual([]);
    expect(links(schema)).toEqual(expected);
    expect(expected).toEqual({
      'GRDIIsolate.sample_collector_sample_id': 'GRDISample.sample_collector_sample_id',
      'AMRTest.isolate_id': 'GRDIIsolate.isolate_id',
    });
  });

  test('root table pick sees range links', () => {
    const schema = stripAnnotations(loadGrdi());
    expect(classHasForeignKey(schema, 'GRDISample')).toBeFalsy();
    expect(classHasForeignKey(schema, 'GRDIIsolate')).toBeTruthy();
    expect(classHasForeignKey(schema, 'AMRTest')).toBeTruthy();
  });

  const schemaWith = (targetSlots) => ({
    classes: {
      Target: { attributes: targetSlots },
      Child: {
        attributes: { target_id: { name: 'target_id', range: 'Target' } },
      },
      Container: {
        attributes: {
          Targets: { range: 'Target', multivalued: true, inlined_as_list: true },
        },
      },
    },
  });

  test('a key is used when the class has no identifier', () => {
    const schema = schemaWith({ name: { key: true } });
    addRangeForeignKeys(schema);
    expect(links(schema)).toEqual({ 'Child.target_id': 'Target.name' });
  });

  test('no link, and a warning, for none or several identifiers', () => {
    for (const slots of [{ a: {} }, { a: { identifier: true }, b: { identifier: true } }]) {
      const schema = schemaWith(slots);
      expect(addRangeForeignKeys(schema)).toHaveLength(1);
      expect(links(schema)).toEqual({});
    }
    expect(classReferenceSlot(schemaWith({ a: { identifier: true }, b: { identifier: true } }), 'Target').problem)
      .toMatch(/2 identifier slots/);
  });

  test('multivalued or inlined class ranges are nested records, not links', () => {
    const schema = schemaWith({ id: { identifier: true } });
    schema.classes.Child.attributes.target_id.multivalued = true;
    schema.classes.Child.attributes.other = { range: 'Target', inlined: true };
    expect(addRangeForeignKeys(schema)).toEqual([]);
    expect(links(schema)).toEqual({});
  });

  test('an existing annotation is left as it is', () => {
    const schema = schemaWith({ id: { identifier: true }, code: {} });
    schema.classes.Child.attributes.target_id.annotations = {
      foreign_key: { tag: 'foreign_key', value: 'Target.code' },
    };
    addRangeForeignKeys(schema);
    expect(links(schema)).toEqual({ 'Child.target_id': 'Target.code' });
  });
});

describe('saving a simple link as a range', () => {
  const editorSchema = (childUsage) =>
    new Map([
      ['classes', new Map([
        ['Samples', new Map([
          ['slots', ['sample_id']],
          ['slot_usage', { sample_id: { name: 'sample_id', identifier: true } }],
          ['attributes', {}],
        ])],
        ['Isolates', new Map([
          ['slots', ['sample_id']],
          ['slot_usage', { sample_id: childUsage }],
          ['attributes', {}],
        ])],
      ])],
      ['slots', new Map([
        ['sample_id', new Map([['name', 'sample_id'], ['range', 'WhitespaceMinimizedString']])],
      ])],
    ]);
  const fk = (value) => ({ foreign_key: { key: 'foreign_key', value } });
  const usage = (schema) => schema.get('classes').get('Isolates').get('slot_usage').sample_id;

  test('annotation that repeats the range is dropped', () => {
    const schema = dropRangeForeignKeys(
      editorSchema({ range: 'Samples', annotations: fk('Samples.sample_id') })
    );
    expect(usage(schema)).toEqual({ range: 'Samples' });
  });

  test('a text range becomes the class range', () => {
    const schema = dropRangeForeignKeys(editorSchema({ annotations: fk('Samples.sample_id') }));
    expect(usage(schema)).toEqual({ range: 'Samples' });
  });

  test('kept when the range is a datatype or the target is not the identifier', () => {
    for (const child of [
      { range: 'integer', annotations: fk('Samples.sample_id') },
      { range: 'Samples', annotations: fk('Samples.other') },
      { range: 'Samples', multivalued: true, annotations: fk('Samples.sample_id') },
    ]) {
      const before = structuredClone(child);
      expect(usage(dropRangeForeignKeys(editorSchema(child)))).toEqual(before);
    }
  });

  test('other annotations stay', () => {
    const child = {
      range: 'Samples',
      annotations: { ...fk('Samples.sample_id'), filter: { key: 'filter', value: true } },
    };
    expect(usage(dropRangeForeignKeys(editorSchema(child)))).toEqual({
      range: 'Samples',
      annotations: { filter: { key: 'filter', value: true } },
    });
  });
});
