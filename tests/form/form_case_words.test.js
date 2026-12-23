import { describeStructuredPattern, uiText } from '@/lib/utils/structuredPattern.js';

const slot = (syntax) => ({ structured_pattern: { syntax, interpolated: true } });

test('case pattern words follow the form\'s language, falling back to English', () => {
  expect(describeStructuredPattern(slot('{UPPER_CASE}'))).toBe('Use upper case.');
  expect(describeStructuredPattern(slot('{lower_case}'), 'en')).toBe('Use lower case.');
  expect(describeStructuredPattern(slot('{UPPER_CASE}'), 'fr')).toBe('Utilisez des majuscules.');
  expect(describeStructuredPattern(slot('{lower_case}'), 'fr-CA')).toBe('Utilisez des minuscules.');
  expect(describeStructuredPattern(slot('{lower_case}'), ['fr'])).toBe('Utilisez des minuscules.');
  // A language with no entry: English.
  expect(describeStructuredPattern(slot('{UPPER_CASE}'), 'de')).toBe('Use upper case.');
  expect(uiText('form-pattern-not-fit', 'fr', { rule: 'utilisez des majuscules.' })).toBe('Ce n\'est pas conforme : utilisez des majuscules.');
});
