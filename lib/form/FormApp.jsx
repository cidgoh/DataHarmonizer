// The form page: shows one class of a LinkML schema as a form, with the
// schema's form overlay (extensions.forms) when it has one. Menus, dates and
// free-text lists use DataHarmonizer's own grid editors, and answers are
// checked with DataHarmonizer's Validator.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

// The visual form editor's Edit mode, or null: { pick(questionId, value)
// selects a pulldown's value for editing instead of answering it;
// placeholder(questionId, text) sets a typed answer box's placeholder from
// what is typed in it }.
const EditPickContext = createContext(null);
import { buildFormModel, formVariations, formClasses, schemaLocales } from './model.js';
import {
  emptyResponses, evaluate, messagesFor, toggleChoice, setValue,
  unanswered, answerValues, needsAttention,
} from './engine.js';
import { makeChecker, splitRange, DATE_FORMATS } from './validate.js';
import { Html, plain, firstLine } from './html.jsx';
import { Markdown } from './markdown.jsx';
import { presentationOrder, newSeed } from './order.js';
import { Icon } from './icons.jsx';
import { describeStructuredPattern, fitCase, tr, setUiLanguage } from '../utils/structuredPattern';
import { answersData, answersRecord, responsesFromData } from './answers.js';
import { makeColumn, displayValue } from '../grid/columns.js';
import { SelectEditor, MultiEditor, DateEditor, ChipEditor } from '../grid/editors.jsx';
import helpText from './FORM_ENGINE_HELP.md?raw';

// After a "Finished response" press that brings up a message, wait this long
// before moving to the next question, so the message is seen first.
export const BUTTON_MOVE_DELAY_MS = 2000;
const MESSAGE_LABEL = { advice: 'Advice', alert: 'Alert', info: 'Information', document: 'Document' };
const DELIM = '|';
const CHOOSE = '\u0000choose'; // pick.variation while a menu of forms waits for a choice

/**
 * The whole page. schema: a LinkML schema with induced class attributes.
 * initial: { variation, className, locale } to start with; menu: the names of
 * the forms to offer (one: that form; several: the respondent picks one).
 * onOpenSchema(file): optional, offers "Open a schema" in the menu.
 * onSavePage(pick): optional, offers "Save as one page" (this form, schema included).
 * reveal: show every element, whatever the rules say (the visual editor's
 * "Show all" view). initialView: { kind: 'all' } or { kind: 'section', id }
 * to open on, ahead of the page address. editTools(q, where): optional,
 * controls the visual form editor draws on a question: where 'start' at the
 * far left of its header (before its number), 'end' at the right of its
 * line (after its help icons). With editTools, the red * marks what
 * the schema requires; without, what the form requires. inEditor: the
 * form is drawn in the visual form editor, which leaves out the respondent's
 * menu parts (Answers, Form and its help, the drawer's close button).
 */
// rowEdit: editing one DataHarmonizer row (lib/utils/formRowDialog.js), or
// null: { record (the row's values by slot name), onSave(record, fields),
// onCancel() }. The form, table and "Answers" tools are then left out, and
// the top bar has Save and Cancel.
export default function FormPage({ schema, initial = {}, onOpenSchema, onSavePage, notice: outerNotice, reveal = false, initialView = null, editTools = null, editPick = null, editPlaceholder = null, inEditor = false, rowEdit = null }) {
  const editing = useMemo(() => (editPick || editPlaceholder ? { pick: editPick, placeholder: editPlaceholder } : null), [editPick, editPlaceholder]);
  const allVariations = useMemo(() => formVariations(schema), [schema]);
  const menu = useMemo(() => (Array.isArray(initial.menu) && initial.menu.length ? initial.menu.map(String) : null), [initial.menu]);
  const variations = useMemo(
    () => (menu ? menu.map((n) => allVariations.find((v) => v.name === n)).filter(Boolean) : allVariations),
    [menu, allVariations],
  );
  const classes = useMemo(() => formClasses(schema), [schema]);
  const locales = useMemo(() => schemaLocales(schema), [schema]);
  const [pick, setPick] = useState(() => {
    let variation = initial.variation !== undefined ? initial.variation : variations[0]?.name ?? null;
    // A menu of several forms, none named to start with: the respondent picks.
    if (menu && (initial.variation === undefined || !variations.some((v) => v.name === initial.variation))) {
      variation = variations.length === 1 ? variations[0].name : CHOOSE;
    }
    return { variation, className: initial.className ?? null, locale: initial.locale ?? null };
  });
  const missing = menu ? menu.filter((n) => !allVariations.some((v) => v.name === n)) : [];
  const menuNotice = missing.length ? `There is no form named ${missing.join(', ')} here.` : '';

  const model = useMemo(() => {
    if (pick.variation === CHOOSE) return null;
    try {
      const m = buildFormModel(schema, pick);
      // The words of the form's own controls ("or", a picklist's "(clear)") follow its language.
      setUiLanguage(m.locale || schema?.in_language);
      return m;
    } catch (e) {
      return { error: e.message };
    }
  }, [schema, pick]);

  if (pick.variation === CHOOSE) {
    return (
      <div className="app-error form-chooser">
        <h1>{schema.title || schema.name || 'Forms'}</h1>
        {menuNotice && <p>{menuNotice}</p>}
        {variations.length ? <p>Choose a form:</p> : <p>None of the forms asked for is here.</p>}
        <ul>
          {variations.map((v) => (
            <li key={v.name}>
              <button className="btn" onClick={() => setPick({ ...pick, variation: v.name })}>{v.title}</button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (model.error) {
    return (
      <div className="app-error">
        <h1>Form</h1>
        <p>{model.error}</p>
        {onOpenSchema && <FileButton label="Open a schema" accept=".yaml,.yml,.json" onFile={onOpenSchema} />}
      </div>
    );
  }
  const choose = { variations, classes, locales, pick, setPick, locked: !!menu };
  return (
    <EditPickContext.Provider value={editing}>
    <FormView
      key={`${pick.variation}:${model.className}:${pick.locale}:${model.items.size}`}
      model={model}
      choose={choose}
      onOpenSchema={onOpenSchema}
      onSavePage={onSavePage}
      outerNotice={[outerNotice, menuNotice].filter(Boolean).join(' ')}
      reveal={reveal}
      initialView={initialView}
      editTools={editTools}
      inEditor={inEditor}
      rowEdit={rowEdit}
    />
    </EditPickContext.Provider>
  );
}

function FormView({ model, choose, onOpenSchema, onSavePage, outerNotice, reveal = false, initialView = null, editTools = null, inEditor = false, rowEdit = null }) {
  const { form } = model;
  // A row being edited starts from its own values.
  const [startResponses] = useState(() => {
    if (!rowEdit) return emptyResponses(model);
    try {
      return responsesFromData(model, JSON.stringify(rowEdit.record ?? {})).responses;
    } catch {
      return { values: {} };
    }
  });
  const [responses, setResponses] = useState(startResponses);
  // The row as the form first read it: Save sends it too, so only the
  // answers changed here are written (a value the form can't show, such as
  // one not on its menu, stays in the row).
  const [startRecord] = useState(() => (rowEdit ? answersRecord(model, evaluate(model, startResponses), startResponses) : null));
  const [notes, setNotes] = useState([]); // messages shown in the side panel
  const [docId, setDocId] = useState(null);
  const [guidanceId, setGuidanceId] = useState(null); // the question whose guidance shows
  const [helpOpen, setHelpOpen] = useState(false);
  // The page shown: a section, or all in one. A link to #all or #section=<id> opens there.
  const [view, setView] = useState(() => initialView ?? viewFromHash(model) ?? { kind: 'section', id: model.topSections[0]?.id });
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [showProblems, setShowProblems] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [notice, setNotice] = useState(outerNotice ?? null);
  const [touched, setTouched] = useState(() => new Set());
  const scrollFrom = useRef(null);
  const mainRef = useRef(null);
  const check = useMemo(() => makeChecker(model), [model]);
  // One question and choice order per respondent (see order.js).
  const [seed, setSeed] = useState(() => newSeed());
  const order = useMemo(() => presentationOrder(model, seed), [model, seed]);

  const ruled = useMemo(() => evaluate(model, responses), [model, responses]);
  const state = useMemo(() => (reveal ? { ...ruled, shown: () => true, enabled: () => true, revealAll: true } : ruled), [ruled, reveal]);
  // After a Submit press finds problems, the form points them out until they're fixed.
  const [attempted, setAttempted] = useState(false);
  const [submitted, setSubmitted] = useState(null);
  const [scrollTo, setScrollTo] = useState(null);
  const attention = useMemo(() => (attempted ? needsAttention(model, state, responses, check) : null), [attempted, model, state, responses, check]);

  const showMessages = useCallback((fired) => {
    const docs = fired.filter((f) => f.type === 'document');
    const rest = fired.filter((f) => f.type !== 'document');
    setNotes(rest);
    if (docs.length) setDocId(docs[0].messageId);
  }, []);

  const change = useCallback((next, changed) => {
    const after = evaluate(model, next);
    showMessages(messagesFor(model, state, after, changed));
    setResponses(next);
  }, [model, state, showMessages]);

  const moveTimer = useRef(null);
  useEffect(() => () => clearTimeout(moveTimer.current), []);

  // Where the mouse pointer is now (null after keys or touch), so the next
  // question's first answer can be scrolled to just under it.
  const pointerY = useRef(null);
  useEffect(() => {
    const onPointer = (e) => { pointerY.current = e.pointerType === 'touch' ? null : e.clientY; };
    const onKey = (e) => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) pointerY.current = null; };
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerdown', onPointer, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Scroll to the question after `fromId` and flash it: its first answer
  // (chip, option, pulldown or box) lands under the mouse pointer when there
  // is one and the page can scroll that far; else the question is centred.
  const moveToNextQuestion = useCallback((fromId) => {
    if (!mainRef.current) return;
    const all = [...mainRef.current.querySelectorAll('.element.question')].filter((el) => !el.classList.contains('is-disabled'));
    const i = all.findIndex((el) => el.dataset.element === fromId);
    const next = all[i + 1];
    if (next) {
      if (!scrollUnderPointer(firstAnswer(next), pointerY.current, next)) scrollToElement(next, 'center');
      next.classList.add('flash');
      setTimeout(() => next.classList.remove('flash'), 900);
    }
  }, []);

  const onChoice = (choiceId) => {
    clearTimeout(moveTimer.current);
    const c = model.row(choiceId);
    const q = model.row(c.question);
    if (autoAdvance && !q.multivalued && q.widget !== 'menu' && !answerValues(model, state, responses, q.id).includes(c.value)) scrollFrom.current = q.id;
    change(toggleChoice(model, responses, choiceId), [choiceId, q.id]);
  };

  // A "Finished response" press: its rules give their messages, then the page moves on.
  const onFinished = (q) => {
    clearTimeout(moveTimer.current);
    const id = `finished:${q.id}`;
    const after = evaluate(model, responses, id);
    const fired = messagesFor(model, state, after, [id]);
    showMessages(fired);
    if (autoAdvance) {
      if (fired.length) moveTimer.current = setTimeout(() => moveToNextQuestion(q.id), BUTTON_MOVE_DELAY_MS);
      else moveToNextQuestion(q.id);
    }
  };

  // Move on after a pick-one answer, once the page shows any follow-up questions.
  useEffect(() => {
    const from = scrollFrom.current;
    scrollFrom.current = null;
    if (from) moveToNextQuestion(from);
  }, [responses, moveToNextQuestion]);

  const openHelp = (messageId) => {
    const m = model.row(messageId);
    if (!m) return;
    if (m.type === 'document') setDocId(messageId);
    else setNotes([{ type: 'info', messageId }]);
  };

  const ctx = {
    model, state, responses, check, touched, order, attention,
    onChoice,
    onSubmit: (section) => submit(section),
    onFinished,
    onValue: (qid, v) => change(setValue(responses, qid, v), [qid]),
    onBlur: (qid) => setTouched((t) => (t.has(qid) ? t : new Set([...t, qid]))),
    openHelp,
    openGuidance: setGuidanceId,
    editTools,
  };

  const shownTop = model.topSections.filter((s) => state.shown(s.id));
  const partsOf = (s) => (s.partsAsPages ? s.children.filter((k) => state.shown(k.id)) : []);
  // The menu and the Back/Next order: top-level sections, each followed by
  // its parts when it shows them as pages.
  const nav = shownTop.flatMap((s) => [{ s, depth: 0 }, ...partsOf(s).map((k) => ({ s: k, depth: 1 }))]);
  // Printing (the Print button, or the browser's own print) shows the whole
  // form, all in one, and goes back to the page that was showing after.
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  const printAll = () => {
    flushSync(() => setPrinting(true));
    window.print(); // afterprint puts the page back
  };
  const go = (v, { push = true } = {}) => {
    if (push && (v.kind !== view.kind || v.id !== view.id)) pushView(model, v);
    setView(v);
    setNavOpen(false);
    mainRef.current?.scrollTo?.({ top: 0 });
    window.scrollTo?.({ top: 0 });
    scrollerOf(mainRef.current)?.scrollTo?.({ top: 0 }); // e.g. the visual form editor's form pane
  };
  // The browser's Back and Forward buttons move between the form's pages:
  // each page change is a history entry of this page.
  useEffect(() => {
    try {
      window.history.replaceState({ ...(window.history.state ?? {}), [HISTORY_KEY]: { form: model.form.name, view } }, '');
    } catch { /* history unavailable */ }
    const onPop = (e) => {
      const saved = e.state?.[HISTORY_KEY];
      if (!saved || saved.form !== model.form.name) return;
      const v = saved.view;
      if (v?.kind === 'all' || (v?.kind === 'section' && model.row(v.id))) go(v, { push: false });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  // Answers are saved as data of the schema (DataHarmonizer's JSON data format).
  const presentation = (submitted = false) => ({
    seed: order.randomized ? seed : undefined,
    submitted,
  });
  const saveAnswers = () => {
    download(`${form.name}-answers.json`, JSON.stringify(answersData(model, state, responses, presentation()), null, 2));
  };
  const openAnswers = async (file) => {
    try {
      const { responses: opened, notes: left, form: saved } = responsesFromData(model, await file.text());
      setResponses(opened);
      // The order the answers were given in, if the form shuffles.
      if (Number.isInteger(saved?.seed)) setSeed(saved.seed);
      setNotes([]);
      setNotice(left.length ? left.join(' ') : null);
    } catch (e) {
      setNotice(`Could not open ${file.name}: ${e.message}`);
    }
  };
  const [confirmReset, setConfirmReset] = useState(false);
  const doReset = () => {
    setResponses(emptyResponses(model));
    setTouched(new Set());
    setNotes([]);
    setConfirmReset(false);
  };

  // The section that the menu lists for a section: itself, or the part or top section around it.
  const navSectionOf = (id) => {
    let cur = id;
    for (let i = 0; cur && i < 100; i++) {
      if (model.kindOf(cur) === 'section' && nav.some((x) => x.s.id === cur)) return cur;
      cur = model.parentOf(cur);
    }
    return null;
  };
  const showQuestion = (qid) => {
    const sec = navSectionOf(qid);
    if (view.kind !== 'all' && sec) go({ kind: 'section', id: sec });
    setScrollTo(qid);
  };
  const submit = () => {
    const att = needsAttention(model, state, responses, check);
    if (att.questions.size) {
      setAttempted(true);
      setSubmitted(null);
      setTouched(new Set(model.questions.map((q) => q.id)));
      showQuestion([...att.questions.keys()][0]);
      return;
    }
    const at = new Date().toISOString();
    const file = `${form.name}-submitted.json`;
    download(file, JSON.stringify(answersData(model, state, responses, presentation(true)), null, 2));
    setAttempted(false);
    setSubmitted({ at, file });
    mainRef.current?.scrollTo?.({ top: 0 });
    window.scrollTo?.({ top: 0 });
    scrollerOf(mainRef.current)?.scrollTo?.({ top: 0 }); // e.g. the visual form editor's form pane
  };
  // Scroll to a question that needs attention once its section is showing.
  useEffect(() => {
    if (!scrollTo) return;
    const el = [...(mainRef.current?.querySelectorAll('[data-element]') ?? [])].find((x) => x.dataset.element === scrollTo);
    setScrollTo(null);
    if (el) {
      scrollToElement(el, 'center');
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 900);
    }
  }, [scrollTo, view]);

  const problems = state.looped
    ? [{ level: 'error', text: 'The rules keep changing each other\'s results and never settle. Check rules that set or clear values other rules test.' }, ...model.problems]
    : model.problems;
  const missing = unanswered(model, state, responses);
  const invalid = model.questions.filter((q) => state.shown(q.id) && check(q, responses.values?.[q.id]));

  let main;
  if (view.kind === 'all' || printing) {
    main = shownTop.map((s) => <SectionView key={s.id} section={s} ctx={ctx} depth={0} allParts />);
  } else {
    const s = model.row(view.id);
    const i = nav.findIndex((x) => x.s.id === view.id);
    const prev = nav[i - 1]?.s;
    const next = nav[i + 1]?.s;
    main = (
      <>
        {s && state.shown(view.id)
          ? <SectionView section={s} ctx={ctx} depth={0} onOpenPart={(id) => go({ kind: 'section', id })} />
          : <p className="muted">This section is not shown for the answers given so far.</p>}
        <nav className="pager" aria-label="Section navigation">
          {prev ? <button className="btn" data-edit-nav={prev.id} onClick={() => go({ kind: 'section', id: prev.id })}><Icon name="back" /> {sectionTitle(prev)}</button> : <span />}
          {next && <button className="btn primary" data-edit-nav={next.id} onClick={() => go({ kind: 'section', id: next.id })}>{sectionTitle(next)} <Icon name="arrow" /></button>}
        </nav>
      </>
    );
  }

  const { variations, classes, locales, pick, setPick, locked } = choose;
  return (
    <div className={`app ${navOpen ? 'nav-open' : ''}`}>
      <header className="topbar">
        <button className="icon-btn nav-toggle" aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}><Icon name="menu" /></button>
        <div className="title">
          <span className="form-title" data-edit-id="#form">{form.title}</span>
          {form.version && <span className="version">v{form.version}</span>}
        </div>
        {model.statusIds.length > 0 && (
          <div className="status-chips" role="status" aria-label="Status">
            {model.statusIds.map((id) => (
              <span key={id} className={`chip status ${state.selected.has(id) ? 'on' : ''}`} title={plain(model.row(id).description)}>
                {state.selected.has(id) && <Icon name="check" />}{statusLabel(model.row(id))}
              </span>
            ))}
          </div>
        )}
        {rowEdit && (
          <div className="row-edit-actions">
            <button className="btn" onClick={() => rowEdit.onCancel()}>Cancel</button>
            <button className="btn primary" title="Write these answers to the row" onClick={() => rowEdit.onSave(answersRecord(model, state, responses), model.questions.map((q) => q.id), startRecord)}><Icon name="save" /> Save to row</button>
          </div>
        )}
        {!inEditor && <button className="icon-btn help-btn" aria-label="Form Engine Help" title="Form Engine Help" onClick={() => setHelpOpen(true)}><Icon name="help" /></button>}
      </header>

      {/* On a narrow window the menu is a drawer over the page; a click beside it closes it. */}
      {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}
      <aside className="sidenav" onKeyDown={(e) => { if (e.key === 'Escape') setNavOpen(false); }}>
        {!inEditor && <button className="icon-btn nav-close" aria-label="Close menu" onClick={() => setNavOpen(false)}><Icon name="close" /></button>}
        {((!rowEdit && ((locked ? variations.length > 1 : variations.length > 0) || (!locked && classes.length > 1))) || locales.length > 0) && (
          <div className="form-pickers">
            {!rowEdit && (locked ? variations.length > 1 : variations.length > 0) && (
              <label className="form-select">
                <span>Form</span>
                <select value={pick.variation ?? ''} onChange={(e) => setPick({ ...pick, variation: e.target.value || null, className: null })}>
                  {variations.map((v) => <option key={v.name} value={v.name}>{v.title}</option>)}
                  {!locked && <option value="">No form layout (plain fields)</option>}
                </select>
              </label>
            )}
            {!rowEdit && !locked && !pick.variation && classes.length > 1 && (
              <label className="form-select">
                <span>Table</span>
                <select value={model.className} onChange={(e) => setPick({ ...pick, className: e.target.value })}>
                  {classes.map((c) => <option key={c.name} value={c.name}>{c.title}</option>)}
                </select>
              </label>
            )}
            {locales.length > 0 && (
              <label className="form-select">
                <span>Language</span>
                <select value={pick.locale ?? ''} onChange={(e) => setPick({ ...pick, locale: e.target.value || null })}>
                  <option value="">{model.schema.in_language || 'Default'}</option>
                  {locales.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
        <div className="nav-heading">Sections</div>
        <ul className="nav-list">
          {nav.map(({ s, depth }) => (
            <li key={s.id} className={depth ? 'part' : ''}>
              <button className={view.kind === 'section' && view.id === s.id ? 'active' : ''} data-edit-nav={s.id} onClick={() => go({ kind: 'section', id: s.id })}>
                <Icon name={SECTION_ICON[s.type] || 'list'} /> {sectionTitle(s)}
                {attention?.sections.get(s.id) > 0 && <span className="nav-badge" title="Questions that need attention">{attention.sections.get(s.id)}</span>}
              </button>
            </li>
          ))}
          <li>
            <button className={view.kind === 'all' ? 'active' : ''} onClick={() => go({ kind: 'all' })}><Icon name="all" /> All in one</button>
          </li>
        </ul>
        {/* For someone filling the form in; the visual form editor and a row edit leave it out. */}
        {!inEditor && !rowEdit && <>
        <div className="nav-heading">Answers</div>
        <div className="nav-tools">
          <button className="btn text" onClick={saveAnswers}><Icon name="save" /> Save answers</button>
          <FileButton className="btn text" label={<><Icon name="open" /> Open answers</>} accept=".json,.yaml,.yml,application/json" onFile={openAnswers} />
          <button className="btn text" onClick={printAll}><Icon name="print" /> Print</button>
          <button className="btn text danger" onClick={() => setConfirmReset(true)}><Icon name="reset" /> Start over</button>
          <label className="switch">
            <input type="checkbox" checked={autoAdvance} onChange={(e) => setAutoAdvance(e.target.checked)} />
            <span>Move to the next question</span>
          </label>
        </div>
        <div className="nav-heading">Form</div>
        <div className="nav-tools">
          <button className="btn text" onClick={() => setHelpOpen(true)}><Icon name="help" /> Form Engine Help</button>
          {onOpenSchema && <FileButton className="btn text" label={<><Icon name="open" /> Open a schema</>} accept=".yaml,.yml,.json" onFile={onOpenSchema} />}
          {onSavePage && (
            <button className="btn text" title="Save this form, with everything it needs, as one HTML page to share" onClick={() => onSavePage(choose.pick)}>
              <Icon name="save" /> Save as one page
            </button>
          )}
          {problems.length > 0 && (
            <button className="btn text warn" onClick={() => setShowProblems(true)}><Icon name="alert" /> {problems.length} form {problems.length === 1 ? 'problem' : 'problems'}</button>
          )}
        </div>
        </>}
      </aside>

      <main className="content" ref={mainRef}>
        {notice && <div className="banner error" role="alert">{notice}<button className="icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" /></button></div>}
        {submitted && (
          <div className="banner success" role="status">
            <Icon name="check" /> Submitted {new Date(submitted.at).toLocaleString()}. Your answers were saved as {submitted.file}.
            <button className="icon-btn" aria-label="Dismiss" onClick={() => setSubmitted(null)}><Icon name="close" /></button>
          </div>
        )}
        {attention && attention.questions.size > 0 && (
          <div className="banner attention" role="alert">
            <div>
              <strong>{attention.questions.size} {attention.questions.size === 1 ? 'question needs' : 'questions need'} attention before you can submit.</strong>
              <ul className="attention-list">
                {nav.filter(({ s }) => attention.sections.get(s.id)).map(({ s }) => (
                  <li key={s.id}>
                    <button className="btn text" onClick={() => showQuestion([...attention.questions.keys()].find((q) => navSectionOf(q) === s.id))}>
                      {sectionTitle(s)}: {attention.sections.get(s.id)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {attention && attention.questions.size === 0 && (
          <div className="banner success" role="status"><Icon name="check" /> Everything that needed attention is done. Press Submit again to submit.</div>
        )}
        {/* For someone filling the form in; the editor's Edit mode leaves it out. */}
        {!attention && !editTools && (missing.length > 0 || invalid.length > 0) && (
          <div className="banner muted-banner">
            {[
              missing.length ? `${missing.length} required ${missing.length === 1 ? 'question is' : 'questions are'} not answered yet.` : '',
              invalid.length ? `${invalid.length} ${invalid.length === 1 ? 'answer needs' : 'answers need'} a fix.` : '',
            ].filter(Boolean).join(' ')}
          </div>
        )}
        {view.kind !== 'all' && form.description && view.id === model.topSections[0]?.id && <Html className="form-description" text={form.description} />}
        {main}
      </main>

      <MessagePanel notes={notes} model={model} onClose={() => setNotes([])} onOpenDoc={setDocId} />
      <Dialog open={!!docId} title={docId ? model.row(docId)?.title || 'Document' : ''} onClose={() => setDocId(null)} returnLabel="Return to the form">
        {docId && <Html text={model.row(docId)?.description} />}
      </Dialog>
      <Dialog open={!!guidanceId} title={guidanceId ? `Guidance: ${plain(model.row(guidanceId)?.title ?? guidanceId)}` : ''} onClose={() => setGuidanceId(null)} returnLabel="Return to the form">
        {guidanceId && (model.row(guidanceId)?.guidance ?? []).map((g, i) => <p key={i} className="guidance-text">{g}</p>)}
      </Dialog>
      <Dialog open={helpOpen} title="Form Engine Help" onClose={() => setHelpOpen(false)} returnLabel="Return to the form" wide>
        <Markdown text={helpText} />
      </Dialog>
      {showProblems && (
        <Dialog open title="Form problems" onClose={() => setShowProblems(false)}>
          <p className="muted">These come from the form's own settings, for whoever looks after the form to fix where it was made. The form still runs; parts it can't find are skipped.</p>
          <ul className="problems">{problems.map((p, i) => <li key={i} className={p.level}>{p.text}</li>)}</ul>
        </Dialog>
      )}
      {confirmReset && (
        <ConfirmDialog title="Start over?" text="This clears every answer in the form." okLabel="Clear answers"
          onOk={doReset} onCancel={() => setConfirmReset(false)} />
      )}
    </div>
  );
}

function sectionTitle(s) {
  return s.title || s.id;
}

const SECTION_ICON = { content: 'page', questionnaire: 'list', report: 'doc', printable_form: 'doc' };

function statusLabel(c) {
  const t = firstLine(c.label);
  return t.length > 28 ? `${t.slice(0, 27)}…` : t || c.value;
}

function SectionView({ section, ctx, depth, allParts = false, onOpenPart }) {
  const { model, state } = ctx;
  if (!state.shown(section.id)) return null;
  const disabled = !state.enabled(section.id);
  const H = depth === 0 ? 'h1' : 'h2';
  const kids = section.children.filter((k) => state.shown(k.id));
  const asPages = section.partsAsPages && !allParts && depth === 0 && onOpenPart;
  return (
    <section className={`section type-${section.type} depth-${depth} ${disabled ? 'is-disabled' : ''}`} id={`section-${section.id}`}>
      {section.title && <H className="section-title">{section.title}</H>}
      {section.description && <Html className="section-text" text={section.description} />}
      <ItemList items={ctx.order.items(section)} ctx={ctx} numbered={section.type === 'questionnaire'} />
      {asPages ? (
        <ol className="parts">
          {kids.map((k, i) => (
            <li key={k.id}>
              <button className="part-card" data-edit-nav={k.id} onClick={() => onOpenPart(k.id)}>
                <span className="part-num">{i + 1}</span>
                <span className="part-title">{sectionTitle(k)}</span>
                <Icon name="arrow" />
              </button>
            </li>
          ))}
        </ol>
      ) : kids.map((k) => <SectionView key={k.id} section={k} ctx={ctx} depth={depth + 1} allParts={allParts} />)}
      {section.submitButton && (
        <div className="submit-row">
          <button className="btn primary" disabled={disabled} onClick={() => ctx.onSubmit(section)}><Icon name="send" /> {section.submitButton}</button>
        </div>
      )}
    </section>
  );
}

// Section items in order; runs of references become one reference list.
function ItemList({ items, ctx, numbered }) {
  const { model, state } = ctx;
  const out = [];
  let refs = [];
  let n = 0;
  const flush = () => {
    if (refs.length) out.push(<ReferenceList key={`refs-${refs[0].id}`} refs={refs} ctx={ctx} />);
    refs = [];
  };
  for (const it of items) {
    if (!state.shown(it.id)) continue;
    const row = model.row(it.id);
    if (it.kind === 'reference') { refs.push(row); continue; }
    flush();
    if (it.kind === 'text') out.push(<TextBlock key={it.id} t={row} ctx={ctx} />);
    else out.push(<QuestionView key={it.id} q={row} ctx={ctx} number={numbered ? ++n : null} />);
  }
  flush();
  return out;
}

function TextBlock({ t, ctx }) {
  return (
    <div className={`element is-text ${ctx.state.enabled(t.id) ? '' : 'is-disabled'}`} data-element={t.id} id={`e-${t.id}`}>
      {t.title && <h3 className="block-title">{t.title}</h3>}
      <Html text={t.text} />
      <HelpIcons ids={t.help} ctx={ctx} />
    </div>
  );
}

function ReferenceList({ refs, ctx }) {
  return (
    <ul className="references">
      {refs.map((r) => (
        <li key={r.id} id={`e-${r.id}`} data-element={r.id} className={ctx.state.enabled(r.id) ? '' : 'is-disabled'}>
          <div className="ref-name">
            {r.see_also && /^(https?:|mailto:)/i.test(r.see_also)
              ? <a href={r.see_also} target="_blank" rel="noreferrer noopener">{r.name || r.see_also}</a>
              : <strong>{r.name || r.id}</strong>}
          </div>
          <Html className="ref-text" text={r.description} />
          {r.see_also && <div className="ref-link">{r.see_also}</div>}
        </li>
      ))}
    </ul>
  );
}

function QuestionView({ q, ctx, number }) {
  const { model, state, responses, check, touched } = ctx;
  if (!state.shown(q.id)) return null;
  const enabled = state.enabled(q.id);
  const value = responses.values?.[q.id];
  const problem = check(q, value);
  const showProblem = problem && (touched.has(q.id) || q.kind === 'enum' || q.multivalued);
  const attentionWhy = ctx.attention?.questions.get(q.id);
  const promptId = `prompt-${q.id}`;
  const selectedChoices = q.choices.filter((c) => state.selected.has(c.id));
  const inList = followUpsInList(q);
  // The hint under the wording: the form's own description, else the
  // slot's (which wording of the form's own replaces).
  const hint = q.ownDescription || !q.prompt ? q.description : '';
  return (
    <div className={`element question kind-${q.kind} ${enabled ? '' : 'is-disabled'} ${attentionWhy ? 'needs-attention' : ''} ${q.formRequired ? 'form-required' : ''}`} data-element={q.id} id={`e-${q.id}`}>
      <div className="prompt" id={promptId}>
        {ctx.editTools?.(q, 'start')}
        {number && <span className="qnum">{number}</span>}
        {q.prompt ? <Html text={q.prompt} /> : <span className="html">{q.title}</span>}
        {ctx.editTools
          ? q.schemaRequired && <span className="required" title="Required by the schema">*</span>
          : q.required && <span className="required" title="Required">*</span>}
        <HelpIcons ids={q.help} ctx={ctx} />
        {ctx.editTools?.(q, 'end')}
        {ctx.model.form.showGuidance && q.guidance?.length > 0 && (
          <button type="button" className="guidance-btn" data-edit-tool="guidance" title="Guidance" aria-label={`Guidance on ${plain(q.title)}`}
            onClick={(e) => { e.stopPropagation(); ctx.openGuidance(q.id); }}>?</button>
        )}
      </div>
      {hint
        ? <Html className="hint" text={hint} plainText={!q.ownDescription} />
        : ctx.editTools && <div className="hint fe-hint-empty">Add a description</div>}
      <div className="answer">
        <Control q={q} ctx={ctx} disabled={!enabled} value={value} labelledBy={promptId} />
        {constraintHint(q, ctx.model) && <div className="field-hint">{constraintHint(q, ctx.model)}</div>}
        {showProblem && <div className="field-problem" role="alert"><Icon name="alert" /> {problem}</div>}
        {attentionWhy && !showProblem && <div className="field-problem" role="alert"><Icon name="alert" /> {attentionWhy}</div>}
        {q.finishButton && (
          <div className="question-buttons">
            <button className="btn tonal" data-edit-id={`finished:${q.id}`} disabled={!enabled || !state.enabled(`finished:${q.id}`) || !state.shown(`finished:${q.id}`)} onClick={() => ctx.onFinished(q)}>{q.finishButton}</button>
          </div>
        )}
      </div>
      {(state.revealAll ? q.choices : selectedChoices).map((c) => {
        if (inList.has(c.id)) return null; // shown under its option, in the list
        const ups = model.followUps(c.id).filter((f) => state.shown(f.id));
        if (!ups.length) return null;
        return (
          <div key={c.id} className="followups" aria-label={`Follow-up to ${plain(c.label)}`}>
            {ups.map((f) => <QuestionView key={f.id} q={f} ctx={ctx} number={null} />)}
          </div>
        );
      })}
    </div>
  );
}

// ---- pages and the browser's history ---------------------------------------

const HISTORY_KEY = 'dhFormView';

const viewHash = (v) => (v.kind === 'all' ? '#all' : `#section=${encodeURIComponent(v.id ?? '')}`);

/** A history entry for a page of the form, so the browser's Back button returns to it. */
function pushView(model, v) {
  try {
    window.history.pushState({ [HISTORY_KEY]: { form: model.form.name, view: v } }, '', viewHash(v));
  } catch { /* history unavailable, e.g. in a sandboxed frame */ }
}

/** The page a link's #all or #section=<id> names, if the form has it. */
function viewFromHash(model) {
  const h = typeof window !== 'undefined' ? window.location?.hash ?? '' : '';
  if (h === '#all') return { kind: 'all' };
  const m = /^#section=(.+)$/.exec(h);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  return model.kindOf(id) === 'section' ? { kind: 'section', id } : null;
}

function constraintHint(q, model = null) {
  const has = (v) => v !== undefined && v !== null && v !== '';
  if (q.kind === 'integer' || q.kind === 'decimal') {
    const what = q.kind === 'integer' ? 'A whole number' : 'A number';
    if (has(q.minimum) && has(q.maximum)) return `${what} from ${q.minimum} to ${q.maximum}.`;
    if (has(q.minimum)) return `${what}, at least ${q.minimum}.`;
    if (has(q.maximum)) return `${what}, at most ${q.maximum}.`;
  }
  if ((q.kind === 'date' || q.kind === 'daterange') && (has(q.minimum) || has(q.maximum))) {
    return [has(q.minimum) && `From ${q.minimum}`, has(q.maximum) && `up to ${q.maximum}`].filter(Boolean).join(' ') + '.';
  }
  // A menu-only question needs no format hint; a typed answer does.
  if (q.slot.structured_pattern?.syntax && q.kind !== 'enum') return describeStructuredPattern(q.slot, model?.locale || model?.schema?.in_language);
  if (q.multivalued && q.kind !== 'enum') return 'Type a value and press Enter to add it; add as many as you need.';
  return '';
}

function Control({ q, ctx, disabled, value, labelledBy }) {
  const editCtx = useContext(EditPickContext);
  const onValue = (v) => ctx.onValue(q.id, v);
  const onBlur = () => {
    // Bring typed text into a pure case pattern ({UPPER_CASE}, {lower_case}).
    if (q.kind !== 'enum' && value !== null && value !== undefined) {
      const onMenu = (v) => (q.choices ?? []).some((c) => c.value === v);
      const fit = (v) => (onMenu(v) ? v : fitCase(q.slot, v));
      const fitted = Array.isArray(value) ? value.map(fit) : fit(value);
      if (JSON.stringify(fitted) !== JSON.stringify(value)) onValue(fitted);
    }
    ctx.onBlur(q.id);
  };
  if (q.kind === 'enum' && q.missingChoices) return <ApartControl q={q} ctx={ctx} disabled={disabled} value={value} labelledBy={labelledBy} onBlur={onBlur} />;
  if (q.kind === 'enum') {
    if (q.widget === 'chips') return <ChoiceChips q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} />;
    if (q.widget === 'list') return <ChoiceList q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} />;
    return <EditorField q={q} kind={q.multivalued ? 'multi' : 'select'} value={value} disabled={disabled} onValue={onValue} labelledBy={labelledBy} onBlur={onBlur} />;
  }
  let field;
  // The form's columns setting: the box's width in characters.
  const boxStyle = q.cols ? { width: boxWidth(q.cols), maxWidth: '100%' } : undefined;
  const pickerWidth = q.cols ? boxWidth(q.cols, 36) : undefined; // room for the calendar or clock icon
  if (q.kind === 'date' || q.kind === 'datetime' || q.kind === 'time') {
    field = <EditorField q={q} kind={q.kind} value={value} disabled={disabled} onValue={onValue} labelledBy={labelledBy} onBlur={onBlur} fit={pickerWidth} />;
  } else if (q.kind === 'daterange') {
    field = <DateRangeField q={q} value={value} disabled={disabled} onValue={onValue} labelledBy={labelledBy} onBlur={onBlur} fit={pickerWidth} />;
  } else if (q.multivalued) field = <EditorField q={q} kind="chips" value={value} disabled={disabled} onValue={onValue} labelledBy={labelledBy} onBlur={onBlur} fit={q.cols ? boxWidth(q.cols) : undefined} />;
  else if (editCtx?.placeholder && (q.kind === 'textarea' || !['date', 'datetime', 'time', 'daterange'].includes(q.kind))) {
    field = <PlaceholderBox q={q} onPlaceholder={editCtx.placeholder} multiline={q.kind === 'textarea'} style={boxStyle} />;
  } else if (q.kind === 'textarea') {
    field = <textarea className="field" rows={q.rows} style={boxStyle} value={value ?? ''} disabled={disabled} placeholder={q.placeholder} aria-labelledby={labelledBy} onChange={(e) => onValue(e.target.value)} onBlur={onBlur} />;
  } else {
    const numeric = q.kind === 'integer' || q.kind === 'decimal';
    field = (
      <input className={`field ${numeric ? 'number' : ''}`} style={boxStyle} type="text" inputMode={q.kind === 'integer' ? 'numeric' : numeric ? 'decimal' : undefined}
        value={value ?? ''} disabled={disabled} placeholder={q.placeholder} aria-labelledby={labelledBy}
        onChange={(e) => onValue(e.target.value)} onBlur={onBlur}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); focusNextQuestion(e.currentTarget); } }} />
    );
  }
  if (!q.extraChoices) return field;
  // A typed answer or one of the menu's values (e.g. "Not applicable"):
  // chips when they fit on one row, else a pulldown.
  const typed = value !== undefined && value !== null && value !== '' && !q.choices.some((c) => c.value === value);
  // menu_beside_input makes the menu a pulldown even where chips would fit.
  const besideBox = ctx.model.form.menuBesideInput;
  const pulldown = !(q.extraWidget === 'chips' && !besideBox) && q.extraWidget !== 'list';
  const placeholder = q.choices.every((c) => c.missing) ? tr('picklist-missing-value') : tr('picklist-choose');
  // A pulldown sits on the box's line, as wide as its longest value.
  return (
    <div className={`with-menu ${pulldown ? 'inline' : ''}`}>
      {field}
      <div className="or-choose">
        <span className="muted">{tr('picklist-or')}</span>
        {!pulldown
          ? q.extraWidget === 'list'
            ? <ChoiceList q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} inline />
            : <ChoiceChips q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} />
          : <EditorField q={q} kind="select" value={typed ? '' : value} disabled={disabled} onValue={onValue} labelledBy={labelledBy} onBlur={onBlur} placeholder={placeholder} fit={fitWidth(q.choices, placeholder)} />}
      </div>
    </div>
  );
}

/** The question's choices in presented order, only those in `only` when given. */
const presented = (ctx, q, only) => {
  const keep = only ? new Set(only.map((c) => c.id)) : null;
  return ctx.order.choices(q).filter((c) => ctx.state.shown(c.id) && (!keep || keep.has(c.id)));
};

/**
 * A menu question whose missing-value codes show apart (missing_values_apart):
 * the content values as the question's own widget, then "or" and the codes as
 * chips, a list or a pulldown. Picking a code clears the content answers.
 */
function ApartControl({ q, ctx, disabled, value, labelledBy, onBlur }) {
  const missing = q.missingChoices;
  const missingValues = new Set(missing.map((c) => c.value));
  const content = q.choices.filter((c) => !missingValues.has(c.value));
  const values = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
  const contentPicked = values.filter((v) => !missingValues.has(v));
  const missingPicked = values.filter((v) => missingValues.has(v));
  const qContent = { ...q, choices: content };
  const qMissing = { ...q, choices: missing, multivalued: false };
  const setContent = (v) => {
    const list = Array.isArray(v) ? v : v ? [v] : [];
    ctx.onValue(q.id, q.multivalued ? list : list[0] ?? '');
  };
  const setMissing = (v) => ctx.onValue(q.id, v ? (q.multivalued ? [v] : v) : '');
  const besideBox = ctx.model.form.menuBesideInput;
  const mainIsMenu = q.widget !== 'chips' && q.widget !== 'list';
  // Beside a pulldown (menus beside boxes), the codes are a pulldown too, so both fit on one line.
  const pulldown = !(q.extraWidget === 'chips' && !(besideBox && mainIsMenu)) && q.extraWidget !== 'list';
  let main;
  if (q.widget === 'chips') main = <ChoiceChips q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} only={content} />;
  else if (q.widget === 'list') main = <ChoiceList q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} only={content} />;
  else {
    main = <EditorField q={qContent} kind={q.multivalued ? 'multi' : 'select'} value={q.multivalued ? contentPicked : contentPicked[0] ?? ''}
      disabled={disabled} onValue={setContent} labelledBy={labelledBy} onBlur={onBlur} />;
  }
  return (
    <div className={`with-menu missing-apart ${pulldown ? 'inline' : ''}`}>
      {main}
      <div className="or-choose">
        <span className="muted">{tr('picklist-or')}</span>
        {!pulldown
          ? q.extraWidget === 'list'
            ? <ChoiceList q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} inline only={missing} />
            : <ChoiceChips q={q} ctx={ctx} disabled={disabled} labelledBy={labelledBy} only={missing} />
          : <EditorField q={qMissing} kind="select" value={missingPicked[0] ?? ''} disabled={disabled} onValue={setMissing}
              labelledBy={labelledBy} onBlur={onBlur} placeholder={tr('picklist-missing-value')} fit={fitWidth(missing, tr('picklist-missing-value'))} />}
      </div>
    </div>
  );
}

function ChoiceChips({ q, ctx, disabled, labelledBy, only }) {
  const { state, responses } = ctx;
  return (
    <div className="chips" role={q.multivalued ? 'group' : 'radiogroup'} aria-labelledby={labelledBy}>
      {presented(ctx, q, only).map((c) => {
        const on = state.selected.has(c.id);
        const byRule = on && !pickedBy(q, responses, c);
        const off = disabled || !state.enabled(c.id);
        return (
          <button key={c.id} type="button" role={q.multivalued && !c.exclusive ? 'checkbox' : 'radio'} aria-checked={on} disabled={off}
            className={`chip choice ${on ? 'on' : ''} ${byRule ? 'by-rule' : ''}`} onClick={() => ctx.onChoice(c.id)} id={`c-${c.id}`}
            title={c.exclusive && q.multivalued ? 'Choosing this clears the other choices' : undefined}>
            {on && <Icon name="check" />}<Html inline text={c.label} />
          </button>
        );
      })}
    </div>
  );
}

function pickedBy(q, responses, c) {
  const v = responses.values?.[q.id];
  return Array.isArray(v) ? v.includes(c.value) : v === c.value;
}

/**
 * The choices whose follow-up questions show right under their option: those
 * of a question shown as a list, one option to a line (not the "or" codes).
 */
function followUpsInList(q) {
  if (q.kind !== 'enum' || q.widget !== 'list') return new Set();
  const missing = new Set((q.missingChoices ?? []).map((c) => c.id));
  return new Set(q.choices.filter((c) => !missing.has(c.id)).map((c) => c.id));
}

function ChoiceList({ q, ctx, disabled, labelledBy, inline = false, only }) {
  const { state, responses } = ctx;
  const withUps = inline ? new Set() : followUpsInList(q);
  const list = presented(ctx, q, only);
  // Values from several enumerations: each enumeration's title heads its values.
  const grouped = new Set(list.map((c) => c.enumName ?? '')).size > 1;
  return (
    <div className={`options ${inline ? 'inline' : ''}`} role={q.multivalued ? 'group' : 'radiogroup'} aria-labelledby={labelledBy}>
      {list.map((c, i) => {
        const heading = grouped && (i === 0 || list[i - 1].enumName !== c.enumName)
          ? <div key={`h-${c.enumName}`} className="option-heading" role="presentation">{c.enumTitle || c.enumName}</div> : null;
        const on = state.selected.has(c.id);
        const byRule = on && !pickedBy(q, responses, c);
        const off = disabled || !state.enabled(c.id);
        const role = q.multivalued && !c.exclusive ? 'checkbox' : 'radio';
        return (
          <React.Fragment key={c.id}>
          {heading}
          <div className={`option ${on ? 'on' : ''} ${off ? 'is-disabled' : ''} ${byRule ? 'by-rule' : ''}`} style={c.depth ? { marginLeft: c.depth * 24 } : undefined}>
            <button type="button" role={role} aria-checked={on} disabled={off} className="option-hit" onClick={() => ctx.onChoice(c.id)} id={`c-${c.id}`}>
              <span className={`mark ${role}`} aria-hidden="true">{on && <Icon name={role === 'radio' ? 'dot' : 'check'} />}</span>
              <span className="option-body">
                <Html className="option-text" text={c.label} />
                {c.description && <Html className="option-hint" text={c.description} />}
              </span>
            </button>
            <HelpIcons ids={c.help} ctx={ctx} />
            {byRule && <span className="rule-note" title="Selected by the form's rules">auto</span>}
          </div>
          {withUps.has(c.id) && (state.revealAll || on) && (() => {
            const ups = ctx.model.followUps(c.id).filter((f) => state.shown(f.id));
            return ups.length > 0 && (
              <div className="followups in-list" aria-label={`Follow-up to ${plain(c.label)}`}>
                {ups.map((f) => <QuestionView key={f.id} q={f} ctx={ctx} number={null} />)}
              </div>
            );
          })()}
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ---- DataHarmonizer editors in a form field ---------------------------------

/**
 * A menu's options; when the values come from more than one enumeration,
 * each enumeration's values are headed by its title (a heading that can't be picked).
 */
function menuSource(choices) {
  const grouped = new Set(choices.map((c) => c.enumName ?? '')).size > 1;
  const out = [];
  let last = null;
  for (const c of choices) {
    const group = c.enumName ?? '';
    if (grouped && group !== last) {
      out.push({ _id: `\u0000${group}`, label: c.enumTitle || group, isGroupHeader: true, optgroup: group });
      last = group;
    }
    out.push({ _id: c.value, label: plain(c.label), depth: c.depth, ...(grouped ? { optgroup: group } : {}) });
  }
  return out;
}

function columnFor(q, kind) {
  if (kind === 'select' || kind === 'multi') {
    const source = menuSource(q.choices);
    const col = makeColumn({ source, multivalued: kind === 'multi' }, 0, { multivaluedDelimiter: DELIM });
    // A form's menu question takes only its menu's values: typed text is a filter, never an answer.
    col.menuOnly = true;
    return col;
  }
  if (kind === 'date' || kind === 'datetime' || kind === 'time') {
    const col = makeColumn({ type: `dh.${kind}` }, 0, DATE_FORMATS);
    if (q.choices.length) {
      // The slot's menu (e.g. missing-value codes) beside the calendar.
      const source = menuSource(q.choices);
      const menu = makeColumn({ source }, 0, {});
      col.source = source;
      col.optionById = menu.optionById;
      col.labelOf = menu.labelOf;
      col.resolve = menu.resolve;
    }
    return col;
  }
  return makeColumn({ type: 'text' }, 0, { multivaluedDelimiter: DELIM });
}

const EDITOR = { select: SelectEditor, multi: MultiEditor, chips: ChipEditor, date: DateEditor, datetime: DateEditor, time: DateEditor };

/**
 * A field box showing the answer; clicking it (or Enter) opens the
 * DataHarmonizer grid editor for that kind of value in the box.
 */
const FOCUSABLE = 'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), .editor-field[tabindex="0"], button.chip:not([disabled])';

/**
 * Moves the keyboard to the first answer box of the question after the one
 * holding `el`, as Enter does after typing an answer. False when there is none.
 */
/** A question's first answer control: a chip, an option, a pulldown or a box. */
export function firstAnswer(questionEl) {
  return questionEl?.querySelector?.('.choice, .option-hit, select, textarea, input:not([type="hidden"]), [role="combobox"]') ?? null;
}

/**
 * Bring `el` into view by scrolling only the box it scrolls in (block:
 * 'start', 'center' or 'nearest'). Unlike scrollIntoView, this never moves
 * the pages around a frame, such as Schema Builder around the visual form
 * editor. With no scrolling box, the page itself scrolls.
 */
export function scrollToElement(el, block = 'center') {
  if (!el) return;
  const box = scrollerOf(el);
  if (!box) { el.scrollIntoView?.({ behavior: 'smooth', block }); return; }
  const b = box.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // What can be seen starts below a sticky bar at the top (the form's title bar).
  const top = Math.max(b.top, visibleTop(box, el));
  const seen = box.clientHeight - (top - b.top);
  const offset = r.top - top; // where it is now, within what can be seen
  let by;
  if (block === 'start') by = offset - 8;
  else if (block === 'nearest') {
    if (offset >= 0 && offset + r.height <= seen) return;
    by = offset < 0 ? offset - 8 : offset + r.height - seen + 8;
  } else by = offset - (seen - r.height) / 2;
  box.scrollTo?.({ top: box.scrollTop + by, behavior: 'smooth' });
}

/** The top of what can be seen in a scrolling box (or the page), below a sticky top bar in it. */
function visibleTop(box, el) {
  let top = box ? box.getBoundingClientRect().top : 0;
  const bar = (el?.ownerDocument ?? document).querySelector('.topbar');
  if (bar && (!box || box.contains(bar))) {
    const b = bar.getBoundingClientRect();
    if (b.bottom > top && b.top <= top + 1) top = b.bottom;
  }
  return top;
}

/** The element that scrolls `el` up and down: its nearest scrolling ancestor, else the page. */
function scrollerOf(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight <= p.clientHeight) continue; // can't scroll: no need to read its style
    const oy = window.getComputedStyle?.(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Scroll so `target`'s middle sits at height `y` (a pointer's clientY), but
 * never so far that the top of `question` (the question it answers) goes
 * above the top of the scrolling area (under a sticky top bar, if any): the
 * question's wording stays in view, and the answer lands as near the
 * pointer as that allows. Returns false (nothing done) when there is no
 * target or no pointer. The browser stops the scroll at the top or end of
 * the page.
 */
export function scrollUnderPointer(target, y, question = null) {
  if (!target || typeof y !== 'number') return false;
  const r = target.getBoundingClientRect();
  let by = r.top + r.height / 2 - y;
  const box = scrollerOf(target);
  if (question && by > 0) {
    const top = visibleTop(box, question) + 8;
    const qTop = question.getBoundingClientRect().top;
    if (qTop - by < top) by = Math.max(0, qTop - top);
  }
  if (!by) return true;
  if (box) box.scrollBy?.({ top: by, behavior: 'smooth' });
  else window.scrollBy?.({ top: by, behavior: 'smooth' });
  return true;
}

export function focusNextQuestion(el) {
  const here = el?.closest?.('.element.question');
  if (!here) return false;
  const all = [...(here.ownerDocument ?? document).querySelectorAll('.element.question')];
  for (const q of all.slice(all.indexOf(here) + 1)) {
    if (q.classList.contains('is-disabled')) continue;
    const target = q.querySelector(FOCUSABLE);
    if (!target) continue;
    target.focus({ preventScroll: true });
    scrollToElement(target, 'nearest');
    return true;
  }
  return false;
}

/**
 * In the visual form editor's Edit mode, a question's answer box: what is
 * typed in it becomes the question's placeholder (Enter or leaving the box),
 * shown greyed in the box as respondents will see it.
 */
function PlaceholderBox({ q, onPlaceholder, multiline, style }) {
  const [text, setText] = useState('');
  const save = () => {
    const t = text.trim();
    setText('');
    if (t && t !== q.placeholder) onPlaceholder(q.id, t);
  };
  const props = {
    className: 'field fe-placeholder-box',
    value: text,
    placeholder: q.placeholder || 'Type a placeholder',
    'data-edit-placeholder': q.id,
    title: 'Type here to set the placeholder: the greyed example shown in the empty box',
    'aria-label': `Placeholder for ${q.id}`,
    onChange: (e) => setText(e.target.value),
    onBlur: save,
    onKeyDown: (e) => {
      if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); save(); }
      if (e.key === 'Escape') setText('');
    },
  };
  return multiline ? <textarea rows={q.rows} style={style} {...props} /> : <input type="text" style={style} {...props} />;
}

/** A box's width for so many characters of typing, plus its padding (and any icon). */
const boxWidth = (cols, extra = 18) => `calc(${cols}ch + ${extra}px)`;

/** A pulldown's width to show its longest value (or its placeholder) in full, plus room for the arrow. */
function fitWidth(choices, placeholder = '') {
  const plain = (s) => String(s ?? '').replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
  const n = Math.max(plain(placeholder).length, ...choices.map((c) => plain(c.label ?? c.value).length), 4);
  return `calc(${n}ch + 44px)`;
}

function EditorField({ q, kind, value, disabled, onValue, labelledBy, onBlur, placeholder, fit }) {
  const [editing, setEditing] = useState(false);
  const boxRef = useRef(null);
  const enterRef = useRef(false); // the editor closed by Enter, not by a click
  const column = useMemo(() => columnFor(q, kind), [q, kind]);
  const multi = kind === 'multi' || kind === 'chips';
  const stored = multi ? (Array.isArray(value) ? value.join(DELIM) : value ?? '') : value ?? '';
  const items = multi ? (Array.isArray(value) ? value : value ? String(value).split(DELIM) : []) : [];
  const Editor = EDITOR[kind];
  // In the visual form editor, a pick from a pulldown selects that value to edit; the answer stays as it is.
  const editPick = useContext(EditPickContext)?.pick;
  const picksToEdit = !!editPick && (kind === 'select' || kind === 'multi');
  const commit = (v, move) => {
    setEditing(false);
    onBlur?.();
    if (picksToEdit) {
      const now = multi ? (v ? String(v).split(DELIM).map((x) => x.trim()).filter(Boolean) : []) : [v].filter(Boolean);
      const added = now.find((x) => !items.includes(x)) ?? now.at(-1);
      if (added) editPick(q.id, added);
      return;
    }
    if (multi) onValue(v ? String(v).split(DELIM).map((x) => x.trim()).filter(Boolean) : []);
    else onValue(v ?? '');
    // Enter (the grid editors' "down") goes on to the next question; anything else stays here.
    const byEnter = enterRef.current;
    enterRef.current = false;
    setTimeout(() => { if (!(byEnter && move === 'down' && focusNextQuestion(boxRef.current))) boxRef.current?.focus({ preventScroll: true }); }, 0);
  };
  const shown = multi
    ? items.map((v) => (kind === 'multi' ? column.optionById?.get(v)?.label ?? v : v))
    : displayValue(column, stored);
  return (
    <div
      ref={boxRef}
      className={`field editor-field kind-${kind} ${editing ? 'editing' : ''} ${disabled ? 'is-disabled' : ''} ${fit ? 'fit' : ''}`}
      style={fit ? { width: fit } : undefined}
      data-edit-menu={picksToEdit ? q.id : undefined}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-labelledby={labelledBy}
      aria-disabled={disabled}
      onClick={() => (picksToEdit || !disabled) && !editing && setEditing(true)}
      onKeyDownCapture={(e) => { if (editing) enterRef.current = e.key === 'Enter' && !e.shiftKey; }}
      onKeyDown={(e) => {
        if (!editing && !disabled && (e.key === 'Enter' || e.key === ' ' || e.key === 'F2')) {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      {editing ? (
        <Editor column={column} value={stored} initial={null} anchor={boxRef.current} commit={commit} cancel={() => setEditing(false)}
          onToggle={picksToEdit && kind === 'multi' ? (id) => editPick(q.id, id) : undefined} />
      ) : multi ? (
        items.length ? <span className="value-chips">{shown.map((t, i) => <span key={i} className="value-chip">{t}</span>)}</span>
          : <span className="placeholder">{placeholder || (kind === 'multi' ? tr('picklist-choose') : tr('picklist-add'))}</span>
      ) : (
        shown ? <span className="value">{shown}</span>
          : <span className="placeholder">{placeholder || (kind === 'select' ? tr('picklist-choose') : column.format || '')}</span>
      )}
      {!editing && <Icon name={kind === 'select' || kind === 'multi' ? 'chevron' : multi ? 'plus' : 'calendar'} />}
    </div>
  );
}

function DateRangeField({ q, value, disabled, onValue, labelledBy, onBlur, fit }) {
  const [start, end] = splitRange(value);
  const set = (a, b) => onValue(a || b ? `${a}/${b}` : '');
  const dq = { ...q, choices: [] };
  return (
    <div className="date-range">
      <span className="muted">From</span>
      <EditorField q={dq} kind="date" value={start} disabled={disabled} onValue={(v) => set(v, end)} labelledBy={labelledBy} onBlur={onBlur} fit={fit} />
      <span className="muted">to</span>
      <EditorField q={dq} kind="date" value={end} disabled={disabled} onValue={(v) => set(start, v)} labelledBy={labelledBy} onBlur={onBlur} fit={fit} />
    </div>
  );
}

// ---- side panel, dialogs ------------------------------------------------------

function HelpIcons({ ids, ctx }) {
  const msgs = (ids ?? []).map((id) => ctx.model.row(id)).filter(Boolean);
  if (!msgs.length) return null;
  return (
    <span className="help-icons">
      {msgs.map((m) => {
        const label = m.title || (m.type === 'document' ? 'Read the document' : 'Help');
        return (
          <button key={m.id} type="button" className="icon-btn small" data-edit-id={m.id} title={label} aria-label={label} onClick={() => ctx.openHelp(m.id)}>
            <Icon name={m.type === 'document' ? 'book' : 'info'} />
          </button>
        );
      })}
    </span>
  );
}

function MessagePanel({ notes, model, onClose, onOpenDoc }) {
  if (!notes.length) return null;
  return (
    <aside className="message-panel" aria-live="polite">
      <div className="message-head">
        <span>Messages</span>
        <button className="icon-btn" aria-label="Close messages" onClick={onClose}><Icon name="close" /></button>
      </div>
      {notes.map((n, i) => {
        const m = model.row(n.messageId);
        if (!m) return null;
        return (
          <div key={`${n.messageId}-${i}`} className={`message ${n.type}`}>
            <div className="message-type"><Icon name={n.type === 'alert' ? 'alert' : n.type === 'advice' ? 'bulb' : 'info'} /> {MESSAGE_LABEL[n.type]}{m.title ? `: ${m.title}` : ''}</div>
            <Html text={m.description} />
            {m.type === 'document' && <button className="btn text" onClick={() => onOpenDoc(m.id)}>Open as a page</button>}
          </div>
        );
      })}
    </aside>
  );
}

function Dialog({ open, title, onClose, children, returnLabel, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close?.();
  }, [open]);
  return (
    <dialog ref={ref} className={`doc-dialog ${wide ? 'wide' : ''}`} onClose={onClose} onCancel={onClose}>
      {open && (
        <>
          <div className="dialog-head">
            <h2>{title}</h2>
            <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
          </div>
          <div className="dialog-body">{children}</div>
          {returnLabel && <div className="dialog-foot"><button className="btn primary" onClick={onClose}><Icon name="back" /> {returnLabel}</button></div>}
        </>
      )}
    </dialog>
  );
}

function ConfirmDialog({ title, text, okLabel, onOk, onCancel }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.showModal?.(); }, []);
  return (
    <dialog ref={ref} className="doc-dialog small" onClose={onCancel} onCancel={onCancel}>
      <div className="dialog-head"><h2>{title}</h2></div>
      <div className="dialog-body"><p>{text}</p></div>
      <div className="dialog-foot gap">
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary danger-fill" onClick={onOk}>{okLabel}</button>
      </div>
    </dialog>
  );
}

export function FileButton({ label, accept, onFile, className = 'btn' }) {
  const ref = useRef(null);
  return (
    <>
      <button type="button" className={className} onClick={() => ref.current?.click()}>{label}</button>
      <input ref={ref} type="file" accept={accept} hidden onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) onFile(f);
        e.target.value = '';
      }} />
    </>
  );
}

function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

export { firstLine };
