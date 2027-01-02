/**
 * formRowDialog.js: edit one grid row as a form, in a dialog over the page.
 *
 * The dialog frames form.html (web/dist/form.html, beside index.html) and
 * hands it the schema, the row's class and the row's values by window
 * message, as Schema Builder's "Demo form" hands over a schema (see
 * lib/form/load.js). The form is the plain form of the class, as "Demo
 * selected Form" draws it without any form layout. Save sends the answers
 * back; Cancel, Escape or the close button send nothing.
 */
import { FORM_READY, FORM_PAYLOAD, FORM_ROW_SAVE, FORM_ROW_CANCEL } from '../form/load.js';

/**
 * Open the dialog.
 * @param {Object} options { schema (plain LinkML schema object), className,
 *   record (slot name → value, arrays for multivalued slots), title, locale }
 * @returns {Promise<?{record: Object, fields: string[], start: Object}>} the
 *   answers, the slots the form showed and the answers as the form first read
 *   them, or null when the person cancels.
 */
export function openFormRowDialog({ schema, className, record, title, locale = null }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dh-form-row-dialog';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title || 'Edit row as a form');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.45);'
      + 'display:flex;align-items:center;justify-content:center;';
    // The close button sits just above the dialog, clear of the form's own top bar.
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:relative;width:min(1100px,94vw);height:88vh;';
    const box = document.createElement('div');
    box.style.cssText = 'width:100%;height:100%;background:#fff;'
      + 'border-radius:6px;box-shadow:0 8px 30px rgba(0,0,0,.35);overflow:hidden;';
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close without saving');
    close.title = 'Close without saving';
    close.textContent = '×';
    close.style.cssText = 'position:absolute;top:-34px;right:0;border:0;background:none;'
      + 'font-size:30px;line-height:1;cursor:pointer;color:#fff;';
    const frame = document.createElement('iframe');
    frame.title = title || 'Edit row as a form';
    frame.src = `form.html?from=dh-row&t=${Date.now()}`;
    frame.style.cssText = 'width:100%;height:100%;border:0;';
    box.append(frame);
    wrap.append(close, box);
    overlay.append(wrap);

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMessage);
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(result);
    };
    function onMessage(e) {
      if (e.source !== frame.contentWindow) return;
      const type = e.data?.type;
      if (type === FORM_READY) {
        frame.contentWindow.postMessage({
          type: FORM_PAYLOAD,
          payload: { schema, className, record, rowEdit: true, locale, title },
        }, '*');
      } else if (type === FORM_ROW_SAVE) {
        finish({ record: e.data.record ?? {}, fields: e.data.fields ?? [], start: e.data.start ?? {} });
      } else if (type === FORM_ROW_CANCEL) {
        finish(null);
      }
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); finish(null); }
    }
    close.addEventListener('click', () => finish(null));
    window.addEventListener('message', onMessage);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
  });
}
