# Setting up a form

How a DataHarmonizer schema's tables become forms, and how the Form tab lays them out. The forms are kept in the schema's `extensions.forms` and shown by form.html.

[TOC]

## Any schema works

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
- **any_of a type and a menu** (for example a date or text, or a missing-value code): the type's box, then "or" and the menu's values: as chips under the box when they fit on one row, otherwise as a pulldown on the box's line, as wide as its longest value. The form setting `menu_beside_input: true` (**Menus beside text boxes**, in Form details) always uses the pulldown beside the box, even where chips would fit.
- **any_of two or more menus** (for example a body product menu and a missing-value menu): one set of choices, with each menu's title as a heading over its values in a list or pulldown (headings can't be picked). The form setting `missing_values_apart: true` (on the Form tab, **Missing values apart**) shows a missing-value menu's codes apart from the content values, after "or", as chips when they fit on one row, otherwise as a pulldown (radio buttons with `choices_as: list`). Picking a code clears the content answers. A menu counts as a missing-value menu when its name says "null value" or "missing", such as NullValueMenu.
- `required` slots are marked * and counted while they are shown. A question the form itself marks required (the **Required** column on the Form tab) also has its wording tinted yellow, so it stands out. A form can also let a required slot go unanswered; see [Why a form can change Required](#why-a-form-can-change-required).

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

## The Form tab in Schema Editor

Select a schema on the Schema tab, then open the **Form** tab; the tab and the File menu's form items stay greyed until a schema is selected. Choose a form from the **Form** pulldown. The **Menu** button beside it has **Form details…** (in the Visual view; where the form's name is changed, among its other settings), **New form…**, **Delete form**, and at the bottom **Visual view** and **Tables view**; **New form…** starts one for the table selected on the Class tab; it starts with one section per slot group. **Demo form** opens it in a new window.

**Visual view** and **Tables view**, at the bottom of the Menu, switch between two views of the same form: the visual form editor (see below), and the tables. Both edit the same form at once, so you can switch at any time; the Form tab opens on the Visual view. In Visual, the bar also holds the visual editor's own controls (**Undo**, **Redo** and its problem count; there the editor is always in Edit mode with every part shown, faded where the rules hide it at the start, and **Demo form** is how to try the form).

In Tables, the tab has two tiers of tables:

- **Questions and text** (top): each section's questions, text blocks and references, in order. A question's row holds its form-only settings: wording, UX input, the choice it is embedded after (**Embedded in question**, then **Embedded after choice** from that question's choices), Finished response label, help messages, required. Add a text block or reference by typing in the empty row at the end and setting its kind. Slots with no section are listed last and go under "More questions"; tick **Omit** to leave one off the form. A question you omit keeps its place in its section, and a section whose questions are all omitted (with no text or parts of its own) is left off the form. A section that holds questions, text or parts can't be removed on the Form tab; set its **Initially** to hidden, or omit its questions, to keep it off the form. Renaming a section carries the new name to its questions, parts and rules. A question's **Section** follows its field's slot group: it sits in the section whose name or title is that slot group, and is locked on the Form tab. Change the slot group on the Fields tables in Schema Builder to move the question; a slot group with no section yet gets a new one at the end of the form.
- **Form details** (second tier): the form's own settings, as below.
- **Sections** (second tier): every section of the form, which section each is part of, its type and description.
- **Question choices**, **Rules** and **Messages** (second tier): what relates to the row selected above, such as the selected question's choices, the rules that test or act on it, and the help or document messages it uses. Tick **Show all records** to see every record.

**Form details** (a tab in Tables; in Visual, **Form details…** on the Menu opens it as a dialog) holds the form's **Table** (the schema class it collects), **Name** (its id in `extensions.forms`, as used in `form.html?form=…`; changing it renames the form), title, version and description (click it to edit), **Choices as**, **Randomize questions**, **Randomize choices**, **Menus beside text boxes** (on for a new form), **Missing values apart** and **Guidance icons** (a round **?** at the far right of each question whose slot has `comments` in the schema, DataHarmonizer's guidance; a click shows them, on the form and in the visual editor). Changes take effect as you make them; the dialog's **Close** (or Escape) closes it.

Click a column header, or a field's name in Form details, to see what it does. These fields and their help come from a small LinkML schema of the Form tab itself, `lib/form/form_editor.schema.yaml`.

**Checking a form.** The counter at the top right ("16 form problems") is kept up to date as you edit. Click it, or press the toolbar's **Validate**, to colour each problem's cell, as Validate does on data tabs; click the counter again to list the problems, and click one to go to its cell (or, for a part in a table that is switched off, to that part in the Visual view). With the Form tab showing, **Next Error** steps through them. Two kinds of check run:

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

## The visual form editor

The Form tab's **Visual** view is the visual form editor (`form_editor.html`, built beside `form.html` in `web/dist`). It edits the same form as the Form tab's tables, laid out as the form itself, and each edit goes into Schema Builder's schema straight away:

- **The form**, in the middle, drawn as respondents see it. In **Edit** mode a click selects a section, question, menu value, text block, reference, help icon or Finished response button. A second click (or a double click) on the form's title, or on a section's title, edits just the title, in a plain text box over it (Enter saves, Escape cancels). A second click on a question's hint, the description under its wording, edits that: it starts with the slot's description, and the form keeps its own description only where you change it (saved unchanged, or emptied, the question goes back to showing the slot's). A question with no description shows "Add a description" there in Edit mode. Elsewhere, a second click (or a double click) edits the wording right there on the form, in a larger box with the same formatting buttons as the Form tab's editor; **Save** or **Cancel** (Escape) closes it. Edit mode also puts controls on the form itself that **Try it** hides: at the far right of each question's line, after its help icons (which stay at the right, however long the wording), an **R** pill is yellow when the form requires an answer and grey when it doesn't (click it to switch), and after it a "no entry" sign omits the question: the form leaves it out, while in Edit mode it stays on the page, greyed, so it can still be edited (for a later version of the form, say). Click the sign again to put it back. Anything that refers to an omitted question (a rule's condition, action or trigger, the form's status) is listed as a form problem until the question is back or the reference is changed. **R** works apart from the red *, which in Edit mode marks what the schema requires: the form can require an optional field, or leave a field the schema requires unanswered. (The form stores `required` only where it differs from the schema.) A click on a menu value shown as a chip or option selects it, and nothing else: its side panel ticks **Selected at start** (picked when the form opens, for that question alone; the Questions table's **Selected at start**) and **Omit**. For a question that takes one answer, picking one value unpicks the others. A second click (or a double click) edits the value's label. A question whose menu is a pulldown still opens it in Edit mode: picking a value there selects that value in the side panel, to edit its label, help and rules (or omit it), and leaves the answer empty; in a pulldown that takes several answers, each value shows in the side panel as you pick it, while the pulldown stays open. Such a question keeps its **Selected at start** box in the side panel. The side panel shows only the settings that apply to a question's kind of answer: **UX input** for one with menu values, **Placeholder** and **Columns** (the box's width in characters; empty means 12 for numbers, dates and times, 18 for a date and time) for one with a box to type in, **Rows** for one typed text answer (empty means one line; more makes it a text area), **Finish button** for one that takes several answers, and **Selected at start** for one that takes several answers or is yes / no. To embed a question (show it after one answer to another question), drag it by its round grip **⠿**, at the far left of its header, or from the outline, onto that answer on the form; dropped on the pulldown box of a question whose menu is a pulldown, it asks which answer. Drag it onto its section to take it out again. Dropped anywhere else on the form, it stays where it was: questions are put in order in the outline. An embedded question shows right under its answer where the choices are a list, one to a line; under chips or a pulldown it shows below the question's answers. While you drag within about three rows of the top or bottom edge of the form, it scrolls slowly that way, a little faster the nearer the edge, so you can reach the answers of a long question or a section further on. To reorder questions, drag them in the outline on the left: drop a question on the upper or lower half of another question of its section there to move it before or after that one (or, for two questions embedded after the same answer, to change which comes first under it), and the form follows (the form's order need not match the schema's; a section's **Reset question order**, in its side panel, puts its questions back in the schema's order, leaving text blocks and references where they are). A box shows the answer or section a question would go into on the form, and a bar shows where it would go in the outline, with a label saying what the drop will do. In Edit mode, typing in a question's answer box (text or number) sets its **Placeholder**, the greyed example respondents see in the empty box: press Enter or click elsewhere to keep it. A question can't be embedded in itself or in one of its own follow-ups. The form's own links to a section (a part's card, **Back** and **Next**, the form's **Sections** menu on its left) still go to that section in Edit mode, and the section shows in the side panel. **Show all** draws every part, follow-up questions included, whatever the rules say; parts that the rules hide when the form opens are faded. **Try it** works the form as a respondent would, so you can check the rules.
- **The left panel** has three lists. **Outline**: the form itself (its own settings), then its sections with their questions, text and references. Drag a row to move it: a question within its section (before or after another question, text block or reference), a text block or reference anywhere (next to another row, in any section, or onto a section to go first in it), a section among its neighbours. **+ Text** and **+ Reference** add one after the selection. **+ Section** adds a section after the selected section (or after the section of the selected question or text), at the same level; with the form itself selected, it becomes the first section. A text block's, reference's or empty section's side panel has its **Remove** button. A question stays in its slot group's section, as on the Form tab; its "no entry" sign on the form leaves it off. **Rules**: every rule, with a line on what it does; **+ Rule** starts one. **Messages**: every message, grouped as info, advice, alert and document; **+ Message** makes one in the chosen style.
- **The form's own settings**: click the form's title (or the first line of the outline) for its title, version, description, **Choices as**, randomizing and the other Form details. Its name and table are set in **Form details…** on the Form tab's Menu.
- **The inspector**, on the right: the selection's settings (the Form tab's columns, but for its wording, which is edited on the form; a message's text, which isn't on the form, is edited here), the rules that test it or act on it, and its messages. A menu value's settings start with **Selected at start** (Yes or No, for its question alone; a tick switches it) and **Omit**, which leaves the value off that question's menu on the form (other questions that share the menu keep it; in Edit mode it stays, struck through; the Questions table lists it in **Omitted choices**). **Ordered scale** belongs to the whole enumeration, so it is set in the Tables view, not on a value. An embedded question's settings say where it sits in one read-only **Embedded after:** line, *question*:*choice*, where a click on either selects it; embed or move it by dragging it on the form. Rules read *When … Then …*, with **+ and** and **+ or** for more conditions; each Then line is one action (Set, Clear, Hide, Show, Disable or Enable), what it acts on, **Pick** and help, with **+ Add action** for more and × to remove one; **Triggers**, and **+ New rule** to start one; a rule picked from the Rules list shows on its own. Messages are linked in the **Messages** section (the one place for them; the settings above leave the help list out) with **Link to info/advice/alert/document**, whose list holds the form's messages as "id: title", grouped as info, advice, alert and document and alphabetical by title within each; they can also be made new in a style, edited, opened or unlinked.
- **Pick**: beside any field that names part of the form (a help message, a rule's When, Set, Show and so on), **Pick** takes the next part you click on the form or in the outline.

- **Edit wording…** shows in the side panel only for a part the form isn't drawing just then (one that Show all, turned off, leaves hidden); it edits the wording in a dialog.
- **Problems**: the counter on the bar holds the same checks as the Form tab's; click it to list them, and click one to select what it is about.

Renaming a section, text block, reference or message there carries the new name to its links and rules. **Undo** and **Redo** (Ctrl+Z, Ctrl+Shift+Z) step through the edits (switching view or form starts them over). Save the schema in Schema Builder to keep the edits. Opened on its own, as a page in `web/dist`, as `form_editor.html?schema=bail_options&form=bail_options` or with **Open schema…**, the editor's **Download schema** saves the schema YAML with the edited forms, leaving the rest of the file as it was.

## How menus show

The form setting `choices_as` (on the Form tab, **Choices as**) picks how every menu question is shown:

- `chips_or_menu` (the default): chips when the values fit on one row, such as yes / no / maybe, otherwise a pulldown.
- `chips_or_list`: chips when the values fit on one row, otherwise radio buttons or checkboxes.
- `list`: radio buttons or checkboxes everywhere. Use it for a form that may be printed and filled in by hand, since a pulldown can't show its choices on paper.
- `menu`: pulldowns everywhere.

A question's own `widget` (chips, list or menu; the **UX input** column on the Form tab) overrides the setting. A typed answer's own menu, such as missing-value codes, follows the same setting.

## Form settings: extensions.forms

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
        menu_beside_input: true     # a typed answer's menu always as a pulldown on the box's line
        missing_values_apart: true  # missing-value codes after "or", apart from content values
        sections: [...]
        slots: {...}
        enums: {...}
        messages: {...}
        rules: [...]
        locales: {fr: {...}}     # this variation's own text in other languages; see "Translating a form" 
```

Text fields marked *html* below may hold simple HTML: paragraphs, line breaks, bold, italic, lists, links, tables and headings. Scripts and styles are dropped.

## Names used in sections, messages and rules

- `slot` names a question.
- `slot=value` names one menu value of a question (use the permissible value's text).
- `finished:slot` names a question's Finished response button.
- Section, text block, reference, message and rule names are the ones you give them. Every name must be unique within a form.

## Sections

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

A Submit button checks the whole form before it saves the answers (see "Submitting" in the form's own Form Engine Help); the saved file has a `submitted` time. On the Form tab it is the **Submit button** column of the Sections table.

Questions in a questionnaire section are numbered. Slots of the class that no section places are added at the end under "More questions", unless the variation sets `unplaced: omit` or the slot's settings say `omit: true`.

## Section types

A section's type changes how it looks, not what it does. Every type can hold questions, text blocks, references and parts, and rules work the same way in all of them.

- **questionnaire** (the default): questions to answer. Its questions are numbered, and the menu shows it with a list icon.
- **content**: text to read, such as an introduction or instructions. Questions in it are not numbered, and the menu shows a page icon.
- **report**: a page of text blocks that rules show or hide by the answers, such as a summary. Nothing writes the summary by itself: you write each block, usually with `initially: hidden`, and give it a rule that shows it when the answers call for it. Questions are not numbered, and the layout is tighter, with no lines between items.
- **printable_form**: a page laid out for printing, such as a paper form to sign. Like a report, it is unnumbered and tightly laid out. Pair it with `choices_as: list` in the form settings so every menu prints as boxes to tick by pencil.

In Bail Options, the "Submissions Document" section is a report. Its blocks, such as "CONCERN: The accused is not ordinarily a resident of BC.", start hidden, and each has a rule that shows it when the matching answer is given.

## How rules work with sections

- A rule can `show`, `hide`, `enable` or `disable` a section, a part, a question, a menu value, a text block or a button, by its name.
- A section that starts hidden (`initially: hidden`) stays off the form and out of the menu until a rule shows it. A disabled section is shown greyed out, and nothing in it can be answered until a rule enables it.
- Showing an item also shows the sections and the question it sits in, so a rule that shows one report block makes its report section appear too.
- Questions that are hidden or disabled are not checked: a required question only needs an answer while it can be seen and answered.
- A section whose questions are all marked **Omit**, with nothing else in it, is left off the form.
- A rule can also test what is on screen: in `form_conditions`, a section or text block name with `true` holds while it is shown, and `false` while it is not.
- Rules run in order and a later rule wins, so put a general rule first and the exceptions after it.

## Question settings: slots

### Why a form can change Required

A schema's `required` usually describes complete data, as end users are expected to provide it. Not every form is filling in complete data. An administrator's form may need to move partly complete records along towards the finish line, record an override, or take in archaic data that never had some of the values the schema now asks for. So a form decides for itself which questions must be answered: its `required` setting overrides the slot's, either way. `required: true` requires an answer to an optional slot; `required: false` lets the form be submitted without an answer to a slot the schema requires. With no setting, the form follows the schema.

The form's setting only governs the form. The data it saves is still checked against the schema by DataHarmonizer's Validate, so a record that leaves a required field empty still shows as incomplete there, which is the point: the gap is recorded, not hidden.

In the visual form editor the red * shows what the schema requires and the yellow **Required** pill what this form requires; on the Form tab, the **Required** column starts as the field's own setting.

```yaml
slots:
  s1_relationship:
    prompt: <p>The question as asked on the form (html).</p>
    description: A hint under the question (defaults to the slot's description).
    placeholder: Shown in an empty box
    required: true               # the form requires an answer (false: it doesn't, even if the slot does)
    initially: hidden            # visible, hidden or disabled
    follows: s1_ccd=yes          # a follow-up shown under that choice while it is chosen
    help: [m_relationship]       # message buttons beside the question
    widget: list                 # chips, list or menu (for menus); daterange
    rows: 3                      # a typed text box's lines (empty: 1; more than 1: a text area)
    cols: 40                     # the box's width in characters (empty: 12 for numbers, dates, times; 18 for date-times)
    finish_button: true          # a Finished response button; or a label of your own
    exclusive_values: [none]     # values that clear the question's other choices
    values:                      # settings for this slot's menu values only
      none: {label: <b>None</b> of the above}
      no: {selected: true}       # picked when the form opens, for this question only
```

A menu can serve several questions (country of birth, country of residence and so on), so what a form picks at the start is kept with each question, under its `values`: the Questions table's **Selected at start** (`selected: true`). So is what it leaves off: **Omitted choices** (`omit: true`), which takes a value off that question's menu while the schema, and other questions, keep it. Settings under `enums` (below) apply to every question that uses the menu.

Without `prompt`, the question shows the slot's title, with its description underneath.

## Menu value settings: enums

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
```

A form changes how a menu's values are shown (their labels, descriptions and help, which are hidden at first, the order they are offered in) and which are picked when the form opens. It never changes the values themselves: an answer is saved as the menu value, as the schema defines it, whatever label the form shows for it. A menu's settings have no `selected`: what a form picks at the start is always the question's own.

Mark an enumeration that is a scale, such as a Likert scale, as ordered, so that its values are never shuffled:

```yaml
enums:
  SatisfactionMenu:
    ordered: true
```

An enumeration with the annotation `ordinal`, `ordered` or `likert` set to true counts as ordered too.

A question where one answer must replace all the others, such as a list of checkboxes ending in "none of the above", is a multivalued slot with that value marked `exclusive`.

## Messages

```yaml
messages:
  m_relationship:
    type: help                   # help or document
    style: advice                # how a rule's show presents it: advice, alert, info or document
    title: Relationship
    description: <p>html</p>
```

A help message opens in the Messages panel. A document opens as a page over the form, with a button back to the form. A message's style defaults to `document` for a document and `info` for help.

## Rules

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

## Randomized order

Two form settings vary the order respondents see, to even out order effects:

- `randomize_questions: true` shuffles the questions within each section. Text blocks and references keep their places, and embedded (follow-up) questions stay under the choice they follow, in the order you gave them; they are never shuffled.
- `randomize_choices: true` shuffles the choices of each chip or option-list question. Exclusive choices, such as "None of the above", keep their places. An ordered scale is never shuffled: it is shown either as written or reversed. Long searchable menus and menus with nested values keep their order.

Each respondent gets one order for the whole time they fill in the form. **Save answers** records its `seed` in the file's `form` object, and **Open answers** brings the same order back. A form that doesn't shuffle always shows its questions in the order of its sections (or, with no sections, the table's slot groups and slot ranks), so nothing about order is saved for it. On the Form tab these are the **Randomize questions** and **Randomize choices** boxes, and **Ordered scale** on the Question choices table.

## Translations

When the schema has `extensions.locales`, a Language menu appears. The form uses the locale's slot and enumeration titles and descriptions, then the variation's own `locales.<language>` part for form text. A section for a slot group, titled as the group in the schema's own language (or untitled), shows the group's translation: the locale's `slot_group` for the group's slots, or its grouping slot's title. Sections are still matched by the schema's own slot-group names, so a section's name, rules and `slot_group` items work in every language. A section the form titles in its own words keeps that wording unless its `locales.<language>` part translates it.

### Translating a form

The text a form adds to its schema (its title and description, section titles and descriptions, Submit labels, text blocks, references, question wording, hints, placeholders and Finished response labels, its own menu labels and hints, and messages) is translated on Schema Builder's **Translation** tab: pick **Forms** in **Show translations for**. Each row is one piece of a form's text, with the form as its Key, the part as its Sub-Key and the title of the section it sits in under Slot group (a section's own rows show the section that holds it), in a column per language the schema has. Translations made here go straight into the form, also while the Form tab's visual editor has it open. Plain text is typed in the cell; html (wording, descriptions, text blocks, messages; marked ✎) opens the html editor on a double click. With **Pivot by language**, each part has a row per language, and the Forms view has a column for each kind of text a form carries: **Title** (the form's, a section's, a text block's or a message's title, and a reference's name), **Wording** (a question's wording, a menu choice's label, a text block's text), **Description** (the explanation under a form, section, question, choice, reference or message), **Placeholder** (the hint in a question's empty answer box) and **Button** (a section's Submit label, a question's Finished response label). A cell is greyed where that part has no such text. The schema's own rows keep Title, Description, Comments and Examples, and **All** shows both sets.

What you type is kept in the form's own `locales.<language>` part, not in the schema's `extensions.locales`:

```yaml
locales:
  fr:
    title: Accueil
    parts:                       # sections, text blocks and references, by name
      introduction: {title: Présentation, description: <p>html</p>}
      intro_note: {text: <p>html</p>}
    slots:
      accused_name: {prompt: <p>html</p>, placeholder: ...}
    messages:
      m_relationship: {title: ..., description: <p>html</p>}
```

A text block needs a name to be translated (the Form tab gives new ones a name). Renaming a section, text block, reference or message on the Form tab carries its translations over; so does renaming a field or menu value in Schema Builder. Text the schema already holds (a field's title, a menu value's title) is translated with the schema's own rows.

## Saved answers

A form's **Save answers** writes DataHarmonizer's JSON data format, so the file also opens in DataHarmonizer on the same template: `schema`, `version`, `in_language`, `saved` (when the file was saved; DataHarmonizer's own JSON save stamps it too) and `container`, which holds the record under the schema's Container attribute for the form's class. Each answer is under its slot's name; menu answers are the permissible values' text. Beside them, a `form` object records how the answers were presented: the form's `name`, `title` and `version`, the random order's `seed` when the form shuffles, and `submitted` for a submit. DataHarmonizer ignores it. **Open answers** takes such a file, a Container object or a single record, as JSON or YAML.

The respondents' own help (Form Engine Help, in the form) speaks of tables, fields and picklists, and names DataHarmonizer and LinkML only in its Acknowledgements.

## Problems

Names that don't resolve, duplicate names and unknown actions are listed under **form problems** in the menu. The form still runs and skips what it can't resolve.
