import { buildFormModel } from '@/lib/form/model.js';
import { emptyResponses } from '@/lib/form/engine.js';

const schema = () => ({
  id: 'https://example.org/t', name: 't',
  enums: {
    ColourMenu: { name: 'ColourMenu', permissible_values: { red: { text: 'red' }, blue: { text: 'blue' } } },
    EmptyMenu: { name: 'EmptyMenu', permissible_values: {} },
  },
  classes: {
    T: {
      name: 'T',
      attributes: {
        status: { name: 'status', range: 'string', ifabsent: 'string(draft)' },
        count: { name: 'count', range: 'integer', ifabsent: 'int(0)' },
        colour: { name: 'colour', range: 'ColourMenu', ifabsent: 'ColourMenu(blue)' },
        shade: { name: 'shade', range: 'ColourMenu', ifabsent: 'ColourMenu(green)' },
        nothing: { name: 'nothing', range: 'EmptyMenu' },
      },
    },
  },
  types: { string: { name: 'string', uri: 'xsd:string' }, integer: { name: 'integer', uri: 'xsd:integer' } },
});

test('a slot\'s ifabsent default is the starting answer', () => {
  const m = buildFormModel(schema(), { className: 'T' });
  const r = emptyResponses(m);
  expect(r.values.status).toBe('draft');
  expect(r.values.count).toBe('0');
  expect(r.values.colour).toBe('blue');
  expect(r.values.shade).toBeUndefined();
  expect(m.problems.map((p) => p.text).join('\n')).toMatch(/default \(ifabsent\) of "shade", green, is not one of its menu values/);
});

test('a menu with no values is listed as a form problem', () => {
  const m = buildFormModel(schema(), { className: 'T' });
  expect(m.problems.some((p) => /menu of "nothing" \(EmptyMenu\) has no values/.test(p.text))).toBe(true);
});
