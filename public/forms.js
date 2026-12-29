// What the forms share: labelled fields, and saving with the errors shown next to the button.
import { app } from './api.js';
import { PLACES, h, plain } from './dom.js';
import { busy, sheet } from './panels.js';

export function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
}

export const placeSelect = (value, props = {}, blank = null) => h('select', props,
  blank && h('option', { value: '' }, blank),
  Object.entries(PLACES).map(([place, name]) => h('option', { value: place, selected: place === value }, name)));

export const amountInput = (value, props = {}) => h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', maxlength: 12, value, ...props });

/** A typed amount as a number, or null. Commas work as decimal points. */
export function numberFrom(text) {
  const clean = text.trim().replace(',', '.');
  return /^(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : null;
}

/** For problems the person can fix. `key` is the field to go to. */
export class FormError extends Error {
  constructor(message, key) {
    super(message);
    this.key = key;
  }
}

/** A sheet that is a form. `save()` does the work and throws if it can't. */
export function formSheet(title, content, { yes, cancel, save }) {
  const button = h('button', { type: 'submit', class: 'btn go' }, yes);
  const failed = h('p', { class: 'failed', role: 'alert' });
  const form = h('form', {
    novalidate: true,
    async onsubmit(event) {
      event.preventDefault();
      if (button.getAttribute('aria-disabled') === 'true') return;
      failed.textContent = '';
      busy(button, true);
      try {
        await save();
      } catch (error) {
        failed.textContent = plain(error.message);
        const input = error.key && form.querySelector(`[data-key="${CSS.escape(error.key)}"]`);
        if (input) {
          const more = input.closest('details');
          if (more) more.open = true;
          input.focus();
        }
      }
      busy(button, false);
    },
  }, ...sheet('panel', title, content, [failed, button, cancel]));
  return [form];
}

/**
 * Sends a change based on the version the form was opened with. If only something unrelated has changed since,
 * it goes ahead. `same()` says whether what's on the form is still true.
 */
export async function sendForm(send, rev, same) {
  for (let tries = 0; ; tries++) {
    try { return await send(rev); } catch (error) {
      if (error.code !== 'stale' || tries === 3 || !same()) throw error;
      rev = app.state.rev;
    }
  }
}
