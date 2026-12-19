import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage from '@/lib/form/FormApp.jsx';
import { schemaFromText } from '@/lib/form/load.js';

const schema = schemaFromText(fs.readFileSync(path.join(process.cwd(), 'web/templates/bail_options/schema.yaml'), 'utf8'), 'schema.yaml');

test('the whole Bail Options form renders, all in one page', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  window.scrollTo = () => {};
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<FormPage schema={schema} />));
  expect(host.querySelector('.form-title').textContent).toBe('Bail Options in British Columbia');
  const all = [...host.querySelectorAll('.sidenav button')].find((b) => b.textContent.includes('All in one'));
  act(() => all.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(host.querySelectorAll('.element.question').length).toBeGreaterThan(20);
  expect(host.querySelectorAll('.references li').length).toBe(5);
  act(() => root.unmount());
});
