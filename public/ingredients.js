import { app } from './api.js';
import { PLACES, amount, day, h } from './dom.js';

/** Ingredient amounts with the storage place and date of each recorded lot. */
export function ingredientRows(lines, { compare = true } = {}) {
  const { today } = app.state;
  return h('ul', { class: 'lines ingredient-lines' }, lines.map(({ name, available, needed, unit, lots }) =>
    h('li', { class: compare && available + 1e-6 < needed && 'limiting' },
      h('span', {}, name, compare && !lots.length && h('small', {}, 'No stock recorded'), lots.map(lot => h('small', { class: lot.goodUntil < today && 'soon' },
        `${amount(lot.amount, unit)} · ${PLACES[lot.place]} · ${lot.goodUntil < today ? 'Past' : 'Until'} ${day(lot.goodUntil, today)}`,
        lot.dateSource === 'estimate' && ' (est.)'))),
      h('span', {}, compare ? `${amount(available, '')}/${amount(needed, unit)}`
        : amount(lots.reduce((sum, lot) => sum + lot.amount, 0), unit)))));
}
