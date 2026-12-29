import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOWL, EXAMPLES, PALETTE, checkIcon } from '../src/core/icons.js';
import { foodKey } from '../src/core/names.js';
import { SHELF_LIFE, dateFor, shelfLife } from '../src/core/shelf-life.js';
import { convert, snap, unitKey } from '../src/core/units.js';
import { recipeOf } from '../src/core/validate.js';

const days = (name, place) => shelfLife(name)?.keeps[place];

test('the known shelf lives are right, however the name is written', () => {
  assert.ok(SHELF_LIFE.length >= 60);
  for (const [name, place, expected] of [
    ['Ground beef', 'fridge', 1], ['ground beef', 'freezer', 90], ['Beef, ground (80/20)', 'freezer', 90], ['Bacon', 'fridge', 7],
    ['Thick-cut bacon', 'freezer', 30], ['Avocados', 'fridge', 3], ['Iceberg lettuce', 'fridge', 7], ['Leaf lettuce', 'fridge', 3],
    ['Fresh tomatoes', 'pantry', 7], ['Shredded cheese', 'fridge', 30], ['Fresh shredded cheddar', 'fridge', 30], ['Cheddar', 'fridge', 21],
    ['Sliced cheddar', 'fridge', 21], ['Bread', 'pantry', 14], ['Burger buns', 'pantry', 14], ['Flour tortillas', 'pantry', 90],
  ]) assert.equal(days(name, place), expected, `${name} in the ${place}`);
});

test('different foods never match', () => {
  assert.notEqual(foodKey('Ground beef'), foodKey('Beef broth'));
  assert.notEqual(foodKey('Tomato'), foodKey('Tomato paste'));
  assert.notEqual(foodKey('Tomato'), foodKey('Crushed tomatoes'));
  assert.notEqual(days('Beef broth', 'fridge'), 1);
  assert.notEqual(days('Tomato paste', 'pantry'), 7);
  assert.equal(shelfLife('Dragonfruit relish'), null);
  assert.equal(foodKey('Fresh Avocados'), foodKey('avocado'));
});

test('raw meat defaults to the freezer and other food does not', () => {
  for (const name of ['Ground beef', 'Chicken breasts', 'Steak', 'Frozen shrimp', 'Frozen bread']) assert.equal(shelfLife(name).place, 'freezer', name);
  assert.equal(shelfLife('Bacon').place, 'fridge');
  assert.equal(shelfLife('Avocado').place, 'fridge');
  assert.equal(dateFor(shelfLife('Avocado').keeps, 'freezer', '2026-12-29'), null);
  assert.deepEqual(dateFor(shelfLife('Ground beef').keeps, 'freezer', '2026-12-29'), { goodUntil: '2027-03-29', dateSource: 'usda' });
});

test('units convert within weight and within volume only', () => {
  assert.equal(convert(1, 'lb', 'oz'), 16);
  assert.equal(convert(convert(1, 'pound', 'g'), 'grams', 'lbs'), 1);
  assert.equal(convert(3, 'tsp', 'Tablespoons'), 1);
  assert.equal(convert(1, 'cup', 'tbsp'), 16);
  assert.equal(convert(2, 'slices', 'slice'), 2);
  assert.equal(convert(2, '', 'whole'), 2);
  assert.equal(convert(1, 'cup', 'g'), null);
  assert.equal(convert(1, 'pack', 'slices'), null);
  assert.equal(unitKey('leaves'), 'leaf');
  assert.equal(snap(0.33, 1 / 3), 1 / 3);
  assert.equal(snap(0.25, 1 / 3), 0.25);
});

test('every built-in icon is valid, and a bad one says which row to fix', () => {
  for (const icon of [...Object.values(EXAMPLES), BOWL]) checkIcon(icon);
  for (const colour of Object.values(PALETTE)) assert.match(colour, /^#[0-9a-f]{6}$/);
  assert.throws(() => checkIcon(BOWL.with(2, '...')), { code: 'invalid', message: /row 3 .* has 3 characters/ });
  assert.throws(() => checkIcon(BOWL.with(2, '?'.repeat(16))), /row 3 uses "\?"/);
});

test('a recipe is rejected with what to fix', () => {
  const good = { name: 'BLT', servings: 2, ingredients: [{ name: 'Bacon', amount: 6, unit: 'slices' }] };
  assert.equal(recipeOf(good).cookedDays, 3);
  const bad = patch => () => recipeOf({ ...good, ...patch });
  assert.throws(bad({ ingredients: [...good.ingredients, { name: 'Moon dust', amount: 1, unit: 'g' }, { name: 'Unobtainium', amount: 1, unit: 'g' }] }),
    { code: 'invalid', message: /Moon dust, Unobtainium.*keeps/ });
  assert.throws(bad({ ingredients: [{ name: 'Bacon', amount: '6', unit: 'slices' }] }), /Ingredient 1 \(Bacon\) amount/);
  assert.throws(bad({ ingredients: [{ name: 'Bacon', amount: 6 }] }), /unit/);
  assert.throws(bad({ sourceUrl: 'javascript:alert(1)' }), /http/);
  assert.throws(bad({ serves: 4 }), /unknown field "serves"/);
  assert.throws(bad({ servings: 0 }), /servings/);
});
