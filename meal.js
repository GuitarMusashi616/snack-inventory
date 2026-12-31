// One meal: how long it's good for, what's in it, and cooking, eating, thawing or throwing out.
import { act, app } from './api.js';
import { batches, count, day, h, listed, webLink } from './dom.js';
import { mealName, slot } from './home.js';
import { ingredientRows } from './ingredients.js';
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
    !app.readOnly && adjustButton(meal.recipeId, 'cooked'),
    !app.readOnly && throwOutButton(meal),
  ], [
    !app.readOnly && h('button', {
      type: 'button', class: 'btn go', 'data-key': 'use',
      onclick: () => warn({ action: 'eat', args: () => ({ recipeId: meal.recipeId }), yes: () => 'Yes, eat it', left, done: closePanel }),
    }, 'Eat one'),
    closeButton(),
  ]);
}

function batchSheet(meal) {
  return sheet('panel', `${meal.name} ×${meal.count}`, [
    top(meal, dates(meal), h('p', { class: 'muted' }, `${count(meal.portions, 'serving')} left. The next batch makes ${count(meal.servings, 'serving')}.`)),
    meal.frozen.length > 0 && h('div', { class: 'thaw' },
      h('p', {}, `❄\uFE0E ${listed(meal.frozen)} ${meal.frozen.length > 1 ? 'are' : 'is'} in the freezer. Start thawing in the fridge the day before.`),
      !app.readOnly && h('button', { type: 'button', class: 'btn', 'data-key': 'thaw', onclick: event => startThawing(meal, event.currentTarget) }, 'Start thawing')),
    meal.thawedCount > 0 && h('p', { class: 'notice' }, `${batches(meal.thawedCount)} moved from the freezer to the fridge to thaw.`),
    h('div', {},
      h('h3', {}, 'Ingredients'),
      h('p', { class: 'muted small' }, 'Set aside and within date / needed for the next batch'),
      ingredientRows(meal.coverage)),
    !app.readOnly && adjustButton(meal.recipeId, 'batch'),
    recipeNotes(meal),
    !app.readOnly && throwOutButton(meal),
  ], [
    !app.readOnly && h('button', {
      type: 'button', class: 'btn go', 'data-key': 'use',
      onclick: () => warn({ action: 'cook', args: () => ({ recipeId: meal.recipeId }), yes: () => 'Yes, cook it', left, done: closePanel }),
    }, 'Cook one'),
    closeButton(),
  ]);
}

function adjustButton(recipeId, source) {
  return h('button', {
    type: 'button', class: 'link', 'data-key': 'adjust-servings',
    onclick: () => warn({
      action: source === 'cooked' ? 'eat' : 'useServings',
      args: count => ({ recipeId, count, ...(source !== 'cooked' && { source }) }),
      servingsLeft: true,
      heading: source === 'cooked' ? 'Cooked servings used' : 'Ingredients used',
      left: (before, after) => `${count(before, 'serving')} now · ${count(after, 'serving')} after committing`,
    }),
  }, 'Adjust servings left');
}

function recipeNotes(recipe) {
  const link = webLink(recipe.sourceUrl);
  return [
    recipe.steps && h('div', {}, h('h3', {}, 'Steps'), h('p', { class: 'steps' }, recipe.steps)),
    link && h('a', { class: 'out', href: link.href, target: '_blank', rel: 'noopener noreferrer' },
      `Recipe on ${link.hostname.replace(/^www\./, '')}`),
  ];
}

export function openRecipe(recipeId) {
  openPanel(() => {
    const recipe = app.state.recipes.find(one => one.id === recipeId);
    if (!recipe) return sheet('panel', 'Recipe unavailable', null, closeButton());
    const { ingredients, portions } = recipe.spares;
    const meals = app.state.meals.filter(meal => meal.recipeId === recipeId);
    return sheet('panel', recipe.name, [
      h('p', {}, `${batches(Math.floor(portions / recipe.servings))} from spare ingredients · ${count(portions, 'serving')} available`),
      meals.map(meal => h('button', {
        type: 'button', class: 'link', onclick: () => openMeal(meal.key),
      }, meal.kind === 'cooked' ? `View ${count(meal.count, 'cooked serving')}` : `View ${batches(meal.count)} set aside`)),
      h('section', {},
        h('h3', {}, 'Ingredients'),
        h('p', { class: 'muted small' }, `Spare and within date / needed for ${count(recipe.servings, 'serving')}`),
        ingredientRows(ingredients)),
      !app.readOnly && portions > 0 && adjustButton(recipeId, 'spares'),
      recipeNotes(recipe),
    ], closeButton());
  });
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
