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

export function openHtmlEditor({ title = 'Edit content', html = '' } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dh-html-editor-overlay';
    overlay.innerHTML = `
      <div class="dh-html-editor" role="dialog" aria-modal="true" aria-label="${title.replace(/"/g, '&quot;')}">
        <div class="dh-html-editor-head"><strong></strong></div>
        <div class="dh-html-editor-tools">
          ${BUTTONS.map((b, i) => `<button type="button" class="btn btn-sm btn-light" data-i="${i}" title="${b.title}">${b.label}</button>`).join('')}
          <label class="dh-html-editor-source"><input type="checkbox"> Edit HTML</label>
        </div>
        <div class="dh-html-editor-body" contenteditable="true"></div>
        <textarea class="dh-html-editor-code" spellcheck="false" style="display:none"></textarea>
        <div class="dh-html-editor-foot">
          <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-act="save">Save</button>
        </div>
      </div>`;
    overlay.querySelector('.dh-html-editor-head strong').textContent = title;
    const body = overlay.querySelector('.dh-html-editor-body');
    const code = overlay.querySelector('.dh-html-editor-code');
    const source = overlay.querySelector('.dh-html-editor-source input');
    body.innerHTML = asHtml(html);
    document.body.appendChild(overlay);
    body.focus();
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch (e) { /* not supported */ }

    const current = () => tidyHtml(source.checked ? code.value : body.innerHTML);
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey, true);

    overlay.querySelector('.dh-html-editor-tools').addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault(); // keep the text selection
    });
    overlay.querySelector('.dh-html-editor-tools').addEventListener('click', (e) => {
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
    overlay.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel') close(null);
      else if (act === 'save') close(current());
    });
  });
}
