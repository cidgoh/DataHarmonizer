// The form rule engine.
//
// Everything a respondent sees follows from two things: the form model and
// the respondent's answers. evaluate() works out which items are shown and
// enabled, which menu values count as selected, and which rules hold. It is a
// pure function, so React can call it on every change.
//
// Rules run in order. A rule holds when its conditions match (all, any or
// none of them). Its "then" actions apply while it holds and its "else"
// actions while it does not. When two rules act on the same item, the later
// one wins. Because rules can test values that other rules set, evaluation
// repeats until nothing changes (or reports a loop after MAX_PASSES).
//
// Showing an item also shows its question and sections (withContainers()),
// so a rule can reveal one item of a hidden part of a form. A follow-up
// question still needs the value it follows.
//
// A menu value counts as selected when a rule sets it, or when the
// respondent picked it and it is shown and enabled, along with its question,
// any value that question follows, and its section. So answers inside a
// follow-up question stop counting once the value it follows is cleared.
// Typed answers count the same way: only while their question is shown.
//
// Advice, alert, info and document actions are not state: they are messages
// that appear in response to a change (see messagesFor()).

import { MESSAGE_ACTIONS } from './model.js';

const MAX_PASSES = 25;

const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

/** Answers to start from: menu values the form marks as selected. */
export function emptyResponses(model) {
  const values = {};
  for (const c of model.choices) {
    if (!c.selected) continue;
    const q = model.row(c.question);
    if (q.multivalued) values[q.id] = [...(values[q.id] ?? []), c.value];
    else values[q.id] = c.value;
  }
  return { values };
}

/** A question's entered values as a list of strings. */
function entered(q, responses) {
  const v = responses.values?.[q.id];
  if (blank(v)) return [];
  return (Array.isArray(v) ? v : [v]).map(String).filter((x) => x.trim() !== '');
}

/** The menu values the respondent picked, as choice IDs. */
function pickedChoices(model, responses) {
  const out = new Set();
  for (const q of model.questions) {
    if (!q.choices.length) continue;
    for (const v of entered(q, responses)) {
      const c = q.choices.find((x) => x.value === v);
      if (c) out.add(c.id);
    }
  }
  return out;
}

function initialFlags(row) {
  const init = row?.initially || 'visible';
  return { shown: init !== 'hidden', enabled: init !== 'disabled' };
}

function num(v) {
  if (v === null || v === undefined || String(v).trim() === '') return NaN;
  return Number(v);
}

function compare(a, b) {
  const x = num(a);
  const y = num(b);
  if (!Number.isNaN(x) && !Number.isNaN(y)) return x < y ? -1 : x > y ? 1 : 0;
  return String(a).localeCompare(String(b));
}

/**
 * A question's answer as a list of strings: selected menu values in menu
 * order, then any typed value that is not a menu value. Empty while the
 * question is not shown.
 */
export function answerValues(model, state, responses, qid) {
  const q = model.row(qid);
  if (!q || model.kindOf(qid) !== 'question') return [];
  if (state.shown && !state.shown(qid)) return [];
  const out = q.choices.filter((c) => state.selected.has(c.id)).map((c) => c.value);
  if (q.kind !== 'enum') for (const v of entered(q, responses)) if (!q.choices.some((c) => c.value === v)) out.push(v);
  return out;
}

function testCondition(model, ctx, cond) {
  // anyOf / allOf / not, from preconditions (see conditions.js)
  if (cond.anyOf) return cond.anyOf.some((c) => testCondition(model, ctx, c));
  if (cond.allOf) return cond.allOf.every((c) => testCondition(model, ctx, c));
  if (cond.not) return !testCondition(model, ctx, cond.not);
  const { subject, operator, value } = cond;
  const kind = model.kindOf(subject);
  let truth;
  if (kind === 'choice') truth = ctx.selected.has(subject);
  else if (kind === 'button') truth = ctx.pressed === subject;
  else if (kind === 'rule') truth = ctx.holds(subject);
  else if (kind === 'section' || kind === 'text') truth = ctx.shown(subject);
  else if (kind === 'question') {
    const vals = answerValues(model, ctx, ctx.responses, subject);
    truth = vals.length > 0;
    const v = String(value ?? '');
    switch (operator) {
      case 'equals': return vals.some((x) => compare(x, v) === 0);
      case 'not_equals': return !vals.some((x) => compare(x, v) === 0);
      case 'less_than': return vals.some((x) => compare(x, v) < 0);
      case 'at_most': return vals.some((x) => compare(x, v) <= 0);
      case 'greater_than': return vals.some((x) => compare(x, v) > 0);
      case 'at_least': return vals.some((x) => compare(x, v) >= 0);
      case 'contains': return vals.some((x) => x.toLowerCase().includes(v.toLowerCase()));
      case 'matches': {
        try {
          const re = new RegExp(v);
          return vals.some((x) => re.test(x));
        } catch {
          return false;
        }
      }
      case 'count_at_least': return vals.length >= num(v);
      case 'count_at_most': return vals.length <= num(v);
      default: break;
    }
  } else truth = false; // unknown subject: reported by the model
  return operator === 'is_false' ? !truth : truth;
}

function ruleHolds(model, ctx, rule) {
  const results = rule.conditions.map((c) => testCondition(model, ctx, c));
  if (rule.match === 'any') return results.some(Boolean);
  if (rule.match === 'none') return !results.some(Boolean);
  return results.every(Boolean);
}

/**
 * Work out the state of the form for the given answers.
 * pressed: the ID of a "Finished response" button being pressed right now, if any.
 * Returns { shown(id), enabled(id), selected: Set of choice IDs, holds: Map, looped }.
 */
export function evaluate(model, responses, pressed = null) {
  const user = pickedChoices(model, responses);
  let selected = new Set(user);
  let holds = new Map();
  let looped = true;
  let flags;
  let eff;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    flags = new Map();
    const flag = (id) => {
      if (!flags.has(id)) flags.set(id, initialFlags(model.row(id)));
      return flags.get(id);
    };
    const ruleSet = new Set();
    const ruleClear = new Set();
    const newHolds = new Map();
    const ctx = {
      responses,
      pressed,
      selected,
      holds: (id) => (newHolds.has(id) ? newHolds.get(id) : holds.get(id) ?? false),
      shown: (id) => (eff ? eff.shown(id) : flag(id).shown),
    };

    for (const rule of model.rules) {
      const h = ruleHolds(model, ctx, rule);
      newHolds.set(rule.id, h);
      for (const a of rule.actions) {
        if ((a.branch === 'else') === h) continue;
        for (const t of a.targets) {
          switch (a.action) {
            case 'show': for (const id of withContainers(model, t)) flag(id).shown = true; break;
            case 'hide': flag(t).shown = false; break;
            case 'enable': flag(t).enabled = true; break;
            case 'disable': flag(t).enabled = false; break;
            case 'set': ruleSet.add(t); ruleClear.delete(t); break;
            case 'clear': ruleClear.add(t); ruleSet.delete(t); break;
            default: break;
          }
        }
      }
    }

    eff = effective(model, flag, (id) => ruleSet.has(id) || (!ruleClear.has(id) && selected.has(id)));
    const newSelected = new Set();
    for (const c of model.choices) {
      if (ruleSet.has(c.id)) newSelected.add(c.id);
      else if (!ruleClear.has(c.id) && user.has(c.id) && eff.shown(c.id) && eff.enabled(c.id)) newSelected.add(c.id);
    }

    const same = newSelected.size === selected.size && [...newSelected].every((x) => selected.has(x))
      && newHolds.size === holds.size && [...newHolds].every(([k, v]) => holds.get(k) === v);
    selected = newSelected;
    holds = newHolds;
    if (same) {
      looped = false;
      break;
    }
  }

  const finalEff = effective(model, (id) => flags.get(id) ?? initialFlags(model.row(id)), (id) => selected.has(id));
  return { shown: finalEff.shown, enabled: finalEff.enabled, selected, holds, looped };
}

/** An item and the items that contain it, up to a follow-up question. */
export function withContainers(model, id) {
  const out = [id];
  let cur = id;
  for (let i = 0; i < 50; i++) {
    const kind = model.kindOf(cur);
    if (kind === 'question' && model.row(cur).follows) break;
    cur = model.parentOf(cur);
    if (!cur) break;
    out.push(cur);
  }
  return out;
}

// Shown and enabled with the containers taken into account: a value needs its
// question, a follow-up question needs its value selected, everything needs
// its section and parent sections.
function effective(model, flag, isSelected) {
  const shownMemo = new Map();
  const enabledMemo = new Map();
  const shown = (id, depth = 0) => {
    if (shownMemo.has(id)) return shownMemo.get(id);
    if (!model.kindOf(id) || depth > 200) return false;
    let v = flag(id).shown;
    const row = model.row(id);
    if (v && model.kindOf(id) === 'question' && row.follows) v = isSelected(row.follows);
    const p = model.parentOf(id);
    if (v && p) v = shown(p, depth + 1);
    shownMemo.set(id, v);
    return v;
  };
  const enabled = (id, depth = 0) => {
    if (enabledMemo.has(id)) return enabledMemo.get(id);
    if (!model.kindOf(id) || depth > 200) return false;
    let v = flag(id).enabled;
    const p = model.parentOf(id);
    if (v && p) v = enabled(p, depth + 1);
    enabledMemo.set(id, v);
    return v;
  };
  return { shown: (id) => shown(id), enabled: (id) => enabled(id) };
}

/**
 * The messages to show after a change. before and after are evaluate()
 * results; changed lists the IDs the respondent just changed (a value and
 * its question, or a button). A rule with triggers shows its messages when
 * one of its triggers changed and its branch applies. A rule without
 * triggers shows them when its branch starts to apply.
 * Returns [{ type: 'advice'|'alert'|'info'|'document', messageId, ruleId }].
 */
export function messagesFor(model, before, after, changed) {
  const changedIds = new Set(Array.isArray(changed) ? changed : [changed]);
  const out = [];
  for (const rule of model.rules) {
    const nowHolds = after.holds.get(rule.id) ?? false;
    const wasHolding = before?.holds.get(rule.id) ?? false;
    for (const a of rule.actions) {
      if (!MESSAGE_ACTIONS.has(a.action)) continue;
      const elseBranch = a.branch === 'else';
      const applies = elseBranch ? !nowHolds : nowHolds;
      const applied = elseBranch ? !wasHolding : wasHolding;
      const fire = rule.triggers.length ? rule.triggers.some((t) => changedIds.has(t)) && applies : applies && !applied;
      if (fire) for (const m of a.targets) out.push({ type: a.action, messageId: m, ruleId: rule.id });
    }
  }
  return out;
}

/** Required questions that are shown and enabled but not answered. */
export function unanswered(model, state, responses) {
  return model.questions.filter((q) => q.required && state.shown(q.id) && state.enabled(q.id)
    && answerValues(model, state, responses, q.id).length === 0);
}

/** Apply a respondent's click on a menu value; returns new responses. */
export function toggleChoice(model, responses, choiceId) {
  const c = model.row(choiceId);
  const q = model.row(c.question);
  const values = { ...responses.values };
  if (q.multivalued) {
    let cur = entered(q, responses);
    if (cur.includes(c.value)) cur = cur.filter((v) => v !== c.value);
    else if (c.exclusive) cur = [c.value];
    else {
      const exclusive = new Set(q.choices.filter((x) => x.exclusive).map((x) => x.value));
      cur = [...cur.filter((v) => !exclusive.has(v)), c.value];
    }
    // Keep menu order
    const order = new Map(q.choices.map((x, i) => [x.value, i]));
    cur.sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
    if (cur.length) values[q.id] = cur;
    else delete values[q.id];
  } else if (entered(q, responses)[0] === c.value) {
    delete values[q.id];
  } else values[q.id] = c.value;
  return { ...responses, values };
}

/** Set a question's typed answer (a string, or a list for a multivalued question). */
export function setValue(responses, qid, value) {
  const values = { ...responses.values };
  if (blank(value)) delete values[qid];
  else values[qid] = value;
  return { ...responses, values };
}

/** A plain record of the answers, for saving. */
export function exportResponses(model, state, responses) {
  const answers = {};
  for (const q of model.questions) {
    const vals = answerValues(model, state, responses, q.id);
    if (!vals.length) continue;
    answers[q.id] = q.multivalued ? vals : vals[0];
  }
  return {
    form: model.form.name,
    form_title: model.form.title,
    form_version: model.form.version ?? '',
    schema: model.form.schemaName,
    class: model.className,
    in_language: model.locale ?? undefined,
    saved: new Date().toISOString(),
    answers,
    entered: responses.values,
  };
}

/** Responses from a saved record. */
export function importResponses(record) {
  return { values: { ...(record.entered ?? record.answers ?? {}) } };
}

/**
 * The answers as one DataHarmonizer data row of the form's class: menu
 * values and lists joined with the multivalued delimiter.
 */
export function toDataRow(model, state, responses, delimiter = '|') {
  const row = {};
  for (const q of model.questions) {
    const vals = answerValues(model, state, responses, q.id);
    if (vals.length) row[q.id] = vals.join(delimiter);
  }
  return row;
}

/**
 * What needs attention before the form can be submitted: required questions
 * not answered, and answers that check(question, value) finds wrong; only
 * questions that are shown and enabled count. Returns
 *   { questions: Map(question ID -> reason), sections: Map(section ID -> count) }
 * where a section counts the questions in it and in its parts, follow-ups
 * included, and questions lists them in the order of the form.
 */
export function needsAttention(model, state, responses, check) {
  const questions = new Map();
  for (const q of model.questions) {
    if (!state.shown(q.id) || !state.enabled(q.id)) continue;
    const value = responses.values?.[q.id];
    const wrong = check ? check(q, value) : undefined;
    if (wrong) questions.set(q.id, wrong);
    else if (q.required && answerValues(model, state, responses, q.id).length === 0) questions.set(q.id, 'This question needs an answer.');
  }
  // Questions in the order the form shows them: section by section, follow-ups under their question.
  const ordered = new Map();
  const visit = (q) => {
    if (questions.has(q.id) && !ordered.has(q.id)) ordered.set(q.id, questions.get(q.id));
    for (const c of q.choices) for (const f of model.followUps(c.id)) visit(f);
  };
  const walk = (s) => {
    for (const it of s.items) if (it.kind === 'question') visit(model.row(it.id));
    for (const k of s.children) walk(k);
  };
  for (const s of model.topSections) walk(s);
  for (const [id, why] of questions) if (!ordered.has(id)) ordered.set(id, why);
  const sections = new Map();
  for (const id of ordered.keys()) {
    let cur = model.parentOf(id);
    for (let i = 0; cur && i < 100; i++) {
      if (model.kindOf(cur) === 'section') sections.set(cur, (sections.get(cur) ?? 0) + 1);
      cur = model.parentOf(cur);
    }
  }
  return { questions: ordered, sections };
}
