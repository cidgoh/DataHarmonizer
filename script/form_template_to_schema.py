#!/usr/bin/env python3
"""Convert a form made with DataHarmonizer's earlier Form template (1-many tables
Forms, Sections, Elements, Choices, Messages, Rules, RuleConditions,
RuleActions, saved as JSON; since replaced by Schema Editor's Form tab) into a LinkML schema whose class holds the form's questions,
with the form's layout, messages and rules in extensions.forms.

    python script/form_template_to_schema.py FORM.json OUT_FOLDER [--class NAME] [--form FORM_ID]

Writes OUT_FOLDER/schema.yaml and OUT_FOLDER/schema.json (the induced schema
DataHarmonizer loads). The Form template's tables map to the schema like this:

  Elements of type single / multiple  -> a slot each, with an enumeration of
                                         its Choices (multiple = multivalued)
  Elements of type text, textarea,
    number, date                      -> a slot each (string, integer/decimal, date)
  text_block / reference Elements     -> text and reference items of sections
  Choice IDs                          -> slot=value names (value: a short code
                                         made from the choice's text)
  "button" Choices                    -> the slot's finish_button; rules name
                                         them finished:slot
  exclusive Choices                   -> exclusive: true on the menu value
  parent_choice_id                    -> follows: slot=value
  Sections, Messages, Rules           -> extensions.forms.<form_id>
"""

import argparse
import html as htmllib
import json
import os
import re
import sys
from collections import OrderedDict, defaultdict

import yaml


# ---- text helpers ----------------------------------------------------------

def plain(text):
    """Plain text of an html field."""
    s = str(text or '')
    s = re.sub(r'<br\s*/?>|</p>|</li>|</div>', '\n', s, flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    s = htmllib.unescape(s)
    return re.sub(r'[ \t\r\f\v]+', ' ', re.sub(r'\n\s*', '\n', s)).strip()


def one_line(text, limit=None):
    s = re.sub(r'\s+', ' ', plain(text)).strip()
    if limit and len(s) > limit:
        cut = s[:limit].rsplit(' ', 1)[0]
        s = cut + '…'
    return s


def has_markup(text):
    """True when html has more than one plain paragraph."""
    s = str(text or '').strip()
    inner = re.sub(r'^<p>(.*)</p>$', r'\1', s, flags=re.S)
    return bool(re.search(r'<[a-z]', inner, flags=re.I))


def slug(text, limit=40):
    s = re.sub(r'[^a-z0-9]+', '_', plain(text).lower()).strip('_')
    if len(s) > limit:
        s = s[:limit].rsplit('_', 1)[0]
    return s


def camel(text):
    return ''.join(w[:1].upper() + w[1:] for w in re.split(r'[^A-Za-z0-9]+', text) if w)


def by_order(rows):
    def key(pair):
        i, r = pair
        o = r.get('order')
        return (float(o) if o not in (None, '') else float('inf'), i)
    return [r for _, r in sorted(enumerate(rows), key=key)]


def as_list(v):
    if v in (None, ''):
        return []
    if isinstance(v, list):
        return [str(x).strip() for x in v if str(x).strip()]
    return [x.strip() for x in re.split(r'[|;]', str(v)) if x.strip()]


def code(v):
    return re.sub(r'[\s-]+', '_', str(v or '').strip().lower())


# ---- conversion ------------------------------------------------------------

QUESTION_TYPES = {'single', 'multiple', 'text', 'textarea', 'number', 'date'}


def convert(data, form_id=None, class_name=None, choices_as='list'):
    c = data.get('container', data)
    forms = c.get('Forms', [])
    if not forms:
        sys.exit('This file has no Form rows.')
    form = next((f for f in forms if f['form_id'] == form_id), None) if form_id else forms[0]
    if not form:
        sys.exit(f'Form "{form_id}" is not in this file.')
    fid = form['form_id']
    mine = lambda tab: by_order([r for r in c.get(tab, []) if not r.get('form_id') or r['form_id'] == fid])
    sections = mine('Sections')
    elements = mine('Elements')
    choices = mine('Choices')
    messages = mine('Messages')
    rules = mine('Rules')
    conditions = mine('RuleConditions')
    actions = mine('RuleActions')

    cls = class_name or camel(fid)
    elem = {e['element_id']: e for e in elements}
    questions = [e for e in elements if code(e.get('element_type')) in QUESTION_TYPES]
    qids = {q['element_id'] for q in questions}
    section_title = {s['section_id']: s.get('title') or s['section_id'] for s in sections}

    # Menu values ------------------------------------------------------------
    choices_of = defaultdict(list)
    for ch in choices:
        choices_of[ch['element_id']].append(ch)
    name_of = {}        # old ID -> new name (slot, slot=value, finished:slot)
    finish = {}         # slot -> button label
    enums = OrderedDict()
    for q in questions:
        qid = q['element_id']
        name_of[qid] = qid
        opts = [ch for ch in choices_of.get(qid, []) if code(ch.get('choice_type')) != 'button']
        for b in [ch for ch in choices_of.get(qid, []) if code(ch.get('choice_type')) == 'button']:
            finish[qid] = b.get('value') or 'Finished response'
            name_of[b['choice_id']] = f'finished:{qid}'
        if not opts:
            continue
        enum_name = camel(qid) + 'Menu'
        pvs = OrderedDict()
        used = set()
        for ch in opts:
            desc = str(ch.get('description') or '')
            hidden = bool(re.match(r'^\s*\[hidden\]\s*', plain(desc), flags=re.I))
            desc = re.sub(r'^\s*\[hidden\]\s*', '', desc, flags=re.I)
            # Value code: a short choice text as it is (yes, no); otherwise a
            # choice ID written by an author (not c_12 or a generated IDA… ID);
            # otherwise a code from the choice's text.
            cid = ch['choice_id']
            authored = not re.match(r'^(c_\d+|ID[A-Z0-9]+(_\d+)?)$', cid)
            short = slug(desc)
            value = str(ch.get('value') or '') or (short if short and len(short) <= 20 else None) \
                or (cid if authored else short) or cid
            base, n = value, 2
            while value in used:
                value = f'{base}_{n}'
                n += 1
            used.add(value)
            pv = OrderedDict([('text', value), ('title', one_line(desc) or value)])
            if ch.get('term_id'):
                pv['meaning'] = ch['term_id']
            pvs[value] = pv
            over = OrderedDict()
            if has_markup(desc):
                over['label'] = desc
            if code(ch.get('choice_type')) == 'exclusive':
                over['exclusive'] = True
            if as_list(ch.get('help_message_ids')):
                over['help'] = as_list(ch.get('help_message_ids'))
            init = code(ch.get('initially'))
            if hidden:
                init = 'hidden'
            if init and init != 'visible':
                over['initially'] = init
            # Picked when the form opens: kept with the question (slots.<q>.values), not the menu.
            ch['_selected'] = str(ch.get('initially_selected')).lower() in ('true', 'yes', '1')
            name_of[ch['choice_id']] = f'{qid}={value}'
            ch['_value'] = value
            ch['_over'] = over
        enums[enum_name] = {'name': enum_name, 'title': one_line(q.get('description'), 80) or qid, 'permissible_values': pvs}
        q['_enum'] = enum_name

    for s in sections:
        name_of[s['section_id']] = s['section_id']
    for e in elements:
        name_of.setdefault(e['element_id'], e['element_id'])
    for m in messages:
        name_of[m['message_id']] = m['message_id']
    for r in rules:
        name_of[r['rule_id']] = r['rule_id']
    rename = lambda i: name_of.get(i, i)

    # Slots -------------------------------------------------------------------
    slots = OrderedDict()
    slot_spec = OrderedDict()
    enum_spec = OrderedDict()
    slot_names = []
    for rank, q in enumerate(questions, 1):
        qid = q['element_id']
        t = code(q.get('element_type'))
        slot = OrderedDict([('name', qid), ('title', one_line(q.get('description'), 100) or qid)])
        text = plain(q.get('description'))
        if text and text != slot['title']:
            slot['description'] = re.sub(r'\s+', ' ', text)
        if t in ('single', 'multiple'):
            slot['range'] = q.get('_enum') or 'string'
            if t == 'multiple':
                slot['multivalued'] = True
        elif t == 'number':
            slot['range'] = 'decimal'
        elif t == 'date':
            slot['range'] = 'date'
        else:
            slot['range'] = 'string'
        for k in ('minimum_value', 'maximum_value'):
            if q.get(k) not in (None, ''):
                slot[k] = q[k]
        if str(q.get('required')).lower() in ('true', 'yes', '1'):
            slot['required'] = True
        if q.get('term_id'):
            slot['slot_uri'] = q['term_id']
        sec = q.get('section_id')
        if sec in section_title:
            slot['slot_group'] = section_title[sec]
        slots[qid] = slot
        slot_names.append(qid)

        over = OrderedDict()
        # The question's own wording, where the slot title can't carry it.
        if has_markup(q.get('description')) or one_line(q.get('description')) != one_line(q.get('description'), 100):
            over['prompt'] = q.get('description')
        if q.get('parent_choice_id'):
            over['follows'] = rename(q['parent_choice_id'])
        init = code(q.get('initially'))
        if init and init != 'visible':
            over['initially'] = init
        if as_list(q.get('help_message_ids')):
            over['help'] = as_list(q.get('help_message_ids'))
        if q.get('placeholder'):
            over['placeholder'] = q['placeholder']
        if t == 'textarea':
            over['multiline'] = True
        if qid in finish:
            over['finish_button'] = True if finish[qid] == 'Finished response' else finish[qid]
        picks = OrderedDict((ch['_value'], {'selected': True}) for ch in choices_of.get(qid, []) if ch.get('_selected'))
        if picks:
            over['values'] = picks
        slot_spec[qid] = over
        pv_over = OrderedDict((ch['_value'], ch['_over']) for ch in choices_of.get(qid, []) if ch.get('_over'))
        if pv_over:
            enum_spec[q['_enum']] = {'permissible_values': pv_over}

    # Sections ----------------------------------------------------------------
    kids = defaultdict(list)
    top = []
    for s in sections:
        (kids[s['parent_section_id']] if s.get('parent_section_id') else top).append(s)
    items_of = defaultdict(list)
    for e in elements:
        if e.get('parent_choice_id'):
            continue   # follow-ups sit under their value
        items_of[e.get('section_id')].append(e)

    def section(s):
        out = OrderedDict([('name', s['section_id'])])
        if s.get('title'):
            out['title'] = s['title']
        st = code(s.get('section_type'))
        if st and st != 'questionnaire':
            out['section_type'] = st
        if s.get('description'):
            out['description'] = s['description']
        init = code(s.get('initially'))
        if init and init != 'visible':
            out['initially'] = init
        if str(s.get('parts_as_pages')).lower() in ('true', 'yes', '1'):
            out['parts_as_pages'] = True
        items = []
        for e in items_of.get(s['section_id'], []):
            t = code(e.get('element_type'))
            if t in QUESTION_TYPES:
                items.append(e['element_id'])
            elif t == 'reference':
                ref = OrderedDict([('name', e.get('name') or e['element_id'])])
                if e.get('description'):
                    ref['description'] = e['description']
                if e.get('see_also'):
                    ref['see_also'] = e['see_also']
                init = code(e.get('initially'))
                if init and init != 'visible':
                    ref['initially'] = init
                ref['id'] = e['element_id']
                items.append({'reference': ref})
            else:
                it = OrderedDict([('name', e['element_id'])])
                if e.get('name'):
                    it['title'] = e['name']
                it['text'] = e.get('description') or ''
                init = code(e.get('initially'))
                if init and init != 'visible':
                    it['initially'] = init
                if as_list(e.get('help_message_ids')):
                    it['help'] = as_list(e.get('help_message_ids'))
                items.append(it)
        if items:
            out['items'] = items
        if kids.get(s['section_id']):
            out['sections'] = [section(k) for k in by_order(kids[s['section_id']])]
        return out

    # Rules -------------------------------------------------------------------
    conds = defaultdict(list)
    for x in conditions:
        conds[x['rule_id']].append(x)
    acts = defaultdict(list)
    for x in actions:
        acts[x['rule_id']].append(x)
    rule_spec = []
    for r in rules:
        rid = r['rule_id']
        out = OrderedDict([('name', rid)])
        if r.get('description'):
            out['description'] = r['description']
        if code(r.get('match')) and code(r.get('match')) != 'all':
            out['match'] = code(r['match'])
        if as_list(r.get('trigger_ids')):
            out['triggers'] = [rename(t) for t in as_list(r['trigger_ids'])]
        when = []
        for x in conds.get(rid, []):
            op = code(x.get('operator')) or 'is_true'
            subj = rename(x['subject_id'])
            if op == 'is_true':
                when.append(subj)
            elif op == 'is_false':
                when.append(f'not {subj}')
            else:
                when.append(OrderedDict([('subject', subj), ('operator', op), ('value', x.get('value', ''))]))
        if when:
            out['when'] = when
        for branch in ('then', 'else'):
            lst = []
            for x in acts.get(rid, []):
                if (code(x.get('branch')) or 'then') != branch:
                    continue
                lst.append({code(x['action']): [rename(t) for t in as_list(x.get('target_ids'))]})
            if lst:
                out[branch] = lst
        rule_spec.append(out)

    msg_spec = OrderedDict()
    for m in messages:
        mm = OrderedDict([('type', code(m.get('message_type')) or 'help')])
        if m.get('title'):
            mm['title'] = m['title']
        mm['description'] = m.get('description') or ''
        msg_spec[m['message_id']] = mm

    variation = OrderedDict()
    variation['title'] = form.get('title') or fid
    if form.get('version'):
        variation['version'] = str(form['version'])
    variation['class'] = cls
    # The Form template's forms showed radio buttons and checkboxes, which also print.
    if choices_as:
        variation['choices_as'] = choices_as
    if form.get('description'):
        variation['description'] = form['description']
    if as_list(form.get('status_choice_ids')):
        variation['status'] = [rename(x) for x in as_list(form['status_choice_ids'])]
    variation['sections'] = [section(s) for s in by_order(top)]
    variation['slots'] = OrderedDict((k, v) for k, v in slot_spec.items() if v)
    if enum_spec:
        variation['enums'] = enum_spec
    variation['messages'] = msg_spec
    variation['rules'] = rule_spec

    schema_id = f'https://example.com/{fid}'
    schema = OrderedDict()
    schema['id'] = schema_id
    schema['name'] = fid
    schema['title'] = form.get('title') or fid
    schema['description'] = one_line(form.get('description')) or f'Questions of the {fid} form.'
    schema['version'] = str(form.get('version') or '1.0.0')
    if form.get('in_language'):
        schema['in_language'] = form['in_language']
    schema['imports'] = ['linkml:types']
    schema['prefixes'] = {'linkml': 'https://w3id.org/linkml/', fid: schema_id + '/'}
    schema['default_prefix'] = fid
    schema['default_range'] = 'string'
    schema['classes'] = OrderedDict([
        (cls, OrderedDict([('name', cls), ('title', form.get('title') or cls),
                           ('description', f'One completed {form.get("title") or fid} form.'), ('slots', slot_names),
                           ('slot_usage', OrderedDict((n, {'rank': i}) for i, n in enumerate(slot_names, 1)))])),
        ('Container', OrderedDict([('name', 'Container'), ('tree_root', True), ('attributes', {
            # Named as the class, as Schema Builder names Container attributes.
            cls: {'name': cls, 'range': cls, 'multivalued': True, 'inlined_as_list': True}})])),
    ])
    schema['slots'] = slots
    schema['enums'] = enums
    schema['extensions'] = {'forms': {'tag': 'forms', 'value': {fid: variation}}}
    return schema


# ---- output ------------------------------------------------------------------

def plain_dict(o):
    if isinstance(o, dict):
        return {k: plain_dict(v) for k, v in o.items()}
    if isinstance(o, list):
        return [plain_dict(v) for v in o]
    return o


class Dumper(yaml.SafeDumper):
    pass


def _str(dumper, s):
    style = '|' if '\n' in s else None
    return dumper.represent_scalar('tag:yaml.org,2002:str', s, style=style)


Dumper.add_representer(str, _str)
Dumper.add_representer(OrderedDict, lambda d, o: d.represent_dict(o.items()))


def write(schema, folder):
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, 'schema.yaml'), 'w') as fh:
        yaml.dump(schema, fh, Dumper=Dumper, sort_keys=False, allow_unicode=True, width=1000)
    # schema.json: classes induced as DataHarmonizer expects.
    from linkml_runtime.utils.schemaview import SchemaView
    from linkml_runtime.dumpers import JSONDumper
    view = SchemaView(yaml.dump(plain_dict(schema), Dumper=Dumper, sort_keys=False, allow_unicode=True))
    view.merge_imports()
    for name in list(view.all_classes()):
        if view.class_slots(name):
            view.add_class(view.induced_class(name))
    s = view.all_schema()[0]
    ordered = OrderedDict()
    for key in ['id', 'name', 'title', 'description', 'version', 'in_language', 'default_prefix', 'imports',
                'prefixes', 'classes', 'slots', 'enums', 'types', 'settings', 'extensions']:
        if getattr(s, key, None) not in (None, [], {}):
            ordered[key] = getattr(s, key)
    JSONDumper().dump(ordered, os.path.join(folder, 'schema.json'))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('form_json')
    ap.add_argument('out_folder')
    ap.add_argument('--class', dest='class_name')
    ap.add_argument('--form', dest='form_id')
    ap.add_argument('--choices-as', dest='choices_as', default='list',
                    help='how the form shows menus: list (default), chips_or_list, chips_or_menu or menu')
    a = ap.parse_args()
    with open(a.form_json) as fh:
        data = json.load(fh)
    schema = convert(data, a.form_id, a.class_name, a.choices_as)
    write(schema, a.out_folder)
    print(f'Wrote {a.out_folder}/schema.yaml and schema.json: {len(schema["slots"])} slots, '
          f'{len(schema["enums"])} enumerations.')


if __name__ == '__main__':
    main()
