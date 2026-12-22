// A small WYSIWYG editor for a form's html content (question wording, text
// blocks, messages), in a dialog. Formatting buttons cover what the form
// page shows: paragraphs, headings, bold, italic, underline, lists, links and
// line breaks. "Edit HTML" shows the source. Resolves with the new html, or
// null when cancelled.

const BUTTONS = [
  { cmd: 'bold', label: '<b>B</b>', title: 'Bold' },
  { cmd: 'italic', label: '<i>I</i>', title: 'Italic' },
  { cmd: 'underline', label: '<u>U</u>', title: 'Underline' },
  { cmd: 'formatBlock', arg: 'h3', label: 'H', title: 'Heading' },
  { cmd: 'formatBlock', arg: 'p', label: '¶', title: 'Paragraph' },
  { cmd: 'insertUnorderedList', label: '• List', title: 'Bulleted list' },
  { cmd: 'insertOrderedList', label: '1. List', title: 'Numbered list' },
  { cmd: 'link', label: 'Link', title: 'Link the selected text' },
  { cmd: 'unlink', label: 'Unlink', title: 'Remove a link' },
  { cmd: 'removeFormat', label: 'Clear', title: 'Clear formatting' },
];

/** Html with empty paragraphs and editor leftovers tidied away. */
export function tidyHtml(html) {
  let s = String(html ?? '').trim();
  s = s.replace(/<div>/gi, '<p>').replace(/<\/div>/gi, '</p>');
  s = s.replace(/<p>(\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, '');
  s = s.replace(/\s+style="[^"]*"/gi, '');
  return s.trim();
}

/** Text without tags becomes paragraphs, so the editor shows it as the form does. */
function asHtml(text) {
  const s = String(text ?? '');
  if (/<\/?[a-z][\s\S]*?>/i.test(s)) return s;
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return s.trim() ? s.trim().split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : '';
}

/**
 * The editor's parts (title, formatting buttons, Edit HTML, the editable text,
 * Cancel and Save) put in `container`. onSave(html) or onCancel() is called
 * once; Escape cancels while the editor has focus (or, in a dialog, always).
 * Returns { close, focus }; close() takes the editor away without calling either.
 */
export function mountHtmlEditor(container, { title = 'Edit content', html = '', onSave, onCancel, escapeAnywhere = false, saveLabel = 'Save' } = {}) {
  const box = document.createElement('div');
  box.className = 'dh-html-editor';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', title);
  box.innerHTML = `
    <div class="dh-html-editor-head"><strong></strong></div>
    <div class="dh-html-editor-tools">
      ${BUTTONS.map((b, i) => `<button type="button" class="btn btn-sm btn-light" data-i="${i}" title="${b.title}">${b.label}</button>`).join('')}
      <label class="dh-html-editor-source"><input type="checkbox"> Edit HTML</label>
    </div>
    <div class="dh-html-editor-body" contenteditable="true"></div>
    <textarea class="dh-html-editor-code" spellcheck="false" style="display:none"></textarea>
    <div class="dh-html-editor-foot">
      <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button type="button" class="btn btn-primary" data-act="save"></button>
    </div>`;
  box.querySelector('.dh-html-editor-head strong').textContent = title;
  box.querySelector('[data-act="save"]').textContent = saveLabel;
  const body = box.querySelector('.dh-html-editor-body');
  const code = box.querySelector('.dh-html-editor-code');
  const source = box.querySelector('.dh-html-editor-source input');
  body.innerHTML = asHtml(html);
  container.appendChild(box);
  body.focus({ preventScroll: true });
  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
  } catch (e) { /* not supported */ }

  let open = true;
  const current = () => tidyHtml(source.checked ? code.value : body.innerHTML);
  const close = () => {
    if (!open) return;
    open = false;
    box.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const finish = (fn, ...args) => {
    close();
    fn?.(...args);
  };
  function onKey(e) {
    if (e.key !== 'Escape' || (!escapeAnywhere && !box.contains(document.activeElement))) return;
    e.preventDefault();
    e.stopPropagation();
    finish(onCancel);
  }
  document.addEventListener('keydown', onKey, true);

  box.querySelector('.dh-html-editor-tools').addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) e.preventDefault(); // keep the text selection
  });
  box.querySelector('.dh-html-editor-tools').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-i]');
    if (!btn || source.checked) return;
    const b = BUTTONS[Number(btn.dataset.i)];
    body.focus();
    if (b.cmd === 'link') {
      const url = window.prompt('Link address (https://…):', 'https://');
      if (url && /^(https?:|mailto:)/i.test(url.trim())) document.execCommand('createLink', false, url.trim());
      return;
    }
    document.execCommand(b.cmd, false, b.arg ?? null);
  });
  source.addEventListener('change', () => {
    if (source.checked) {
      code.value = tidyHtml(body.innerHTML);
      body.style.display = 'none';
      code.style.display = '';
      code.focus();
    } else {
      body.innerHTML = code.value;
      code.style.display = 'none';
      body.style.display = '';
      body.focus();
    }
  });
  box.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'cancel') finish(onCancel);
    else if (act === 'save') finish(onSave, current());
  });
  return { close, focus: () => (source.checked ? code : body).focus() };
}

let pending = null;

/**
 * The editor in a dialog over the page. Resolves with the new html, or null
 * when cancelled. While one is open, another call brings that one forward and
 * resolves with null.
 */
export function openHtmlEditor({ title = 'Edit content', html = '' } = {}) {
  if (pending) {
    pending.focus();
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dh-html-editor-overlay';
    document.body.appendChild(overlay);
    const done = (result) => {
      pending = null;
      overlay.remove();
      resolve(result);
    };
    const ed = mountHtmlEditor(overlay, {
      title, html, escapeAnywhere: true,
      onSave: (h) => done(h),
      onCancel: () => done(null),
    });
    overlay.querySelector('.dh-html-editor').setAttribute('aria-modal', 'true');
    pending = ed;
  });
}
