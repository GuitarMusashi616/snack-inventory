// Random sequences of actions, checked against the raw rows after every step.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../src/core/index.js';

const random = seed => () => { // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};

test('food is never lost or counted twice, whatever the order', t => {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const covered = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const next = random(seed);
    const pick = list => list[Math.floor(next() * list.length)];
    const path = join(dir, `${seed}.db`);
    let now = new Date(2026, 11, 29, 12);
    const store = openStore({ path, now: () => now });
    const db = new DatabaseSync(path);
    const ids = [
      [['Bacon', 6, 'slices'], ['Bread', 4, 'slices']],
      [['Ground beef', 1, 'lb'], ['Shredded cheese', 1 / 3, 'cup'], ['Avocado', 2, '']],
      [['Ground beef', 6, 'oz'], ['Shredded cheese', 0.1, 'cup'], ['Bacon', 1, 'slice'], ['Bread', 1, 'slice'], ['Bread', 1, 'slice']],
    ].map((list, i) => store.act('saveRecipe', { name: `R${i}`, servings: 2, ingredients: list.map(([name, amount, unit]) => ({ name, amount, unit })) }).recipeId);

    const args = {
      planBatches: () => ({ items: [{ recipeId: pick(ids), batches: pick([1, 2, 3]) }, { recipeId: pick(ids), batches: 1 }] }),
      putAway: s => ({ items: s.onTheWay.items.filter(() => next() < 0.6).map(({ stockId, amount }) => pick([
        { stockId, missing: true }, { stockId, amount: amount * 2 }, { stockId, amount: Math.max(0.001, amount * next()) }, { stockId, amount },
        { stockId, substitute: { name: 'Cheddar' }, amount: Math.max(0.001, amount * next()) }])) }),
      cancelBatches: s => ({ recipeId: pick(ids), count: pick([1, 2, s.onTheWay.meals[0]?.count ?? 1]) }),
      thaw: () => ({ recipeId: pick(ids) }), cook: () => ({ recipeId: pick(ids) }), eat: () => ({ recipeId: pick(ids) }),
      throwOut: s => pick([{ kind: 'batch', recipeId: pick(ids) }, { kind: 'cooked', recipeId: pick(ids) }, { kind: 'spare', stockId: s.spares[0]?.stockId ?? 1 }]),
      setSpare: s => (s.spares.length && next() < 0.5
        ? { stockId: pick(s.spares).stockId, amount: pick([0, 1, 2.5]), ...(next() < 0.3 ? { place: 'freezer' } : {}) }
        : { name: pick(['Bacon', 'Ground beef']), amount: pick([1, 0.7, 5]), unit: pick(['oz', 'slices', 'lb']) }),
      undo: () => ({}), redo: () => ({}),
    };

    const done = {};
    for (let i = 0; i < 120; i++) {
      const name = pick([...Object.keys(args), 'planBatches', 'putAway', 'cook']);
      const before = store.state();
      if (name === 'undo' && before.canUndo.startsWith('Saved')) continue; // keep the recipes
      const input = args[name](before);
      try {
        const preview = store.preview(name, input);
        assert.deepEqual(store.state(), before, 'a preview changes nothing');
        store.act(name, input);
        done[name] = true;
        if (name === 'cook') assert.equal(preview.before - preview.after, 1);
      } catch (error) {
        if (!['invalid', 'not_found'].includes(error.code)) throw error;
        assert.deepEqual(store.state(), before, 'a refused action changes nothing');
      }
      if (next() < 0.1) now = new Date(now.getTime() + 86_400_000);

      const at = `seed ${seed}, step ${i}, ${name} ${JSON.stringify(input)}`;
      const none = (sql, why) => assert.deepEqual(db.prepare(sql).all(), [], `${why}: ${at}`);
      const held = '(SELECT coalesce(sum(amount), 0) FROM reservations r WHERE r.stockId = s.id)';
      none(`SELECT * FROM stock s WHERE ${held} > amount + 1e-6`, 'more set aside than there is');
      none(`SELECT * FROM stock s WHERE state = 'on_the_way' AND abs(${held} - amount) > 1e-6`, 'on the way for nobody');
      none('SELECT * FROM reservations WHERE stockId NOT IN (SELECT id FROM stock)', 'set aside from nothing');
      none("SELECT * FROM reservations WHERE batchId NOT IN (SELECT id FROM batches WHERE state IN ('ready', 'on_the_way'))", 'held by a finished meal');
      none(`SELECT * FROM batches b WHERE state IN ('ready', 'on_the_way') AND (state = 'on_the_way') <>
        EXISTS (SELECT 1 FROM reservations r JOIN stock s ON s.id = r.stockId WHERE r.batchId = b.id AND s.state = 'on_the_way')`, 'wrong readiness');
      // Each open batch still holds exactly what its recipe needs, allowing for swaps (compared in pounds, cups or counts).
      for (const { id, recipeId } of db.prepare("SELECT id, recipeId FROM batches WHERE state IN ('ready', 'on_the_way')").all()) {
        const size = { lb: 16, oz: 1, slices: 1, slice: 1, cup: 1, '': 1 };
        const rows = db.prepare('SELECT r.amount, s.unit FROM reservations r JOIN stock s ON s.id = r.stockId WHERE batchId = ?').all(id);
        const holds = rows.reduce((sum, row) => sum + row.amount * size[row.unit], 0);
        const needs = store.getRecipe(recipeId).ingredients.reduce((sum, item) => sum + item.amount * size[item.unit], 0);
        assert.ok(Math.abs(holds - needs) < 1e-5, `batch holds ${holds}, needs ${needs}: ${at}`);
      }
    }
    for (const name of Object.keys(args)) if (done[name]) covered.add(name);
    // All the way back to an empty fridge, then all the way forward again.
    const contents = ({ meals, onTheWay, spares, recipes }) => ({ meals, onTheWay, spares, recipes });
    const end = store.state();
    let steps = 0;
    for (; store.state().canUndo; steps++) store.act('undo');
    assert.deepEqual(contents(store.state()), { meals: [], onTheWay: { meals: [], items: [], held: [] }, spares: [], recipes: [] });
    for (; steps; steps--) store.act('redo');
    assert.deepEqual(contents(store.state()), contents(end));
    db.close();
    store.close();
  }
  assert.equal(covered.size, 10, 'every action really ran');
});
