import fs from 'node:fs';
import { schemaFromText } from '@/lib/form/load.js';
import { variationToTables, related } from '@/lib/form/formTables.js';

test('a question\'s choices list its range enumerations in order, each in its own value order', () => {
  const s = schemaFromText(fs.readFileSync('web/templates/canada_covid19/schema.yaml', 'utf8'), 'schema.yaml');
  const t = variationToTables({ class: 'CanCOGeNCovid19', sections: [] }, s, 'CanCOGeNCovid19');
  const rows = [...related(t, s, 'CanCOGeNCovid19', { kind: 'question', name: 'sequence_submitted_by' }).values].map((i) => t.values[i]);
  const enums = [...new Set(rows.map((r) => r.enum))];
  expect(enums).toEqual(['SequenceSubmittedByMenu', 'NullValueMenu']);
  const pvs = Object.values(s.enums.SequenceSubmittedByMenu.permissible_values).map((pv) => pv.text);
  expect(rows.filter((r) => r.enum === 'SequenceSubmittedByMenu').map((r) => r.value)).toEqual(pvs);
});
