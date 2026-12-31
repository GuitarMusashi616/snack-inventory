// The one way in: openStore({ path, now }) -> { act, preview, state, getRecipe, rev, close }.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, cookOrder, cookedRows, ingredientCoverage, ingredientLines, loadBatch, recipeById, reservedLots, soonest, spareCoverage, spareLots } from './actions.js';
import { daysBetween, localDay } from './dates.js';
import { openDb } from './db.js';
import { invalid } from './errors.js';
import { BOWL } from './icons.js';
import { dateFor } from './shelf-life.js';
import { shown, tidy } from './units.js';
import { fields } from './validate.js';

export { StoreError } from './errors.js';
export { BOWL, EXAMPLES, PALETTE } from './icons.js';
export { describe } from './units.js';

export const ACTION_NAMES = [...Object.keys(ACTIONS), 'undo', 'redo'];

const defaultPath = () => process.env.SNACKS_DB || join(fileURLToPath(new URL('../../', import.meta.url)), 'data', 'snacks.db');

/**
 * @param {{ path?: string, now?: () => Date }} [options] path defaults to SNACKS_DB, then data/snacks.db
 */
export function openStore({ path = defaultPath(), now = () => new Date() } = {}) {
  const db = openDb(path, now);
  const today = () => localDay(now());
  const datesOf = (rows, countOf) => [...Map.groupBy(rows.toSorted(soonest), row => row.goodUntil)]
    .map(([goodUntil, same]) => ({ goodUntil, count: same.reduce((sum, row) => sum + countOf(row), 0) }));

  function readState(r) {
    const day = today();
    const recipes = new Map(r.all('recipes').map(recipe => [recipe.id, recipe]));
    const iconOf = recipe => recipe.icon ?? BOWL;
    const batches = r.all('batches', "state IN ('ready', 'on_the_way')").map(batch => loadBatch(r, batch));
    const lots = spareLots(r);

    const meals = [];
    for (const [recipeId, ready] of Map.groupBy(batches.filter(batch => batch.state === 'ready'), batch => batch.recipeId)) {
      const recipe = recipes.get(recipeId);
      const [next] = cookOrder(ready);
      const lines = ingredientLines(next.parts);
      // The slot warns about whichever batch spoils first, even when a thawed one would be cooked before it.
      const [first] = ready.toSorted(soonest);
      const limiting = ingredientLines(first.parts).filter(line => line.goodUntil === first.goodUntil);
      meals.push({
        key: `batch:${recipeId}`, kind: 'batch', recipeId, name: recipe.name, icon: iconOf(recipe),
        count: ready.length, servings: next.servings, goodUntil: first.goodUntil, daysLeft: daysBetween(day, first.goodUntil), dates: datesOf(ready, () => 1),
        portions: ready.reduce((sum, batch) => sum + batch.servings, 0),
        coverage: ingredientCoverage(lines, reservedLots(ready), day),
        limitedBy: [...new Set(limiting.map(line => line.name))], estimated: limiting.some(line => line.dateSource === 'estimate'),
        frozen: [...new Set(lines.filter(line => line.place === 'freezer').map(line => line.name))],
        thawedCount: ready.filter(batch => batch.thawed).length,
        ingredients: lines.map(({ name, amount, unit, place, goodUntil }) => ({ name, amount, unit, place, goodUntil, limiting: goodUntil === next.goodUntil })),
        sourceUrl: recipe.sourceUrl, steps: recipe.steps,
      });
    }
    for (const recipeId of new Set(r.all('cooked').map(row => row.recipeId))) {
      const recipe = recipes.get(recipeId);
      const rows = cookedRows(r, recipeId);
      meals.push({
        key: `cooked:${recipeId}`, kind: 'cooked', recipeId, name: recipe.name, icon: iconOf(recipe),
        count: rows.reduce((sum, row) => sum + row.portions, 0), goodUntil: rows[0].goodUntil, daysLeft: daysBetween(day, rows[0].goodUntil),
        dates: datesOf(rows, row => row.portions),
        limitedBy: [], ingredients: [],
      });
    }
    // Same date: cooked food first, since it is ready to eat.
    meals.sort((a, b) => a.daysLeft - b.daysLeft || b.kind.localeCompare(a.kind) || a.name.localeCompare(b.name));

    const waiting = batches.filter(batch => batch.state === 'on_the_way');
    const items = r.all('stock', "state = 'on_the_way'").map(stock => {
      const forMeals = waiting.filter(batch => batch.parts.some(part => part.stock.id === stock.id));
      const date = dateFor(stock.keeps, stock.place, day); // as if put away today
      return {
        stockId: stock.id, name: stock.name, amount: shown(stock.amount), unit: stock.unit, place: stock.place,
        goodUntil: date?.goodUntil ?? null, dateSource: date?.dateSource ?? stock.dateSource,
        neededFor: [...new Set(forMeals.map(batch => recipes.get(batch.recipeId).name))],
      };
    });

    // Food already here for a meal that is still missing something else.
    const held = r.all('stock', "state = 'stocked'").flatMap(stock => {
      const parts = waiting.flatMap(batch => batch.parts.filter(part => part.stock.id === stock.id).map(part => ({ batch, amount: part.reservation.amount })));
      return !parts.length ? [] : [{
        name: stock.name, amount: shown(tidy(parts.reduce((sum, part) => sum + part.amount, 0))), unit: stock.unit, place: stock.place,
        goodUntil: stock.goodUntil, daysLeft: daysBetween(day, stock.goodUntil), dateSource: stock.dateSource,
        neededFor: [...new Set(parts.map(part => recipes.get(part.batch.recipeId).name))],
      }];
    }).sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));

    const spares = lots.map(({ id, name, amount, unit, place, goodUntil, dateSource }) => ({
        stockId: id, name, amount: shown(amount), unit, place, goodUntil,
        daysLeft: daysBetween(day, goodUntil), dateSource,
      }))
      .sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));

    const { entries, canUndo, canRedo } = db.history();
    return {
      rev: db.rev(), today: day, meals,
      onTheWay: {
        meals: [...Map.groupBy(waiting, batch => batch.recipeId)].map(([recipeId, list]) => ({ recipeId, name: recipes.get(recipeId).name, count: list.length })),
        items, held,
      },
      spares,
      recipes: [...recipes.values()].map(recipe => ({
        id: recipe.id, name: recipe.name, servings: recipe.servings, sourceUrl: recipe.sourceUrl,
        icon: iconOf(recipe), steps: recipe.steps, spares: spareCoverage(recipe, lots, day),
      }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      history: entries, canUndo, canRedo,
    };
  }

  const state = () => db.read(readState);

  function actionNamed(name) {
    if (!Object.hasOwn(ACTIONS, name)) throw invalid(`There is no action called "${name}". Use one of: ${ACTION_NAMES.join(', ')}.`);
    return ACTIONS[name];
  }

  return {
    /** Makes one change. Returns the new state, plus `label` and any shoppingList, recipeId or stockId. */
    act(name, args = {}, { who = 'you', rev } = {}) {
      if (name === 'undo' || name === 'redo') {
        fields(args ?? {}, [], name);
        db[name]({ rev });
        const after = state();
        return { ...after, label: name === 'undo' ? `Undid: ${after.canRedo}` : `Redid: ${after.canUndo}` };
      }
      const run = actionNamed(name);
      const { label, result } = db.change(tx => run(tx, args, today()), { who, rev });
      return { ...state(), label, ...result };
    },

    /** What an action would do, worked out by really doing it and rolling back. `rev` is the version it was based on. */
    preview(name, args = {}, { rev } = {}) {
      const blank = { usedUp: [], before: null, after: null, warnings: [] };
      if (name === 'undo' || name === 'redo') {
        fields(args ?? {}, [], name);
        return db.dryRun(() => {
          const label = db.history()[name === 'undo' ? 'canUndo' : 'canRedo'];
          if (!label) throw invalid(`There is nothing to ${name}.`);
          return { title: `${name === 'undo' ? 'Undo' : 'Redo'} “${label}”?`, ...blank, rev: db.rev() };
        }, { rev });
      }
      const run = actionNamed(name);
      return db.dryRun(tx => ({ ...blank, ...run(tx, args, today()).preview, rev: db.rev() }), { rev });
    },

    state,

    /** The full recipe, including steps and the ingredients for one batch. */
    getRecipe: id => db.read(r => {
      const recipe = recipeById(r, id);
      return { ...recipe, icon: recipe.icon ?? BOWL };
    }),

    /** The current version number. Cheap enough to poll, and it notices other processes. */
    rev: () => db.watchRev(),
    close: () => db.close(),
  };
}
