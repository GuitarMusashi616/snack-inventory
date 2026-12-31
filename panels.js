// The sheet that screens open in, the message after a change, and undo and redo.
import { act, app, onChange } from './api.js';
import { h, plain } from './dom.js';

const panel = document.getElementById('panel');
const inside = panel.appendChild(h('div', { class: 'sheet' }));
const toastBox = document.getElementById('toast');
const wide = matchMedia('(min-width: 1000px)');
/** How long new buttons ignore taps, so the second half of a double tap can't press them. */
const SETTLE_MS = 450;

let lastTap = { time: -Infinity };
document.addEventListener('click', event => {
  const button = event.target.closest('button, a, dialog');
  const tap = { time: event.timeStamp, x: event.clientX, y: event.clientY, button, key: button?.dataset.key };
  // The same spot, moments later, but something else is there now: that tap was meant for what has just gone.
  const slipped = event.detail > 0 && tap.time - lastTap.time < SETTLE_MS && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 30
    && button !== lastTap.button && !(tap.key && tap.key === lastTap.key);
  const off = event.target.closest('[aria-disabled="true"]');
  // Keyboard presses (detail 0) don't slip onto new buttons, so only a button that's sending ignores them.
  if (!slipped && (!off || (event.detail === 0 && !off.hasAttribute('aria-busy')))) { lastTap = tap; return; }
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

const settling = new WeakMap();
export function settle(...buttons) {
  for (const button of buttons) {
    clearTimeout(settling.get(button));
    button.setAttribute('aria-disabled', 'true');
    settling.set(button, setTimeout(() => button.removeAttribute('aria-disabled'), SETTLE_MS));
  }
  return buttons[0];
}

/** Turns a button off while its change is being sent. */
export function busy(button, on) {
  clearTimeout(settling.get(button));
  for (const name of ['aria-disabled', 'aria-busy']) {
    if (on) button.setAttribute(name, 'true');
    else button.removeAttribute(name);
  }
}

/** The usual inside of a sheet: a title, content that scrolls, and buttons that stay in reach. */
export function sheet(id, title, content, buttons) {
  return [
    h('div', { class: 'sheet-body' }, h('h2', { id: `${id}-title`, tabindex: -1 }, title), content),
    h('div', { class: 'sheet-foot' }, buttons),
  ];
}
export const closeButton = (text = 'Close') => h('button', { type: 'button', class: 'btn', 'data-key': 'close', onclick: closePanel }, text);

const byKey = (key, root = document) => (key ? root.querySelector(`[data-key="${CSS.escape(key)}"]`) : null);

// ---------- the panel ----------

let view = null;
let returnKey = null;
let openedAt = 0;

/** On a phone the panel covers the page. On a laptop it sits beside the meals, except forms, which mustn't be lost to a stray click. */
function show() {
  const modal = view.form || !wide.matches;
  panel.classList.toggle('form', view.form);
  if (panel.open && panel.matches(':modal') !== modal) panel.close();
  if (panel.open) return;
  if (modal) panel.showModal();
  else panel.show();
  openedAt = performance.now();
}

/**
 * Opens a screen. `draw()` returns its content. A `form` keeps what's being typed when the fridge changes;
 * other screens are drawn again.
 */
export function openPanel(draw, { form = false } = {}) {
  if (!panel.open) returnKey = document.activeElement?.dataset.key ?? null;
  hideToast();
  view = { draw, form };
  inside.replaceChildren(...draw());
  settle(...inside.querySelectorAll('.sheet-foot button'));
  show();
  focusPanel();
}

export function closePanel() {
  if (!view) return;
  view = null;
  panel.close();
  inside.replaceChildren();
  (byKey(returnKey) ?? document.getElementById('title')).focus({ preventScroll: true });
}

/** Moves the focus to a control in the panel, or to its title. */
export function focusPanel(key) {
  (byKey(key, inside) ?? inside.querySelector('h2'))?.focus({ preventScroll: true });
}

/** Draws the open screen again without losing the scroll position or the focused control. */
function redraw() {
  const scroll = inside.querySelector('.sheet-body')?.scrollTop ?? 0;
  const focused = inside.contains(document.activeElement);
  const key = document.activeElement?.dataset.key;
  inside.replaceChildren(...view.draw());
  inside.querySelector('.sheet-body').scrollTop = scroll;
  if (focused) focusPanel(key);
}
onChange(() => { if (view && !view.form && app.state) redraw(); });

panel.addEventListener('cancel', event => { event.preventDefault(); closePanel(); });
panel.addEventListener('close', () => { if (!panel.open) closePanel(); });
panel.addEventListener('click', event => {
  if (event.target === panel && !view?.form && performance.now() - openedAt > SETTLE_MS) closePanel();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && view && !document.querySelector('dialog:modal')) closePanel();
});
wide.addEventListener('change', () => {
  if (!view) return;
  const focused = document.activeElement;
  show();
  focused?.focus({ preventScroll: true });
});

// ---------- messages ----------

let hiding;
let undoRev = null;

export function hideToast() {
  clearTimeout(hiding);
  undoRev = null;
  toastBox.replaceChildren();
}

/** Says what happened. With `undo`, offers to undo the change that led to that version. */
export function toast(text, { undo = null } = {}) {
  hideToast();
  // Everything outside an open modal is out of reach, so the message goes inside it.
  const home = document.querySelector('dialog:modal') ?? document.body;
  if (toastBox.parentNode !== home) home.append(toastBox);
  undoRev = undo;
  toastBox.append(h('span', {}, plain(text)));
  if (undo !== null) toastBox.append(settle(h('button', { type: 'button', onclick: () => step('undo', undo) }, 'Undo')));
  const later = () => { hiding = setTimeout(() => (toastBox.querySelector(':focus-visible') ? later() : hideToast()), 9000); };
  later();
}
// That button is for one change. Once something else happens, it would undo the wrong thing.
onChange(() => { if (undoRev !== null && app.state.rev !== undoRev) toastBox.querySelector('button')?.remove(); });
panel.addEventListener('close', () => { if (!panel.open && panel.contains(toastBox)) document.body.append(toastBox); });

let stepping = false;
let lastStep = { name: null, at: -Infinity };
/** Undoes or redoes one change, and only one for a double tap. */
export async function step(name, rev = app.state.rev) {
  if (stepping || (lastStep.name === name && performance.now() - lastStep.at < SETTLE_MS)) return;
  stepping = true;
  try {
    const { label } = await act(name, {}, rev);
    toast(label);
  } catch (error) {
    toast(error.code === 'stale' ? `Something else changed first, so nothing was ${name === 'undo' ? 'undone' : 'redone'}. Check the history.` : error.message);
  }
  if (document.activeElement === document.body) {
    if (view) focusPanel();
    else (byKey(name)?.disabled === false ? byKey(name) : document.getElementById('title')).focus({ preventScroll: true });
  }
  stepping = false;
  lastStep = { name, at: performance.now() };
}
