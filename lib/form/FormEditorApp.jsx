// The visual form editor (web/form_editor.html, built to
// web/dist/form_editor.html). The form is shown as the form page draws it,
// with an outline of its sections on the left and, on the right, the settings,
// rules and messages of whatever part of the form is selected.
//
//   Edit mode: a click on the form selects a section, question, menu value,
//     text block, reference, help icon or Finished response button. A second
//     click (or a double click) edits its wording right there on the form, in
//     a larger box with the Form tab's formatting buttons. Every element is shown, whatever the rules say,
//     unless "Show all" is off; elements the rules hide at the start are faded.
//   Try it: the form works as respondents see it, so rules can be tried out.
//
// Edits go to the same tables as Schema Editor's Form tab (formTables.js) and
// are written back with tablesToVariation(), so both editors make the same
// extensions.forms.<form name>. Pickers list what a field can link to, and
// "Pick" takes the next element clicked on the form, as the old Xopus editor
// did with its id tags.

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import FormPage, { scrollToElement } from './FormApp.jsx';
import { Html } from './html.jsx';
import { buildFormModel, formVariations, formClasses } from './model.js';
import { evaluate, emptyResponses } from './engine.js';
import { tableFields } from './editorSchema.js';
import { ruleGroups } from './formTables.js';
import { reconcileGroups } from './formSync.js';
import { openHtmlEditor, mountHtmlEditor } from './htmlEditor.js';
import {
  tablesToForm, withForm, yamlWithForm, locate, setCell, linkId, addText, addSection,
  removeItem, renameId, canEmbed, embed, toggleDefault, toggleOmitChoice, resetQuestionOrder, canDropInOutline, dropInOutline, addMessage, removeMessage, addRule, addCondition, removeCondition,
  removeRule, rulesFor, messagesFor, messageUses, pickerMenus, conditionTests,
  RULE_ACTIONS, ids, joinIds, elementIdFrom, labelOf, formToTables, canPlace, placeItem, formProblems, FORM_ID, ruleId,
  removeSection, sectionIsEmpty, messageOptions, MESSAGE_STYLE_ORDER, messageStyle,
} from './formEdit.js';
import YAML from 'yaml';
import { Markdown } from './markdown.jsx';
import setupHelp from './FORM_SETUP_HELP.md?raw';

const KIND_LABEL = {
  section: 'Section', question: 'Question', text: 'Text block', reference: 'Reference',
  choice: 'Menu value', button: 'Finished response button', message: 'Message',
  form: 'Form', rule: 'Rule',
};
// Settings toggled on the form itself in Edit mode, so the inspector leaves
// them out: a question's Required pill, and its Selected at start (click a
// value on the form to have it picked when the form opens).
const ON_FORM = new Set(['required', 'selected', 'omit']);
const QUESTION_ONLY = new Set(['description', 'required', 'selected', 'omit_choices', 'widget', 'follows', 'follows_value', 'finish_button', 'placeholder', 'rows', 'cols', 'omit']);
const ACTION_LABEL = { set: 'Set', clear: 'Clear', show: 'Show', hide: 'Hide', enable: 'Enable', disable: 'Disable' };

const formsOf = (schema) => {
  const ext = schema?.extensions?.forms;
  if (!ext || typeof ext !== 'object') return {};
  return ('value' in ext ? ext.value : ext) ?? {};
};

const attr = (s) => String(s).replace(/["\\]/g, '\\$&');

function download(text, fileName, type = 'text/yaml') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * The editor. schema: a LinkML schema with induced class attributes; text:
 * its YAML (kept as is on download, but for the forms); initial: { variation };
 * embedded: the editor is the Form tab's Visual view, inside Schema Builder:
 *   it edits the one form it was given, with no form menu, saving or help of
 *   its own (the Form tab has those), and onChange(name, form) hands each
 *   edit straight back. remote: { onState(state), subscribe(fn) }: there the
 *   Form tab's bar holds the editor's controls (Undo, Redo, problems), so
 *   the editor has no bar of its own; it stays in Edit mode with every part
 *   shown (Demo form is how the form is tried).
 */
export default function FormEditor({ schema: schema0, text, initial = {}, onChange, onOpenSchema, fileName, embedded = false, remote = null }) {
  const [schema, setSchema] = useState(schema0);
  const variations = formVariations(schema);
  const [variation, setVariation] = useState(() => {
    const v = initial.variation;
    return v && variations.some((x) => x.name === v) ? v : variations[0]?.name ?? null;
  });
  const edited = useRef({}); // form name -> the form as last edited
  const [dirty, setDirty] = useState(false);
  const [savedNote, setSavedNote] = useState('');

  const onForm = useCallback((name, form, changed) => {
    edited.current[name] = form;
    if (changed) {
      setDirty(true);
      setSavedNote('');
      onChange?.(name, structuredClone(form));
    }
  }, [onChange]);

  const withEdits = useCallback(() => {
    let s = schema;
    for (const [n, f] of Object.entries(edited.current)) s = withForm(s, n, f);
    return s;
  }, [schema]);

  const switchTo = (name) => {
    setSchema(withEdits());
    edited.current = { ...edited.current };
    setVariation(name);
  };

  const startForm = (cls) => {
    let sections = [];
    try {
      const m = buildFormModel(schema, { className: cls });
      sections = m.topSections.map((s) => ({ name: s.id, title: s.title, items: s.items.map((i) => i.id) }));
    } catch { sections = []; }
    const names = new Set(Object.keys(formsOf(schema)));
    let name = `${cls}_form`;
    for (let n = 2; names.has(name); n++) name = `${cls}_form_${n}`;
    // New forms put a typed answer's menu (a missing-value code) beside its box.
    const form = { title: schema.classes[cls]?.title || cls, class: cls, sections, menu_beside_input: true };
    edited.current[name] = form;
    setSchema(withForm(withEdits(), name, form));
    setVariation(name);
    setDirty(true);
  };

  const saveYaml = () => {
    let out;
    if (text) {
      out = text;
      for (const [n, f] of Object.entries(edited.current)) out = yamlWithForm(out, n, f);
    } else {
      out = YAML.stringify(withEdits(), { lineWidth: 0 });
    }
    download(out, fileName || `${schema.name || 'schema'}.yaml`);
    setDirty(false);
    setSavedNote('Downloaded the schema.');
  };

  if (!variation) {
    const classes = formClasses(schema);
    return (
      <div className="fe-empty">
        <h1>Form editor</h1>
        <p>This schema has no form yet. Start one from a table:</p>
        <ul>{classes.map((c) => <li key={c.name}><button className="btn" onClick={() => startForm(c.name)}>{c.title}</button></li>)}</ul>
        {onOpenSchema && <OpenButton onFile={onOpenSchema} />}
      </div>
    );
  }

  return (
    <VariationEditor
      key={variation}
      schema={schema}
      variation={variation}
      variations={variations}
      onSwitch={switchTo}
      onForm={onForm}
      embedded={embedded}
      remote={remote}
      bar={embedded ? null : (
        <>
          {savedNote && <span className="fe-note">{savedNote}</span>}
          <button className="btn primary" onClick={saveYaml} title="Download the schema YAML with the edited forms">Download schema</button>
          {dirty && <span className="fe-dirty" title="There are edits not yet saved">Unsaved</span>}
          {onOpenSchema && <OpenButton onFile={onOpenSchema} />}
        </>
      )}
    />
  );
}

function OpenButton({ onFile }) {
  const ref = useRef(null);
  return (
    <>
      <button className="btn" onClick={() => ref.current?.click()}>Open schema…</button>
      <input ref={ref} type="file" accept=".yaml,.yml,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    </>
  );
}

function VariationEditor({ schema, variation, variations, onSwitch, onForm, bar, embedded, remote }) {
  const stored = formsOf(schema)[variation] ?? {};
  const className = stored.class && schema.classes?.[stored.class] ? stored.class : formClasses(schema)[0]?.name;
  // Questions sit in their slot group's section, as on the Form tab.
  const base = useMemo(() => reconcileGroups(stored, schema, className), [stored, schema, className]);
  const [hist, setHist] = useState(() => ({ past: [], now: formToTables(base, schema, className), future: [] }));
  const tables = hist.now;
  const apply = useCallback((fn) => setHist((h) => {
    const next = typeof fn === 'function' ? fn(h.now) : fn;
    if (!next || next === h.now) return h;
    return { past: [...h.past.slice(-200), h.now], now: next, future: [] };
  }), []);
  const undo = () => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h));
  const redo = () => setHist((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h));

  const form = useMemo(() => tablesToForm(tables, base, schema, className), [tables, base, schema, className]);
  const first = useRef(true);
  useEffect(() => {
    onForm(variation, form, !first.current);
    first.current = false;
  }, [form, variation, onForm]);
  const preview = useMemo(() => withForm(schema, variation, form), [schema, variation, form]);
  // In Edit mode the form shows omitted questions too (greyed), so they can
  // still be edited; Try it shows the form as it is.
  const omittedIds = useMemo(() => (tables.items ?? [])
    .filter((r) => (r.kind || 'question') === 'question' && (r.omit === true || r.omit === 'true')).map((r) => r.name), [tables]);
  // The same for a question's omitted menu values (question=value ids).
  const omittedChoiceIds = useMemo(() => (tables.items ?? [])
    .filter((r) => (r.kind || 'question') === 'question' && r.omit_choices)
    .flatMap((r) => ids(r.omit_choices).map((v) => `${r.name}=${v}`)), [tables]);
  const editPreview = useMemo(() => {
    if (!omittedIds.length && !omittedChoiceIds.length) return preview;
    const f = structuredClone(form);
    for (const q of omittedIds) if (f.slots?.[q]) delete f.slots[q].omit;
    for (const o of Object.values(f.slots ?? {})) {
      for (const v of Object.values(o?.values ?? {})) if (v && typeof v === 'object') delete v.omit;
    }
    return withForm(schema, variation, f);
  }, [preview, omittedIds, omittedChoiceIds, form, schema, variation]);
  const model = useMemo(() => {
    try { return buildFormModel(preview, { variation }); } catch (e) { return { error: e.message, problems: [{ level: 'error', text: e.message }] }; }
  }, [preview, variation]);
  const menus = useMemo(() => pickerMenus(tables, schema, className), [tables, schema, className]);

  const [mode, setMode] = useState('edit');
  const [showAll, setShowAll] = useState(true);
  const [sel, setSel] = useState(null);
  const [picking, setPicking] = useState(null); // { label, apply(id) }
  const [showProblems, setShowProblems] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const scrollOnSelect = useRef(false);
  const canvasRef = useRef(null);
  const loc = useMemo(() => locate(tables, schema, className, sel), [tables, schema, className, sel]);

  const select = (id, { scroll = true } = {}) => {
    scrollOnSelect.current = scroll;
    setSel(id);
  };
  useEffect(() => {
    if (!scrollOnSelect.current || !sel || !canvasRef.current) return;
    scrollOnSelect.current = false;
    const q = `[data-element="${attr(sel)}"], [id="c-${attr(sel)}"], [id="section-${attr(sel)}"], [data-edit-id="${attr(sel)}"]`;
    const el = canvasRef.current.querySelector(q);
    // A section shows from its top (its middle can be pages down); anything else is centred.
    if (el) scrollToElement(el, el.matches?.('section[id^="section-"]') ? 'start' : 'center');
  }, [sel]);

  // Keys: undo, redo, Escape.
  useEffect(() => {
    const onKey = (e) => {
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
      if (e.key === 'Escape') { setPicking(null); return; }
      if (inField || !(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      if (e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Html is edited on the form itself, over the element it belongs to, when
  // that element is showing; else in a dialog.
  const [inline, setInline] = useState(null); // { id, table, index, field, title, html, part }
  const mainHtmlField = (l) => (l.table === 'values' ? 'label' : 'content');
  // A question's description: the slot's, unless the form has its own.
  const slotDescription = (id) => schema?.classes?.[className]?.attributes?.[id]?.description ?? '';
  const editHtml = async (table, index, field, title, id = null, part = null) => {
    const r = table === 'details' ? tables.details : tables[table]?.[index];
    if (!r) return;
    const el = id && findOnCanvas(canvasRef.current, id);
    if (el) {
      if (inline?.id === id && inline.field === field) return; // already open
      // The text the form shows: a question with no wording of its own shows
      // its field's title, and with no description of its own, the slot's.
      const fallback = table === 'items' && field === 'content' ? r.title
        : table === 'items' && field === 'description' ? textAsHtml(slotDescription(r.name)) : '';
      setInline({ id, table, index, field, title, html: r[field] || fallback || '', part });
      return;
    }
    const html = await openHtmlEditor({ title, html: r[field] ?? '' });
    if (html !== null) apply((t) => setCell(t, table, index, field, html));
  };
  // A section's title is plain text: a click on it, once the section is
  // selected, edits just the title in a text box over it.
  const [titleEdit, setTitleEdit] = useState(null); // { id, index }
  useEffect(() => { setInline(null); setTitleEdit(null); }, [mode, variation]);
  const onSectionTitle = (e, id) => {
    if (!e.target?.closest?.('.section-title')) return false;
    const l = locate(tables, schema, className, id);
    if (l?.kind !== 'section') return false;
    setInline(null);
    setTitleEdit({ id, index: l.index });
    return true;
  };
  const editMain = (l) => {
    if (!l || l.kind === 'button') return;
    // The form's title is plain text too, edited in a text box over it.
    if (l.kind === 'form') {
      setInline(null);
      setTitleEdit({ id: FORM_ID, form: true });
      return;
    }
    editHtml(l.table, l.index, mainHtmlField(l), `${KIND_LABEL[l.kind]} ${l.id}`, l.id);
  };
  // A click on a question's hint (its description) edits that instead of the wording.
  const onHint = (e, id) => {
    if (!e.target?.closest?.('.hint')) return false;
    const l = locate(tables, schema, className, id);
    if (l?.kind !== 'question') return false;
    setTitleEdit(null);
    editHtml('items', l.index, 'description', `Description of ${id}`, id, '.hint');
    return true;
  };
  // Saved as the form's own description only where it differs from the slot's.
  const saveText = (t, { table, index, field }, html) => {
    if (table === 'items' && field === 'description') {
      const words = (h) => plainText(h).replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      const own = plainText(html) && words(html) !== String(slotDescription(t.items?.[index]?.name)).replace(/\s+/g, ' ').trim() ? html : '';
      return setCell(t, table, index, field, own);
    }
    return setCell(t, table, index, field, html);
  };

  // Clicks on the form in edit mode select (or pick) instead of answering.
  const editing = mode === 'edit' || !!picking;
  // The form's own edit controls (the Required toggle) take their clicks.
  const isTool = (e) => !!e.target?.closest?.('[data-edit-tool]');
  // The form's own links to a section (a part's card, Back and Next) still
  // go to that section in Edit mode, which then shows in the side panel.
  const navTo = (e) => e.target?.closest?.('[data-edit-nav]')?.getAttribute('data-edit-nav') ?? null;
  // A question's pulldown still opens in Edit mode: a pick from it selects that value (editPick).
  // So does a typed answer's box, where what is typed becomes its placeholder.
  const inMenu = (e) => !!e.target?.closest?.('[data-edit-menu], [data-edit-placeholder]');
  const onDown = (e) => {
    if (!editing || isTool(e) || navTo(e) || (inMenu(e) && !picking) || !elementIdFrom(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onClick = (e) => {
    if (!editing || (isTool(e) && !picking)) return;
    if (inMenu(e) && !picking && mode === 'edit') {
      // Typing a placeholder: show the question's settings, Placeholder among them.
      const box = e.target.closest('[data-edit-placeholder]');
      if (box) select(box.getAttribute('data-edit-placeholder'), { scroll: false });
      return;
    }
    const nav = navTo(e);
    if (nav) {
      if (picking) {
        e.preventDefault();
        e.stopPropagation();
        picking.apply(nav);
        setPicking(null);
      } else select(nav, { scroll: false });
      return;
    }
    const id = elementIdFrom(e.target);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    if (picking) {
      picking.apply(id);
      setPicking(null);
      return;
    }
    // A first click selects (a menu value too: Selected at start and Omit
    // are set in the side panel); a second click edits.
    if (id === sel && mode === 'edit') {
      // A second click edits: a section's title alone, a question's description, else the wording.
      if (!onSectionTitle(e, id) && !onHint(e, id)) editMain(locate(tables, schema, className, id));
    } else select(id, { scroll: false });
  };
  const onDouble = (e) => {
    if (mode !== 'edit' || picking || isTool(e) || navTo(e) || inMenu(e)) return;
    const id = elementIdFrom(e.target);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    select(id, { scroll: false });
    if (!onSectionTitle(e, id) && !onHint(e, id)) editMain(locate(tables, schema, className, id));
  };

  // Faded: what the rules hide when the form opens. Outlined: the selection.
  const css = useMemo(() => {
    const out = [];
    if (sel) {
      const s = attr(sel);
      out.push(`.fe-canvas [data-element="${s}"], .fe-canvas [id="c-${s}"], .fe-canvas [id="section-${s}"], .fe-canvas [data-edit-id="${s}"] { outline: 2px solid var(--fe-accent); outline-offset: 2px; border-radius: 4px; }`);
    }
    if (mode === 'edit' && omittedIds.length) {
      const sel = omittedIds.map(attr).map((id) => `.fe-canvas [data-element="${id}"]`);
      out.push(`${sel.join(', ')} { background: repeating-linear-gradient(135deg, #e6e7eb 0 8px, #eff0f3 8px 16px); border-radius: 6px; }`);
      // One fixed grey (not transparency), so nesting doesn't make it fainter.
      const parts = sel.flatMap((x) => [`${x} > .answer`, `${x} > .prompt > .html`, `${x} > .prompt > .qnum`, `${x} > .hint`]);
      out.push(`${parts.join(', ')} { filter: grayscale(1); }`);
      out.push(`${parts.join(', ')} { color: #8a8f9c !important; }`); // inherited by what's inside
    }
    if (mode === 'edit' && omittedChoiceIds.length) {
      // An omitted menu value: struck through and grey, still clickable to edit.
      const sel = omittedChoiceIds.map(attr).map((id) => `.fe-canvas [id="c-${id}"]`);
      out.push(`${sel.join(', ')} { filter: grayscale(1); opacity: 0.55; text-decoration: line-through; }`);
    }
    if (mode === 'edit' && showAll && model.items instanceof Map) {
      let start;
      try { start = evaluate(model, emptyResponses(model)); } catch { start = null; }
      if (start) {
        const hidden = [...model.items.keys()].filter((id) => !start.shown(id)).map(attr);
        if (hidden.length) {
          // Faded in one fixed grey, not transparency: a hidden question inside a
          // hidden section is no fainter than the section.
          // Only an element's own words and answers, never what is embedded in
          // it or the edit controls (R, omit).
          const els = hidden.flatMap((id) => {
            const q = `.fe-canvas [data-element="${id}"]`;
            const s = `.fe-canvas [id="section-${id}"]`;
            return [`${q} > .prompt > .html`, `${q} > .prompt > .qnum`, `${q} > .hint`, `${q} > .answer`, `${q}.element:not(.question)`,
              `${s} > .section-title`, `${s} > .section-text`, `.fe-canvas [id="c-${id}"]`];
          });
          out.push(`${els.join(',\n')} { filter: grayscale(1); }`);
          out.push(`${els.join(',\n')} { color: #8a8f9c !important; }`); // inherited by what's inside
        }
      }
    }
    return out.join('\n');
  }, [sel, mode, showAll, model, omittedIds, omittedChoiceIds]);

  const startPick = (label, fn) => setPicking({ label, apply: fn });
  // Dragging a question (by its grip, or from the outline) onto a choice of
  // another question embeds it after that choice; onto a question whose menu
  // is a pulldown, a small menu asks which choice; onto its section, out of
  // any question.
  const dragging = useRef(null);
  const [dropAt, setDropAt] = useState(null); // where a dragged question would go: { kind, id, box, label }
  const [chooser, setChooser] = useState(null); // { q, target, x, y }
  // Where a drop would go, as { kind, id, ... }: kind 'choice' embeds after
  // that answer, 'question' asks which answer of a pulldown question,
  // 'before' / 'after' places the question next to another one, 'section'
  // takes it out of any question.
  const dropTarget = (e) => {
    const q = dragging.current;
    if (!q) return null;
    const choice = e.target?.closest?.('.choice[id^="c-"], .option-hit[id^="c-"]');
    if (choice) {
      const id = choice.id.slice(2);
      const eq = id.indexOf('=');
      const target = id.slice(0, eq);
      return canEmbed(tables, q, target, menus) ? { kind: 'choice', id, target, value: id.slice(eq + 1), el: choice } : null;
    }
    const el = e.target?.closest?.('.element.question[data-element]');
    if (el) {
      const target = el.getAttribute('data-element');
      if (target === q) return null;
      // Over the question's own pulldown box: embed, asking which answer.
      // Anywhere else on the question, before or after it.
      const box = e.target?.closest?.('.editor-field.kind-select, .editor-field.kind-multi');
      const overPulldown = box && box.closest('.element.question[data-element]') === el;
      if (overPulldown && canEmbed(tables, q, target, menus)) return { kind: 'question', id: target, target, el: box };
      // Else before or after it, by which half of it the pointer is over.
      const r = el.getBoundingClientRect();
      const where = (e.clientY ?? 0) < r.top + r.height / 2 ? 'before' : 'after';
      return canPlace(tables, q, target, menus) ? { kind: where, id: target, target, el } : null;
    }
    const sec = e.target?.closest?.('section[id^="section-"]');
    const row = tables.items.find((r) => r.name === q);
    if (sec && row?.follows) return { kind: 'section', id: sec.id.slice('section-'.length), el: sec };
    return null;
  };
  // What the drag shows: a bar where the question would go, or an outline
  // round the answer or section it would go into, with a label.
  const dropMark = (t) => {
    const c = canvasRef.current;
    if (!c || !t?.el) return null;
    const cr = c.getBoundingClientRect();
    const r = t.el.getBoundingClientRect();
    const box = { top: r.top - cr.top + c.scrollTop, left: r.left - cr.left + c.scrollLeft, width: r.width, height: r.height };
    const label = {
      before: `Move ${dragging.current} here, before ${t.target}`,
      after: `Move ${dragging.current} here, after ${t.target}`,
      choice: `Show ${dragging.current} after the answer "${t.value}"`,
      question: `Show ${dragging.current} after an answer of ${t.target}`,
      section: `Take ${dragging.current} out of its question`,
    }[t.kind];
    return { kind: t.kind, id: t.id, box, label };
  };
  // While a question is dragged, every question on the canvas shrinks to its
  // header line, so more of them are in view. The question under the pointer
  // (with the questions it sits in) springs open, to show its choices. This
  // works on data- attributes, which React leaves alone, so the form doesn't
  // re-render; the canvas scrolls to keep the question under the pointer still.
  const keepStill = (el, change) => {
    const c = canvasRef.current;
    const before = el?.getBoundingClientRect?.().top;
    change();
    const after = el?.getBoundingClientRect?.().top;
    if (c && el && before !== undefined && after !== undefined && after !== before) c.scrollTop += after - before;
  };
  const openUnder = (el) => {
    const c = canvasRef.current;
    if (!c?.hasAttribute('data-dragging') || !el || el.hasAttribute('data-drag-open')) return;
    keepStill(el, () => {
      for (const o of c.querySelectorAll('[data-drag-open]')) o.removeAttribute('data-drag-open');
      for (let x = el; x; x = x.parentElement?.closest?.('.element.question[data-element]')) x.setAttribute('data-drag-open', '');
    });
  };
  const shrink = (on, anchor) => {
    const c = canvasRef.current;
    if (!c) return;
    const el = anchor ?? c.querySelector('[data-drag-open]');
    keepStill(el, () => {
      if (on) c.setAttribute('data-dragging', '');
      else {
        c.removeAttribute('data-dragging');
        for (const o of c.querySelectorAll('[data-drag-open]')) o.removeAttribute('data-drag-open');
      }
    });
  };
  const onDragOver = (e) => {
    if (!dragging.current) return;
    // A drag only marks where the question would go: nothing under it reacts.
    e.stopPropagation();
    openUnder(e.target?.closest?.('.element.question[data-element]'));
    const t = dropTarget(e);
    if (!t) { if (dropAt) setDropAt(null); return; }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const m = dropMark(t);
    if (!dropAt || dropAt.id !== m.id || dropAt.kind !== m.kind || dropAt.box.top !== m.box.top) setDropAt(m);
  };
  const onDrop = (e) => {
    const q = dragging.current;
    const t = q && dropTarget(e);
    dragging.current = null;
    setDropAt(null);
    shrink(false);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    if (t.kind === 'choice') apply((x) => embed(x, q, t.target, t.value));
    else if (t.kind === 'section') apply((x) => embed(x, q));
    else if (t.kind === 'before' || t.kind === 'after') apply((x) => placeItem(x, q, t.target, t.kind));
    else {
      const values = menus.valuesOf.get(t.target) ?? [];
      if (values.length === 1) apply((x) => embed(x, q, t.target, values[0]));
      else {
        const c = canvasRef.current?.getBoundingClientRect?.() ?? { left: 0, top: 0 };
        setChooser({ q, target: t.target, x: (e.clientX ?? 0) - c.left + (canvasRef.current?.scrollLeft ?? 0), y: (e.clientY ?? 0) - c.top + (canvasRef.current?.scrollTop ?? 0) });
      }
    }
    select(q, { scroll: false });
  };
  const startDrag = (id) => (e) => {
    e.stopPropagation();
    dragging.current = id;
    try { e.dataTransfer?.setData('text/plain', id); } catch { /* some browsers */ }
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    // After the browser has taken its picture of the dragged item: changing
    // the page during dragstart can cancel the drag.
    const own = [...(canvasRef.current?.querySelectorAll?.('.element.question[data-element]') ?? [])].find((x) => x.getAttribute('data-element') === id);
    // Only a question's drag shrinks the form (a text block or section is moved in the outline).
    if (own) setTimeout(() => { if (dragging.current === id) shrink(true, own); }, 0);
  };
  const endDrag = () => { dragging.current = null; setDropAt(null); setListDrop(null); shrink(false); };
  // The outline takes a dragged question too: over another question of its
  // section, a line marks where it would go, before or after that one.
  const [listDrop, setListDrop] = useState(null); // { id, where }
  const listTarget = (target, e) => {
    const q = dragging.current;
    if (!q || q === target || !canDropInOutline(tables, q, target, menus)) return null;
    // A text block or reference over a section goes into it, first.
    const intoSection = (tables.items ?? []).some((r) => r.name === q) && (tables.sections ?? []).some((r) => r.name === target);
    if (intoSection) return { id: target, where: 'into' };
    const r = e.currentTarget.getBoundingClientRect();
    return { id: target, where: (e.clientY ?? 0) < r.top + r.height / 2 ? 'before' : 'after' };
  };
  const listDragOver = (target) => (e) => {
    const t = listTarget(target, e);
    if (!t) { if (listDrop) setListDrop(null); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (listDrop?.id !== t.id || listDrop?.where !== t.where) setListDrop(t);
  };
  const listDropOn = (target) => (e) => {
    const q = dragging.current;
    const t = listTarget(target, e);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    apply((x) => dropInOutline(x, q, t.id, t.where, menus));
    select(q);
  };
  useEffect(() => { setChooser(null); }, [mode, variation]);

  // Edit mode's controls on each question: a grip to drag it, and Required
  // (the form's own setting).
  const editTools = useCallback((q, where) => {
    const i = (tables.items ?? []).findIndex((r) => r.name === q.id && (r.kind || 'question') === 'question');
    if (i < 0) return null;
    if (where === 'start') {
      return (
        <span
          className="fe-grip"
          data-edit-tool="drag"
          draggable
          onDragStart={startDrag(q.id)}
          onDragEnd={endDrag}
          title="Drag onto a choice of another question to show this question after that choice; drag onto its section to take it out again"
          aria-label={`Drag ${q.id}`}
        >⠿</span>
      );
    }
    const row = tables.items[i];
    const on = row.required === true || row.required === 'true';
    const omitted = row.omit === true || row.omit === 'true';
    const schemaReq = !!q.schemaRequired;
    let tip = on ? 'The form requires an answer. Click to let it be left unanswered.' : 'The form doesn\'t require an answer. Click to require one.';
    if (schemaReq) tip += on ? ' (The schema requires it too: the red *.)' : ' (The schema requires it, the red *, but this form doesn\'t.)';
    return (
      <span className="fe-q-tools">
        <button
          type="button"
          data-edit-tool="required"
          className={`fe-req ${on ? 'on' : ''}`}
          aria-pressed={on}
          aria-label={`Required on the form: ${on ? 'on' : 'off'}`}
          title={tip}
          onClick={(e) => { e.stopPropagation(); apply((t) => setCell(t, 'items', i, 'required', !on)); }}
        >R</button>
        <button
          type="button"
          data-edit-tool="omit"
          className={`fe-omit ${omitted ? 'on' : ''}`}
          aria-pressed={omitted}
          aria-label={`Omitted from the form: ${omitted ? 'yes' : 'no'}`}
          title={omitted
            ? 'Omitted: the form leaves this question out (it can still be edited, for a later version). Click to put it back.'
            : 'Omit this question: the form leaves it out, and rules that refer to it are pointed out as problems. It can still be edited.'}
          onClick={(e) => { e.stopPropagation(); apply((t) => setCell(t, 'items', i, 'omit', !omitted)); }}
        ><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" /><line x1="4.4" y1="4.4" x2="15.6" y2="15.6" /></svg></button>
      </span>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, apply]);
  const editPick = useCallback((q, value) => select(`${q}=${value}`, { scroll: false }), []);
  const editPlaceholder = useCallback((q, text) => apply((t) => {
    const i = (t.items ?? []).findIndex((r) => r.name === q && (r.kind || 'question') === 'question');
    return i < 0 ? t : setCell(t, 'items', i, 'placeholder', text);
  }), [apply]);
  const pageInitial = useMemo(() => ({ variation, menu: [variation] }), [variation]);
  // The form starts over when its picked-at-start values change, so it shows them.
  const defaultsKey = useMemo(() => (tables.items ?? [])
    .filter((r) => r.selected).map((r) => `${r.name}.${r.selected}`).join('|'), [tables]);
  // A changed start-up pick redraws the form from scratch; keep the place
  // where it was clicked, not the top of the form.
  const scrollAt = useRef(0);
  const firstKey = useRef(true);
  useLayoutEffect(() => {
    if (firstKey.current) { firstKey.current = false; return undefined; }
    const c = canvasRef.current;
    if (!c) return undefined;
    const top = scrollAt.current;
    c.scrollTop = top;
    // Again once the redrawn form has settled.
    const f = requestAnimationFrame(() => { c.scrollTop = top; });
    const t = setTimeout(() => { c.scrollTop = top; }, 80);
    return () => { cancelAnimationFrame(f); clearTimeout(t); };
  }, [defaultsKey]);
  const problems = useMemo(() => formProblems(tables, model.problems, schema, className, variation), [tables, model, schema, className, variation]);

  // The Form tab's bar, when it holds the controls: send it the state, take its commands.
  const commands = useRef(null);
  commands.current = (cmd, value) => {
    if (cmd === 'select' && value) select(String(value));
    else if (cmd === 'undo') undo();
    else if (cmd === 'redo') redo();
    else if (cmd === 'problems') setShowProblems((x) => !x);
  };
  useEffect(() => remote?.subscribe((cmd, value) => commands.current(cmd, value)), [remote]);
  useEffect(() => {
    remote?.onState({ canUndo: hist.past.length > 0, canRedo: hist.future.length > 0, problems: problems.length, problemsOpen: showProblems });
  }, [remote, hist, problems.length, showProblems]);

  return (
    <div className={`fe-app ${picking ? 'is-picking' : ''} ${embedded ? 'fe-embedded' : ''}`}>
      {!remote && (
        <header className="fe-bar">
          {!embedded && <strong className="fe-title">Form editor</strong>}
          {!embedded && (
            <label className="fe-field-inline">Form{' '}
              <select value={variation} onChange={(e) => onSwitch(e.target.value)}>
                {variations.map((v) => <option key={v.name} value={v.name}>{v.title} ({v.name})</option>)}
              </select>
            </label>
          )}
          <div className="fe-modes" role="radiogroup" aria-label="Mode">
            <button role="radio" aria-checked={mode === 'edit'} className={`btn ${mode === 'edit' ? 'on' : ''}`} onClick={() => setMode('edit')} title="Click the form to select and edit its parts">Edit</button>
            <button role="radio" aria-checked={mode === 'try'} className={`btn ${mode === 'try' ? 'on' : ''}`} onClick={() => setMode('try')} title="Answer the form as a respondent would, so the rules run">Try it</button>
          </div>
          {mode === 'edit' && (
            <label className="fe-field-inline" title="Show every part of the form, whatever the rules say. Parts the rules hide at the start are faded.">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all
            </label>
          )}
          <button className="btn" onClick={undo} disabled={!hist.past.length} title="Undo (Ctrl+Z)">Undo</button>
          <button className="btn" onClick={redo} disabled={!hist.future.length} title="Redo (Ctrl+Shift+Z)">Redo</button>
          <button className={`btn fe-problems ${problems.length ? 'has' : ''}`} disabled={!problems.length} onClick={() => setShowProblems((x) => !x)}>
            {problems.length ? `${problems.length} form ${problems.length === 1 ? 'problem' : 'problems'}` : 'No form problems'}
          </button>
          {!embedded && <button className="btn" onClick={() => setHelpOpen(true)} title="How to set up a form (the Form tab's guide)">Help</button>}
          <span className="fe-spacer" />
          {bar}
        </header>
      )}
      {showProblems && problems.length > 0 && (
        <ul className="fe-problem-list">
          {problems.map((p, i) => {
            const target = p.id && locate(tables, schema, className, p.id) ? p.id : null;
            return (
              <li key={i} className={p.level}>
                {target ? <button className="link" onClick={() => select(target)} title={`Select ${target === FORM_ID ? 'the form' : target}`}>{p.text}</button> : p.text}
              </li>
            );
          })}
        </ul>
      )}
      {helpOpen && (
        <div className="fe-help-overlay" role="dialog" aria-modal="true" aria-label="Setting up a form" onClick={(e) => { if (e.target === e.currentTarget) setHelpOpen(false); }}>
          <div className="fe-help">
            <div className="fe-help-head">
              <strong>Setting up a form</strong>
              <button className="btn small" onClick={() => setHelpOpen(false)}>Close</button>
            </div>
            <Markdown text={setupHelp} className="fe-help-body" />
          </div>
        </div>
      )}
      {picking && (
        <div className="fe-picking" role="status">
          Click a part of the form, or of the outline, for <strong>{picking.label}</strong>.{' '}
          <button className="btn small" onClick={() => setPicking(null)}>Cancel</button>
        </div>
      )}
      <div className="fe-body">
        <Outline
          tables={tables}
          title={tables.details?.title || variation}
          menus={menus}
          sel={sel}
          onSelect={(id) => (picking ? (picking.apply(id), setPicking(null)) : select(id))}
          apply={apply}
          loc={loc}
          onSelectAfter={(id) => select(id)}
          onDragStart={startDrag}
          onDragEnd={endDrag}
          listDrop={listDrop}
          onRowDragOver={listDragOver}
          onRowDrop={listDropOn}
        />
        <main
          className={`fe-canvas mode-${mode}`}
          ref={canvasRef}
          onMouseDownCapture={onDown}
          onClickCapture={onClick}
          onDoubleClickCapture={onDouble}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onDragLeave={(e) => { if (e.target === canvasRef.current) setDropAt(null); }}
          onScroll={(e) => { if (e.target === canvasRef.current) scrollAt.current = e.target.scrollTop; }}
        >
          <style>{css}</style>
          {dropAt && (dropAt.kind === 'before' || dropAt.kind === 'after'
            ? <div className="fe-drop-line" style={{ top: dropAt.box.top + (dropAt.kind === 'after' ? dropAt.box.height : 0) - 3, left: dropAt.box.left - 6, width: dropAt.box.width + 12 }} aria-hidden="true" />
            : <div className="fe-drop-box" style={{ top: dropAt.box.top - 4, left: dropAt.box.left - 4, width: dropAt.box.width + 8, height: dropAt.box.height + 8 }} aria-hidden="true" />)}
          {dropAt && (
            <div className="fe-drop-label" role="status" style={{ top: Math.max(0, dropAt.box.top + (dropAt.kind === 'after' ? dropAt.box.height : 0) - (dropAt.kind === 'after' ? 0 : 26)), left: dropAt.box.left + 8 }}>{dropAt.label}</div>
          )}
          {chooser && (
            <div className="fe-chooser" style={{ top: chooser.y, left: chooser.x }} role="menu" aria-label={`Embed ${chooser.q} after which choice of ${chooser.target}?`}>
              <div className="fe-chooser-head">Show <code>{chooser.q}</code> after which answer to <code>{chooser.target}</code>?</div>
              {(menus.valuesOf.get(chooser.target) ?? []).map((v) => (
                <button key={v} role="menuitem" className="fe-chooser-item" onClick={() => { apply((x) => embed(x, chooser.q, chooser.target, v)); setChooser(null); }}>{v}</button>
              ))}
              <button className="btn small" onClick={() => setChooser(null)}>Cancel</button>
            </div>
          )}
          {titleEdit && (
            <TitleEditor
              key={titleEdit.id}
              canvas={canvasRef.current}
              id={titleEdit.id}
              form={!!titleEdit.form}
              value={titleEdit.form ? tables.details?.title ?? '' : tables.sections?.[titleEdit.index]?.title ?? ''}
              onSave={(v) => {
                const { index, form: isForm } = titleEdit;
                setTitleEdit(null);
                if (isForm) {
                  if (v !== (tables.details?.title ?? '')) apply((t) => setCell(t, 'details', 0, 'title', v));
                } else if (v !== (tables.sections?.[index]?.title ?? '')) apply((t) => setCell(t, 'sections', index, 'title', v));
              }}
              onCancel={() => setTitleEdit(null)}
            />
          )}
          {inline && (
            <InlineEditor
              key={`${inline.id}:${inline.field}`}
              canvas={canvasRef.current}
              edit={inline}
              onSave={(html) => {
                const at = inline;
                setInline(null);
                apply((t) => saveText(t, at, html));
              }}
              onCancel={() => setInline(null)}
            />
          )}
          {model.error
            ? <div className="app-error"><p>{model.error}</p></div>
            : (
              <FormPage
                key={`${variation}:${mode}:${defaultsKey}`}
                schema={mode === 'edit' ? editPreview : preview}
                initial={pageInitial}
                reveal={mode === 'edit' && showAll}
                editTools={mode === 'edit' ? editTools : null}
                editPick={mode === 'edit' ? editPick : null}
                editPlaceholder={mode === 'edit' ? editPlaceholder : null}
                initialView={{ kind: 'all' }}
              />
            )}
        </main>
        <Inspector
          tables={tables}
          schema={schema}
          className={className}
          variation={form}
          loc={loc}
          menus={menus}
          apply={apply}
          select={select}
          startPick={startPick}
          editHtml={editHtml}
          editMain={editMain}
          onCanvas={(id) => !!findOnCanvas(canvasRef.current, id)}
          formName={variation}
          model={model}
        />
      </div>
    </div>
  );
}

// ---- editing on the form -----------------------------------------------------

/** The element of the form that an id names, if the form is showing it. */
function findOnCanvas(canvas, id) {
  if (!canvas || !id) return null;
  const s = attr(id);
  return canvas.querySelector(`[data-element="${s}"], [id="c-${s}"], [id="section-${s}"], [data-edit-id="${s}"]`);
}

/**
 * A text box over a section's title, in the title's own size: Enter or a
 * click elsewhere saves, Escape cancels. Section titles are plain text.
 */
function TitleEditor({ canvas, id, value, onSave, onCancel, form = false }) {
  const ref = useRef(null);
  const [v, setV] = useState(value);
  const [pos, setPos] = useState(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    const el = form ? canvas?.querySelector('.form-title[data-edit-id]') : canvas?.querySelector(`[id="section-${attr(id)}"] .section-title`);
    if (!el) { onCancel(); return; }
    const c = canvas.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle?.(el);
    setPos({
      top: r.top - c.top + canvas.scrollTop,
      left: r.left - c.left + canvas.scrollLeft,
      width: Math.max(r.width, 240),
      fontSize: cs?.fontSize,
      fontWeight: cs?.fontWeight,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, id]);
  useEffect(() => { if (pos) { ref.current?.focus({ preventScroll: true }); ref.current?.select(); } }, [pos]);
  const finish = (save) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(v.trim());
    else onCancel();
  };
  return (
    <input
      ref={ref}
      type="text"
      className="fe-title-editor"
      aria-label={form ? 'Form title' : 'Section title'}
      value={v}
      style={pos ?? { top: 0, left: 8 }}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      }}
      onBlur={() => finish(true)}
    />
  );
}

/**
 * The html editor over an element of the form: as wide as the form's column
 * (at least 480 px), starting at the element's top, so the text is edited
 * where it shows. Scrolls with the form.
 */
function InlineEditor({ canvas, edit, onSave, onCancel }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useEffect(() => {
    const place = () => {
      const whole = findOnCanvas(canvas, edit.id);
      // Over just the part edited (a question's hint), where it shows.
      const el = (edit.part && whole?.querySelector?.(`:scope > ${edit.part}`)) || whole;
      if (!el || !canvas) return;
      const c = canvas.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const column = el.closest('main, .main, .form-main') ?? el;
      const cr = column.getBoundingClientRect();
      const width = Math.min(Math.max(cr.width - 16, r.width, 480), c.width - 16);
      const left = Math.max(8, Math.min(r.left - c.left, c.width - width - 8));
      setPos({ top: r.top - c.top + canvas.scrollTop, left: left + canvas.scrollLeft, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [canvas, edit.id]);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ed = mountHtmlEditor(ref.current, { title: edit.title, html: edit.html, onSave, onCancel });
    return () => ed.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Bring it into view once it sits over its element (before that it is at
  // the top of the form).
  const shown = useRef(false);
  useEffect(() => {
    if (!pos || shown.current || !ref.current) return;
    shown.current = true;
    scrollToElement(ref.current, 'nearest');
  }, [pos]);
  return (
    <div
      ref={ref}
      className="fe-inline-editor"
      style={pos ? { top: pos.top, left: pos.left, width: pos.width } : { top: 0, left: 8, right: 8 }}
    />
  );
}

// ---- outline ---------------------------------------------------------------

function Outline({ tables, title, menus, sel, onSelect, apply, loc, onSelectAfter, onDragStart, onDragEnd, listDrop, onRowDragOver, onRowDrop }) {
  const [tab, setTab] = useState('outline');
  // A rule or message selected elsewhere (a problem, a link) shows its list.
  useEffect(() => {
    if (loc?.kind === 'rule') setTab('rules');
    else if (loc?.kind === 'message') setTab('messages');
  }, [loc?.kind, loc?.id]);
  return (
    <nav className="fe-outline" aria-label="Form parts">
      <div className="fe-tabs" role="tablist">
        {[['outline', 'Outline'], ['rules', `Rules (${ruleGroups(tables.rules).length})`], ['messages', `Messages (${(tables.messages ?? []).length})`]].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`fe-tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {tab === 'outline' && (
        <OutlineTree tables={tables} title={title} menus={menus} sel={sel} onSelect={onSelect} apply={apply} loc={loc}
          onSelectAfter={onSelectAfter} onDragStart={onDragStart} onDragEnd={onDragEnd}
          listDrop={listDrop} onRowDragOver={onRowDragOver} onRowDrop={onRowDrop} />
      )}
      {tab === 'rules' && <RuleList tables={tables} sel={sel} onSelect={onSelect} apply={apply} onSelectAfter={onSelectAfter} />}
      {tab === 'messages' && <MessageList tables={tables} sel={sel} onSelect={onSelect} apply={apply} onSelectAfter={onSelectAfter} />}
    </nav>
  );
}

/** One line on what a rule does: "When q equals v: show x". */
function ruleSummary(g) {
  const head = g.rows[0];
  const conds = g.rows.filter((r) => String(r.question ?? '').trim()).map((r) => [r.question, r.test, r.values].filter((x) => String(x ?? '').trim()).join(' '));
  const acts = RULE_ACTIONS.filter((a) => ids(head[a]).length).map((a) => `${a} ${ids(head[a]).join(', ')}`);
  const words = `${conds.length ? `When ${conds.join(' and ')}` : 'Always'}${acts.length ? `: ${acts.join('; ')}` : ''}`;
  return shorten(words, 80);
}

function RuleList({ tables, sel, onSelect, apply, onSelectAfter }) {
  const groups = ruleGroups(tables.rules).filter((g) => String(g.rows[0].name ?? '').trim().toLowerCase() !== 'or');
  return (
    <>
      <div className="fe-outline-tools">
        <button className="btn small" onClick={() => {
          const r = addRule(tables, {});
          apply(r.tables);
          onSelectAfter(ruleId(r.name));
        }} title="Add a rule (then set what it tests and what it does)">+ Rule</button>
      </div>
      {!groups.length && <p className="muted fe-list-empty">No rules yet.</p>}
      <ul className="fe-tree fe-list">
        {groups.map((g) => {
          const id = ruleId(g.rows[0].name);
          return (
            <li key={g.start}>
              <button className={`fe-node kind-rule ${sel === id ? 'on' : ''}`} onClick={() => onSelect(id)} title={g.rows[0].description || ruleSummary(g)}>
                <span className="fe-kind">R</span><span><strong>{g.rows[0].name}</strong> <span className="muted">{ruleSummary(g)}</span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function MessageList({ tables, sel, onSelect, apply, onSelectAfter }) {
  const [style, setStyle] = useState('info');
  const options = messageOptions(tables.messages);
  let group = null;
  return (
    <>
      <div className="fe-outline-tools">
        <select value={style} onChange={(e) => setStyle(e.target.value)} aria-label="New message style">
          {MESSAGE_STYLE_ORDER.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <button className="btn small" onClick={() => {
          const r = addMessage(tables, { style });
          apply(r.tables);
          onSelectAfter(r.id);
        }} title="Add a message in this style (link it from a question, a value or a rule)">+ Message</button>
      </div>
      {!options.length && <p className="muted fe-list-empty">No messages yet.</p>}
      <ul className="fe-tree fe-list">
        {options.map((o) => {
          const head = o.group !== group ? <li key={`g${o.group}`} className="fe-list-group">{o.group}</li> : null;
          group = o.group;
          const m = (tables.messages ?? []).find((x) => String(x.id) === o.id);
          return (
            <React.Fragment key={o.id}>
              {head}
              <li>
                <button className={`fe-node kind-message style-${messageStyle(m)} ${sel === o.id ? 'on' : ''}`} onClick={() => onSelect(o.id)} title={o.label}>
                  <span className="fe-kind">M</span>{o.label}
                </button>
              </li>
            </React.Fragment>
          );
        })}
      </ul>
    </>
  );
}

function OutlineTree({ tables, title, menus, sel, onSelect, apply, loc, onSelectAfter, onDragStart, onDragEnd, listDrop, onRowDragOver, onRowDrop }) {
  const sections = tables.sections ?? [];
  const items = tables.items ?? [];
  const kids = new Map();
  for (const s of sections) {
    const p = s.parent && sections.some((x) => x.name === s.parent) ? s.parent : '';
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(s);
  }
  const itemsOf = (name) => items.map((r, i) => [r, i]).filter(([r]) => (r.section ?? '') === name);
  const itemLabel = (r) => {
    const words = String(r.title || r.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return words ? `${r.name}: ${words.length > 50 ? `${words.slice(0, 49)}…` : words}` : r.name;
  };
  const itemRows = (name) => itemsOf(name).map(([r, i]) => {
    const isQ = (r.kind || 'question') === 'question';
    const mark = listDrop?.id === r.name ? ` drop-${listDrop.where}` : '';
    return (
      <li key={`i${i}`} className={mark.trim() || undefined}>
        <button
          className={`fe-node kind-${r.kind || 'question'} ${r.follows ? 'is-follow' : ''} ${sel === r.name ? 'on' : ''} ${r.omit ? 'is-omitted' : ''}`}
          onClick={() => onSelect(r.name)}
          title={isQ ? `${r.name}: drag up or down here, or on the form, to change its place in its section; onto a choice of another question on the form to show it after that choice` : `${r.name}: drag up or down to change its place in its section`}
          draggable
          onDragStart={onDragStart(r.name)}
          onDragEnd={onDragEnd}
          onDragOver={onRowDragOver ? onRowDragOver(r.name) : undefined}
          onDrop={onRowDrop ? onRowDrop(r.name) : undefined}
        >
          <span className="fe-kind">{(r.kind || 'question')[0].toUpperCase()}</span>{itemLabel(r)}
        </button>
      </li>
    );
  });
  const tree = (parent, depth = 0) => (kids.get(parent) ?? []).map((s) => (
    <li key={`s${s.name}`} className={listDrop?.id === s.name ? `drop-${listDrop.where}` : undefined}>
      <button className={`fe-node kind-section ${sel === s.name ? 'on' : ''}`} onClick={() => onSelect(s.name)} title={s.name}
        draggable onDragStart={onDragStart(s.name)} onDragEnd={onDragEnd}
        onDragOver={onRowDragOver ? onRowDragOver(s.name) : undefined} onDrop={onRowDrop ? onRowDrop(s.name) : undefined}>
        <span className="fe-kind">§</span>{s.title || s.name}
      </button>
      <ul>{itemRows(s.name)}{tree(s.name, depth + 1)}</ul>
    </li>
  ));
  const loose = itemsOf('');

  const isItem = loc?.table === 'items';
  const isSection = loc?.kind === 'section';
  const section = isItem ? items[loc.index]?.section ?? '' : isSection ? loc.id : '';
  const add = (kind) => {
    const r = addText(tables, isItem ? { section, after: loc.index, kind } : { section, kind });
    apply(r.tables);
    onSelectAfter(r.name);
  };
  return (
    <>
      <div className="fe-outline-tools">
        <button className="btn small" onClick={() => add('text')} title="Add a text block after the selection">+ Text</button>
        <button className="btn small" onClick={() => add('reference')} title="Add a reference after the selection">+ Reference</button>
        <button className="btn small" onClick={() => {
          const r = addSection(tables, { parent: isSection ? loc.id : '' });
          apply(r.tables);
          onSelectAfter(r.name);
        }} title="Add a section (inside the selected section)">+ Section</button>
      </div>
      <ul className="fe-tree">
        <li>
          <button className={`fe-node kind-form ${sel === FORM_ID ? 'on' : ''}`} onClick={() => onSelect(FORM_ID)} title="The form's own settings">
            <span className="fe-kind">F</span>{title}
          </button>
        </li>
        {tree('')}
        {loose.length > 0 && (
          <li>
            <span className="fe-node kind-section fe-loose">Not in a section</span>
            <ul>{itemRows('')}</ul>
          </li>
        )}
      </ul>
    </>
  );
}

// ---- inspector -------------------------------------------------------------

function Inspector({ tables, schema, className, variation, loc, menus, apply, select, startPick, editHtml, editMain, onCanvas = () => false, formName, model }) {
  if (!loc) {
    return (
      <aside className="fe-inspector">
        <p className="muted">Click a part of the form, or of the outline, to see its settings, the rules about it and its messages. Click the form's title for the form's own settings.</p>
        <p className="muted">Double-click a part of the form to edit its wording. Use <em>Try it</em> to answer the form and see the rules work.</p>
      </aside>
    );
  }
  if (loc.kind === 'form') {
    const d = tables.details ?? {};
    const fields = tableFields('details').filter((f) => !['name', 'class', 'title'].includes(f.name));
    const words = shorten(plainText(d.title)) || formName;
    return (
      <aside className="fe-inspector">
        <div className="fe-head">
          <div className="fe-head-line">
            <strong className="fe-head-kind">Form:</strong>
            <TextInput className="fe-head-title" value={d.title ?? ''} onChange={(v) => apply((t) => setCell(t, 'details', 0, 'title', v))} placeholder={words || 'Add a title'} ariaLabel="Title" />
          </div>
          <div className="fe-head-id">
            <span className="fe-paren">(</span><code>{formName}</code><span className="fe-paren">)</span>
            <span className="muted" title="The table whose records the form fills (set on the Form tab)">for table <code>{className}</code></span>
          </div>
        </div>
        <section className="fe-panel">
          <h3>Settings</h3>
          {fields.map((f) => (
            <FieldEditor
              key={f.name}
              f={f}
              row={d}
              value={f.name === 'choices_as' ? d[f.name] || 'chips_or_menu' : d[f.name]}
              onChange={(v) => apply((t) => setCell(t, 'details', 0, f.name, f.name === 'choices_as' && v === 'chips_or_menu' ? '' : v))}
              menus={menus}
              select={select}
              startPick={startPick}
              onEditHtml={() => editHtml('details', 0, f.name, `${f.title} of the form`)}
            />
          ))}
          <p className="muted">The form's name, its table, and renaming or deleting it are on the Form tab's bar.</p>
        </section>
      </aside>
    );
  }
  if (loc.kind === 'rule') {
    return (
      <aside className="fe-inspector">
        <div className="fe-head">
          <div className="fe-head-line"><strong className="fe-head-kind">Rule:</strong><span className="fe-head-title">{ruleSummary(loc.group)}</span></div>
          <div className="fe-head-id"><span className="fe-paren">(</span><code>{loc.group.rows[0].name}</code><span className="fe-paren">)</span></div>
        </div>
        <section className="fe-panel">
          <RuleCard key={loc.group.start} g={loc.group} tables={tables} schema={schema} className={className} variation={variation}
            menus={menus} apply={apply} select={select} startPick={startPick} onRenamed={(n) => select(ruleId(n), { scroll: false })} expanded />
        </section>
      </aside>
    );
  }
  const row = tables[loc.table]?.[loc.index] ?? {};
  const set = (field, value) => apply((t) => setCell(t, loc.table, loc.index, field, value));
  const kind = loc.kind;
  let fields = tableFields(loc.table);
  // The header shows the title and id, so the list leaves them out.
  fields = fields.filter((f) => !IN_HEAD.has(f.name) && !(loc.table === 'values' && f.readonly));
  // Ordered scale belongs to the whole enumeration (the Tables view sets it), not one menu value.
  if (loc.table === 'values') fields = fields.filter((f) => f.name !== 'ordered');
  // A menu value's Hint comes after Initially in the side panel (the table keeps its column order).
  if (loc.table === 'values') {
    const hint = fields.find((f) => f.name === 'description');
    const at = fields.findIndex((f) => f.name === 'initially');
    if (hint && at >= 0) {
      fields = fields.filter((f) => f !== hint);
      fields.splice(fields.findIndex((f) => f.name === 'initially') + 1, 0, hint);
    }
  }
  if (loc.table === 'items') {
    fields = fields.filter((f) => f.name !== 'kind');
    if (kind === 'text') fields = fields.filter((f) => !QUESTION_ONLY.has(f.name) && f.name !== 'see_also');
    else if (kind === 'reference') fields = fields.filter((f) => !QUESTION_ONLY.has(f.name) && f.name !== 'help');
    else if (kind === 'button') fields = fields.filter((f) => f.name === 'finish_button');
    else {
      // Selected at start is set by clicking values on the form; a question
      // whose menu is a pulldown keeps the box here.
      const firstValue = menus.valuesOf.get(loc.id)?.[0];
      const clickable = firstValue !== undefined && onCanvas(`${loc.id}=${firstValue}`);
      fields = fields.filter((f) => f.name !== 'see_also' && (!ON_FORM.has(f.name) || (f.name === 'selected' && !clickable)));
      // Only what applies to this question's kind of answer.
      const fits = questionFits(schema, className, loc.id, menus, model);
      fields = fields.filter((f) => fits[f.name] !== false);
    }
  }
  // The wording shows on the form and is edited there (a second click, or
  // Edit wording…), so the side panel leaves it out. A message's text isn't
  // on the form, so it stays.
  if (kind !== 'message') {
    const main = loc.table === 'values' ? 'label' : 'content';
    // A question's description is on the form too (a click on its hint).
    fields = fields.filter((f) => f.name !== main && !(kind === 'question' && f.name === 'description'));
  }
  const { tests, acts } = rulesFor(tables, loc.id, { question: kind === 'question' });
  const testStarts = new Set(tests.map((g) => g.start));
  const actsOnly = acts.filter((g) => !testStarts.has(g.start));
  const canLink = loc.table === 'items' && kind !== 'reference' && kind !== 'button' || loc.table === 'values';
  // Help messages are linked, made and unlinked in the Messages section below, so not here too.
  if (canLink) fields = fields.filter((f) => f.name !== 'help');
  // Embedding is done by drag and drop on the form: the panel only says where a question sits,
  // in one read-only line (in place of the two columns, which the tables still keep), and only when embedded.
  fields = fields.filter((f) => f.name !== 'follows_value' && (f.name !== 'follows' || row.follows));
  const msgs = kind === 'message' ? [] : messagesFor(tables, loc);

  const newRule = () => {
    if (kind === 'question' || kind === 'choice' || kind === 'button') {
      const q = kind === 'question' ? loc.id : kind === 'button' ? loc.id : loc.question;
      const value = kind === 'choice' ? loc.id.slice(loc.id.indexOf('=') + 1) : '';
      const r = addRule(tables, { question: q, test: kind === 'button' ? 'pressed' : 'equals', values: value, stem: `r_${q}` });
      apply(r.tables);
    } else {
      const r = addRule(tables, { stem: `r_show_${loc.id}` });
      apply(setCell(r.tables, 'rules', r.start, 'show', loc.id));
    }
  };

  return (
    <aside className="fe-inspector">
      <InspectorHead
        loc={loc}
        row={row}
        kind={kind}
        canTitle={TITLED.has(loc.table) && kind !== 'question'}
        canRename={kind !== 'question' && kind !== 'choice' && kind !== 'button'}
        onTitle={(v) => set('title', v)}
        onRename={(v) => { apply((t) => renameId(t, loc.id, v)); select(String(v).trim(), { scroll: false }); }}
        onEditWording={kind !== 'button' && !onCanvas(loc.id) ? () => editMain(loc) : null}
      />

      <section className="fe-panel">
        <h3>Settings</h3>
        {kind === 'choice' && loc.question && (() => {
          const q = tables.items.find((r) => r.name === loc.question && (r.kind || 'question') === 'question');
          if (!q) return null;
          const value = loc.id.slice(loc.id.indexOf('=') + 1);
          const on = ids(q.omit_choices).includes(value);
          const picked = ids(q.selected).includes(value);
          return (
            <>
              <div className="fe-field fe-inline">
                <span className="fe-label">Selected at start</span>
                <div className="fe-control">
                  <input type="checkbox" aria-label="Selected at start" checked={picked} onChange={() => apply((t) => toggleDefault(t, schema, className, loc.id))} />
                  <span className="muted fe-yesno">{picked ? 'Yes' : 'No'}</span>
                </div>
                <FieldHelp f={SELECTED_CHOICE} />
              </div>
              <div className="fe-field fe-inline">
                <span className="fe-label">Omit</span>
                <div className="fe-control">
                  <input type="checkbox" aria-label="Omit" checked={on} onChange={(e) => apply((t) => toggleOmitChoice(t, loc.id, e.target.checked))} />
                </div>
                <FieldHelp f={OMIT_CHOICE} />
              </div>
            </>
          );
        })()}
        {(kind === 'text' || kind === 'reference' || kind === 'section') && (() => {
          const empty = kind !== 'section' || sectionIsEmpty(tables, loc.id);
          return (
            <div className="fe-row fe-remove-row">
              <button className="btn small danger" disabled={!empty}
                onClick={() => { apply((t) => (kind === 'section' ? removeSection(t, loc.index) : removeItem(t, loc.index))); select(null); }}
                title={empty ? `Remove this ${KIND_LABEL[kind].toLowerCase()} from the form` : 'Only an empty section can be removed: move its questions and parts out first'}>
                Remove {KIND_LABEL[kind].toLowerCase()}
              </button>
              {!empty && <span className="muted">Only an empty section can be removed.</span>}
            </div>
          );
        })()}
        {kind === 'section' && (() => {
          const reset = resetQuestionOrder(tables, schema, className, loc.id);
          return (
            <div className="fe-row fe-reset-order">
              <button className="btn small" disabled={reset === tables} onClick={() => apply(reset)}
                title={reset === tables ? 'Its questions are in the schema\'s order already' : 'Put its questions back in the schema\'s order; text blocks and references stay where they are'}>
                Reset question order
              </button>
              <FieldHelp f={RESET_ORDER} />
            </div>
          );
        })()}
        {fields.map((f) => (
          <FieldEditor
            key={f.name}
            f={f}
            row={row}
            value={row[f.name]}
            onChange={(v) => set(f.name, v)}
            menus={menus}
            select={select}
            startPick={startPick}
            onEditHtml={() => editHtml(loc.table, loc.index, f.name, `${f.title} of ${loc.id}`, f.name === (loc.table === 'values' ? 'label' : 'content') ? loc.id : null)}
            locked={kind === 'question' && f.name === 'section'}
            embedded={f.name === 'follows'}
          />
        ))}
      </section>

      {kind === 'message' ? (
        <MessageUses tables={tables} id={loc.id} schema={schema} className={className} select={select}
          onDelete={() => { apply((t) => removeMessage(t, loc.index)); select(null); }} />
      ) : null}

      <section className="fe-panel">
        <div className="fe-panel-head">
          <h3>Rules {kind === 'message' ? 'that show it' : 'about it'}</h3>
          <button className="btn small" onClick={newRule}
            title={kind === 'question' || kind === 'choice' || kind === 'button' ? 'Add a rule that tests this' : 'Add a rule that shows this'}>+ New rule</button>
        </div>
        {!tests.length && !actsOnly.length && <p className="muted">None yet.</p>}
        {/* Each card says how the rule touches it: tests it, or shows, hides, sets... it. */}
        {tests.map((g) => <RuleCard key={g.start} g={g} tables={tables} schema={schema} className={className} variation={variation} menus={menus} apply={apply} select={select} startPick={startPick} role="tests it" />)}
        {actsOnly.map((g) => <RuleCard key={g.start} g={g} tables={tables} schema={schema} className={className} variation={variation} menus={menus} apply={apply} select={select} startPick={startPick} role={actsHow(g, loc.id)} />)}
      </section>

      {kind !== 'message' && (
        <section className="fe-panel">
          <h3>Messages</h3>
          {!msgs.length && <p className="muted">None linked.</p>}
          {msgs.map((m) => {
            const mr = tables.messages[m.index];
            return (
              <div key={m.id} className={`fe-message style-${mr.style || mr.type}`}>
                <div className="fe-message-head">
                  <span className="fe-badge">{mr.style || mr.type}</span>
                  <button className="link" onClick={() => select(m.id)}>{m.id}</button>
                  <span className="muted">{m.how === 'help' ? 'help icon' : m.how}</span>
                </div>
                <Html className="fe-message-text" text={mr.content || ''} />
                <div className="fe-row">
                  <button className="btn small" onClick={() => editHtml('messages', m.index, 'content', `Message ${m.id}`, m.id)}>Edit text…</button>
                  {m.how === 'help' && canLink && <button className="btn small" onClick={() => apply((t) => linkId(t, loc.table, loc.index, 'help', m.id, false))}>Unlink</button>}
                </div>
              </div>
            );
          })}
          {canLink && (
            <LinkMessage
              menus={menus}
              linked={ids(row.help)}
              onLink={(id) => apply((t) => linkId(t, loc.table, loc.index, 'help', id))}
              onNew={(style) => apply((t) => {
                const r = addMessage(t, { style });
                return linkId(r.tables, loc.table, loc.index, 'help', r.id);
              })}
            />
          )}
        </section>
      )}
    </aside>
  );
}

function LinkMessage({ menus, linked, onLink, onNew }) {
  const [style, setStyle] = useState('info');
  const options = menus.messages.filter((m) => !linked.includes(m.id));
  return (
    <div className="fe-link-message">
      <GroupedSelect options={options} value="" placeholder="Link to info/advice/alert/document…" onChange={(v) => v && onLink(v)} />
      <div className="fe-row">
        <span className="muted">or make a new</span>
        <select value={style} onChange={(e) => setStyle(e.target.value)} aria-label="New message style">
          <option value="info">info</option>
          <option value="advice">advice</option>
          <option value="alert">alert</option>
          <option value="document">document</option>
        </select>
        <button className="btn small" onClick={() => onNew(style)}>+ New</button>
      </div>
    </div>
  );
}

function MessageUses({ tables, id, schema, className, select, onDelete }) {
  const uses = messageUses(tables, id, schema, className);
  return (
    <section className="fe-panel">
      <h3>Used by</h3>
      {!uses.length && <p className="muted">Nothing links to this message yet.</p>}
      <ul className="fe-uses">
        {uses.map((u, i) => (
          <li key={i}>{u.table === 'rules' ? <span>{u.label}</span> : <button className="link" onClick={() => u.id && select(u.id)}>{u.label}</button>}</li>
        ))}
      </ul>
      <button className="btn small danger" onClick={onDelete} title="Delete the message and every link to it">Delete message</button>
    </section>
  );
}

// ---- fields ----------------------------------------------------------------

function optionsFor(f, row, menus) {
  switch (f.menu) {
    case 'messages': return menus.messages;
    case 'sections': return menus.sections;
    case 'choice_questions': return menus.choice_questions;
    case 'rule_questions': return menus.rule_questions;
    case 'rule_choices': return menus.choices;
    case 'rule_show': case 'rule_page': return menus.show;
    case 'rule_triggers': return menus.triggers;
    case 'follows_values':
      return (menus.valuesOf.get(String(row.follows ?? '')) ?? []).map((v) => ({ id: v, label: v }));
    case 'question_values':
      return (menus.valuesOf.get(String(row.question ?? '')) ?? []).map((v) => ({ id: v, label: v }));
    default: return null;
  }
}

/**
 * Which question settings apply to a question, by its kind of answer:
 * UX input to one with menu values, Placeholder to one with a box to type
 * in, Finish button to one that takes several answers, Selected at start to
 * one that takes several answers or is yes / no.
 */
const NO_TYPING = new Set(['enum', 'date', 'datetime', 'daterange', 'time']);
function questionFits(schema, className, id, menus, model) {
  const attr = schema?.classes?.[className]?.attributes?.[id] ?? {};
  const multi = !!attr.multivalued;
  const boolean = attr.range === 'boolean';
  let kind = null;
  try { kind = model?.row?.(id)?.kind ?? null; } catch { kind = null; }
  return {
    widget: menus.valuesOf.has(id),
    placeholder: kind ? !NO_TYPING.has(kind) : !menus.valuesOf.has(id),
    // Box size: rows for one typed text answer; columns for any typed answer.
    rows: kind ? !NO_TYPING.has(kind) && !['integer', 'decimal', 'boolean'].includes(kind) && !multi : false,
    cols: kind ? kind !== 'enum' && kind !== 'boolean' : !menus.valuesOf.has(id),
    finish_button: multi,
    selected: multi || boolean,
    // Only a question with a menu (an enumeration in its range) has choices to leave off.
    omit_choices: menus.valuesOf.has(id),
  };
}

// Fields the side panel's header shows instead: the title and the id.
const IN_HEAD = new Set(['name', 'id', 'title']);
const TITLED = new Set(['sections', 'items', 'messages']);
/** A schema's plain text (a slot's description) as html paragraphs, its "<" and "&" kept as text. */
const textAsHtml = (text) => {
  const t = String(text ?? '').trim();
  if (!t) return '';
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return t.split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
};
const plainText = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const shorten = (t, n = 90) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/**
 * The side panel's header: what is selected, by its title or (shortened)
 * wording, with its id on the next line, or the id alone when it has no words.
 * A section's, text block's, reference's or message's title and id can be
 * changed here; renaming carries to its links and rules.
 */
function InspectorHead({ loc, row, kind, canTitle, canRename, onTitle, onRename, onEditWording }) {
  let words = '';
  if (kind === 'choice') words = plainText(row.label) || row.title || '';
  else if (kind === 'button') words = String(row.finish_button || 'Finished response');
  else words = plainText(row.title) || plainText(row.content);
  words = shorten(words);
  return (
    <div className="fe-head">
      <div className="fe-head-line">
        <strong className="fe-head-kind">{KIND_LABEL[kind] ?? kind}:</strong>
        {canTitle
          ? <TextInput className="fe-head-title" value={row.title ?? ''} onChange={onTitle} placeholder={words || 'Add a title'} ariaLabel="Title" />
          : words && <span className="fe-head-title" title={words}>{words}</span>}
      </div>
      <div className="fe-head-id">
        <span className="fe-paren">(</span>
        {canRename
          ? <TextInput className="fe-id-input" value={loc.id} onChange={onRename} ariaLabel="Id (renaming carries to links and rules)" fit />
          : <code>{loc.id}</code>}
        <span className="fe-paren">)</span>
        {onEditWording && <button className="btn small" onClick={onEditWording}>Edit wording…</button>}
      </div>
    </div>
  );
}

// The sidebar's own names for some of the Form tab's columns.
const SIDEBAR_TITLE = { help: 'Link to info/advice/alert/document' };
const RESET_ORDER = {
  title: 'Reset question order',
  description: 'Put this section\'s questions back in the order the schema gives its fields (within the slot group). '
    + 'Text blocks and references keep their places. Greyed when the order already matches. Undo takes it back.',
};
const SELECTED_CHOICE = {
  title: 'Selected at start',
  description: 'Whether this choice is picked when the form opens, for this question alone. '
    + 'For a question that takes one answer, picking one choice unpicks the others.',
};
const OMIT_CHOICE = {
  title: 'Omit',
  description: 'Leave this choice off this question on the form. The value stays in the schema, and other questions '
    + 'that share the menu still offer it. In Edit mode it stays on the form, struck through, so it can be put back. '
    + 'The Tables view lists it in the question\'s Omitted choices.',
};
const EMBEDDED_IN = {
  title: 'Embedded in',
  description: 'The question and choice this question sits after, shown only while that choice is picked. '
    + 'To move it, drag it by its handle onto another question\'s choice, or onto its section to take it out. '
    + 'The Tables view keeps these as Embedded in question and Embedded after choice.',
};

/**
 * A "?" beside a field: its help from the Form tab's own LinkML schema
 * (form_editor.schema.yaml), as a tooltip and, on a click, a small box that
 * also lists what each menu choice means.
 */
function FieldHelp({ f }) {
  const [open, setOpen] = useState(false);
  if (!f?.description && !f?.enumValues?.length) return null;
  return (
    <span className="fe-help-q">
      <button type="button" className="fe-q" title={f.description} aria-label={`What ${SIDEBAR_TITLE[f.name] ?? f.title} means`} aria-expanded={open} onClick={(e) => { e.preventDefault(); setOpen((x) => !x); }}>?</button>
      {open && (
        <span className="fe-help-pop" role="note">
          {f.description}
          {f.enumValues?.length > 0 && (
            <dl>{f.enumValues.map((v) => <React.Fragment key={v.value}><dt>{v.title || v.value}</dt><dd>{v.description}</dd></React.Fragment>)}</dl>
          )}
        </span>
      )}
    </span>
  );
}

function FieldEditor({ f, row, value, onChange, menus, select, startPick, onEditHtml, locked = false, embedded = false }) {
  const title = embedded ? 'Embedded in' : SIDEBAR_TITLE[f.name] ?? f.title;
  const help = <FieldHelp f={embedded ? EMBEDDED_IN : f} />;
  // A stacked field's name line: the name, then its "?" at the far right.
  const label = <div className="fe-label-row"><span className="fe-label">{title}</span>{help}</div>;
  // One line: the name, the control and, at the far right, the "?". Lists and html stack under the name.
  const inline = (control) => <div className="fe-field fe-inline"><span className="fe-label">{title}</span><div className="fe-control">{control}</div>{help}</div>;
  if (embedded) {
    const q = String(value);
    const words = menus.questions.find((o) => o.id === q)?.label ?? q;
    const choice = String(row.follows_value ?? '');
    return inline(
      <span className="fe-embedded-in">
        <button className="link" onClick={() => select(q)} title="Select it">{words}</button>
        {choice ? <>, after the choice <strong>{choice}</strong></> : <span className="muted">, after no choice</span>}
      </span>,
    );
  }
  if (locked) {
    return inline(<span className="fe-locked" title="A question is a field of the table: set in Schema Builder.">{String(value ?? '') || '(none)'}</span>);
  }
  if (f.html) {
    const box = (
      <div className="fe-html" role="button" tabIndex={0} onClick={onEditHtml} onKeyDown={(e) => (e.key === 'Enter' ? onEditHtml() : null)} title="Click to edit">
        {value ? <Html text={value} /> : <span className="muted">(none)</span>}
      </div>
    );
    // A message's text is its main content and gets the panel's width; other html (a hint, a
    // description) sits on its name's line, like the other settings.
    if (f.name === 'content') return <div className="fe-field">{label}{box}</div>;
    return inline(box);
  }
  if (f.range === 'boolean') {
    return inline(<input type="checkbox" aria-label={title} checked={value === true || value === 'true'} disabled={f.readonly} onChange={(e) => onChange(e.target.checked)} />);
  }
  if (f.range === 'integer') {
    return inline(<NumberInput value={value} min={f.minimum} max={f.maximum} disabled={f.readonly} onChange={onChange} ariaLabel={title} />);
  }
  let options = f.name === 'follows_value'
    ? (menus.valuesOf.get(String(row.follows ?? '')) ?? []).map((v) => ({ id: v, label: v }))
    : optionsFor(f, row, menus);
  if (!options && f.enumValues) options = f.enumValues.map((v) => ({ id: v.value, label: v.title || v.value }));
  if (options) {
    if (f.multivalued) {
      return (
        <div className="fe-field">
          {label}
          <IdList value={value} options={options} onChange={onChange} select={select} startPick={f.menu ? () => startPick(title, (id) => onChange(joinIds([...ids(value), id]))) : null} />
        </div>
      );
    }
    return inline(
      <div className="fe-row">
        <GroupedSelect options={options} value={value ?? ''} allowBlank={!f.required} onChange={onChange} disabled={f.readonly} />
        {f.menu && !['follows_values', 'question_values'].includes(f.menu) && f.name !== 'follows_value' && (
          <button className="btn small" onClick={() => startPick(title, onChange)} title="Pick it on the form">Pick</button>
        )}
      </div>,
    );
  }
  return inline(<TextInput value={value ?? ''} onChange={onChange} disabled={f.readonly} />);
}

/** A text box that changes the tables when it loses focus or on Enter. */
/**
 * A whole number between min and max (from the Form tab's schema), in a box
 * three digits wide. A number outside them is brought to the nearest end;
 * an empty box clears the setting.
 */
function NumberInput({ value, min, max, onChange, disabled, ariaLabel }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  const commit = () => {
    const t = String(v).trim();
    if (t === '') { if ((value ?? '') !== '') onChange(''); return; }
    let n = Math.round(Number(t));
    if (!Number.isFinite(n)) { setV(value ?? ''); return; }
    if (min !== null && min !== undefined) n = Math.max(Number(min), n);
    if (max !== null && max !== undefined) n = Math.min(Number(max), n);
    setV(n);
    if (n !== Number(value)) onChange(n);
  };
  return (
    <input type="number" className="fe-number" aria-label={ariaLabel} value={v} min={min ?? undefined} max={max ?? undefined} step="1" disabled={disabled}
      title={min !== null && max !== null ? `${min} to ${max}` : undefined}
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
  );
}

function TextInput({ value, onChange, disabled, placeholder, className, ariaLabel, fit = false }) {
  const [v, setV] = useState(String(value ?? ''));
  useEffect(() => setV(String(value ?? '')), [value]);
  const commit = () => { if (v !== String(value ?? '')) onChange(v); };
  return (
    <input type="text" className={className} aria-label={ariaLabel} value={v} disabled={disabled} placeholder={placeholder}
      // fit: as wide as what it holds (in a monospace font), so an id shows in full.
      style={fit ? { width: `${Math.max(v.length, 4) + 2}ch` } : undefined}
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
  );
}

function GroupedSelect({ options, value, onChange, allowBlank = true, disabled, placeholder }) {
  const groups = [];
  for (const o of options) {
    const g = o.group ?? '';
    let last = groups[groups.length - 1];
    if (!last || last.g !== g) groups.push(last = { g, opts: [] });
    last.opts.push(o);
  }
  const known = !value || options.some((o) => o.id === value);
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {(allowBlank || placeholder) && <option value="">{placeholder ?? '(none)'}</option>}
      {!known && <option value={value}>{value} (not in this form)</option>}
      {groups.map(({ g, opts }, i) => (g
        ? <optgroup key={i} label={g}>{opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>
        : opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)))}
    </select>
  );
}

/** A list of linked ids, each one clickable, with a menu and Pick to add more. */
function IdList({ value, options, onChange, select, startPick }) {
  const list = ids(value);
  const known = new Set(options.map((o) => o.id));
  return (
    <div className="fe-idlist">
      {list.map((id) => (
        <span key={id} className={`fe-chip ${known.has(id) ? '' : 'is-unknown'}`}>
          {select ? <button className="link" onClick={() => select(id)} title="Select it">{id}</button> : id}
          <button className="fe-x" aria-label={`Remove ${id}`} onClick={() => onChange(joinIds(list.filter((x) => x !== id)))}>×</button>
        </span>
      ))}
      <div className="fe-row">
        <GroupedSelect options={options.filter((o) => !list.includes(o.id))} value="" placeholder="Add…" onChange={(v) => v && onChange(joinIds([...list, v]))} />
        {startPick && <button className="btn small" onClick={startPick} title="Pick it on the form">Pick</button>}
      </div>
    </div>
  );
}

// ---- rules -----------------------------------------------------------------

/**
 * A rule's Then part, one action to a line: what to do (Set, Clear, Hide, Show, Disable, Enable),
 * what to do it to, Pick and help, with "+ Add action" under them. The rule row keeps one column
 * of targets per action; a line added but not yet given a target is held here until it has one.
 */
function ActionRows({ head, start, menus, apply, startPick, rf }) {
  const [pending, setPending] = useState([]);
  const nextKey = useRef(0);
  const saved = RULE_ACTIONS.flatMap((a) => ids(head[a]).map((id) => ({ key: `${a}:${id}`, a, id })));
  const rows = [...saved, ...pending];
  if (!rows.length) rows.push({ key: 'first', a: 'show', id: '', first: true });
  const optionsFor = (a) => (a === 'set' || a === 'clear' ? menus.choices : menus.show);
  // Move one target between action columns (from / to may be null), in one undoable step.
  const move = (from, to) => apply((t) => {
    let r = t;
    if (from && from.id) r = setCell(r, 'rules', start, from.a, joinIds(ids(r.rules[start][from.a]).filter((x) => x !== from.id)));
    if (to && to.id) r = setCell(r, 'rules', start, to.a, joinIds([...new Set([...ids(r.rules[start][to.a]), to.id])]));
    return r;
  });
  const dropPending = (row) => setPending((p) => p.filter((x) => x.key !== row.key));
  const setTarget = (row, id) => {
    if (row.id) {
      move(row, id ? { a: row.a, id } : null);
      if (!id) setPending((p) => [...p, { key: `p${nextKey.current++}`, a: row.a, id: '' }]);
    } else if (id) {
      dropPending(row);
      move(null, { a: row.a, id });
    }
  };
  const setAction = (row, a) => {
    if (row.id) move(row, { a, id: row.id });
    else if (row.first) setPending([{ key: `p${nextKey.current++}`, a, id: '' }]);
    else setPending((p) => p.map((x) => (x.key === row.key ? { ...x, a } : x)));
  };
  const remove = (row) => (row.id ? move(row, null) : dropPending(row));
  const blank = () => ({ key: `p${nextKey.current++}`, a: 'show', id: '' });
  // With no actions yet, the empty first line stays and a second one joins it.
  const addLine = () => setPending((p) => (rows[0].first ? [blank(), blank()] : [...p, blank()]));
  return (
    <>
      {rows.map((row) => (
        <div key={row.key} className="fe-action">
          <select value={row.a} onChange={(e) => setAction(row, e.target.value)} aria-label="Action">
            {RULE_ACTIONS.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
          </select>
          <GroupedSelect options={optionsFor(row.a)} value={row.id} placeholder="Pick what it acts on…" onChange={(v) => setTarget(row, v)} />
          <button className="btn small" title="Pick it on the form"
            onClick={() => startPick(`${ACTION_LABEL[row.a]} in rule ${head.name}`, (id) => setTarget(row, id))}>Pick</button>
          <FieldHelp f={rf[row.a]} />
          {!row.first && <button className="fe-x" aria-label={`Remove ${ACTION_LABEL[row.a]} ${row.id}`.trim()} onClick={() => remove(row)}>×</button>}
        </div>
      ))}
      <button className="btn small fe-add-action" onClick={addLine}>+ Add action</button>
    </>
  );
}

/** How a rule acts on an element, in a few words: "shows it", "hides and sets it"... */
function actsHow(g, id) {
  const head = g.rows[0];
  const eq = String(id).indexOf('=');
  const q = eq > 0 ? String(id).slice(0, eq) : null;
  const verbs = { set: 'sets', clear: 'clears', show: 'shows', hide: 'hides', enable: 'enables', disable: 'disables' };
  const done = RULE_ACTIONS.filter((a) => ids(head[a]).some((x) => x === id || (q && x === q)));
  if (!done.length && ids(head.triggers).includes(id)) return 'triggered by it';
  if (!done.length) return 'acts on it';
  const words = done.map((a) => verbs[a]);
  return `${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]} it`;
}

function RuleCard({ g, tables, schema, className, variation, menus, apply, select, startPick, onRenamed, expanded = false, role = null }) {
  const head = g.rows[0];
  const setRow = (i, field, value) => apply((t) => setCell(t, 'rules', i, field, value));
  const rf = Object.fromEntries(tableFields('rules').map((f) => [f.name, f]));
  const [open, setOpen] = useState(true);
  return (
    <div className="fe-rule">
      <div className="fe-rule-head">
        <button className="fe-toggle" onClick={() => setOpen((x) => !x)} aria-expanded={open}>{open ? '▾' : '▸'}</button>
        <TextInput value={head.name} onChange={(v) => {
          const n = String(v).trim();
          if (!n || n.toLowerCase() === 'or' || ruleGroups(tables.rules).some((x) => x.start !== g.start && String(x.rows[0].name) === n)) return;
          setRow(g.start, 'name', n);
          onRenamed?.(n);
        }} placeholder="rule name" ariaLabel="Rule name" />
        {select && <button className="btn small" disabled={expanded} onClick={() => select(ruleId(head.name))} title={expanded ? 'This rule is shown on its own' : 'Show this rule on its own in the side panel'}>Expand</button>}
        <button className="btn small danger" onClick={() => apply((t) => removeRule(t, g.start))} title="Delete this rule">Delete</button>
      </div>
      {role && <div className="fe-rule-role">This rule {role}.</div>}
      {open && (
        <>
          <TextInput value={head.description} onChange={(v) => setRow(g.start, 'description', v)} placeholder="What the rule is for (optional)" />
          <div className="fe-when">
            {g.rows.map((r, k) => {
              const i = g.start + k;
              const isOr = k > 0 && String(r.name ?? '').trim().toLowerCase() === 'or';
              const q = String(r.question ?? '');
              const tests = conditionTests(tables, schema, className, variation, q);
              const vals = menus.valuesOf.get(q);
              const test = String(r.test ?? '');
              const pickValues = vals?.length && (!test || test === 'equals' || test === 'not equals');
              const noValues = ['answered', 'not answered', 'holds', 'does not hold', 'pressed', 'not pressed', 'shown', 'not shown'].includes(test);
              return (
                <div key={i} className="fe-cond">
                  <span className="fe-cond-word">{k === 0 ? 'When' : isOr ? 'Or' : 'and'}</span>
                  {k === 0 && <span className="fe-cond-help"><FieldHelp f={rf.question} /></span>}
                  <div className="fe-row">
                    <GroupedSelect options={menus.rule_questions} value={q} onChange={(v) => setRow(i, 'question', v)} />
                    <button className="btn small" onClick={() => startPick('When', (id) => {
                      const eq = id.indexOf('=');
                      if (eq > 0 && !id.startsWith('finished:')) apply((t) => setCell(setCell(setCell(t, 'rules', i, 'question', id.slice(0, eq)), 'rules', i, 'test', 'equals'), 'rules', i, 'values', id.slice(eq + 1)));
                      else setRow(i, 'question', id);
                    })} title="Pick it on the form">Pick</button>
                  </div>
                  <select value={test} onChange={(e) => setRow(i, 'test', e.target.value)} aria-label="Test">
                    <option value="">(test)</option>
                    {tests.map((t) => <option key={t} value={t}>{t}</option>)}
                    {test && !tests.includes(test) && <option value={test}>{test}</option>}
                  </select>
                  {!noValues && (pickValues
                    ? <IdList value={r.values} options={vals.map((v) => ({ id: v, label: v }))} onChange={(v) => setRow(i, 'values', v)} />
                    : <TextInput value={r.values ?? ''} onChange={(v) => setRow(i, 'values', v)} placeholder="value" />)}
                  {k > 0 && <button className="fe-x" aria-label="Remove this condition" onClick={() => apply((t) => removeCondition(t, i))}>×</button>}
                </div>
              );
            })}
            <div className="fe-row">
              <button className="btn small" onClick={() => apply((t) => addCondition(t, g.start))}>+ and</button>
              <button className="btn small" onClick={() => apply((t) => addCondition(t, g.start, { or: true }))}>+ or</button>
            </div>
          </div>
          <div className="fe-then">
            <span className="fe-cond-word">Then</span>
            <ActionRows head={head} start={g.start} menus={menus} apply={apply} startPick={startPick} rf={rf} />
          </div>
          <div className="fe-then">
            <div className="fe-label-row"><span className="fe-cond-word">Triggers</span><FieldHelp f={rf.triggers} /></div>
            <IdList
              value={head.triggers}
              options={menus.triggers}
              onChange={(v) => setRow(g.start, 'triggers', v)}
              select={select}
              startPick={() => startPick(`Triggers in rule ${head.name}`, (id) => setRow(g.start, 'triggers', joinIds([...ids(head.triggers), id])))}
            />
            {!ids(head.triggers).length && <span className="muted">None: its messages show when the rule starts to hold.</span>}
          </div>
        </>
      )}
    </div>
  );
}

export { labelOf };
