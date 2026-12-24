import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage from '@/lib/form/FormApp.jsx';
import { schemaFromText } from '@/lib/form/load.js';

// Print shows the whole form (all in one), then the page that was showing.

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
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<FormPage schema={schema} />));
}
const sectionsShown = () => host.querySelectorAll('main h1, main h2').length;
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.includes(text));

describe('printing a form', () => {
  test('the Print button prints all sections, then shows the same page again', () => {
    mount();
    const onePage = sectionsShown();
    let shownWhilePrinting = 0;
    vi.spyOn(window, 'print').mockImplementation(() => { shownWhilePrinting = sectionsShown(); });
    act(() => button('Print').click());
    expect(shownWhilePrinting).toBeGreaterThan(onePage);
    expect(host.querySelector('.pager')).toBeNull();
    act(() => window.dispatchEvent(new Event('afterprint')));
    expect(sectionsShown()).toBe(onePage);
    expect(host.querySelector('.pager')).toBeTruthy();
  });

  test('the browser\'s own print (Ctrl+P) does the same', () => {
    mount();
    const onePage = sectionsShown();
    act(() => window.dispatchEvent(new Event('beforeprint')));
    expect(sectionsShown()).toBeGreaterThan(onePage);
    act(() => window.dispatchEvent(new Event('afterprint')));
    expect(sectionsShown()).toBe(onePage);
  });
});

describe('the Answers menu', () => {
  test('a form shows it: save, open, print, start over', () => {
    mount();
    for (const label of ['Save answers', 'Print', 'Start over']) expect(button(label)).toBeTruthy();
    expect(host.textContent).toContain('Open answers');
    expect(button('Form Engine Help')).toBeTruthy();
    expect(host.querySelector('[aria-label="Close menu"]')).toBeTruthy();
  });
});

describe('print layout', () => {
  const css = fs.readFileSync(path.join(here, '../../lib/form/form.css'), 'utf8');
  const start = css.indexOf('/* Print: just the form content');
  const block = css.slice(start, css.indexOf('\n}\n', start));
  test('the printed form is about as wide as in the form editor, centred', () => {
    expect(block).toMatch(/\.content\s*\{[^}]*max-width:\s*800px[^}]*margin:\s*0 auto/);
  });
  test('a missing-value pulldown stays on its box\'s line', () => {
    expect(block).toMatch(/\.with-menu\.inline\s*\{[^}]*flex-wrap:\s*nowrap/);
  });
  test('sections get no page break unless the section is a printable form', () => {
    const breaks = [...block.matchAll(/([^{}]+)\{[^}]*break-before:\s*page/g)].map((m) => m[1].trim());
    expect(breaks.every((sel) => sel.includes('type-printable_form'))).toBe(true);
  });
});
