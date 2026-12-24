import fs from 'node:fs';
import path from 'node:path';
import { buildFormModel, formVariations } from '@/lib/form/model.js';
import { emptyResponses, evaluate, toggleChoice, messagesFor } from '@/lib/form/engine.js';
import { schemaFromText } from '@/lib/form/load.js';

// The Bail Options form, converted from the old Form template by
// script/form_template_to_schema.py, runs on the schema-based form engine.

const file = path.join(process.cwd(), 'web/templates/bail_options/schema.yaml');
const schema = schemaFromText(fs.readFileSync(file, 'utf8'), 'schema.yaml');
const model = buildFormModel(schema, { variation: 'bail_options' });

describe('Bail Options form', () => {
  test('builds from the schema', () => {
    expect(formVariations(schema).map((v) => v.name)).toEqual(['bail_options']);
    expect(model.className).toBe('BailOptions');
    expect(model.topSections.map((s) => s.id)).toEqual(['introduction', 'instructions', 'bail_form', 'section_summary', 'section_JIR', 'references']);
    if (process.env.SHOW_PROBLEMS) console.log(model.problems.map((p) => p.text).join('\n'));
    // Only the references the original site's own logic left dangling.
    expect(model.problems.length).toBeLessThan(25);
  });

  test('a youth answer shows the young-person follow-up and its advice', () => {
    const r = emptyResponses(model);
    const youth = model.choices.find((c) => c.question === 'IDAQ14HD_2' && /yes/i.test(c.value));
    expect(youth).toBeDefined();
    const before = evaluate(model, r);
    const r2 = toggleChoice(model, r, youth.id);
    const after = evaluate(model, r2);
    expect(after.shown('s1_yp_release')).toBe(true);
    expect(messagesFor(model, before, after, [youth.id, 'IDAQ14HD_2']).length).toBeGreaterThan(0);
  });
});
