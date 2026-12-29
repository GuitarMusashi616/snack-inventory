// Loose ingredient names. Every word that isn't listed here still counts, so "tomato paste" is never "tomato".

// Words that don't change which food it is.
const QUALITY = new Set(['fresh', 'organic', 'ripe', 'raw', 'large', 'medium', 'small', 'extra', 'virgin', 'boneless', 'skinless',
  'lean', 'thick', 'thin', 'thinly', 'thickly', 'cut', 'salted', 'unsalted', 'of', 'the', 'a']);
// Words for how it was prepared. Ignored only when looking up how long it keeps.
const PREPARED = new Set(['shredded', 'grated', 'sliced', 'slice', 'chopped', 'diced', 'peeled', 'cubed', 'trimmed', 'crumbled', 'block', 'finely', 'roughly', 'freshly']);

const ODD = { leaves: 'leaf', loaves: 'loaf', halves: 'half', cookies: 'cookie', brownies: 'brownie' };
function singular(word) {
  if (ODD[word]) return ODD[word];
  if (word.length < 4 || /(ss|us|is)$/.test(word)) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

const words = name => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\([^)]*\)/g, ' ').replace(/['’]/g, '')
  .split(/[^\p{L}\p{N}]+/u).filter(word => word && !/^\d+$/.test(word)).map(singular);

function keyOf(list, ...ignored) {
  const kept = list.filter(word => !ignored.some(set => set.has(word)));
  return (kept.length ? kept : list).sort().join(' '); // sorted, so "beef, ground" is "ground beef"
}

/** Two names with the same key are the same food, so spares of one can be used for the other. */
export const foodKey = name => keyOf(words(name), QUALITY);

/** Keys to look for in the shelf-life table, most exact first. */
export function lookupKeys(name) {
  const list = words(name);
  return [...new Set([keyOf([...list]), keyOf([...list], QUALITY), keyOf([...list], QUALITY, PREPARED)])];
}
