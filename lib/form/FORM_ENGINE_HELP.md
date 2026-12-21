# Form Engine Help

This page shows one table (class) of a DataHarmonizer schema as a form. The first part is for people filling in a form. The second part is for schema authors who set up forms in DataHarmonizer's Schema Editor.

## Filling in a form

### Moving around

- The menu on the left lists the form's sections. **Back** and **Next** at the foot of each section follow the same order.
- **All in one** shows every section on one page, which is handy for printing or a final check.
- Some sections open as a list of parts. Choose a part to open it.
- On a narrow screen, the menu button at the top left opens and closes the menu.

### Answering

- **Chips** are short menu choices. Click one to choose it; click it again to clear it. Where a question takes several answers, each chip turns on and off by itself.
- **Option lists** work the same way, for choices too long for chips. A round mark means pick one; a square mark means pick any.
- Some choices, such as "None of the above", clear your other choices for that question when you pick them. Picking another choice clears them in turn.
- **Menus** open DataHarmonizer's searchable list when you click the field. Type to narrow the list, then choose with the mouse or the arrow keys and Enter. In a menu that takes several answers, tick each one, then press Enter or click away.
- **Dates and times** open a calendar. You can also type the date in the box, in the format shown (for example 2026-12-19).
- **Date ranges** have a start and an end date. The end date can't be before the start.
- **Lists of free text** (several answers without a menu) open a chip editor. Type a value and press Enter to add it. Click a chip to change it, or its × to remove it.
- **Numbers** show the lowest and highest values allowed under the box, when there are limits.
- A red message under a question means the answer doesn't fit what the form expects, such as a number out of range or text in the wrong format. The banner at the top counts these and any required questions (marked *) still unanswered.
- A choice with a dashed border, or marked "auto", was chosen by the form's rules from your other answers.

### Questions that appear and disappear

The form can show follow-up questions under a choice, and show or hide whole questions and sections, as you answer. An answer to a question that is hidden again no longer counts, but it is kept: if the question comes back, so does your answer.

### Messages and help

- An **i** button next to a question or choice opens its help in the **Messages** panel.
- A **book** button opens a longer document. **Return to the form** closes it.
- Some answers bring up advice or an alert in the Messages panel by themselves.

### The "Finished response" button

Some questions that take several answers end with a **Finished response** button. Press it when you have picked everything that applies to you.

- Pressing it lets the form react to your full set of answers: any advice or alert for that combination appears in the Messages panel.
- When a message appears, the page waits about 2 seconds so you can see it, then moves to the next question. With no message, it moves on at once.
- **Move to the next question** in the menu turns this moving off (and the move after pick-one answers too).
- Pressing the button doesn't save or submit anything, and you can change your answers and press it again.

### Submitting

Some forms end a section with a **Submit** button (it may have another label). Pressing it checks the whole form first:

- If questions need attention, a banner says how many, each section in the menu shows a red count, and the page moves to the first one. Those questions get a red edge with the reason: a required question without an answer, or an answer that doesn't fit, such as a number out of range. Questions that are hidden or disabled don't count. The counts go down as you fix them.
- When nothing needs attention, the form saves your answers as a file marked as submitted, with the time, and says so at the top of the page. Nothing is sent over the internet: pass the file on as the form's instructions say.

### Saving your answers

- **Save answers** downloads your answers as data of the form's schema: one record of its table, keyed by field (slot) name, with menu answers as the menu's values, numbers and yes/no as such, and several answers as a list. The file is in DataHarmonizer's JSON data format (`schema`, `version`, `in_language`, and `container` holding the record under the schema's Container attribute), so it also opens in DataHarmonizer on the same template. A `form` object beside them records how the answers were presented: the form's `name`, `title` and `version` (its table and language are those of the data), the random order's `seed` when the form shuffles (the same seed gives the same order), and when the answers were `saved` or `submitted`. DataHarmonizer ignores it. Nothing is sent anywhere: the form runs entirely in your browser, from this one page.
- **Open answers** loads saved answers back into the same form: a DataHarmonizer JSON data file, a Container object, or a single record, as JSON or YAML. Fields the form doesn't have are left out, and you're told which; values that the form's rules set are worked out again by the rules.
- **Print** prints the current page. Choose **All in one** first to print everything.
- **Start over** clears every answer, after asking.

## Setting up a form (for schema authors)

### Any schema works

Any DataHarmonizer (LinkML) schema can be shown as a form, with no special marking. In Schema Editor, select a schema, open the **Form** tab and press **Demo form** to try it.

The form page is `form.html`, built beside DataHarmonizer's `index.html` in `web/dist`:

- `form.html?schema=bail_options&form=bail_options` runs a template's form, from `dist-schemas/bail_options_schema.yaml.js`. This works with the page opened from disk. `&class=` picks a table and `&lang=` a language.
- `&menu=form_a,form_b` offers only those forms: with one, it opens straight away; with several and no `&form=`, the page asks which to fill in.
- On a page served by a web server, `?schema=` can also be the address of a schema file, such as `?schema=schemas/my_schema.yaml`.
- With nothing in the address, the page asks for a schema file.
- **Save as one page**, in the page's menu, saves the form with its schema in one HTML file that works offline, to share. The saved page opens on the form showing when it was saved, and keeps the same menu of forms.

Without any form settings, each slot of the class becomes a question, in rank order, grouped into sections by slot group. How a slot is asked follows its definition:

- **range is an enumeration**: by default, chips when its values fit on one row, otherwise DataHarmonizer's pulldown menu (searchable; multivalued slots take several choices). Values with their own help or hint are shown as an option list instead, so the help stays visible. The form setting `choices_as` changes this for the whole form (see "How menus show"). An enumeration's `is_a` hierarchy is shown indented.
- **multivalued text** (no menu): the chip editor.
- **integer, decimal, float, double**: a number box. `minimum_value` and `maximum_value` are checked.
- **date, datetime, time**: DataHarmonizer's calendar. `minimum_value` and `maximum_value` are checked, as in DataHarmonizer (including `{today}`).
- **DateRange**: two calendars, saved as an ISO 8601 interval `start/end`, for example `2026-01-01/2026-03-31`.
- **text with a pattern**: checked against the pattern. A `structured_pattern` syntax is shown as a hint.
- **any_of a type and a menu** (for example a date or text, or a missing-value code): the type's box, then "or" and the menu's values, as chips when they fit on one row, otherwise as a pulldown. The form setting `menu_beside_input: true` (on the Form tab, **Menus beside text boxes**) always puts a pulldown of the menu on the same line as the box.
- **any_of two or more menus** (for example a body product menu and a missing-value menu): one set of choices, with each menu's title as a heading over its values in a list or pulldown (headings can't be picked). The form setting `missing_values_apart: true` (on the Form tab, **Missing values apart**) shows a missing-value menu's codes apart from the content values, after "or", as chips when they fit on one row, otherwise as a pulldown (radio buttons with `choices_as: list`). Picking a code clears the content answers. A menu counts as a missing-value menu when its name says "null value" or "missing", such as NullValueMenu.
- `required` slots are marked * and counted while they are shown.

Answers are checked with DataHarmonizer's own Validator, so the form and the grid accept the same values.

To use date ranges, add this type to the schema:

```yaml
types:
  DateRange:
    name: DateRange
    typeof: string
    uri: xsd:string
    description: Two dates as an ISO 8601 interval, start/end.
    pattern: '^\d{4}-\d{2}-\d{2}/\d{4}-\d{2}-\d{2}$'
```

### The Form tab in Schema Editor

Select a schema on the Schema tab, then open the **Form** tab; the tab and the File menu's form items stay greyed until a schema is selected. Choose a form from the **Form** menu, or press **New form…** to start one for the table selected on the Class tab; it starts with one section per slot group. **Demo form** opens it in a new window.

The tab has two tiers of tables:

- **Questions and text** (top): each section's questions, text blocks and references, in order. A question's row holds its form-only settings: wording, UX input, the choice it is embedded after (**Embedded in question**, then **Embedded after choice** from that question's choices), Finished response label, help messages, required. Add a text block or reference by typing in the empty row at the end and setting its kind. Slots with no section are listed last and go under "More questions"; tick **Omit** to leave one off the form.
- **Form details** (second tier): the form's **Name** (its id in `extensions.forms`, as used in `form.html?form=…`; changing it renames the form), table, title, version and description (click it to edit), **Choices as**, **Randomize questions**, **Randomize choices** and **Menus beside text boxes**, and **Delete form**.
- **Sections** (second tier): every section of the form, which section each is part of, its type and description.
- **Question choices**, **Rules** and **Messages** (second tier): what relates to the row selected above, such as the selected question's choices, the rules that test or act on it, and the help or document messages it uses. Tick **Show all records** to see every record.

Click a column header, or a field's name in Form details, to see what it does. These fields and their help come from a small LinkML schema of the Form tab itself, `lib/form/form_editor.schema.yaml`.

**Checking a form.** The counter at the top right ("16 form problems") is kept up to date as you edit. Click it, or press the toolbar's **Validate**, to colour each problem's cell, as Validate does on data tabs; click the counter again to list the problems, and click one to go to its cell (the second tier switches to "Show all records" when it has to). With the Form tab showing, **Next Error** steps through them. Two kinds of check run:

- from the Form tab's schema: a required column left empty, a name that isn't a valid id (it starts with a letter or "_" and has no spaces), and a value that isn't on its column's menu;
- from the form engine: names that point at nothing in the form (a rule's Show, a condition's question, a help message), names used twice, and settings that can't apply.

**Keeping forms in step with the schema.** A form follows edits made on Schema Builder's other tabs. New fields and slot groups show up the next time the Form tab opens. Renaming a table, field, enumeration or menu value renames it everywhere the schema's forms use it: field settings, section placement, follows, rule conditions, rule targets and triggers, choice settings and translations. Deleting a field or menu value removes its own form settings; a rule that mentions it is left as it is, and Validate points it out. On the Form tab itself, questions are the table's fields: their name can't be changed or the row removed there (tick Omit to leave one off the form), and every name in a form must be unique.

Click a cell of wording, text, description or message content to edit it in a formatting editor. **Edit HTML** shows the source.

The Rules table has one row per condition. A rule's first row holds its name and its actions; the rows under it with no name are more conditions, and the rule holds when all of them do. A row named `or` starts an alternative: the rule also holds when all the conditions from there on do.

- **When**: a question (listed as its name and wording, by section), another rule, or a Finished response button.
- **Test**: equals or not equals (one or more of the question's values; "equals" with several values means any of them), answered or not answered, and for typed answers less than, at most, at least, greater than, matches or doesn't match. A rule holds or does not hold; a button is pressed or not.
- **Values**: picked from the question's own menu, or typed for a typed answer.
- **Set**, **Clear**, **Show**, **Hide**, **Enable**, **Disable**: what the rule does, picked from menus headed by section. Show also lists the messages: a message shows in its own style, set in the Messages table's **Shown as** column (advice, alert, info or document).

Rows keep the form's order: the Form tab's tables don't sort.

The form's problems (names that don't resolve) are counted at the top right of the tab; point at the count to read them. Everything is saved with the schema, under `extensions.forms`.

### How menus show

The form setting `choices_as` (on the Form tab, **Choices as**) picks how every menu question is shown:

- `chips_or_menu` (the default): chips when the values fit on one row, such as yes / no / maybe, otherwise a pulldown.
- `chips_or_list`: chips when the values fit on one row, otherwise radio buttons or checkboxes.
- `list`: radio buttons or checkboxes everywhere. Use it for a form that may be printed and filled in by hand, since a pulldown can't show its choices on paper.
- `menu`: pulldowns everywhere.

A question's own `widget` (chips, list or menu; the **UX input** column on the Form tab) overrides the setting. A typed answer's own menu, such as missing-value codes, follows the same setting.

### Form settings: extensions.forms

Everything that only a form needs lives in the schema's `extensions`, under `forms`, one entry per form variation. The schema's classes, slots and enumerations stay as they are, so the same schema still works in DataHarmonizer's grid. A schema can hold several variations, for example a short and a full version of a questionnaire.

```yaml
extensions:
  forms:
    tag: forms
    value:
      bail_options:              # the variation's name
        title: Bail Options
        version: '0.5'
        class: BailOptions       # the class whose slots are the questions
        description: <p>Shown above the first section.</p>
        status: [risk_level=high, risk_level=low]   # values shown as status chips at the top
        randomize_questions: true   # see "Randomized order" below
        randomize_choices: true
        choices_as: list            # how menus show; see "How menus show" below
        menu_beside_input: true     # a typed answer's menu as a pulldown on the box's line
        missing_values_apart: true  # missing-value codes after "or", apart from content values
        sections: [...]
        slots: {...}
        enums: {...}
        messages: {...}
        rules: [...]
        locales: {fr: {...}}     # translated parts of this variation
```

Text fields marked *html* below may hold simple HTML: paragraphs, line breaks, bold, italic, lists, links, tables and headings. Scripts and styles are dropped.

### Names used in sections, messages and rules

- `slot` names a question.
- `slot=value` names one menu value of a question (use the permissible value's text).
- `finished:slot` names a question's Finished response button.
- Section, text block, reference, message and rule names are the ones you give them. Every name must be unique within a form.

### Sections

```yaml
sections:
  - name: introduction
    title: Introduction
    section_type: content        # content, questionnaire, report or printable_form
    description: <p>html</p>
    items:
      - text: <p>A block of text (html).</p>
        name: intro_note         # optional; needed to show or hide it with a rule
        title: Optional heading
      - slot: accused_name       # a question (a bare slot name works too)
      - slot_group: charges      # every slot of a slot group not placed yet
      - reference:
          name: Criminal Code s. 515
          description: Judicial interim release (html)
          see_also: https://laws-lois.justice.gc.ca/eng/acts/c-46/section-515.html
    sections: [...]              # parts within the section
    parts_as_pages: true         # list the parts as cards, each opening as its own page
    submit_button: true          # a Submit button at the end of the section; or a label of your own
    initially: visible           # visible, hidden or disabled
```

A Submit button checks the whole form before it saves the answers (see "Submitting" above); the saved file has a `submitted` time. On the Form tab it is the **Submit button** column of the Sections table.

Questions in a questionnaire section are numbered. Slots of the class that no section places are added at the end under "More questions", unless the variation sets `unplaced: omit` or the slot's settings say `omit: true`.

### Question settings: slots

```yaml
slots:
  s1_relationship:
    prompt: <p>The question as asked on the form (html).</p>
    description: A hint under the question (defaults to the slot's description).
    placeholder: Shown in an empty box
    required: true               # on the form only
    initially: hidden            # visible, hidden or disabled
    follows: s1_ccd=yes          # a follow-up shown under that choice while it is chosen
    help: [m_relationship]       # message buttons beside the question
    widget: list                 # chips, list or menu (for menus); textarea or daterange
    multiline: true              # a text box of several lines
    finish_button: true          # a Finished response button; or a label of your own
    exclusive_values: [none]     # values that clear the question's other choices
    values:                      # settings for this slot's menu values only
      none: {label: <b>None</b> of the above}
```

Without `prompt`, the question shows the slot's title, with its description underneath.

### Menu value settings: enums

```yaml
enums:
  ChargeMenu:
    permissible_values:
      none_of_the_above:
        exclusive: true          # picking it clears the other choices; picking another clears it
        label: <p>None of the above</p>   # html label (defaults to the title, then the text)
        description: A hint under the choice in an option list (html)
        help: [m_none]
        initially: hidden
        selected: true           # chosen when the form opens
```

Mark an enumeration that is a scale, such as a Likert scale, as ordered, so that its values are never shuffled:

```yaml
enums:
  SatisfactionMenu:
    ordered: true
```

An enumeration with the annotation `ordinal`, `ordered` or `likert` set to true counts as ordered too.

A question where one answer must replace all the others, such as a list of checkboxes ending in "none of the above", is a multivalued slot with that value marked `exclusive`.

### Messages

```yaml
messages:
  m_relationship:
    type: help                   # help or document
    style: advice                # how a rule's show presents it: advice, alert, info or document
    title: Relationship
    description: <p>html</p>
```

A help message opens in the Messages panel. A document opens as a page over the form, with a button back to the form. A message's style defaults to `document` for a document and `info` for help.

### Rules

Rules show, hide, enable, disable, set and clear parts of the form, and give messages, from the answers. A rule's conditions are stored like a LinkML ClassRule's `preconditions`, so they could later share an editor with a schema's own rules; its actions are the form's own.

```yaml
rules:
  - name: r_young_person
    preconditions:
      slot_conditions:           # every slot listed must match
        age:
          none_of: [{minimum_value: 18}]         # less than 18
        s1_ccd: {equals_string: "yes"}           # a menu value is chosen
        s2_x: {none_of: [{equals_string: "no"}]} # not chosen
        s4_flags:                                # a multivalued slot
          has_member: {equals_string_in: [a, b]} # a or b among its answers
      form_conditions:           # form-only conditions
        r_other_rule: true       # another rule holds (false: does not hold)
        finished:s4_flags: true  # the Finished response button is pressed
    then:
      - show: [section_youth, s3_school, m_youth]  # m_youth: a message
      - set: [risk_level=high]
    triggers: [finished:s4_flags]  # optional, see below
```

- **Slot conditions**: `equals_string`, `equals_string_in` (any of the values), `has_member` (for a multivalued slot), `value_presence` (`PRESENT` answered, `ABSENT` not answered), `minimum_value`, `maximum_value`, `pattern` (a regular expression), `minimum_cardinality` and `maximum_cardinality` (number of answers), combined with `all_of`, `any_of` and `none_of`. Several conditions on one slot go under `all_of`.
- **Alternatives**: `any_of` directly under `preconditions` lists alternatives, each with its own `slot_conditions` and `form_conditions`; the rule holds when any of them does.
- **form_conditions**: a rule holds, a Finished response button is being pressed, or a section or text block is shown (`true`), or not (`false`).
- **Actions**: `show`, `hide`, `enable`, `disable` (sections, questions, values, text blocks, buttons), `set` and `clear` (menu values). Rules run in order and a later rule wins over an earlier one. Showing an item also shows the question and sections it sits in, but a follow-up question still needs its choice.
- **Messages**: `show` on a message gives it in its style: `advice`, `alert` and `info` in the Messages panel, `document` as a page. A rule without triggers gives its messages when it starts to hold. A rule with `triggers` gives them each time one of those items changes or is pressed while the rule applies. Name `finished:slot` as the trigger to react once the respondent has finished a pick-any question.
- Rules that set values other rules test are run again until nothing changes. If they never settle, the form lists a problem.
- **Older forms** may write conditions as `when` (with `match: all | any | none`), messages as `advice: [...]`, `alert: [...]` and so on, and an `else` branch. These still run, and the Form tab rewrites them in the form above: an `else` becomes a rule of its own, named with `_else`, that holds when the first does not.

### Randomized order

Two form settings vary the order respondents see, to even out order effects:

- `randomize_questions: true` shuffles the questions within each section. Text blocks and references keep their places, and follow-up questions stay under the choice they follow.
- `randomize_choices: true` shuffles the choices of each chip or option-list question. Exclusive choices, such as "None of the above", keep their places. An ordered scale is never shuffled: it is shown either as written or reversed. Long searchable menus and menus with nested values keep their order.

Each respondent gets one order for the whole time they fill in the form. **Save answers** records its `seed` in the file's `form` object, and **Open answers** brings the same order back. A form that doesn't shuffle always shows its questions in the order of its sections (or, with no sections, the table's slot groups and slot ranks), so nothing about order is saved for it. On the Form tab these are the **Randomize questions** and **Randomize choices** boxes, and **Ordered scale** on the Question choices table.

### Translations

When the schema has `extensions.locales`, a Language menu appears. The form uses the locale's slot and enumeration titles and descriptions, then the variation's own `locales.<language>` part for form text.

### Problems

Names that don't resolve, duplicate names and unknown actions are listed under **form problems** in the menu. The form still runs and skips what it can't resolve.
