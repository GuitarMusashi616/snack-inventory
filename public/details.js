// Fridge details: spare food by place, and adding, correcting or throwing it out.
import { act, app } from './api.js';
import { PLACES, amount, day, h } from './dom.js';
import { FormError, amountInput, field, formSheet, numberFrom, placeSelect, sendForm } from './forms.js';
import { closeButton, openPanel, sheet, toast } from './panels.js';
import { heldRows } from './way.js';
import { warn } from './warning.js';

export function openDetails() {
  openPanel(() => {
    const { spares, onTheWay: { held } } = app.state;
    const byPlace = Map.groupBy(spares, spare => spare.place);
    return sheet('panel', 'Fridge details', [
      spares.length
        ? h('p', { class: 'muted' }, 'Spare food that no meal needs. Food set aside for a meal is listed on that meal.')
        : h('p', { class: 'muted' }, app.readOnly ? 'No spare food.' : 'No spare food. Add what you have, and Claude will plan around it before shopping.'),
      Object.keys(PLACES).filter(place => byPlace.has(place)).map(place => h('section', {}, h('h3', {}, PLACES[place]),
        h('ul', { class: 'spares' }, byPlace.get(place).map(spareRow)))),
      held.length > 0 && h('section', {}, h('h3', {}, 'Held for a meal still on the way'), heldRows(held)),
    ], [!app.readOnly && h('button', { type: 'button', class: 'btn go', 'data-key': 'add', onclick: () => openSpare() }, 'Add food'), closeButton()]);
  });
}

function spareRow(spare) {
  const { today } = app.state;
  const until = `${spare.daysLeft < 0 ? 'Past' : 'Until'} ${day(spare.goodUntil, today)}`;
  if (app.readOnly) return h('li', { class: 'row' },
    h('span', {}, `${spare.name}, ${amount(spare.amount, spare.unit)}`),
    h('small', { class: spare.daysLeft <= 1 && 'soon' }, until, spare.dateSource === 'estimate' && ' (estimate)'));
  return h('li', {}, h('button', { type: 'button', class: 'row', 'data-key': `spare:${spare.stockId}`, onclick: () => openSpare(spare) },
    h('span', {}, `${spare.name}, ${amount(spare.amount, spare.unit)}`),
    h('small', { class: spare.daysLeft <= 1 && 'soon' }, until, spare.dateSource === 'estimate' && ' (estimate)'),
    h('span', { class: 'change' }, 'Change')));
}

/** The form for adding food, or for correcting `spare`. */
function openSpare(spare = null) {
  const form = { rev: app.state.rev, spares: JSON.stringify(app.state.spares) };
  const shownAmount = spare ? String(Math.round(spare.amount * 100) / 100 || spare.amount) : '';
  const name = h('input', { type: 'text', maxlength: 80, autocomplete: 'off', 'data-key': 'name', value: spare?.name ?? '' });
  const number = amountInput(shownAmount, { 'data-key': 'amount' });
  const unit = h('input', { type: 'text', maxlength: 30, autocomplete: 'off', autocapitalize: 'none', placeholder: 'slices, lb, cup', 'data-key': 'unit', value: spare?.unit ?? '' });
  const hint = h('small', {});
  const date = h('input', { type: 'date', min: '2020-01-01', max: '2099-12-31', 'data-key': 'date', value: spare?.goodUntil ?? '', oninput: () => { dateTouched = true; showHint(); } });
  const place = placeSelect(spare?.place, { 'data-key': 'place', onchange: () => { if (spare && !dateTouched) date.value = place.value === spare.place ? spare.goodUntil : ''; showHint(); } }, spare ? null : 'Usual place');
  let dateTouched = false;
  const showHint = () => { hint.textContent = date.value ? '' : 'Leave empty for the usual time.'; };
  showHint();

  /** Only what changed is sent, so the rest stays exactly as it was. */
  function read() {
    const typed = numberFrom(number.value);
    if (!name.value.trim()) throw new FormError('Enter a name.', 'name');
    if (typed === null || (!spare && !typed)) throw new FormError('Enter an amount, such as 2 or 0.5.', 'amount');
    const args = spare ? { stockId: spare.stockId } : {};
    const unitChanged = unit.value.trim() !== (spare?.unit ?? null);
    if (name.value.trim() !== spare?.name) args.name = name.value.trim();
    if (number.value !== shownAmount || unitChanged) args.amount = number.value === shownAmount && spare && !unitChanged ? spare.amount : typed;
    if (unitChanged) args.unit = unit.value.trim();
    if (place.value && place.value !== spare?.place) args.place = place.value;
    if (date.value && date.value !== spare?.goodUntil) args.goodUntil = date.value;
    return args;
  }

  async function save() {
    const args = read();
    if (spare && Object.keys(args).length === 1) { openDetails(); return; }
    if (spare && (args.unit !== undefined || args.amount < spare.amount)) {
      const newUnit = args.unit ?? spare.unit;
      warn({
        action: 'setSpare', args: () => args, heading: 'This will be taken out:', yes: () => 'Yes, change it', done: openDetails,
        left: (before, after) => `You have ${amount(before, spare.unit)} spare now and will have ${after ? amount(after, newUnit) : 'none'} after this.`,
      });
      return;
    }
    try {
      const { label, rev } = await sendForm(rev => act('setSpare', args, rev), form.rev, () => JSON.stringify(app.state.spares) === form.spares);
      openDetails();
      toast(label, { undo: rev });
    } catch (error) {
      if (error.code !== 'stale') throw error;
      Object.assign(form, { rev: app.state.rev, spares: JSON.stringify(app.state.spares) });
      const now = app.state.spares.find(one => (spare ? one.stockId === spare.stockId : one.name === args.name && one.amount === args.amount));
      if (spare && !now) throw new Error('This food is no longer spare, so nothing was changed.');
      throw new Error(!spare && now
        ? `You now have ${now.name}, ${amount(now.amount, now.unit)}. This may already be saved. Save again only to add more.`
        : `Your spare food changed while this was open.${spare ? ` There's now ${amount(now.amount, now.unit)}.` : ''} Check it, then save again.`);
    }
  }

  openPanel(() => formSheet(spare ? `Change ${spare.name}` : 'Add food', [
    h('div', { class: 'fields' },
      h('div', { class: 'wide' }, field('Name', name)),
      field('Amount', number), field('Unit (optional)', unit),
      field('Place', place), h('div', {}, field('Good until', date), hint)),
    spare && h('button', {
      type: 'button', class: 'link quiet', 'data-key': 'throw-out',
      onclick: () => warn({
        action: 'throwOut', args: () => ({ kind: 'spare', stockId: spare.stockId }), heading: 'This will be thrown out:', yes: () => 'Yes, throw it out',
        left: () => "You won't have any spare after this.", done: openDetails,
      }),
    }, 'Throw out'),
  ], {
    yes: 'Save', save,
    cancel: h('button', { type: 'button', class: 'btn', onclick: openDetails }, 'Cancel'),
  }), { form: true });
}
