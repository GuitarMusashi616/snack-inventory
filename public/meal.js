// One meal: how long it's good for, what's in it, and cooking, eating, thawing or throwing out.
import { act, app } from './api.js';
import { PLACES, amount, batches, count, day, h, listed, webLink } from './dom.js';
import { mealName, slot } from './home.js';
import { busy, closeButton, closePanel, openPanel, settle, sheet, toast } from './panels.js';
import { warn } from './warning.js';

const left = (before, after) => `You have ${before} now and will have ${after} after this.`;

export function openMeal(key) {
  openPanel(() => {
    const meal = app.state.meals.find(one => one.key === key);
    if (!meal) return sheet('panel', 'All gone', h('p', {}, "There's none of this left."), closeButton());
    return meal.kind === 'cooked' ? cookedSheet(meal) : batchSheet(meal);
  });
}

function dates({ dates: list, goodUntil, daysLeft, limitedBy, estimated }) {
  const { today } = app.state;
  const first = `${daysLeft < 0 ? 'Was only good until' : 'Good until'} `;
  const why = limitedBy.length > 0 && ` ${listed(limitedBy)} will go first.`;
  return [
    h('p', {}, first, h('b', { class: daysLeft <= 1 && 'soon' }, day(goodUntil, today)), daysLeft === 0 && ' (today)', daysLeft === 1 && ' (tomorrow)', '.',
      daysLeft >= 0 && why, estimated && ' This date is an estimate.'),
    list.length > 1 && h('div', {}, h('h3', {}, 'All dates'),
      h('ul', { class: 'lines dates' }, list.map(date => h('li', {}, h('span', {}, day(date.goodUntil, today)), h('span', {}, `×${date.count}`))))),
  ];
}

const top = (meal, ...text) => h('div', { class: 'meal-top' }, slot(meal), h('div', {}, text));

function throwOutButton(meal) {
  return h('button', {
    type: 'button', class: 'link quiet', 'data-key': 'throw-out',
    onclick: () => warn({
      action: 'throwOut', args: n => ({ kind: meal.kind, recipeId: meal.recipeId, count: n }), many: true,
      heading: 'These will be thrown out:', yes: n => (n === 1 ? 'Yes, throw it out' : `Yes, throw out ${n}`), left, done: closePanel,
    }),
  }, 'Throw out');
}

function cookedSheet(meal) {
  return sheet('panel', `${mealName(meal)} ×${meal.count}`, [
    top(meal, dates(meal), h('p', { class: 'muted' }, `${count(meal.count, 'portion')} left.`)),
    throwOutButton(meal),
  ], [
    h('button', {
      type: 'button', class: 'btn go', 'data-key': 'use',
      onclick: () => warn({ action: 'eat', args: () => ({ recipeId: meal.recipeId }), yes: () => 'Yes, eat it', left, done: closePanel }),
    }, 'Eat one'),
    closeButton(),
  ]);
}

function batchSheet(meal) {
  const { today } = app.state;
  const link = webLink(meal.sourceUrl);
  return sheet('panel', `${meal.name} ×${meal.count}`, [
    top(meal, dates(meal), h('p', { class: 'muted' }, `Each batch makes ${count(meal.servings, 'portion')}.`)),
    meal.frozen.length > 0 && h('div', { class: 'thaw' },
      h('p', {}, `❄\uFE0E ${listed(meal.frozen)} ${meal.frozen.length > 1 ? 'are' : 'is'} in the freezer. Start thawing in the fridge the day before.`),
      h('button', { type: 'button', class: 'btn', 'data-key': 'thaw', onclick: event => startThawing(meal, event.currentTarget) }, 'Start thawing')),
    meal.thawedCount > 0 && h('p', { class: 'notice' }, `${batches(meal.thawedCount)} moved from the freezer to the fridge to thaw.`),
    h('div', {},
      h('h3', {}, 'Ingredients'),
      meal.count > 1 && h('p', { class: 'muted small' }, 'For the batch to cook next.'),
      h('ul', { class: 'lines' }, meal.ingredients.map(line => h('li', { class: line.limiting && 'limiting' },
        h('span', {}, `${line.name}, ${amount(line.amount, line.unit)}`), h('span', {}, `${PLACES[line.place]}, ${day(line.goodUntil, today)}`))))),
    meal.steps && h('div', {}, h('h3', {}, 'Steps'), h('p', { class: 'steps' }, meal.steps)),
    link && h('a', { class: 'out', href: link.href, target: '_blank', rel: 'noopener noreferrer' }, `Recipe on ${link.hostname.replace(/^www\./, '')}`),
    throwOutButton(meal),
  ], [
    h('button', {
      type: 'button', class: 'btn go', 'data-key': 'use',
      onclick: () => warn({ action: 'cook', args: () => ({ recipeId: meal.recipeId }), yes: () => 'Yes, cook it', left, done: closePanel }),
    }, 'Cook one'),
    closeButton(),
  ]);
}

async function startThawing(meal, button) {
  busy(button, true);
  try {
    const { label, rev } = await act('thaw', { recipeId: meal.recipeId }, app.state.rev);
    // The next batch's button is now in the same place.
    settle(...document.querySelectorAll('#panel [data-key="thaw"]'));
    toast(label, { undo: rev });
  } catch (error) {
    toast(error.code === 'stale' ? 'Something changed in your fridge. Check it, then try again.' : error.message);
  }
  busy(button, false);
}
