# Bail Options form

The Bail Options in British Columbia questionnaire, as a LinkML schema whose
class `BailOptions` holds one slot per question, with the form's layout,
wording, messages and rules in `extensions.forms.bail_options`.

It was converted from the original site by way of an earlier Form template
(1-many tables, since replaced by Schema Editor's Form tab), whose data file
is `forms/bail_options.json` in ddooley/survey:

    python script/form_template_to_schema.py path/to/bail_options.json web/templates/bail_options --class BailOptions

Edit it in Schema Builder: load the schema, then use the Form tab, and its
Demo form button to try it. After `yarn build:web`,
`web/dist/form.html?schema=bail_options` runs it straight from disk. `lib/form/FORM_ENGINE_HELP.md`
describes the form settings.

The original site's logic refers to a few items it never defined (for
example `s3s_appearnotice`, `JIR_C2`, `s3qrecent`); the form lists them as
form problems and skips them.
