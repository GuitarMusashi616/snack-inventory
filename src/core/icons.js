// 16x16 pixel icons: 16 strings of 16 characters, one palette letter per pixel, '.' for transparent.
import { invalid } from './errors.js';

export const PALETTE = {
  k: '#3b2417', // outline brown
  n: '#1f1a1a', // near black
  m: '#6b3a22', // dark meat
  M: '#8c5030', // meat
  s: '#a9713a', // toast mark
  d: '#b06a26', // dark crust
  b: '#d9903d', // crust
  B: '#f0b45f', // light crust
  T: '#cfa564', // tortilla shade
  t: '#f1d6a0', // tortilla
  w: '#fff1cf', // bread, cream
  W: '#ffffff', // white
  c: '#ffe89a', // pale cheese, pasta
  y: '#ffc72e', // cheese yellow
  Y: '#d99a12', // mustard
  o: '#f28c28', // orange
  O: '#c4581a', // burnt orange
  r: '#d8402f', // red
  R: '#97231f', // dark red
  p: '#cf5a4a', // bacon
  P: '#f7c3ae', // bacon fat, shrimp
  q: '#f08fa0', // pink
  a: '#c5d86a', // avocado
  g: '#6cbb42', // green
  G: '#3f8530', // dark green
  j: '#1f5426', // deep green
  v: '#8a56a8', // purple
  V: '#55306e', // dark purple
  u: '#a5d5ea', // light blue
  U: '#3f7fb5', // blue
  e: '#c8ced2', // light grey
  E: '#7e888f', // grey
};

const art = rows => Object.freeze(rows.map(row => row.padEnd(16, '.')));
const BLT = art(['', '', '..kkkkkkkkkkkk..', '.kBBBBBBBBBBBBk.', 'kBwwwwwwwwwwwwbk', 'kBwwwwwwwwwwwwbk', 'kbbbbbbbbbbbbbdk', 'kgggGgggGgggGggk',
  'gGggGggggGgggGgg', 'krrrrrrkrrrrrrrk', 'kpPpppPpppPpppPk', 'ppPpppPpppPppppp', 'kBBBBBBBBBBBBBbk', 'kbbbbbbbbbbbbbdk', '.kkkkkkkkkkkkkk.', '']);

export const EXAMPLES = {
  burger: art(['', '....kkkkkkkk....', '..kkBBBBBBBBkk..', '.kBBwBBBwBBBBbk.', '.kBBBBwBBBwBBbk.', 'kBBwBBBBBBBBbbdk', 'kbbbbbbbbbbbbddk', 'kkkkkkkkkkkkkkkk',
    'kgGggGgggGggGggk', 'kpPpppPppPpppPpk', 'kyyyyyyyyyyyyyyk', 'kMMymMMMMymMMmmk', 'kmmmmmmmmmmmmmmk', 'kBbbbbbbbbbbbbdk', '.kbbbbbbbbbbddk.', '..kkkkkkkkkkkk..']),
  blt: BLT,
  burrito: art(['', '', '', '....kkkkkkkkkk..', '..kkkttttttttTk.', '.kgrkttttttsttTk', 'kgramkttsttttttk', 'krmmgkttttttttTk',
    'kammrkttttsttttk', 'kmrgmkttttttttTk', 'kgammkttstttstTk', '.kmrkttttttttTk.', '..kkTTTTTTTTTk..', '....kkkkkkkkk...', '', '']),
  grilledCheese: art(BLT.map(row => row.replace(/[gGrpP]/g, 'y'))),
};

/** Shown for a recipe without its own icon. */
export const BOWL = art(['', '', '', '.....e....e.....', '....e....e......', '.....e....e.....', '', '..kkkkkkkkkkkk..', '.kttTttttTttTtk.', 'kkkkkkkkkkkkkkkk',
  'kWuuuuuuuuuuuuUk', '.kuuuuuuuuuuuUk.', '.kuuuuuuuuuuUUk.', '..kuuuuuuuuUUk..', '...kkUUUUUUkk...', '.....kkkkkk.....']);

export function checkIcon(icon) {
  if (!Array.isArray(icon) || icon.length !== 16) {
    throw invalid(`icon must be an array of 16 strings, one per row${Array.isArray(icon) ? `. This one has ${icon.length}` : ''}.`);
  }
  icon.forEach((row, i) => {
    if (typeof row !== 'string') throw invalid(`icon row ${i + 1} must be a string of 16 characters.`);
    if (row.length !== 16) throw invalid(`icon row ${i + 1} ("${row.slice(0, 40)}") has ${row.length} characters. Each row needs exactly 16.`);
    const bad = [...row].find(ch => ch !== '.' && !Object.hasOwn(PALETTE, ch));
    if (bad) throw invalid(`icon row ${i + 1} uses "${bad}", which isn't in the palette. Use "." for transparent, or one of: ${Object.keys(PALETTE).join(' ')}`);
  });
  if (icon.every(row => row === '.'.repeat(16))) throw invalid('icon is completely empty. Draw something, or leave icon out.');
  return [...icon];
}
