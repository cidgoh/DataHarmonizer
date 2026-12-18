# Survey template

A DataHarmonizer template for writing and managing surveys (questionnaires).
DataHarmonizer is the authoring tool; a separate survey engine
([ddooley/survey](https://github.com/ddooley/survey), branch `react-engine`)
reads the JSON that DataHarmonizer saves and presents the survey to
respondents.

The schema is built the usual way from `schema_core.yaml`,
`schema_slots.tsv` and `schema_enums.tsv`:

```
cd web/templates/survey
python ../../../script/tabular_to_schema.py
```

`exampleInput/bail_options.json` is the Bail Options in British Columbia
survey, converted from its legacy XML/XSLT version by the engine repository's
`tools/xml_to_survey.py`.

## Tabs

| Tab | One row per | Linked to |
|---|---|---|
| Survey | survey | |
| Section | page or part of a survey | Survey; `parent_section_id` nests a section inside another |
| Question | question or statement | Section (`section_id`); `parent_choice_id` makes it a follow-up |
| Choice | answer or button | Question (`question_id`) |
| Message | help text, document or page | Survey |
| Rule | rule | Survey |
| Rule condition | test a rule makes | Rule (`rule_id`) |
| Rule action | thing a rule does | Rule (`rule_id`) |

Every row carries `survey_id`, so one file can hold several surveys.
IDs of sections, questions, choices, messages and rules share one namespace
within a survey, because rules name them without saying what kind of item
they are.

`parent_choice_id` and `parent_section_id` are plain fields rather than
foreign keys, because a foreign key from Question to Choice would make the
tabs depend on each other in a loop.

## Questions and choices

- `input_type`: `single` (pick one), `multiple` (pick any), `text`,
  `textarea`, `number`, `date`, or `statement` (text only; report sections
  are built from statements that rules show).
- `choice_type`: empty follows the question; `exclusive` clears the other
  choices (like "None of the above"); `inclusive` can be picked alongside
  others in a pick-one question; `button` runs rules when pressed (its
  `value` is its label); `with_text` adds a text box.
- `initially`: `visible` (default), `hidden` or `disabled`.
- A follow-up question (one with `parent_choice_id`) appears only while its
  choice is selected, and its answers stop counting when the choice is
  cleared.
- Text fields take Markdown: `**bold**`, `*italic*`, `[link](https://…)`,
  `- ` and `1. ` lists, and `|` tables. Underscores are left alone so forms
  can use `____` for blanks.

## Rules

A rule holds when `all` (the default), `any` or `none` of its conditions
hold. Its `then` actions apply while it holds and its `else` actions while
it does not.

A condition tests an item:

- `is_true` / `is_false`: a choice is (not) selected, a question is (not)
  answered, a rule does (not) hold, a section is (not) shown.
- `equals`, `not_equals`, `less_than`, `at_most`, `greater_than`,
  `at_least`, `contains`, `matches` (regular expression): a question's
  answer. Numbers compare as numbers, other text as text (so ISO dates
  compare correctly).
- `count_at_least`, `count_at_most`: how many of a question's choices are
  selected.

A condition can name another rule, which is how rules nest: a helper rule
with `match: any` and no actions, tested by a second rule with `match: all`,
gives "A and (B or C)".

Actions:

- `show`, `hide`, `enable`, `disable` take sections, questions and choices.
  Showing an item also shows the question and sections that hold it, except
  that a follow-up question still needs its choice selected.
- `set`, `clear` take choices. A choice that a rule sets counts as selected
  even if it is hidden, which suits outcome flags such as a recommended
  decision. List such choices in the survey's `status_choice_ids` to show
  them in the engine's status bar.
- `advice`, `alert`, `info`, `document` take messages. These are not state:
  they appear when the rule starts to hold, or, if the rule has
  `trigger_ids`, when one of the triggers changes (for example when a
  "Done" button is pressed).

Rules run in order (by `order`), and when two rules act on the same item the
later one wins. Because a rule can test a choice that another rule sets,
the engine repeats the rules until nothing changes, and reports a loop if
that never happens.
