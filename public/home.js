// Home: the inventory grid, what's on the way, and the buttons at the top.
import { app } from './api.js';
import { batches, count, h, lineIcon, listed, pixels, until } from './dom.js';
import { step } from './panels.js';

const home = document.getElementById('home');
const tools = document.getElementById('tools');
const offline = document.getElementById('offline');
const STEAM = ['', '', '...W...W...W', '..W...W...W', '...W...W...W', '..W...W...W', '...W...W...W'];

export const mealName = meal => (meal.kind === 'cooked' ? `Cooked ${meal.name}` : meal.name);

/** One inventory slot: the icon and the stack count. */
export function slot(meal) {
  const cooked = meal.kind === 'cooked';
  return h('div', { class: `slot${cooked ? ' cooked' : ''}${meal.daysLeft < 0 ? ' past' : ''}` },
    pixels(meal.icon, app.palette), cooked && pixels(STEAM, app.palette, 'art steam'),
    h('span', { class: 'n' }, String(meal.count)));
}

function cell(meal, open) {
  const { today } = app.state;
  const size = meal.kind === 'cooked' ? count(meal.count, 'portion') : batches(meal.count);
  return h('li', {}, h('button', {
    type: 'button', class: 'slotbtn', 'data-key': meal.key, onclick: () => open.meal(meal.key),
    'aria-label': `${mealName(meal)}, ${size}. ${until(meal, today)}`,
  }, slot(meal), h('span', { class: 'nm' }, mealName(meal)), h('span', { class: `dt${meal.daysLeft <= 1 ? ' soon' : ''}` }, until(meal, today))));
}

/** Fills the last row with empty slots, and keeps a few rows showing, like a chest. */
function fillSlots(grid) {
  if (!grid.isConnected) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const meals = grid.querySelectorAll('.slotbtn').length;
  const rows = Math.max(Math.ceil(meals / columns), columns > 3 ? 3 : 2);
  const wanted = rows * columns - meals;
  const empty = [...grid.querySelectorAll('.empty')];
  empty.slice(wanted).forEach(el => el.remove());
  for (let i = empty.length; i < wanted; i++) grid.append(h('li', { class: 'empty', 'aria-hidden': 'true' }, h('div', { class: 'slot' })));
}
const sizes = new ResizeObserver(entries => { for (const entry of entries) fillSlots(entry.target); });

function wayStrip({ meals, items }, open) {
  if (!meals.length && !items.length) return null;
  return h('section', { class: 'way', 'aria-labelledby': 'way-title' },
    h('div', { class: 'way-text' },
      h('h2', { id: 'way-title' }, 'On the way'),
      h('p', {}, meals.length ? meals.map(meal => `${meal.name} ×${meal.count}`).join(', ') : listed(items.map(item => item.name))),
      h('button', { type: 'button', class: 'link', 'data-key': 'way', onclick: open.way }, 'See the list')),
    !app.readOnly && h('button', { type: 'button', class: 'btn', 'data-key': 'put', onclick: open.putAway }, 'Put away'));
}

function emptyText({ meals, items }) {
  if (app.readOnly) return h('p', { class: 'hint' }, 'No meals are ready to cook.');
  return meals.length || items.length
    ? h('p', { class: 'hint' }, 'Nothing to cook yet. Put your groceries away when they arrive.')
    : h('p', { class: 'hint' }, 'No meals yet. Ask Claude to plan some, like “5 batches of this burrito”, and paste the recipe link.');
}

function savedRecipes(recipes, open) {
  if (!recipes.length) return null;
  return h('section', { class: 'saved-recipes', 'aria-labelledby': 'saved-recipes-title' },
    h('h2', { id: 'saved-recipes-title' }, 'Saved recipes'),
    h('ul', { class: 'lines actions' }, recipes.map(recipe => h('li', {},
      h('button', { type: 'button', class: 'link', 'data-key': `recipe:${recipe.id}`, onclick: () => open.recipe(recipe.id) }, recipe.name),
      h('span', {}, batches(Math.floor(recipe.spares.portions / recipe.servings)))))));
}

function toolButtons({ canUndo, canRedo }, open) {
  const tool = (key, icon, label, onclick, off) => h('button', {
    type: 'button', class: 'tool', 'data-key': key, 'aria-label': label, title: label, disabled: off, onclick,
  }, lineIcon(icon));
  return [
    tool('undo', 'undo', canUndo ? `Undo: ${canUndo}` : 'Undo', () => step('undo'), !canUndo),
    tool('redo', 'redo', canRedo ? `Redo: ${canRedo}` : 'Redo', () => step('redo'), !canRedo),
    tool('history', 'history', 'History', open.history),
  ];
}

export function drawHome(open) {
  const { state } = app;
  const text = app.readOnly
    ? (state ? `Read-only inventory snapshot · ${state.today}` : 'The inventory snapshot could not be loaded.')
    : (app.online ? '' : "Can't reach your fridge. Trying again…");
  if (offline.textContent !== text) offline.textContent = text;
  if (!state || home.drawn === state) return;
  home.drawn = state;

  const key = document.activeElement?.dataset.key;
  const lost = home.contains(document.activeElement) || tools.contains(document.activeElement);
  const grid = h('ul', { class: 'slots' }, state.meals.map(meal => cell(meal, open)));
  tools.replaceChildren(...(app.readOnly ? [] : toolButtons(state, open)));
  home.replaceChildren(...[
    wayStrip(state.onTheWay, open),
    h('section', { class: 'meals', 'aria-label': 'Meals' },
      !state.meals.length && emptyText(state.onTheWay), grid, savedRecipes(state.recipes, open)),
    h('button', { type: 'button', class: 'link details-link', 'data-key': 'details', onclick: open.details }, 'Fridge details'),
    state.history.length > 0 && h('section', { class: 'recent', 'aria-labelledby': 'recent-title' },
      h('h2', { id: 'recent-title' }, 'Latest changes'),
      h('ul', { class: 'lines' }, state.history.slice(0, 5).map(entry => h('li', { class: entry.undone && 'undone' },
        h('span', {}, entry.label), h('span', {}, entry.undone ? 'Undone' : entry.who === 'claude' ? 'Claude' : 'You'))))),
  ].filter(Boolean));
  sizes.disconnect();
  sizes.observe(grid);
  fillSlots(grid);
  if (lost && key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
