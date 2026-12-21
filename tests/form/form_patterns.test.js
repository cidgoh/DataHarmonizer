import fs from 'node:fs';
import Validator from '@/lib/Validator';
import { schemaFromText } from '@/lib/form/load.js';
import { buildFormModel } from '@/lib/form/model.js';
import { makeChecker } from '@/lib/form/validate.js';
import { structuredPatternRegExp, describeStructuredPattern, fitCase } from '@/lib/utils/structuredPattern';

// LinkML structured_pattern with schema settings, e.g. CanCOGeN's {UPPER_CASE}.

const covidSchema = () => schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');

test('a {SETTING} pattern stands for the setting and must match whole values', () => {
  const schema = covidSchema();
  const re = structuredPatternRegExp(schema, schema.slots.bioproject_accession);
  expect(re.test('PRJNA608651')).toBe(true);
  expect(re.test('prjna608651')).toBe(false);
  expect(structuredPatternRegExp({ settings: { X: { setting_key: 'X', setting_value: '[0-9]+' } } },
    { structured_pattern: { syntax: '{X}-a', interpolated: true } }).test('12-a')).toBe(true);
  expect(structuredPatternRegExp({}, { structured_pattern: { syntax: '{NOPE}', interpolated: true } })).toBeNull();
  expect(structuredPatternRegExp({}, { structured_pattern: { syntax: 'ab', partial_match: true } }).test('xaby')).toBe(true);
});

test('the DataHarmonizer validator checks structured patterns', () => {
  const v = new Validator(covidSchema(), '; ');
  v.useTargetClass('CanCOGeNCovid19');
  const check = v.getValidatorForSlot('biosample_accession');
  expect(check('SAMN14180202')).toBeUndefined();
  expect(check('samn14180202')).toMatch(/structured pattern/);
});

test('the form explains a case pattern in plain words and fixes the case', () => {
  const schema = covidSchema();
  schema.extensions = { ...(schema.extensions ?? {}), forms: { tag: 'forms', value: { f: { class: 'CanCOGeNCovid19' } } } };
  const model = buildFormModel(schema, { variation: 'f' });
  const q = model.questions.find((x) => x.id === 'genbank_accession');
  const check = makeChecker(model);
  expect(check(q, 'MN908947.3')).toBeUndefined();
  expect(check(q, 'mn908947.3')).toBe("This doesn't fit: use upper case.");
  expect(describeStructuredPattern(q.slot)).toBe('Use upper case.');
  expect(fitCase(q.slot, 'mn908947.3')).toBe('MN908947.3');
  expect(fitCase({}, 'abc')).toBe('abc');
});
