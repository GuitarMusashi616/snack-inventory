// Small helpers for building the page. Text always goes in as text, never as HTML.

/** h('button', { class: 'go', onclick }, 'Cook one'). Children that are null or false are skipped. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value' || key === 'checked') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
const LINES = {
  undo: 'M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3',
  redo: 'm15 5 5 5-5 5m5-5H10a5 5 0 0 0 0 10h3',
  history: 'M4 6h16M4 12h16M4 18h16',
};
export function lineIcon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', class: 'line-icon', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', LINES[name]);
  svg.append(path);
  return svg;
}

/** Draws 16 rows of 16 palette letters. */
export function pixels(rows, palette, className = 'art') {
  const canvas = h('canvas', { width: 16, height: 16, class: className, 'aria-hidden': 'true' });
  const ctx = canvas.getContext('2d');
  rows.forEach((row, y) => [...row].forEach((letter, x) => {
    if (!Object.hasOwn(palette, letter)) return;
    ctx.fillStyle = palette[letter];
    ctx.fillRect(x, y, 1, 1);
  }));
  return canvas;
}

/** Only ordinary web links. Anything else, such as javascript:, gives null. */
export function webLink(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  return ['http:', 'https:'].includes(parsed.protocol) ? parsed : null;
}

// ---------- words ----------

const FRACTIONS = [[1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [1 / 2, '½'], [2 / 3, '⅔'], [3 / 4, '¾']];
const ONE = { slices: 'slice', cups: 'cup', leaves: 'leaf', cloves: 'clove', cans: 'can', pieces: 'piece', pints: 'pint', quarts: 'quart', gallons: 'gallon' };
const MANY = Object.fromEntries(Object.entries(ONE).map(([many, one]) => [one, many]));

/** '1 ½ cups', '8 slices', '2' */
export function amount(n, unit) {
  const whole = Math.floor(n + 0.004);
  const part = FRACTIONS.find(([size]) => Math.abs(n - whole - size) < 0.004);
  const number = part ? `${whole || ''}${part[1]}` : `${Math.round(n * 100) / 100 || n}`;
  const word = (n > 1 ? MANY[unit] : ONE[unit]) ?? unit;
  return word ? `${number} ${word}` : number;
}

export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const batches = n => count(n, 'batch', 'batches');
export const listed = names => new Intl.ListFormat('en').format(names);
export const PLACES = { fridge: 'Fridge', freezer: 'Freezer', pantry: 'Pantry' };

const utc = day => new Date(`${day}T00:00:00Z`);
export const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / 86_400_000);

/** 'Jan 5', with the year when it's most of a year away. */
export function day(value, today) {
  const far = today && Math.abs(daysBetween(today, value)) > 300;
  return utc(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: far ? 'numeric' : undefined, timeZone: 'UTC' })
    .replaceAll(' ', '\u00a0'); // never split over two lines
}

/** The short date line under an item. */
export function until({ goodUntil, daysLeft }, today) {
  if (daysLeft < 0) return `Past ${day(goodUntil, today)}`;
  if (daysLeft === 0) return 'Eat today';
  return `${daysLeft === 1 ? 'Eat by' : 'Until'} ${day(goodUntil, today)}`;
}

/** Server messages are plain, except where they name a field an AI would fill in. */
export const plain = message => message
  .replace(/(We don't know how long .+ keeps)\. Add an estimate.*/s, '$1. Choose a place and add a date.')
  .replace('give a goodUntil date', 'add a date');
