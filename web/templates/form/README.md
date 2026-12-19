# Form template

A DataHarmonizer template for writing forms, surveys and questionnaires as a
set of 1-many tables. DataHarmonizer is the authoring tool; the form engine
([ddooley/survey](https://github.com/ddooley/survey), branch `react-engine`)
is a stand-alone web page (one index.html, no server) that reads the JSON
DataHarmonizer saves, presents the form and collects the answers.

Build the schema the usual way from `schema_core.yaml`, `schema_slots.tsv`
and `schema_enums.tsv`:

```
cd web/templates/form
python ../../../script/tabular_to_schema.py
```

`exampleInput/bail_options.json` is the Bail Options in British Columbia
form, converted from its legacy XML/XSLT version by the engine repository's
`tools/xml_to_form.py`.

## Shape of a form

A form is a list of generic **sections**, each with a title, an html
description and its **elements** in order. For example:

| Section | Type | Holds |
|---|---|---|
| Introduction | content | text blocks |
| Instructions | content | text blocks |
| The form | questionnaire, `parts_as_pages` | parts (child sections), each with question elements |
| Submissions document | report | text blocks that rules show |
| A form to print | printable_form | questions laid out for printing |
| References | content | reference elements |

An element is a question (`single`, `multiple`, `text`, `textarea`,
`number`, `date`), a `text_block`, or a `reference`. A reference uses
`name`, `description` and `see_also`; the engine lists consecutive
references together. Other elements use `description` for their text
(the question as asked, or the block's text) and may use `name` as a short
label or heading.

## Tabs

| Tab | One row per | Linked to |
|---|---|---|
| Form | form | |
| Section | section or part | Form; `parent_section_id` makes it a part of another section |
| Element | question, text block or reference | Section (`section_id`); `parent_choice_id` makes it a follow-up |
| Choice | answer or button | Element (`element_id`) |
| Message | help text or document | Form |
| Rule | rule | Form |
| Rule condition | test a rule makes | Rule (`rule_id`) |
| Rule action | thing a rule does | Rule (`rule_id`) |

Every row carries `form_id`, so one file can hold several forms. IDs of
sections, elements, choices, messages and rules share one namespace within a
form, because rules name them without saying what kind of item they are.

`parent_choice_id` and `parent_section_id` are plain fields rather than
foreign keys, because a foreign key from Element to Choice would make the
tabs depend on each other in a loop.

## Rich text: the `html` type

Descriptions (of the form, sections, elements, choices and messages) have
the range `html`, a type derived from `string`. They hold simple HTML:
paragraphs, bold, italics, lists, links and tables. Plain text works too;
blank lines separate paragraphs. The engine shows only those tags and drops
any other markup, scripts and styles.

DataHarmonizer has no WYSIWYG editor yet, so html cells use the grid's
multi-line text editor for now. The plan is to add an editor for the `html`
type on grid-beta, opened when a cell of an html column is edited, while
other text columns keep plain editing.

## Questions and choices

- `choice_type`: empty follows the question; `exclusive` clears the other
  choices (like "None of the above"); `inclusive` can be picked alongside
  others in a single-choice question; `button` says the respondent has finished the
  question: its rules give their messages, then the engine moves to the next
  question, two seconds later if a message appeared (its `value` is its
  label, "Finished response" when empty); `with_text` adds a text box.
- `initially`: `visible` (default), `hidden` or `disabled`.
- A follow-up element (one with `parent_choice_id`) appears only while its
  choice is selected, and its answers stop counting when the choice is
  cleared.
- `term_id` on elements and choices maps them to ontology terms.

## Collected answers

The engine saves one JSON record per respondent:

```json
{
  "form_id": "bail_options",
  "form_version": "0.5",
  "saved": "2026-12-18T21:00:00.000Z",
  "answers": { "IDAQ14HD_2": "s1_youth", "q_symptoms": ["cough", "fever"] },
  "choice_text": {}
}
```

`answers` is keyed by element ID; a choice question's answer is its choices'
`value`s (or IDs), and a multiple-choice answer is a list. A next step could
generate a LinkML "response schema" from a form (each question a slot, its
choices an enum), so collected answers can be validated and opened in
DataHarmonizer as data.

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

- `show`, `hide`, `enable`, `disable` take sections, elements and choices.
  Showing an item also shows the question and sections that hold it, except
  that a follow-up element still needs its choice selected.
- `set`, `clear` take choices. A choice that a rule sets counts as selected
  even if it is hidden, which suits outcome flags such as a recommended
  decision. List such choices in the form's `status_choice_ids` to show
  them in the engine's status bar.
- `advice`, `alert`, `info`, `document` take messages. These are not state:
  they appear when the rule starts to hold, or, if the rule has
  `trigger_ids`, when one of the triggers changes (for example when a
  "Done" button is pressed).

Rules run in order (by `order`), and when two rules act on the same item the
later one wins. Because a rule can test a choice that another rule sets,
the engine repeats the rules until nothing changes, and reports a loop if
that never happens.
