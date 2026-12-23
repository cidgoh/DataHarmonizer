import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage, { BUTTON_MOVE_DELAY_MS } from '@/lib/form/FormApp.jsx';
import { schemaFromText } from '@/lib/form/load.js';

// The form page in jsdom: chips, follow-ups, rules, the Finished response
// button and DataHarmonizer's menu editor inside a form field.

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = schemaFromText(fs.readFileSync(path.join(here, 'fixture.yaml'), 'utf8'), 'fixture.yaml');

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  Element.prototype.scrollIntoView ??= function () {};
  window.scrollTo = () => {};
});

let root;
let host;
function mount(props) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<FormPage schema={schema} {...props} />));
  return host;
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const navButton = (name) => [...host.querySelectorAll('.sidenav button')].find((b) => b.textContent.includes(name));
const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const q = (id) => host.querySelector(`[data-element="${id}"]`);
const chip = (id, label) => [...q(id).querySelectorAll('button.chip')].find((b) => b.textContent.trim() === label);

describe('form page', () => {
  test('opens on the first section of the form variation, with text and references', () => {
    mount({});
    expect(host.querySelector('.form-title').textContent).toBe('Intake form');
    expect(host.querySelector('h1').textContent).toBe('Introduction');
    expect(host.textContent).toContain('Welcome.');
    expect(host.querySelector('.references a').getAttribute('href')).toBe('https://example.com/guide');
  });

  test('a chip answer runs the rules: hidden section shown, advice and status chip', () => {
    mount({});
    click(navButton('About you'));
    expect(navButton('Smoking')).toBeUndefined();
    click(chip('smoker', 'Yes'));
    expect(chip('smoker', 'Yes').getAttribute('aria-checked')).toBe('true');
    expect(navButton('Smoking')).toBeDefined();
    expect(host.querySelector('.message.advice').textContent).toContain('Ask about quitting.');
    expect(host.querySelector('.chip.status.on').textContent).toContain('Yes');
  });

  test('a follow-up appears under its value; exclusive value clears the others', () => {
    mount({});
    click(navButton('About you'));
    expect(q('other_symptom')).toBeNull();
    click(chip('symptoms', 'other'));
    expect(q('other_symptom')).not.toBeNull();
    click(chip('symptoms', 'cough'));
    click(chip('symptoms', 'None of these'));
    expect(chip('symptoms', 'cough').getAttribute('aria-checked')).toBe('false');
    expect(chip('symptoms', 'None of these').getAttribute('aria-checked')).toBe('true');
    expect(q('other_symptom')).toBeNull();
  });

  test('Finished response gives its message, then moves on after the delay', () => {
    vi.useFakeTimers();
    mount({});
    click(navButton('All in one')); // so a question follows this one on the page
    click(chip('symptoms', 'cough'));
    click(chip('symptoms', 'fever'));
    expect(host.querySelector('.message.alert')).toBeNull();
    const finished = [...q('symptoms').querySelectorAll('button')].find((b) => b.textContent === 'Finished response');
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    click(finished);
    expect(host.querySelector('.message.alert').textContent).toContain('The guide.');
    expect(spy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(BUTTON_MOVE_DELAY_MS));
    expect(spy).toHaveBeenCalled();
  });

  test('typed answers are checked, and a rule disables a question', () => {
    mount({});
    click(navButton('About you'));
    const input = q('age').querySelector('input');
    const type = (el, v) => act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    type(input, '200');
    act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(q('age').querySelector('.field-problem').textContent).toContain('The highest allowed value is 120.');
    type(input, '15');
    expect(q('age').querySelector('.field-problem')).toBeNull();
    expect(chip('smoker', 'No').getAttribute('aria-checked')).toBe('true');
    expect(chip('smoker', 'Yes').disabled).toBe(true);
  });

  test('a long menu opens DataHarmonizer\'s select editor in the field', () => {
    const s = structuredClone(schema);
    for (let i = 0; i < 30; i++) s.enums.PronounMenu.permissible_values[`p${i}`] = { text: `p${i}` };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<FormPage schema={s} initial={{ variation: null }} />));
    const field = q('about_you').querySelector('.editor-field');
    click(field);
    const options = [...document.querySelectorAll('.dhg-dropdown .dhg-option')];
    expect(options.map((o) => o.textContent)).toContain('they');
    act(() => {
      const o = options.find((x) => x.textContent === 'they');
      o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      o.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(q('about_you').querySelector('.editor-field').textContent).toContain('they');
  });

  test('Submit points to what needs attention, then saves the answers', () => {
    mount({});
    click(navButton('About you'));
    click(chip('smoker', 'Yes')); // shows the Smoking section, which has the Submit button
    click(navButton('Smoking'));
    const send = [...host.querySelectorAll('.submit-row button')].find((b) => b.textContent.includes('Send my answers'));
    click(send);
    // Moves to the section of the first question that needs attention
    expect(host.querySelector('h1').textContent).toBe('About you');
    expect(host.querySelector('.banner.attention').textContent).toContain('1 question needs attention');
    expect(q('person').classList.contains('needs-attention')).toBe(true);
    expect(navButton('About you').querySelector('.nav-badge').textContent).toBe('1');
    const input = q('person').querySelector('input');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Ana');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(q('person').classList.contains('needs-attention')).toBe(false);
    expect(host.querySelector('.banner.success').textContent).toContain('Press Submit again');
    const saved = [];
    URL.createObjectURL = (b) => { saved.push(b); return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () {};
    click(navButton('Smoking'));
    click([...host.querySelectorAll('.submit-row button')][0]);
    expect(saved.length).toBe(1);
    expect(host.querySelector('.banner.success').textContent).toContain('saved as intake-submitted.json');
  });

  test('a typed answer with a missing-value menu: chips under the box, or a pulldown beside it', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<FormPage schema={schema} initial={{ variation: null }} />));
    click(navButton('All in one'));
    expect([...q('missing_date').querySelectorAll('.or-choose button.chip')].map((b) => b.textContent)).toEqual(['Not applicable', 'Missing']);
    act(() => root.unmount());
    host.remove();
    const s = structuredClone(schema);
    s.extensions.forms.value.intake.menu_beside_input = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<FormPage schema={s} />));
    click(navButton('All in one'));
    const box = q('missing_date').querySelector('.with-menu');
    expect(box.classList.contains('inline')).toBe(true);
    expect(box.querySelector('.or-choose .editor-field.kind-select')).not.toBeNull();
    expect(box.querySelector('.or-choose button.chip')).toBeNull();
  });

  test('a menu of forms: several ask the respondent to pick; one opens straight away; Save as one page', () => {
    const two = structuredClone(schema);
    two.extensions.forms.value.short = { ...structuredClone(two.extensions.forms.value.intake), title: 'Short form' };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const onSavePage = vi.fn();
    act(() => root.render(<FormPage schema={two} initial={{ menu: ['short', 'intake', 'nope'] }} onSavePage={onSavePage} />));
    expect(host.querySelector('.form-chooser p').textContent).toMatch(/no form named nope/);
    const buttons = [...host.querySelectorAll('.form-chooser button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Short form', 'Intake form']);
    click(buttons[0]);
    // Only the forms on the menu are offered, without the plain-fields choice.
    const options = [...host.querySelectorAll('.form-pickers select option')].map((o) => o.textContent);
    expect(options).toEqual(['Short form', 'Intake form']);
    click(navButton('Save as one page'));
    expect(onSavePage).toHaveBeenCalledWith(expect.objectContaining({ variation: 'short' }));
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(<FormPage schema={two} initial={{ menu: ['intake'] }} />));
    expect(host.querySelector('.form-chooser')).toBeNull();
    expect(host.querySelector('.form-pickers')).toBeNull();
    expect(navButton('Save as one page')).toBeUndefined();
  });

  test('Form Engine Help opens from the menu', () => {
    mount({});
    click(navButton('Form Engine Help'));
    const dlg = [...host.querySelectorAll('dialog')].find((d) => d.open);
    expect(dlg.textContent).toContain('The "Finished response" button');
    // Setting up a form is the Form tab's Help, not the respondent's.
    expect(dlg.textContent).not.toContain('extensions.forms');
  });

  test('on a narrow window the menu button opens the menu as a drawer; a click beside it closes it', () => {
    mount({ initial: { variation: 'intake' } });
    const app = host.querySelector('.app');
    expect(app.classList.contains('nav-open')).toBe(false);
    click(host.querySelector('.nav-toggle'));
    expect(app.classList.contains('nav-open')).toBe(true);
    expect(host.querySelector('.nav-toggle').getAttribute('aria-expanded')).toBe('true');
    click(host.querySelector('.nav-scrim'));
    expect(app.classList.contains('nav-open')).toBe(false);
    click(host.querySelector('.nav-toggle'));
    click(host.querySelector('.nav-close'));
    expect(app.classList.contains('nav-open')).toBe(false);
  });

  test('opening saved answers brings back the order they were given in', async () => {
    // jsdom's Blob has no text(); the browser's does.
    Blob.prototype.text ??= function () {
      return new Promise((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.readAsText(this); });
    };
    const s = structuredClone(schema);
    s.extensions.forms.value.intake.randomize_questions = true;
    s.extensions.forms.value.intake.randomize_choices = true;
    const order = () => [...host.querySelectorAll('[data-element]')].map((e) => e.dataset.element).join(',');
    const saved = [];
    URL.createObjectURL = (b) => { saved.push(b); return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () {};
    let first;
    for (let tries = 0; tries < 5; tries++) {
      mount({ schema: s, initial: { variation: 'intake' } });
      click(navButton('All in one'));
      first = order();
      click([...host.querySelectorAll('.nav-tools button')].find((b) => b.textContent.includes('Save answers')));
      act(() => root.unmount());
      host.remove();
      mount({ schema: s, initial: { variation: 'intake' } });
      click(navButton('All in one'));
      if (order() !== first) break;
    }
    expect(order()).not.toBe(first); // a new respondent: a new order
    const text = await saved[saved.length - 1].text();
    expect(JSON.parse(text).form.seed).toEqual(expect.any(Number));
    const input = host.querySelector('.nav-tools input[type="file"]');
    const file = new File([text], 'intake-answers.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 20)); });
    expect(order()).toBe(first);
  });

  test('the browser\'s Back and Forward buttons move between the form\'s pages', async () => {
    window.history.replaceState(null, '', '#');
    mount({ initial: { variation: 'intake' } });
    const current = () => host.querySelector('.nav-list button.active')?.textContent;
    const first = current();
    const next = host.querySelector('.pager .btn.primary');
    click(next);
    const second = current();
    expect(second).not.toBe(first);
    expect(window.location.hash).toMatch(/^#section=/);
    const wait = () => new Promise((r) => setTimeout(r, 30));
    await act(async () => { window.history.back(); await wait(); });
    expect(current()).toBe(first);
    await act(async () => { window.history.forward(); await wait(); });
    expect(current()).toBe(second);
    // A link to a page opens there.
    act(() => root.unmount());
    host.remove();
    mount({ initial: { variation: 'intake' } });
    expect(current()).toBe(second);
    window.history.replaceState(null, '', '#');
  });

  test('a question the form marks required is tinted; one only the schema requires is not', () => {
    const s = structuredClone(schema);
    s.extensions.forms.value.intake.slots = { ...(s.extensions.forms.value.intake.slots ?? {}), notes: { ...(s.extensions.forms.value.intake.slots?.notes ?? {}), required: true } };
    mount({ schema: s, initial: { variation: 'intake' } });
    click(navButton('All in one'));
    const q = (id) => host.querySelector(`[data-element="${id}"]`);
    expect(q('notes').classList.contains('form-required')).toBe(true);
    expect(q('notes').querySelector('.required')).not.toBeNull();
    // person is required by the schema only: the asterisk, no tint.
    expect(q('person').classList.contains('form-required')).toBe(false);
    expect(q('person').querySelector('.required')).not.toBeNull();
  });
});

test('the respondent help speaks of tables, fields and picklists; tools and standards only under Acknowledgements', async () => {
  const help = fs.readFileSync(path.join(here, '../../lib/form/FORM_ENGINE_HELP.md'), 'utf8');
  const [body, acks] = help.split('## Acknowledgements');
  expect(acks).toBeTruthy();
  expect(body).not.toMatch(/DataHarmonizer|Schema Builder|LinkML|\bclass\b|\bslot\b|permissible|schema/i);
  expect(acks).toMatch(/https:\/\/github\.com\/cidgoh\/DataHarmonizer/);
  expect(acks).toMatch(/https:\/\/github\.com\/linkml\/linkml/);
});
