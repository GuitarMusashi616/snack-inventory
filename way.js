// Groceries on the way: the list, cancelling a planned meal, and putting things away.
import { act, app } from './api.js';
import { PLACES, amount, batches, day, h, listed } from './dom.js';
import { FormError, amountInput, field, formSheet, numberFrom, placeSelect, sendForm } from './forms.js';
import { closeButton, closePanel, openPanel, sheet, toast } from './panels.js';
import { warn } from './warning.js';

/** Food that has come for a meal still waiting on something else. */
export const heldRows = held => h('ul', { class: 'lines' }, held.map(item => h('li', {},
  h('span', {}, `${item.name}, ${amount(item.amount, item.unit)}`, h('small', {}, `For ${listed(item.neededFor)}`)),
  h('span', { class: item.daysLeft <= 1 && 'soon' }, `${PLACES[item.place]}, ${item.daysLeft < 0 ? 'past ' : ''}${day(item.goodUntil, app.state.today)}`))));

// ---------- the list ----------

export function openWay() {
  openPanel(() => {
    const { meals, items, held } = app.state.onTheWay;
    if (!meals.length && !items.length) return sheet('panel', 'On the way', h('p', {}, 'Nothing is on the way.'), closeButton());
    return sheet('panel', 'On the way', [
      h('ul', { class: 'lines actions' }, meals.map(meal => h('li', {},
        h('span', {}, h('b', {}, meal.name), ` ×${meal.count}`),
        !app.readOnly && h('button', { type: 'button', class: 'link quiet', 'data-key': `cancel:${meal.recipeId}`, 'aria-label': `Cancel ${meal.name}`, onclick: () => cancelMeal(meal) }, 'Cancel')))),
      items.length > 0 && h('div', {}, h('h3', {}, 'Still to come'),
        h('ul', { class: 'lines' }, items.map(item => h('li', {}, h('span', {}, item.name), h('span', {}, amount(item.amount, item.unit)))))),
      held.length > 0 && h('div', {}, h('h3', {}, 'Already here'), heldRows(held)),
    ], [!app.readOnly && items.length > 0 && h('button', { type: 'button', class: 'btn go', 'data-key': 'put-away', onclick: openPutAway }, 'Put away'), closeButton()]);
  });
}

function cancelMeal({ recipeId }) {
  warn({
    action: 'cancelBatches', args: n => ({ recipeId, count: n }), many: true,
    heading: "These won't be needed any more:", yes: n => `Yes, cancel ${n === 1 ? 'it' : n}`, no: 'Keep it',
    left: (before, after) => `You have ${batches(before)} planned and will have ${after} after this.`,
  });
}

// ---------- putting away ----------

const ORDER = { freezer: 0, fridge: 1, pantry: 2 };
const sameItem = (a, b) => ['name', 'amount', 'unit', 'place'].every(key => a[key] === b[key]);

/** What the form says about one item. Only what the person changes is sent, so the usual dates stay right. */
const entryFor = item => ({ item, came: true, amount: null, place: item.place, date: null });

export function openPutAway() {
  const { items } = app.state.onTheWay;
  if (!items.length) { toast('Nothing is on the way.'); return; }
  showForm({ rev: app.state.rev, entries: items.map(entryFor) });
}

function showForm(form, note) {
  const groups = Map.groupBy(form.entries.toSorted((a, b) => ORDER[a.item.place] - ORDER[b.item.place]), entry => entry.item.place);
  openPanel(() => formSheet('Put groceries away', [
    note && h('p', { class: 'notice', role: 'alert' }, note),
    h('p', { class: 'muted' }, "Untick anything that didn't come. Change a date if the package says something else."),
    [...groups].map(([place, entries]) => h('section', {}, h('h3', {}, PLACES[place]), h('ul', { class: 'arrivals' }, entries.map(arrivalRow)))),
  ], { yes: "It's put away", cancel: closeButton('Not yet'), save: () => save(form) }), { form: true });
}

function arrivalRow(entry) {
  const { item } = entry;
  const { today } = app.state;
  const key = name => `${name}:${item.stockId}`;
  const what = h('span', {});
  const where = h('small', {});
  const tick = h('input', { type: 'checkbox', checked: entry.came, 'data-key': key('came'), onchange: () => { entry.came = tick.checked; update(); } });
  const amountBox = amountInput(entry.amount ?? String(Math.round(item.amount * 100) / 100 || item.amount), {
    'data-key': key('amount'), oninput: () => { entry.amount = amountBox.value; update(); },
  });
  const place = placeSelect(entry.place, { 'data-key': key('place'), onchange: () => { entry.place = place.value; if (entry.date === null) usualDate(); update(); } });
  const date = h('input', { type: 'date', 'data-key': key('date'), min: '2020-01-01', max: '2099-12-31', onchange: () => { entry.date = date.value || null; if (!date.value) usualDate(); update(); } });
  const hint = h('small', {});
  const more = h('details', {}, h('summary', { 'aria-label': `Change ${item.name}` }, 'Change'),
    h('div', { class: 'fields' }, field(item.unit ? `Amount (${item.unit})` : 'Amount', amountBox), field('Place', place), h('div', {}, field('Good until', date), hint)));
  const row = h('li', {}, h('label', { class: 'came' }, tick, h('span', {}, what, where)), more);

  /** The usual date is only known here for the usual place. Elsewhere it's worked out when saving. */
  function usualDate() { date.value = entry.place === item.place ? item.goodUntil ?? '' : ''; }

  function update() {
    const n = entry.amount === null ? item.amount : numberFrom(entry.amount);
    what.textContent = n === null ? item.name : `${item.name}, ${amount(n, item.unit)}`;
    const until = entry.date ?? (entry.place === item.place ? item.goodUntil : null);
    where.textContent = entry.came ? `${PLACES[entry.place]}, ${until ? day(until, today) : 'usual date'}` : "Didn't come";
    hint.textContent = until ? '' : `Leave empty for the usual time in the ${entry.place}.`;
    row.classList.toggle('missing', !entry.came);
    more.hidden = !entry.came;
  }
  if (entry.date) date.value = entry.date;
  else usualDate();
  update();
  return row;
}

function argsFor({ item, came, amount: typed, place, date }) {
  const args = { stockId: item.stockId };
  if (!came) return { ...args, missing: true };
  if (typed !== null) {
    args.amount = numberFrom(typed);
    if (args.amount === null) throw new FormError(`Enter a number for ${item.name}.`, `amount:${item.stockId}`);
  }
  if (place !== item.place) args.place = place;
  if (date) args.goodUntil = date;
  return args;
}

async function save(form) {
  const items = form.entries.map(argsFor);
  const unchanged = () => {
    const now = app.state.onTheWay.items;
    return now.length === form.entries.length && now.every(item => form.entries.some(entry => entry.item.stockId === item.stockId && sameItem(entry.item, item)));
  };
  try {
    const { label, rev } = await sendForm(rev => act('putAway', { items }, rev), form.rev, unchanged);
    closePanel();
    toast(label, { undo: rev });
  } catch (error) {
    if (error.code !== 'stale') throw error;
    const now = app.state.onTheWay.items;
    if (!now.length) {
      closePanel();
      toast('Nothing is on the way any more. It may already be put away.');
      return;
    }
    // Keep what was typed, and show what's different.
    const entries = now.map(item => {
      const old = form.entries.find(entry => entry.item.stockId === item.stockId);
      return old ? { ...old, item, place: old.place === old.item.place ? item.place : old.place, amount: old.item.amount === item.amount ? old.amount : null } : entryFor(item);
    });
    showForm({ rev: app.state.rev, entries }, 'The list changed while this was open. Check it, then try again.');
  }
}
