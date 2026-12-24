import fs from 'node:fs';
import path from 'node:path';
import { buildFormModel } from '@/lib/form/model.js';
import { schemaFromText } from '@/lib/form/load.js';

// A language picked on a form translates its slot-group section titles too,
// while sections stay matched (and named) by the schema's own slot groups.
const file = path.join(process.cwd(), 'web/templates/canada_covid19/schema.yaml');
const covid = () => schemaFromText(fs.readFileSync(file, 'utf8'), 'schema.yaml');
const CLS = 'CanCOGeNCovid19';
const first = (m) => m.sections.find((s) => !s.parentId);

describe('slot groups in another language', () => {
  test('a plain form: one section per slot group, titled in the language picked', () => {
    const en = buildFormModel(covid(), { className: CLS });
    const fr = buildFormModel(covid(), { className: CLS, locale: 'fr-CA' });
    expect(first(en).title).toBe('Database Identifiers');
    expect(first(fr).title).toBe('Identificateurs de base de données');
    expect(fr.sections.map((s) => s.id)).toEqual(en.sections.map((s) => s.id));
  });

  test('a form whose sections are named and titled by slot group shows the translation; its own titles stay', () => {
    const s = covid();
    s.extensions = {
      ...(s.extensions ?? {}),
      forms: { tag: 'forms', value: { f: { class: CLS, sections: [
        { name: 'Database Identifiers', title: 'Database Identifiers', items: [{ slot_group: 'Database Identifiers' }] },
        { name: 'other', title: 'Sample collection', items: [{ slot_group: 'Sample collection and processing' }] },
      ] } } },
    };
    const fr = buildFormModel(s, { variation: 'f', locale: 'fr-CA' });
    expect(fr.sections[0].title).toBe('Identificateurs de base de données');
    expect(fr.sections[0].items.length).toBeGreaterThan(0); // still matched by the English group name
    expect(fr.sections[1].title).toBe('Sample collection'); // the form's own wording
    expect(fr.sections[1].items.length).toBeGreaterThan(0);
    expect(fr.problems.filter((p) => /slot group/.test(p.text))).toEqual([]);
  });
});
