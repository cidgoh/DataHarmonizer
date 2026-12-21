import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown, headingSlug } from '@/lib/form/markdown.jsx';
import setupHelp from '@/lib/form/FORM_SETUP_HELP.md?raw';

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });

test('[TOC] lists the ## headings as links to their anchors', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => createRoot(host).render(<Markdown text={setupHelp} />));
  const links = [...host.querySelectorAll('.markdown-toc a')];
  expect(links.map((a) => a.textContent)).toContain('Section types');
  expect(links.map((a) => a.textContent)).toContain('How rules work with sections');
  for (const a of links) {
    expect(host.querySelector(`[data-anchor="${a.getAttribute('href').slice(1)}"]`)).not.toBeNull();
  }
  let scrolled = null;
  const target = host.querySelector('[data-anchor="section-types"]');
  target.scrollIntoView = () => { scrolled = target; };
  act(() => links.find((a) => a.textContent === 'Section types').click());
  expect(scrolled).toBe(target);
  expect(headingSlug('Form settings: extensions.forms')).toBe('form-settings-extensions-forms');
});
