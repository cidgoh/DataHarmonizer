/*
 * The validation message for the selected cell, drawn outside the grid as
 * DataHarmonizer's #validation-status-bar is. It sits just below the cell, or
 * below whatever editor is open on it (multi-line box or menu); when there is
 * no room below inside the grid, it goes above, but never over the column
 * header. It follows scrolling and editing through grid hooks.
 */

const GAP = 4;

/**
 * Pure placement. target: {top, bottom, left} (screen box of the cell plus
 * its editor), tip: {width, height}, view: grid viewport from
 * hot.getViewportRect(). Returns {top, left, side} or null when the cell is
 * outside the visible body.
 */
export function placeTip(target, tip, view, cell = target) {
  if (cell.bottom <= view.top || cell.top >= view.bottom) return null; // scrolled under the header or out of view
  if (cell.right !== undefined && (cell.right <= view.frozenRight && !cell.frozen)) return null; // behind frozen columns
  const below = view.bottom - (target.bottom + GAP);
  const above = target.top - GAP - view.top;
  let side;
  if (tip.height <= below) side = 'below';
  else if (tip.height <= above) side = 'above';
  else side = below >= above ? 'below' : 'above';
  let top = side === 'below' ? target.bottom + GAP : target.top - GAP - tip.height;
  top = Math.max(view.top, Math.min(top, view.bottom - tip.height));
  let left = Math.max(view.left, Math.min(target.left, view.right - tip.width));
  return { top, left, side };
}

/**
 * Attach the message to a HotShim. getMessage(row, col) returns the message
 * for a physical cell, or nothing. Returns update(), to call after validating.
 */
export function attachValidationTip(hot, getMessage) {
  const doc = hot.rootDocument;
  let bar = doc.getElementById('validation-status-bar');
  if (!bar) {
    bar = doc.createElement('div');
    bar.id = 'validation-status-bar';
    bar.setAttribute('role', 'status');
    doc.body.appendChild(bar);
  }
  const hide = () => (bar.style.display = 'none');

  const update = () => {
    const sel = hot.getSelectedLast();
    if (!sel) return hide();
    const [row, col] = sel;
    const msg = getMessage(row, col);
    const td = msg ? hot.getCell(row, col) : null;
    const view = td ? hot.getViewportRect() : null;
    if (!msg || !td || !view) return hide();
    const ed = hot.getActiveEditor();
    const boxes = ed && ed.row === row && ed.col === col ? ed.getBoxes() : [td.getBoundingClientRect()];
    const cellBox = td.getBoundingClientRect();
    const target = {
      top: Math.min(...boxes.map((b) => b.top)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
      left: cellBox.left,
    };
    bar.textContent = [...new Set(String(msg).split(/\n|; /).filter((x) => x.trim()))].join('; ');
    bar.style.display = 'block';
    const r = bar.getBoundingClientRect();
    const cell = { top: cellBox.top, bottom: cellBox.bottom, right: cellBox.right, frozen: td.classList.contains('dhg-frozen') };
    const at = placeTip(target, { width: r.width, height: r.height }, view, cell);
    if (!at) return hide();
    bar.style.top = at.top + 'px';
    bar.style.left = at.left + 'px';
    bar.dataset.side = at.side;
  };

  // Wait a frame so the grid has drawn the cell (and any editor) first.
  let pending = 0;
  const later = () => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      update();
    });
  };
  for (const hook of ['afterSelection', 'afterChange', 'afterBeginEditing', 'afterEditorClose', 'afterScrollVertically', 'afterScrollHorizontally', 'afterDeselect']) {
    hot.addHook(hook, later);
  }
  hot.subscribe(later); // sort, hide, load
  doc.addEventListener('input', later, true); // a multi-line box grows while typing
  doc.defaultView.addEventListener('resize', later);
  return update;
}
