// Checks on what callers send. Messages say what to change, because the caller is often an AI.
import { isDay } from './dates.js';
import { invalid } from './errors.js';
import { checkIcon } from './icons.js';
import { PLACES, shelfLife } from './shelf-life.js';

export const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const given = value => value !== undefined && value !== null;

/** Rejects misspelled fields, which would otherwise be dropped without a word. */
export function fields(value, allowed, where) {
  if (!isObject(value)) throw invalid(`${where} must be an object.`);
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length) {
    throw invalid(`${where} has unknown field${extra.length > 1 ? 's' : ''} ${extra.map(key => `"${key}"`).join(', ')}. ${allowed.length ? `Allowed: ${allowed.join(', ')}.` : 'It takes none.'}`);
  }
  return value;
}

export function text(value, where, max = 200) {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${where} must be text.`);
  const out = value.trim();
  if (out.length > max) throw invalid(`${where} is too long. The limit is ${max} characters.`);
  return out;
}

export function whole(value, where, { min = 1, max }) {
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(`${where} must be a whole number from ${min} to ${max}.`);
  return value;
}

export const idOf = (value, where) => whole(value, where, { max: Number.MAX_SAFE_INTEGER });

export function amountOf(value, where, { zero = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e6 || (!zero && value < 0.001)) {
    throw invalid(`${where} must be a number ${zero ? 'of 0 or more' : 'above 0'}, such as 0.5. Write fractions as decimals.`);
  }
  return value;
}

export function unitOf(value, where) {
  if (typeof value !== 'string' || value.length > 30) {
    throw invalid(`${where} must be a short text such as "lb", "cup" or "slices". Use "" for things you count, like 2 avocados.`);
  }
  return value.trim();
}

export function placeOf(value, where) {
  if (!PLACES.includes(value)) throw invalid(`${where} must be "fridge", "freezer" or "pantry".`);
  return value;
}

export function dayOf(value, where) {
  if (!isDay(value)) throw invalid(`${where} must be a real date written as YYYY-MM-DD.`);
  return value;
}

export function keepsOf(value, where) {
  fields(value, ['place', 'days', 'freezerDays'], where);
  const out = { place: placeOf(value.place, `${where}.place`), days: whole(value.days, `${where}.days`, { max: 3650 }) };
  if (given(value.freezerDays)) out.freezerDays = whole(value.freezerDays, `${where}.freezerDays`, { max: 3650 });
  return out;
}

export const KEEPS_HINT = 'keeps: { place: "fridge", "freezer" or "pantry", days, freezerDays (optional) }';

function ingredientsOf(list) {
  if (!Array.isArray(list) || !list.length || list.length > 60) throw invalid('ingredients must be a list of 1 to 60 items, each { name, amount, unit }.');
  const unknown = [];
  const out = list.map((item, i) => {
    let where = `Ingredient ${i + 1}`;
    fields(item, ['name', 'amount', 'unit', 'keeps'], where);
    const name = text(item.name, `${where} name`, 80);
    where = `${where} (${name})`;
    const clean = { name, amount: amountOf(item.amount, `${where} amount`), unit: unitOf(item.unit, `${where} unit`) };
    if (given(item.keeps)) clean.keeps = keepsOf(item.keeps, `${where} keeps`);
    else if (!shelfLife(name)) unknown.push(name);
    return clean;
  });
  if (unknown.length) {
    throw invalid(`We don't know how long ${unknown.length > 1 ? 'these keep' : 'this keeps'}: ${unknown.join(', ')}. Add an estimate to each, as ${KEEPS_HINT}.`);
  }
  return out;
}

const RECIPE_FIELDS = ['id', 'name', 'sourceUrl', 'servings', 'steps', 'icon', 'cookedDays', 'ingredients'];

/** A complete, clean recipe. When updating, fields left out keep their current values. */
export function recipeOf(args, current = null) {
  fields(args, RECIPE_FIELDS, 'The recipe');
  const input = { ...current, ...Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) };

  let sourceUrl = null;
  if (given(input.sourceUrl) && input.sourceUrl !== '') {
    const url = typeof input.sourceUrl === 'string' ? URL.parse(input.sourceUrl.trim()) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw invalid('sourceUrl must be a full link starting with http:// or https://.');
    if (url.href.length > 2000) throw invalid('sourceUrl is too long.');
    sourceUrl = url.href;
  }
  const steps = Array.isArray(input.steps) && input.steps.every(step => typeof step === 'string') ? input.steps.join('\n') : input.steps;
  return {
    name: text(input.name, 'The recipe name', 80),
    sourceUrl,
    servings: whole(input.servings, 'servings (portions from one batch)', { max: 100 }),
    steps: given(steps) && steps !== '' ? text(steps, 'steps', 20_000) : null,
    icon: given(input.icon) ? checkIcon(input.icon) : null,
    cookedDays: given(input.cookedDays) ? whole(input.cookedDays, 'cookedDays', { max: 365 }) : 3,
    ingredients: ingredientsOf(input.ingredients),
  };
}
