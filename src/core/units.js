// Amounts are ordinary numbers, tidied after every sum so that thirds and tenths add back up.
const LB = 453.59237;
const TSP = 4.92892159375;

// unit -> [kind, size in grams or millilitres]
const SIZES = {
  g: ['weight', 1], kg: ['weight', 1000], oz: ['weight', LB / 16], lb: ['weight', LB],
  ml: ['volume', 1], l: ['volume', 1000], tsp: ['volume', TSP], tbsp: ['volume', TSP * 3], 'fl oz': ['volume', TSP * 6],
  cup: ['volume', TSP * 48], pint: ['volume', TSP * 96], quart: ['volume', TSP * 192], gallon: ['volume', TSP * 768],
};
const WORDS = {
  gram: 'g', gm: 'g', kilogram: 'kg', kilo: 'kg', ounce: 'oz', pound: 'lb',
  milliliter: 'ml', millilitre: 'ml', liter: 'l', litre: 'l', teaspoon: 'tsp', tablespoon: 'tbsp', tbs: 'tbsp',
  'fluid ounce': 'fl oz', floz: 'fl oz', c: 'cup', pt: 'pint', qt: 'quart', gal: 'gallon',
  each: '', whole: '', count: '', item: '', ea: '', leave: 'leaf', loave: 'loaf', bunche: 'bunch', boxe: 'box', pinche: 'pinch', dashe: 'dash',
};

/** Below this, an amount is rounding dust rather than food. */
export const DUST = 1e-6;

export const tidy = n => Math.round(n * 1e9) / 1e9;

/** For showing or sending: 0.3333, never 0.33333333300001. */
export const shown = n => Math.round(n * 1e4) / 1e4;

/** One spelling per unit: 'Tablespoons' -> 'tbsp', 'slices' -> 'slice', 'whole' -> ''. */
export function unitKey(unit) {
  const text = unit.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  if (SIZES[text]) return text;
  const one = text.length > 2 && text.endsWith('s') && !text.endsWith('ss') ? text.slice(0, -1) : text;
  return WORDS[one] ?? one;
}

/** The amount in another unit, or null when the two can't be compared. */
export function convert(amount, from, to) {
  const a = unitKey(from);
  const b = unitKey(to);
  if (a === b) return amount;
  if (!SIZES[a] || !SIZES[b] || SIZES[a][0] !== SIZES[b][0]) return null;
  return tidy(amount * SIZES[a][1] / SIZES[b][1]);
}

/**
 * Screens show rounded amounts, so 0.33 coming back for a stored 1/3 means "unchanged".
 * Returns the stored amount in that case.
 */
export const snap = (typed, stored) =>
  (Math.abs(typed - stored) <= Math.min(0.0051, stored * 0.02) ? stored : tidy(typed));

/** 'Bacon, 2 slices' */
export function describe(name, amount, unit) {
  return `${name}, ${Math.round(amount * 100) / 100 || shown(amount)}${unit ? ` ${unit}` : ''}`;
}
