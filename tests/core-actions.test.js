import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/core/index.js';

const BLT = { name: 'BLT', servings: 2, ingredients: [
  { name: 'Bacon', amount: 6, unit: 'slices' }, { name: 'Tomato', amount: 1, unit: '' },
  { name: 'Iceberg lettuce', amount: 4, unit: 'leaves' }, { name: 'Bread', amount: 4, unit: 'slices' }] };
const BURRITO = { name: 'Burrito', servings: 4, ingredients: [
  { name: 'Ground beef', amount: 1, unit: 'lb' }, { name: 'Avocado', amount: 2, unit: '' }] };
const only = (name, amount, unit, servings = 1) => ({ name: `${name} plate`, servings, ingredients: [{ name, amount, unit }] });

function setup(t, path = ':memory:') {
  const clock = { now: new Date(2026, 11, 29, 12) };
  const store = openStore({ path, now: () => clock.now });
  t.after(() => store.close());
  return {
    store, clock,
    add: recipe => store.act('saveRecipe', recipe).recipeId,
    plan: (recipeId, batches) => store.act('planBatches', { items: [{ recipeId, batches }] }),
    way: name => store.state().onTheWay.items.find(item => item.name === name),
    spare: name => store.state().spares.find(item => item.name === name),
    meal: key => store.state().meals.find(item => item.key === key),
  };
}
// Everything except the parts that are meant to change on undo.
const food = ({ meals, onTheWay, spares }) => ({ meals, onTheWay, spares });
const tempFile = t => {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'snacks.db');
};

test('two batches share one pack, and cooking one leaves the other whole', t => {
  const { store, add, plan, way, spare, meal } = setup(t);
  const id = add(BLT);
  const planned = plan(id, 2);
  assert.deepEqual(planned.shoppingList.find(item => item.name === 'Bacon'), { name: 'Bacon', amount: 12, unit: 'slices' });
  assert.deepEqual(planned.onTheWay.meals, [{ recipeId: id, name: 'BLT', count: 2 }]);
  store.act('putAway', { items: [{ stockId: way('Bacon').stockId, amount: 16 }] });
  assert.equal(spare('Bacon').amount, 4);
  assert.equal(meal(`batch:${id}`).count, 2);

  const preview = store.preview('cook', { recipeId: id });
  assert.deepEqual([preview.before, preview.after, preview.gives.portions], [2, 1, 2]);
  assert.deepEqual(preview.usedUp[0], { name: 'Bacon', amount: 6, unit: 'slices' });
  assert.equal(meal(`batch:${id}`).count, 2, 'a preview changes nothing');

  store.act('cook', { recipeId: id });
  assert.equal(meal(`batch:${id}`).count, 1);
  assert.equal(meal(`cooked:${id}`).count, 2);
  assert.equal(spare('Bacon').amount, 4);
  assert.equal(meal(`batch:${id}`).ingredients.find(i => i.name === 'Bacon').amount, 6);

  store.act('throwOut', { kind: 'batch', recipeId: id });
  assert.deepEqual(store.state().spares.map(s => [s.name, s.amount]), [['Bacon', 4]]);
  store.act('eat', { recipeId: id });
  store.act('eat', { recipeId: id });
  assert.deepEqual(store.state().meals, []);
  assert.throws(() => store.act('eat', { recipeId: id }), { code: 'invalid' });
});

test('part of a reserved batch can be used without consuming the other servings or any spares', t => {
  const { store, add, plan, way, spare, meal } = setup(t);
  const recipeId = add(BURRITO);
  plan(recipeId, 2);
  store.act('putAway', { items: [{ stockId: way('Avocado').stockId, amount: 5 }] });
  const args = { recipeId, source: 'batch', count: 3 };
  const before = store.state();
  const preview = store.preview('useServings', args);
  assert.deepEqual([preview.before, preview.after], [8, 5]);
  assert.deepEqual(preview.remaining.map(line => line.available), [1.25, 2.5]);
  assert.deepEqual(store.state(), before);

  store.act('useServings', args, { rev: preview.rev });
  assert.throws(() => store.act('useServings', args, { rev: preview.rev }), { code: 'stale' });
  assert.equal(spare('Avocado').amount, 1);
  assert.equal(meal(`batch:${recipeId}`).servings, 1);
  assert.equal(meal(`batch:${recipeId}`).portions, 5);
  assert.deepEqual(meal(`batch:${recipeId}`).ingredients.map(line => line.amount), [0.25, 0.5]);
  assert.equal(store.preview('cook', { recipeId }).gives.portions, 1);
  store.act('undo');
  assert.deepEqual(food(store.state()), food(before));
});

test('spare coverage combines compatible recipe quantities and excludes held and past-date food', t => {
  const { store, add, plan } = setup(t);
  const recipeId = add({ name: 'Beef patties', servings: 4, ingredients: [
    { name: 'Ground beef', amount: 0.5, unit: 'lb' },
    { name: 'Ground beef', amount: 8, unit: 'oz' },
  ] });
  store.act('setSpare', { name: 'Ground beef', amount: 3, unit: 'lb', goodUntil: '2027-01-05' });
  plan(recipeId, 1);
  store.act('setSpare', { name: 'Ground beef', amount: 2, unit: 'lb', goodUntil: '2026-12-28' });
  const { portions, ingredients } = store.state().recipes[0].spares;
  assert.equal(portions, 8);
  assert.deepEqual(ingredients.map(line => [line.available, line.needed]), [[2, 1]]);
  assert.deepEqual(ingredients[0].lots.map(lot => lot.goodUntil), ['2026-12-28', '2027-01-05']);
  const args = { recipeId, source: 'spares', count: 7 };
  const preview = store.preview('useServings', args);
  assert.equal(preview.after, 1);
  assert.equal(preview.remaining[0].available, 0.25);
  store.act('useServings', args, { rev: preview.rev });
  assert.equal(store.state().meals[0].coverage[0].available, 1);
  assert.equal(store.state().recipes[0].spares.portions, 1);
});

test('planning reserves spares first, once each, across units, and skips past-date food', t => {
  const { store, clock, add, plan, spare } = setup(t);
  store.act('setSpare', { name: 'Ground beef', amount: 24, unit: 'oz', place: 'freezer' });
  store.act('setSpare', { name: 'Avocados', amount: 2, unit: '' });
  const id = add(BURRITO);
  const planned = plan(id, 2);
  // One burrito is covered by spares; the second gets the other 8 oz.
  assert.deepEqual(planned.shoppingList, [{ name: 'Ground beef', amount: 0.5, unit: 'lb' }, { name: 'Avocado', amount: 2, unit: '' }]);
  assert.equal(planned.meals[0].count, 1);
  assert.equal(planned.onTheWay.meals[0].count, 1);
  assert.deepEqual(planned.spares, []);
  assert.deepEqual(plan(id, 1).shoppingList, [{ name: 'Ground beef', amount: 1, unit: 'lb' }, { name: 'Avocado', amount: 2, unit: '' }]);

  const toast = add(only('Bread', 1, 'cup'));
  store.act('setSpare', { name: 'Bread', amount: 5, unit: 'slices' });
  assert.equal(plan(toast, 1).shoppingList.length, 1, 'cups and slices never mix');
  const bacon = add(only('Bacon', 2, 'slices'));
  store.act('setSpare', { name: 'Bacon', amount: 2, unit: 'slices' });
  clock.now = new Date(2027, 0, 6);
  assert.equal(plan(bacon, 1).shoppingList[0].amount, 2, 'old bacon is not planned into a meal');
  assert.equal(spare('Bacon').daysLeft, -1);
});

test('a partial arrival fills whole batches, and the rest stays on the way', t => {
  const { store, add, plan, way, meal } = setup(t);
  const id = add(BLT);
  plan(id, 3);
  store.act('putAway', { items: [{ stockId: way('Bacon').stockId, amount: 9 }, { stockId: way('Tomato').stockId, amount: 2 }] });
  let state = store.state();
  assert.equal(meal(`batch:${id}`).count, 1);
  assert.equal(state.onTheWay.meals[0].count, 2);
  assert.deepEqual(state.onTheWay.items.map(i => [i.name, i.amount]), [['Bacon', 9], ['Tomato', 1]]);
  assert.deepEqual(state.spares, [], 'bacon held for a waiting batch is not spare');

  store.act('putAway');
  state = store.state();
  assert.equal(meal(`batch:${id}`).count, 3);
  assert.deepEqual([state.onTheWay.items, state.spares], [[], []]);
  for (let i = 0; i < 3; i++) {
    assert.equal(store.preview('cook', { recipeId: id }).usedUp.find(u => u.name === 'Bacon').amount, 6);
    store.act('cook', { recipeId: id });
  }
  assert.deepEqual(store.state().spares, [], 'nothing left over');
});

test('a smaller meal can be completed when a bigger one cannot', t => {
  const { store, add, plan, way, meal } = setup(t);
  const big = add({ ...only('Bread', 8, 'slices'), name: 'Big' });
  const small = add({ ...only('Bread', 4, 'slices'), name: 'Small' });
  plan(big, 1);
  plan(small, 1);
  assert.deepEqual(way('Bread').neededFor, ['Big', 'Small']);
  store.act('putAway', { items: [{ stockId: way('Bread').stockId, amount: 5 }] });
  assert.equal(meal(`batch:${small}`).count, 1);
  assert.equal(way('Bread').amount, 7);
});

test('a missing item keeps its batches waiting; cancelling them frees what already came', t => {
  const { store, add, plan, way, spare } = setup(t);
  const id = add(BURRITO);
  plan(id, 2);
  store.act('putAway', { items: [{ stockId: way('Avocado').stockId, missing: true }] });
  assert.equal(store.state().onTheWay.meals[0].count, 2);
  assert.throws(() => store.act('putAway', { items: [{ stockId: way('Avocado').stockId, missing: true }] }), { code: 'invalid' });
  assert.match(store.preview('cancelBatches', { recipeId: id, count: 1 }).warnings[0], /Ground beef/);
  store.act('cancelBatches', { recipeId: id, count: 1 });
  assert.equal(way('Avocado').amount, 2);
  assert.equal(spare('Ground beef').amount, 1);
  assert.throws(() => store.act('cancelBatches', { recipeId: id, count: 2 }), { code: 'invalid', message: /Only 1 batch/ });
});

test('a substitute takes over the name, place and date', t => {
  const { store, add, plan, way, meal } = setup(t);
  const id = add(BURRITO);
  plan(id, 1);
  const beef = way('Ground beef').stockId;
  assert.throws(() => store.act('putAway', { items: [{ stockId: beef, substitute: { name: 'Moon beef' } }] }), { message: /Moon beef.*keeps/ });
  store.act('putAway', { items: [{ stockId: beef, substitute: { name: 'Bacon' } }] });
  const { ingredients } = meal(`batch:${id}`);
  assert.deepEqual(ingredients[0], { name: 'Bacon', amount: 1, unit: 'lb', place: 'fridge', goodUntil: '2027-01-05', limiting: false });
  assert.equal(store.getRecipe(id).ingredients[0].name, 'Ground beef');
});

test('undo and redo put back exactly what was there, even after reopening', t => {
  const path = tempFile(t);
  const { store, add, plan, way } = setup(t, path);
  const id = add(BLT);
  plan(id, 2);
  const planned = food(store.state());
  store.act('putAway', { items: [{ stockId: way('Bacon').stockId, amount: 7 }] });
  const stocked = food(store.state());
  store.act('cook', { recipeId: id });
  const cooked = food(store.state());

  const again = setup(t, path).store;
  assert.deepEqual(food(again.act('undo')), stocked);
  assert.deepEqual(food(again.act('redo')), cooked);
  again.act('undo');
  assert.deepEqual(food(again.act('undo')), planned);
  assert.deepEqual(food(again.act('redo')), stocked);
  assert.equal(again.state().canRedo, 'Cooked 1 BLT');
  assert.equal(store.rev(), again.rev(), 'the first connection sees it too');
});

test('the same cook sent twice only cooks once', t => {
  const { store, add, plan, meal } = setup(t);
  const id = add(BLT);
  plan(id, 2);
  const { rev } = store.act('putAway');
  store.act('cook', { recipeId: id }, { rev });
  assert.throws(() => store.act('cook', { recipeId: id }, { rev }), { code: 'stale' });
  assert.throws(() => store.preview('cook', { recipeId: id }, { rev }), { code: 'stale' });
  assert.equal(meal(`batch:${id}`).count, 1);
  assert.equal(meal(`cooked:${id}`).count, 2);
});

test('thirds and tenths add back up with nothing left over', t => {
  const { store, add, plan, way } = setup(t);
  const third = add({ ...only('Shredded cheese', 1 / 3, 'cup'), name: 'Third' });
  const tenth = add({ ...only('Shredded cheese', 0.1, 'cup'), name: 'Tenth' });
  store.act('planBatches', { items: [{ recipeId: third, batches: 3 }, { recipeId: tenth, batches: 10 }] });
  assert.equal(way('Shredded cheese').amount, 2);
  store.act('putAway', { items: [{ stockId: way('Shredded cheese').stockId, amount: 2 }] });
  assert.equal(store.state().onTheWay.items.length, 0);
  for (let i = 0; i < 3; i++) store.act('cook', { recipeId: third });
  for (let i = 0; i < 10; i++) store.act('cook', { recipeId: tenth });
  assert.deepEqual(store.state().spares, []);

  store.act('setSpare', { name: 'Shredded cheese', amount: 16, unit: 'tbsp' });
  const { shoppingList, spares } = plan(third, 3);
  assert.deepEqual([shoppingList, spares], [[], []]);
});

test('thawing moves one batch, cooking picks it, and dates cross the year', t => {
  const { store, clock, add, plan, meal } = setup(t);
  const id = add({ ...BURRITO, ingredients: [BURRITO.ingredients[0], { name: 'Flour tortillas', amount: 4, unit: '' }] });
  plan(id, 2);
  store.act('putAway');
  assert.deepEqual([meal(`batch:${id}`).goodUntil, meal(`batch:${id}`).frozen], ['2027-03-29', ['Ground beef']]);
  assert.match(store.preview('cook', { recipeId: id }).warnings[0], /still frozen/);
  clock.now = new Date(2026, 11, 30, 23, 30);
  store.act('thaw', { recipeId: id });
  const thawed = meal(`batch:${id}`);
  assert.deepEqual([thawed.goodUntil, thawed.daysLeft, thawed.limitedBy, thawed.thawedCount, thawed.frozen], ['2027-01-01', 2, ['Ground beef'], 1, []]);
  clock.now = new Date(2027, 0, 2, 0, 30);
  assert.match(store.preview('cook', { recipeId: id }).warnings[0], /Ground beef was only good until Jan 1/);
  store.act('cook', { recipeId: id });
  assert.deepEqual([meal(`batch:${id}`).count, meal(`batch:${id}`).thawedCount, meal(`batch:${id}`).goodUntil], [1, 0, '2027-03-29']);
  assert.equal(meal(`cooked:${id}`).goodUntil, '2027-01-05');
});

test('package dates win, but a date the form only echoed back does not', t => {
  const { store, add, plan, way, meal } = setup(t);
  const id = add(BURRITO);
  plan(id, 1);
  const beef = way('Ground beef');
  assert.equal(beef.place, 'freezer');
  store.act('putAway', { items: [
    { stockId: beef.stockId, place: 'fridge', goodUntil: beef.goodUntil }, { stockId: way('Avocado').stockId, goodUntil: '2027-01-04' }] });
  assert.deepEqual(meal(`batch:${id}`).ingredients.map(i => i.goodUntil), ['2026-12-30', '2027-01-04']);
});

test('correcting a spare never touches food set aside for a meal', t => {
  const { store, add, plan, spare, meal } = setup(t);
  store.act('setSpare', { name: 'Bacon', amount: 10, unit: 'slices' });
  const id = add(only('Bacon', 6, 'slices'));
  plan(id, 1);
  const { stockId } = spare('Bacon');
  store.act('setSpare', { stockId, amount: 3 });
  assert.equal(spare('Bacon').amount, 3);
  store.act('setSpare', { stockId, place: 'freezer' });
  assert.deepEqual([spare('Bacon').amount, spare('Bacon').goodUntil], [3, '2027-01-28']);
  assert.deepEqual([meal(`batch:${id}`).ingredients[0].place, meal(`batch:${id}`).ingredients[0].amount], ['fridge', 6]);
  store.act('throwOut', { kind: 'spare', stockId: spare('Bacon').stockId });
  assert.deepEqual(store.state().spares, []);
  assert.throws(() => store.act('throwOut', { kind: 'spare', stockId }), { message: /set aside/ });
  store.act('cook', { recipeId: id });
  assert.throws(() => store.act('throwOut', { kind: 'spare', stockId }), { code: 'not_found' });
});

test('editing a recipe leaves planned batches as they were', t => {
  const { store, add, plan } = setup(t);
  const id = add(BLT);
  plan(id, 1);
  store.act('putAway');
  store.act('saveRecipe', { id, servings: 9, ingredients: [{ name: 'Bread', amount: 1, unit: 'slice' }] });
  assert.equal(store.getRecipe(id).name, 'BLT');
  const preview = store.preview('cook', { recipeId: id });
  assert.equal(preview.gives.portions, 2);
  assert.equal(preview.usedUp.length, 4);
});

test('two processes writing at once lose nothing', async t => {
  const path = tempFile(t);
  const script = `
    import { openStore } from ${JSON.stringify(new URL('../src/core/index.js', import.meta.url).href)};
    const store = openStore({ path: process.argv[1] });
    for (let i = 0; i < 40; i++) store.act('setSpare', { name: 'Bacon', amount: 1, unit: 'slice' }, { who: 'claude' });
    store.close();`;
  const run = () => spawn(process.execPath, ['--input-type=module', '-e', script, path], { stdio: ['ignore', 'inherit', 'inherit'] });
  const codes = await Promise.all([run(), run(), run()].map(async child => (await once(child, 'exit'))[0]));
  assert.deepEqual(codes, [0, 0, 0]);
  const { store } = setup(t, path);
  assert.equal(store.state().rev, 120);
  assert.equal(store.state().spares.length, 120);
});

test('mistakes are explained and change nothing', t => {
  const { store, add } = setup(t);
  const id = add(BLT);
  const { rev } = store.state();
  for (const [name, args, message] of [
    ['cook', { recipeId: id }, /no BLT ready/], ['cook', { recipeId: 99 }, /no recipe/], ['cook', { recipeID: id }, /unknown field/],
    ['planBatches', { items: [{ recipeId: id, batches: 1.5 }] }, /whole number/], ['putAway', {}, /Nothing is on the way/],
    ['setSpare', { name: 'Bacon', amount: -1, unit: '' }, /above 0/], ['throwOut', { kind: 'all' }, /kind must be/],
    ['setSpare', { name: 'Avocado', amount: 1, unit: '', place: 'freezer' }, /how long Avocado keeps in the freezer/],
    ['toString', {}, /no action/], ['cook', null, /must be an object/],
  ]) assert.throws(() => store.act(name, args), error => ['invalid', 'not_found'].includes(error.code) && message.test(error.message), `${name} ${JSON.stringify(args)}`);
  assert.equal(store.state().rev, rev);
});

test('a stack shows its soonest date, even when a later batch would be cooked first', t => {
  const { store, clock, add, plan, way, meal } = setup(t);
  const id = add(BURRITO);
  plan(id, 1);
  store.act('putAway', {}); // beef frozen, avocado good until Jan 1
  clock.now = new Date(2026, 11, 31, 12);
  plan(id, 1);
  store.act('putAway', { items: [{ stockId: way('Ground beef').stockId, place: 'fridge', goodUntil: '2027-01-02' }] });
  const stack = meal(`batch:${id}`);
  assert.equal(stack.ingredients.find(i => i.name === 'Ground beef').place, 'fridge', 'the batch with nothing frozen is next');
  assert.deepEqual([stack.goodUntil, stack.limitedBy], ['2027-01-01', ['Avocado']]);
  assert.deepEqual(stack.dates, [{ goodUntil: '2027-01-01', count: 1 }, { goodUntil: '2027-01-02', count: 1 }]);
});

test('food held for a waiting meal is still shown, with its date', t => {
  const { store, add, plan, way } = setup(t);
  plan(add(BURRITO), 2);
  store.act('putAway', { items: [{ stockId: way('Ground beef').stockId, missing: true }] });
  assert.deepEqual(store.state().spares, []);
  assert.deepEqual(store.state().onTheWay.held, [{
    name: 'Avocado', amount: 4, unit: '', place: 'fridge', goodUntil: '2027-01-01', daysLeft: 3, dateSource: 'usda', neededFor: ['Burrito'] }]);
});
