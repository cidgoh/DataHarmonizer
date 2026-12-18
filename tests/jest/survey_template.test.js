// The Survey template (web/templates/survey) and its example, the Bail Options
// survey converted from the legacy XML version, validate with DH's Validator.
import fs from 'node:fs';
import path from 'node:path';
import Validator from '../../lib/Validator';

const dir = path.resolve(__dirname, '../../web/templates/survey');
const schema = JSON.parse(fs.readFileSync(path.join(dir, 'schema.json'), 'utf8'));
const example = JSON.parse(fs.readFileSync(path.join(dir, 'exampleInput/bail_options.json'), 'utf8'));

const tabs = Object.values(schema.classes.Container.attributes);

describe('Survey template', () => {
  it('has one Container table for each survey tab', () => {
    expect(tabs.map((t) => t.range)).toEqual([
      'Survey', 'Section', 'Question', 'Choice', 'Message', 'Rule', 'RuleCondition', 'RuleAction',
    ]);
  });

  it('links the tabs with foreign keys', () => {
    const fk = (cls, slot) => schema.classes[cls].attributes[slot].annotations?.foreign_key?.value;
    expect(fk('Section', 'survey_id')).toBe('Survey.survey_id');
    expect(fk('Question', 'section_id')).toBe('Section.section_id');
    expect(fk('Choice', 'question_id')).toBe('Question.question_id');
    expect(fk('RuleCondition', 'rule_id')).toBe('Rule.rule_id');
    expect(fk('RuleAction', 'rule_id')).toBe('Rule.rule_id');
  });

  it.each(tabs.map((t) => [t.name, t.range]))('example %s rows validate', (tabName, cls) => {
    const rows = example.container[tabName] ?? [];
    expect(rows.length).toBeGreaterThan(0);
    const header = Object.keys(schema.classes[cls].attributes);
    const data = rows.map((r) => header.map((h) => {
      const v = r[h];
      if (v === undefined || v === null) return '';
      return Array.isArray(v) ? v.join('|') : String(v);
    }));
    const validator = new Validator(schema, '|');
    validator.useTargetClass(cls);
    const results = validator.validate(data, header);
    const problems = [];
    for (const [row, cols] of Object.entries(results)) {
      for (const [col, msg] of Object.entries(cols)) problems.push(`${header[col]}=${JSON.stringify(data[row][col])}: ${msg}`);
    }
    // The legacy survey referred to a few IDs with spaces in them
    // ("like s4_breakandenter"); DH flags those, and nothing else.
    const unexpected = problems.filter((p) => !/^target_ids=.*like s4_/.test(p));
    expect(unexpected).toEqual([]);
  });
});
