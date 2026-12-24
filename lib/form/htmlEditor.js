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

// What the editor saves: only the tags its buttons make, each balanced, with
// no attributes but a link's address. Other tags give way to their text
// (scripts and styles to nothing).
const EDITOR_TAGS = {
  p: 'p', div: 'p', br: 'br', strong: 'strong', b: 'strong', em: 'em', i: 'em', u: 'u',
  h1: 'h3', h2: 'h3', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3', ul: 'ul', ol: 'ol', li: 'li', a: 'a',
};
// What the editor shows of html it is given: also what the form page can
// show (tables, superscripts and the like), so nothing is lost unseen.
const SHOWN_TAGS = {
  ...EDITOR_TAGS, sup: 'sup', sub: 'sub', blockquote: 'blockquote', hr: 'hr',
  table: 'table', thead: 'thead', tbody: 'tbody', tr: 'tr', td: 'td', th: 'th',
};
const VOID_TAGS = new Set(['br', 'hr']);
const DROPPED = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed', 'noscript']);
const LINK = /^(https?:|mailto:)/i;
const escText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (t) => escText(t).replace(/"/g, '&quot;');

/**
 * Html rebuilt from what a browser parses of it (so every tag is balanced),
 * keeping only the tags in `tags` (by default, those the editor makes).
 * Returns { html, removed }: removed lists the tags that gave way.
 */
export function cleanHtml(html, tags = EDITOR_TAGS) {
  const removed = new Set();
  const doc = new DOMParser().parseFromString(`<body>${String(html ?? '')}</body>`, 'text/html');
  const walk = (node) => {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += escText(n.nodeValue); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName.toLowerCase();
      if (DROPPED.has(tag)) { removed.add(tag); continue; }
      const inner = walk(n);
      const to = tags[tag];
      if (!to || (tag === 'a' && !LINK.test((n.getAttribute('href') || '').trim()))) {
        if (tag !== 'span' && tag !== 'font') removed.add(tag);
        out += inner;
        continue;
      }
      if (VOID_TAGS.has(to)) { out += `<${to}>`; continue; }
      let attrs = '';
      if (to === 'a') attrs = ` href="${escAttr(n.getAttribute('href').trim())}"`;
      if (to === 'td' || to === 'th') {
        for (const a of ['colspan', 'rowspan']) if (Number(n.getAttribute(a)) > 1) attrs += ` ${a}="${Number(n.getAttribute(a))}"`;
      }
      out += `<${to}${attrs}>${inner}</${to}>`;
    }
    return out;
  };
  return { html: tidyHtml(walk(doc.body)), removed: [...removed] };
}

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
  // Shown safely: what the form page can show, every tag balanced, no attributes but links.
  const shown = (h) => cleanHtml(h, SHOWN_TAGS).html;
  // What the given html had that isn't shown (an image, a script) is gone too, so Save says so.
  const lostOnOpen = cleanHtml(asHtml(html), SHOWN_TAGS).removed;
  body.innerHTML = shown(asHtml(html));
  container.appendChild(box);
  body.focus({ preventScroll: true });
  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
  } catch (e) { /* not supported */ }

  let open = true;
  // Saved: only the tags the editor's buttons make. Where that removes
  // other formatting, the first Save says which, and a second Save saves.
  const current = () => cleanHtml(source.checked ? code.value : body.innerHTML);
  let confirmed = '';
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
      code.value = cleanHtml(body.innerHTML, SHOWN_TAGS).html;
      body.style.display = 'none';
      code.style.display = '';
      code.focus();
    } else {
      body.innerHTML = shown(code.value);
      code.style.display = 'none';
      body.style.display = '';
      body.focus();
    }
  });
  box.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'cancel') finish(onCancel);
    else if (act === 'save') {
      const { html: out, removed: now } = current();
      const removed = [...new Set([...lostOnOpen, ...now])];
      const key = removed.join(',');
      if (removed.length && confirmed !== key) {
        confirmed = key;
        let note = box.querySelector('.dh-html-editor-note');
        if (!note) {
          note = document.createElement('div');
          note.className = 'dh-html-editor-note';
          box.querySelector('.dh-html-editor-foot').prepend(note);
        }
        note.textContent = `Saving keeps only the editor's own formatting, so it removes: ${removed.map((t) => `<${t}>`).join(', ')} (their text stays). Save again to go ahead.`;
        return;
      }
      finish(onSave, out);
    }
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
