// The warning before anything is removed: what goes, what's left, then yes or no.
import { act, app, preview } from './api.js';
import { amount, count, day, h, plain } from './dom.js';
import { busy, settle, sheet, toast } from './panels.js';

const dialog = document.getElementById('warn');
const inside = dialog.appendChild(h('div', { class: 'sheet' }));
let current = null;

function close() {
  if (!current) return;
  const { returnTo, key } = current;
  current = null;
  dialog.close();
  inside.replaceChildren();
  // The screen underneath may have been drawn again meanwhile.
  const target = returnTo?.isConnected ? returnTo : key && document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  (target || document.querySelector('#panel[open] h2') || document.getElementById('title')).focus({ preventScroll: true });
}
dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
dialog.addEventListener('close', () => { if (!dialog.open) close(); });

/**
 * Shows what `action` would do, and does it only after a yes.
 * - args(n): the action's arguments for n of them
 * - yes(n): the button that goes ahead; `no` is the one that doesn't
 * - heading: the line above what will go
 * - left(before, after): the sentence about what's left
 * - many: whether to offer more than one at a time
 * - done(label, rev): called after the change
 */
export function warn(options) {
  if (current) return;
  const focused = document.activeElement;
  current = { no: 'Cancel', heading: 'These will be used up:', n: 1, note: '', returnTo: focused, key: focused?.dataset.key, ...options };
  inside.replaceChildren(...sheet('warn', 'Checking…', null, noButton()));
  dialog.showModal();
  check(current);
}

const noButton = () => h('button', { type: 'button', class: 'btn', 'data-key': 'no', onclick: close }, current.no);

/** Asks the server for up-to-date numbers, then shows them. */
async function check(warning, focusKey) {
  const asked = warning.asked = (warning.asked ?? 0) + 1;
  const yes = inside.querySelector('.go');
  if (yes) busy(yes, true);
  let plan;
  let problem;
  try { plan = await preview(warning.action, warning.args(warning.n)); } catch (error) { problem = error; }
  if (current !== warning || warning.asked !== asked) return;
  if (problem) drawProblem(warning, problem);
  else draw(warning, plan);
  (inside.querySelector(`[data-key="${focusKey}"]:not(:disabled)`) ?? inside.querySelector('h2')).focus({ preventScroll: true });
}

function drawProblem(warning, error) {
  const again = error.code === 'offline' && h('button', { type: 'button', class: 'btn', onclick: () => check(warning) }, 'Try again');
  inside.replaceChildren(...sheet('warn', again ? 'No answer' : 'Nothing to do', [
    warning.note && h('p', { class: 'notice' }, warning.note), h('p', {}, plain(error.message)),
  ], [again, h('button', { type: 'button', class: 'btn', onclick: close }, 'Close')]));
}

function stepper(warning, max) {
  const change = by => () => { warning.n += by; warning.note = ''; check(warning, by > 0 ? 'more' : 'fewer'); };
  return h('div', { class: 'stepper', role: 'group', 'aria-label': 'How many' },
    h('button', { type: 'button', class: 'btn', 'data-key': 'fewer', 'aria-label': 'One fewer', disabled: warning.n <= 1, onclick: change(-1) }, '−'),
    h('output', {}, String(warning.n)),
    h('button', { type: 'button', class: 'btn', 'data-key': 'more', 'aria-label': 'One more', disabled: warning.n >= max, onclick: change(1) }, '+'));
}

function draw(warning, plan) {
  const { title, usedUp, before, after, gives, warnings, rev } = plan;
  const yes = h('button', { type: 'button', class: 'btn go', onclick: () => confirm(warning, yes, rev) }, warning.yes(warning.n));
  inside.replaceChildren(...sheet('warn', title, [
    warning.note && h('p', { class: 'notice', role: 'alert' }, warning.note),
    warning.many && before > 1 && stepper(warning, before),
    warnings.map(text => h('p', { class: 'warnbox' }, text)),
    usedUp.length > 0 && h('div', {},
      h('p', { class: 'warnbox' }, warning.heading),
      h('ul', { class: 'lines' }, usedUp.map(line => h('li', {}, h('span', {}, line.name), h('span', {}, amount(line.amount, line.unit)))))),
    h('p', {}, warning.left(before, after)),
    gives && h('p', {}, `You'll get ${count(gives.portions, 'cooked portion')}, good until ${day(gives.goodUntil, app.state.today)}.`),
  ], [yes, noButton()]));
  settle(...inside.querySelectorAll('.sheet-foot button'));
}

/** `rev` is the version the numbers on screen came from. If the fridge has moved on, they're shown again. */
async function confirm(warning, yes, rev) {
  busy(yes, true);
  try {
    const result = await act(warning.action, warning.args(warning.n), rev);
    if (current === warning) close();
    warning.done?.();
    toast(result.label, { undo: result.rev });
  } catch (error) {
    if (current !== warning) return;
    if (error.code === 'stale') {
      warning.note = warning.unsure
        ? 'This may already have gone through. Check the new numbers before trying again.'
        : 'Something changed in your fridge. Check the new numbers.';
      warning.unsure = false;
      warning.n = 1;
      check(warning);
      return;
    }
    busy(yes, false);
    warning.unsure = error.code === 'offline';
    inside.querySelector('.failed')?.remove();
    yes.before(h('p', { class: 'failed', role: 'alert' }, plain(error.message)));
  }
}
