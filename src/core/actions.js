// Every rule about moving food around. Each action gets (tx, args, today) inside one transaction and returns
// { label, preview, result? }. Previews run the same code and roll it back, so they can't disagree with the change.
import { addDays, shortDay } from './dates.js';
import { invalid, notFound } from './errors.js';
import { foodKey } from './names.js';
import { dateFor, estimatedLife, shelfLife, thawedDate } from './shelf-life.js';
import { DUST, convert, shown, snap, tidy, unitKey } from './units.js';
import { KEEPS_HINT, amountOf, dayOf, fields, idOf, isObject, keepsOf, placeOf, recipeOf, text, unitOf, whole } from './validate.js';

const MAX_BATCHES = 50;
const given = value => value !== undefined && value !== null;
const total = numbers => tidy(numbers.reduce((sum, n) => sum + n, 0));
const listed = names => new Intl.ListFormat('en').format(names);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const batchesWord = n => plural(n, 'batch', 'batches');
const portionsWord = n => plural(n, 'portion', 'portions');

// ---------- reading ----------

export function recipeById(db, id) {
  const recipe = db.get('recipes', idOf(id, 'recipeId'));
  if (!recipe) throw notFound(`There is no recipe with id ${id}.`);
  return recipe;
}

export const reservedIn = (db, stockId) => total(db.all('reservations', 'stockId = ?', stockId).map(row => row.amount));

export function spareIn(db, stock) {
  const spare = tidy(stock.amount - reservedIn(db, stock.id));
  return spare > DUST ? spare : 0;
}

/** A batch with its ingredients: { ...batch, parts: [{ reservation, stock }], goodUntil, frozen }. */
export function loadBatch(db, batch) {
  const parts = db.all('reservations', 'batchId = ?', batch.id).map(reservation => ({ reservation, stock: db.get('stock', reservation.stockId) }));
  const dates = parts.map(part => part.stock.goodUntil).filter(Boolean).sort();
  return { ...batch, parts, goodUntil: dates[0], frozen: parts.some(part => part.stock.place === 'freezer') };
}

const readyBatches = (db, recipeId) => db.all('batches', "state = 'ready' AND recipeId = ?", recipeId).map(batch => loadBatch(db, batch));
export const soonest = (a, b) => (a.goodUntil < b.goodUntil ? -1 : a.goodUntil > b.goodUntil ? 1 : a.id - b.id);

/** Cooking order: batches with nothing frozen first, then the one that spoils first. */
export const cookOrder = batches => batches.toSorted((a, b) => a.frozen - b.frozen || soonest(a, b));

export const cookedRows = (db, recipeId) => db.all('cooked', 'recipeId = ?', recipeId).sort(soonest);

/** What a batch uses, as the recipe wrote it, with equal lines joined. */
export function ingredientLines(parts) {
  const lines = new Map();
  for (const { reservation, stock } of parts) {
    const amount = convert(reservation.amount, stock.unit, reservation.unit);
    const key = [foodKey(stock.name), unitKey(reservation.unit), stock.place, stock.state, stock.goodUntil].join('|');
    const line = lines.get(key);
    if (line) line.amount = tidy(line.amount + amount);
    else lines.set(key, { name: stock.name, amount, unit: reservation.unit, place: stock.place, goodUntil: stock.goodUntil, dateSource: stock.dateSource });
  }
  return [...lines.values()].map(line => ({ ...line, amount: shown(line.amount) }));
}

/** Joined { name, amount, unit } lines for a preview or a shopping list. */
function joinedAmounts(lines) {
  const out = [];
  for (const { name, amount, unit } of lines) {
    const same = out.find(line => foodKey(line.name) === foodKey(name) && convert(amount, unit, line.unit) !== null);
    if (same) same.amount = tidy(same.amount + convert(amount, unit, same.unit));
    else out.push({ name, amount, unit });
  }
  return out;
}

const sumUp = lines => joinedAmounts(lines).map(line => ({ ...line, amount: shown(line.amount) }));

function matchingLots(ingredient, lots) {
  const key = foodKey(ingredient.name);
  return lots.filter(lot => foodKey(lot.name) === key && convert(lot.amount, lot.unit, ingredient.unit) !== null);
}

export function ingredientCoverage(requirements, lots, today) {
  return joinedAmounts(requirements).map(ingredient => {
    const { name, amount: needed, unit } = ingredient;
    const matching = matchingLots(ingredient, lots).map(lot => ({
      amount: convert(lot.amount, lot.unit, unit), place: lot.place,
      goodUntil: lot.goodUntil, dateSource: lot.dateSource,
    }));
    const byDate = Map.groupBy(matching, lot => [lot.goodUntil, lot.place, lot.dateSource].join('|'));
    const datedLots = [...byDate.values()].map(same => ({ ...same[0], amount: total(same.map(lot => lot.amount)) }));
    const available = total(datedLots.filter(lot => lot.goodUntil >= today).map(lot => lot.amount));
    return { name, unit, needed, available, lots: datedLots };
  });
}

export function spareLots(db) {
  return db.all('stock', "state = 'stocked'").map(stock => ({ ...stock, amount: spareIn(db, stock) }))
    .filter(lot => lot.amount > 0).sort(soonest);
}

export function spareCoverage(recipe, lots, today) {
  const ingredients = ingredientCoverage(recipe.ingredients, lots, today);
  const portions = Math.min(...ingredients.map(({ available, needed }) => Math.floor((available + Math.min(DUST, needed * 1e-6)) * recipe.servings / needed)));
  return { ingredients, portions };
}

export function reservedLots(batches) {
  return batches.flatMap(batch => batch.parts.map(({ reservation, stock }) => ({ ...stock, amount: reservation.amount }))).sort(soonest);
}

// ---------- writing ----------

/** Takes food out of a stock row. The row goes when nothing real is left in it. */
function take(tx, stockId, amount) {
  const left = tidy(tx.get('stock', stockId).amount - amount);
  if (left > DUST) tx.update('stock', stockId, { amount: left });
  else tx.remove('stock', stockId);
}

/** Removes a batch's hold on its ingredients. `uses(stock)` says whether the food itself goes too. */
function release(tx, batch, uses) {
  for (const { reservation, stock } of batch.parts) {
    tx.remove('reservations', reservation.id);
    if (uses(stock)) take(tx, stock.id, reservation.amount);
  }
}

/** Finds where a food goes and how long it keeps, from the table or else the caller's estimate. */
function lifeOf(name, keeps, where) {
  const life = shelfLife(name) ?? (given(keeps) ? estimatedLife(keepsOf(keeps, `${where} keeps`)) : null);
  if (!life) throw invalid(`We don't know how long ${name} keeps. Add an estimate, as ${KEEPS_HINT}.`);
  return life;
}

function dateIn(name, keeps, place, today) {
  const date = dateFor(keeps, place, today);
  if (!date) throw invalid(`We don't know how long ${name} keeps in the ${place}. Choose another place, or give a goodUntil date.`);
  return date;
}

const pastWarnings = (items, today) => items.filter(item => item.goodUntil < today).map(item => `${item.name} was only good until ${shortDay(item.goodUntil)}.`);

// ---------- actions ----------

function saveRecipe(tx, args) {
  const current = isObject(args) && given(args.id) ? recipeById(tx, args.id) : null;
  const recipe = recipeOf(args, current);
  let id = current?.id;
  if (current) tx.update('recipes', id, recipe);
  else id = tx.insert('recipes', recipe);
  return {
    label: `${current ? 'Changed' : 'Saved'} the recipe for ${recipe.name}`,
    preview: { title: `${current ? 'Change' : 'Save'} the recipe for ${recipe.name}?` },
    result: { recipeId: id },
  };
}

function planBatches(tx, args, today) {
  fields(args, ['items'], 'planBatches');
  if (!Array.isArray(args.items) || !args.items.length || args.items.length > MAX_BATCHES) {
    throw invalid('items must be a list of 1 to 50 meals, each { recipeId, batches }.');
  }
  const plans = args.items.map((item, i) => {
    fields(item, ['recipeId', 'batches'], `Item ${i + 1}`);
    return { recipe: recipeById(tx, item.recipeId), batches: whole(item.batches, `Item ${i + 1} batches`, { max: MAX_BATCHES }) };
  });

  const before = tx.all('batches', "state IN ('ready', 'on_the_way')").length;
  // Past-date spares are never planned into a meal.
  const spares = tx.all('stock', "state = 'stocked' AND goodUntil >= ?", today)
    .map(stock => ({ stock, key: foodKey(stock.name), free: spareIn(tx, stock) }))
    .filter(spare => spare.free > 0)
    .sort((a, b) => soonest(a.stock, b.stock));
  const used = [];
  const buy = [];

  for (const { recipe, batches } of plans) {
    for (let n = 0; n < batches; n++) {
      const batchId = tx.insert('batches', { recipeId: recipe.id, state: 'ready', servings: recipe.servings, cookedDays: recipe.cookedDays });
      for (const { name, amount, unit, keeps } of recipe.ingredients) {
        const key = foodKey(name);
        let need = tidy(amount);

        for (const spare of spares) {
          if (need <= DUST) break;
          const wanted = spare.key === key && spare.free > 0 ? convert(need, unit, spare.stock.unit) : null;
          if (wanted === null) continue;
          const all = wanted <= spare.free + DUST;
          const part = all ? Math.min(wanted, spare.free) : spare.free;
          tx.insert('reservations', { batchId, stockId: spare.stock.id, amount: part, unit });
          spare.free = tidy(spare.free - part);
          if (spare.free <= DUST) spare.free = 0;
          used.push({ name: spare.stock.name, amount: convert(part, spare.stock.unit, unit), unit });
          need = all ? 0 : tidy(need - convert(part, spare.stock.unit, unit));
        }
        if (need <= DUST) continue;

        const life = lifeOf(name, keeps, name);
        const same = tx.all('stock', "state = 'on_the_way' AND place = ?", life.place).find(stock =>
          foodKey(stock.name) === key && convert(need, unit, stock.unit) !== null && JSON.stringify(stock.keeps) === JSON.stringify(life.keeps));
        const added = same ? convert(need, unit, same.unit) : need;
        const stockId = same?.id ?? tx.insert('stock', {
          name, amount: need, unit, place: life.place, state: 'on_the_way', goodUntil: null, dateSource: life.keeps.source, keeps: life.keeps,
        });
        if (same) tx.update('stock', same.id, { amount: tidy(same.amount + added) });
        tx.insert('reservations', { batchId, stockId, amount: added, unit });
        tx.update('batches', batchId, { state: 'on_the_way' });
        buy.push({ name, amount: need, unit });
      }
    }
  }

  const what = listed(plans.map(({ recipe, batches }) => `${batches} ${recipe.name}`));
  const shoppingList = sumUp(buy);
  return {
    label: `Planned ${what}`,
    preview: { title: `Plan ${what}?`, usedUp: sumUp(used), before, after: before + plans.reduce((sum, plan) => sum + plan.batches, 0), shoppingList },
    result: { shoppingList },
  };
}

/** What the caller says happened to one on-the-way item, with the defaults filled in. */
function arrivalOf(stock, item, today) {
  const { name } = stock;
  if (item.missing !== undefined && typeof item.missing !== 'boolean') throw invalid(`missing for ${name} must be true or false.`);
  const amount = given(item.amount) ? snap(amountOf(item.amount, `The amount of ${name}`, { zero: true }), stock.amount) : stock.amount;
  if (item.missing || amount === 0) {
    if (given(item.substitute) || (item.missing && item.amount > 0)) throw invalid(`${name} can't be missing and also arrive. Leave out missing, or the other fields.`);
    return { stock, amount: 0 };
  }

  const food = { name, keeps: stock.keeps };
  let place = stock.place;
  if (given(item.substitute)) {
    fields(item.substitute, ['name', 'keeps'], `substitute for ${name}`);
    food.name = text(item.substitute.name, `The substitute's name for ${name}`, 80);
    const life = lifeOf(food.name, item.substitute.keeps, food.name);
    food.keeps = life.keeps;
    place = life.place;
  }
  const usualPlace = place;
  if (given(item.place)) place = placeOf(item.place, `The place for ${name}`);

  let date;
  if (given(item.goodUntil)) {
    const typed = dayOf(item.goodUntil, `goodUntil for ${name}`);
    // A form may send back the date it was showing. That isn't a date read off the package.
    const offered = [dateFor(stock.keeps, stock.place, today), dateFor(food.keeps, usualPlace, today)].map(found => found?.goodUntil);
    const usual = dateFor(food.keeps, place, today);
    const untouched = typed === usual?.goodUntil || ((place !== stock.place || food.name !== name) && offered.includes(typed));
    if (!untouched) date = { goodUntil: typed, dateSource: 'package' };
  }
  date ??= dateIn(food.name, food.keeps, place, today);
  return { stock, amount, row: { ...food, place, ...date, state: 'stocked' } };
}

function putAway(tx, args, today) {
  fields(args, ['items'], 'putAway');
  const { items = [] } = args;
  if (!Array.isArray(items)) throw invalid('items must be a list, each { stockId, amount?, place?, goodUntil?, missing?, substitute? }.');
  const coming = tx.all('stock', "state = 'on_the_way'");
  if (!coming.length) throw invalid('Nothing is on the way.');

  const said = new Map();
  items.forEach((item, i) => {
    fields(item, ['stockId', 'amount', 'place', 'goodUntil', 'missing', 'substitute'], `Item ${i + 1}`);
    const id = idOf(item.stockId, `Item ${i + 1} stockId`);
    if (!coming.some(stock => stock.id === id)) throw notFound(`Item ${i + 1} (stockId ${id}) isn't on the way.`);
    if (said.has(id)) throw invalid(`Item ${i + 1} repeats stockId ${id}. List each item once.`);
    said.set(id, item);
  });

  const arrivals = new Map(coming.map(stock => [stock.id, arrivalOf(stock, said.get(stock.id) ?? {}, today)]));
  if ([...arrivals.values()].every(arrival => !arrival.amount)) throw invalid('Nothing arrived, so there is nothing to put away.');

  // Share out what arrived: whole batches first, then whatever is left to the batches still waiting.
  const waiting = tx.all('batches', "state = 'on_the_way'").map(batch => ({
    ...batch, needs: tx.all('reservations', 'batchId = ?', batch.id).filter(row => arrivals.has(row.stockId)),
  }));
  const left = new Map([...arrivals].map(([id, arrival]) => [id, arrival.amount]));
  const got = new Map(); // reservation id -> amount that arrived for it
  const complete = [];
  const partial = [];
  for (const batch of waiting) {
    const wanted = new Map();
    for (const row of batch.needs) wanted.set(row.stockId, tidy((wanted.get(row.stockId) ?? 0) + row.amount));
    if ([...wanted].some(([id, amount]) => amount > left.get(id) + DUST)) { partial.push(batch); continue; }
    for (const row of batch.needs) got.set(row.id, row.amount);
    for (const [id, amount] of wanted) left.set(id, Math.max(0, tidy(left.get(id) - amount)));
    complete.push(batch);
  }
  for (const row of partial.flatMap(batch => batch.needs)) {
    const part = Math.min(row.amount, left.get(row.stockId));
    got.set(row.id, part > DUST ? part : 0);
    if (part > DUST) left.set(row.stockId, tidy(left.get(row.stockId) - part));
  }

  for (const { stock, amount, row } of arrivals.values()) {
    if (!amount) continue;
    const holds = tx.all('reservations', 'stockId = ?', stock.id);
    const short = total(holds.map(hold => hold.amount - got.get(hold.id)));
    if (short <= DUST) { tx.update('stock', stock.id, { ...row, amount }); continue; }
    // The part that didn't come stays on the way under its old name.
    const arrivedId = tx.insert('stock', { ...row, amount, unit: stock.unit });
    tx.update('stock', stock.id, { amount: short });
    for (const hold of holds) {
      const part = got.get(hold.id);
      if (!part) continue;
      if (hold.amount - part <= DUST) { tx.update('reservations', hold.id, { stockId: arrivedId }); continue; }
      tx.update('reservations', hold.id, { amount: tidy(hold.amount - part) });
      tx.insert('reservations', { batchId: hold.batchId, stockId: arrivedId, amount: part, unit: hold.unit });
    }
  }
  for (const batch of complete) tx.update('batches', batch.id, { state: 'ready' });

  const counts = Map.groupBy(complete, batch => batch.recipeId);
  const meals = listed([...counts].map(([recipeId, batches]) => `${batches.length} ${tx.get('recipes', recipeId).name}`));
  return {
    label: meals ? `Put away ${meals}` : 'Put away some groceries',
    preview: {
      title: 'Put groceries away?', before: waiting.length, after: partial.length,
      warnings: partial.length ? [`${batchesWord(partial.length)} will still be waiting for something.`] : [],
    },
  };
}

function cancelBatches(tx, args) {
  fields(args, ['recipeId', 'count'], 'cancelBatches');
  const recipe = recipeById(tx, args.recipeId);
  const count = whole(args.count, 'count', { max: 1000 });
  const waiting = tx.all('batches', "state = 'on_the_way' AND recipeId = ?", recipe.id).map(batch => loadBatch(tx, batch));
  if (count > waiting.length) {
    throw invalid(waiting.length ? `Only ${batchesWord(waiting.length)} of ${recipe.name} ${waiting.length === 1 ? 'is' : 'are'} on the way.` : `No ${recipe.name} is on the way.`);
  }
  const chosen = waiting.slice(-count); // newest first to go: groceries are given to the oldest first
  const parts = chosen.flatMap(batch => batch.parts);
  const here = [...new Set(parts.filter(part => part.stock.state === 'stocked').map(part => part.stock.name))];
  const usedUp = sumUp(ingredientLines(parts.filter(part => part.stock.state === 'on_the_way')));
  for (const batch of chosen) {
    release(tx, loadBatch(tx, batch), stock => stock.state === 'on_the_way');
    tx.remove('batches', batch.id);
  }
  return {
    label: `Cancelled ${count} ${recipe.name}`,
    preview: {
      title: `Cancel ${batchesWord(count)} of ${recipe.name}?`, usedUp, before: waiting.length, after: waiting.length - count,
      warnings: here.length ? [`You already have ${listed(here)}. That will be kept as spare.`] : [],
    },
  };
}

function thaw(tx, args, today) {
  fields(args, ['recipeId'], 'thaw');
  const recipe = recipeById(tx, args.recipeId);
  const ready = readyBatches(tx, recipe.id);
  const batch = ready.filter(one => one.frozen).sort(soonest)[0];
  if (!batch) throw invalid(ready.length ? `Nothing in ${recipe.name} is frozen.` : `There is no ${recipe.name} ready to thaw.`);
  const names = [...new Set(batch.parts.filter(part => part.stock.place === 'freezer').map(part => part.stock.name))];
  for (const { reservation } of batch.parts) {
    const stock = tx.get('stock', reservation.stockId);
    if (stock.place !== 'freezer') continue;
    const row = { place: 'fridge', ...movedDate(stock, 'fridge', today) };
    if (stock.amount - reservation.amount <= DUST) { tx.update('stock', stock.id, row); continue; }
    take(tx, stock.id, reservation.amount);
    const { id, ...rest } = stock;
    tx.update('reservations', reservation.id, { stockId: tx.insert('stock', { ...rest, ...row, amount: reservation.amount }) });
  }
  tx.update('batches', batch.id, { thawed: 1 });
  return {
    label: `Started thawing 1 ${recipe.name}`,
    preview: { title: `Start thawing ${listed(names)} for 1 batch of ${recipe.name}?`, before: ready.length, after: ready.length },
  };
}

/** The date for food that moves. Moving never makes past-date food look good again. */
function movedDate(stock, place, today) {
  const now = { goodUntil: stock.goodUntil, dateSource: stock.dateSource };
  if (stock.goodUntil < today) return now;
  if (stock.place === 'freezer') return place === 'fridge' ? thawedDate(stock.keeps, today) : dateIn(stock.name, stock.keeps, place, today);
  const next = dateIn(stock.name, stock.keeps, place, today);
  return place === 'freezer' || next.goodUntil < now.goodUntil ? next : now;
}

function cook(tx, args, today) {
  fields(args, ['recipeId'], 'cook');
  const recipe = recipeById(tx, args.recipeId);
  const ready = readyBatches(tx, recipe.id);
  if (!ready.length) throw invalid(`There is no ${recipe.name} ready to cook.`);
  const [batch] = cookOrder(ready);
  const lines = ingredientLines(batch.parts);
  const goodUntil = addDays(today, batch.cookedDays);
  release(tx, batch, () => true);
  tx.update('batches', batch.id, { state: 'cooked' });
  tx.insert('cooked', { recipeId: recipe.id, portions: batch.servings, goodUntil });
  const frozen = [...new Set(lines.filter(line => line.place === 'freezer').map(line => line.name))];
  return {
    label: `Cooked 1 ${recipe.name}`,
    preview: {
      title: `Cook 1 batch of ${recipe.name}?`, usedUp: sumUp(lines), before: ready.length, after: ready.length - 1,
      gives: { portions: batch.servings, goodUntil },
      warnings: [...pastWarnings(lines, today), ...frozen.map(name => `${name} is still frozen.`)],
    },
  };
}

/** Takes cooked portions, oldest first, and returns the rows they came from. */
function takePortions(tx, recipe, count) {
  const rows = cookedRows(tx, recipe.id);
  const have = rows.reduce((sum, row) => sum + row.portions, 0);
  if (!have) throw invalid(`There is no cooked ${recipe.name} left.`);
  if (count > have) throw invalid(`There ${have === 1 ? 'is' : 'are'} only ${portionsWord(have)} of cooked ${recipe.name} left.`);
  const from = [];
  let need = count;
  for (const row of rows) {
    if (!need) break;
    const part = Math.min(need, row.portions);
    if (part === row.portions) tx.remove('cooked', row.id);
    else tx.update('cooked', row.id, { portions: row.portions - part });
    from.push(row);
    need -= part;
  }
  return { have, from };
}

function eat(tx, args, today) {
  fields(args, ['recipeId', 'count'], 'eat');
  const recipe = recipeById(tx, args.recipeId);
  const count = idOf(args.count ?? 1, 'count');
  const { have, from } = takePortions(tx, recipe, count);
  return {
    label: `Ate ${count} ${recipe.name}`,
    preview: {
      title: `Eat ${portionsWord(count)} of ${recipe.name}?`,
      usedUp: [{ name: `Cooked ${recipe.name}`, amount: count, unit: 'portion' }],
      before: have, after: have - count, warnings: pastWarnings([{ name: `Cooked ${recipe.name}`, goodUntil: from[0].goodUntil }], today),
    },
  };
}

function useServings(tx, args, today) {
  fields(args, ['recipeId', 'count', 'source'], 'useServings');
  const recipe = recipeById(tx, args.recipeId);
  const count = idOf(args.count, 'count');
  if (args.source === 'spares') return useSpareServings(tx, recipe, count, today);
  if (args.source !== 'batch') throw invalid('source must be "batch" or "spares".');
  const ready = cookOrder(readyBatches(tx, recipe.id));
  const before = ready.reduce((sum, batch) => sum + batch.servings, 0);
  if (count > before) throw invalid(`Only ${portionsWord(before)} of ${recipe.name} are set aside.`);

  const used = [];
  let servings = count;
  for (const batch of ready) {
    if (!servings) break;
    const part = Math.min(servings, batch.servings);
    for (const { reservation, stock } of batch.parts) {
      const left = tidy(reservation.amount * (batch.servings - part) / batch.servings);
      const usedAmount = tidy(reservation.amount - left);
      if (left > DUST) tx.update('reservations', reservation.id, { amount: left });
      else tx.remove('reservations', reservation.id);
      const taken = left > DUST ? usedAmount : reservation.amount;
      take(tx, stock.id, taken);
      used.push({ ...stock, amount: convert(taken, stock.unit, reservation.unit), unit: reservation.unit });
    }
    if (part === batch.servings) tx.update('batches', batch.id, { state: 'cooked' });
    else tx.update('batches', batch.id, { servings: batch.servings - part });
    servings -= part;
  }
  const remaining = reservedLots(readyBatches(tx, recipe.id));
  return servingChange(recipe, count, before, used, remaining, today);
}

function useSpareServings(tx, recipe, count, today) {
  const lots = spareLots(tx);
  const { portions: before } = spareCoverage(recipe, lots, today);
  if (count > before) throw invalid(`The spare ingredients cover only ${portionsWord(before)} of ${recipe.name}.`);

  const used = [];
  for (const ingredient of joinedAmounts(recipe.ingredients)) {
    let need = tidy(ingredient.amount * count / recipe.servings);
    for (const lot of matchingLots(ingredient, lots.filter(lot => lot.amount > 0 && lot.goodUntil >= today))) {
      if (need <= 0) break;
      const taken = Math.min(lot.amount, convert(need, ingredient.unit, lot.unit));
      if (!taken) continue;
      take(tx, lot.id, taken);
      lot.amount = tidy(lot.amount - taken);
      const translated = convert(taken, lot.unit, ingredient.unit);
      used.push({ ...lot, amount: translated, unit: ingredient.unit });
      need = tidy(need - translated);
    }
  }
  const remaining = spareCoverage(recipe, spareLots(tx), today);
  const change = servingChange(recipe, count, before, used, [], today);
  change.preview.after = remaining.portions;
  change.preview.remaining = remaining.ingredients;
  return change;
}

function servingChange(recipe, count, before, used, remaining, today) {
  const warnings = [...new Set([
    ...pastWarnings(used, today),
    ...used.filter(lot => lot.place === 'freezer').map(lot => `${lot.name} is still marked frozen.`),
  ])];
  return {
    label: `Used ${portionsWord(count)} of ${recipe.name}`,
    preview: {
      title: `Use ${portionsWord(count)} of ${recipe.name}?`,
      before, after: before - count, usedUp: sumUp(used), warnings,
      remaining: ingredientCoverage([...used, ...remaining.map(lot => ({ ...lot, amount: 0 }))], remaining, today),
    },
  };
}

function throwOut(tx, args) {
  fields(args, ['kind', 'recipeId', 'stockId', 'count'], 'throwOut');
  if (args.kind === 'spare') return throwOutSpare(tx, args);
  if (args.kind !== 'batch' && args.kind !== 'cooked') throw invalid('kind must be "batch", "cooked" or "spare".');
  if (given(args.stockId)) throw invalid(`stockId is only for kind "spare". Use recipeId for kind "${args.kind}".`);
  const recipe = recipeById(tx, args.recipeId);
  const count = whole(args.count ?? 1, 'count', { max: 1000 });

  if (args.kind === 'cooked') {
    const { have } = takePortions(tx, recipe, count);
    return {
      label: `Threw out ${portionsWord(count)} of cooked ${recipe.name}`,
      preview: {
        title: `Throw out ${portionsWord(count)} of cooked ${recipe.name}?`,
        usedUp: [{ name: `Cooked ${recipe.name}`, amount: count, unit: count === 1 ? 'portion' : 'portions' }], before: have, after: have - count,
      },
    };
  }
  const ready = readyBatches(tx, recipe.id).sort(soonest);
  if (count > ready.length) throw invalid(ready.length ? `There ${ready.length === 1 ? 'is' : 'are'} only ${batchesWord(ready.length)} of ${recipe.name}.` : `There is no ${recipe.name} to throw out.`);
  const chosen = ready.slice(0, count);
  for (const batch of chosen) {
    release(tx, batch, () => true);
    tx.update('batches', batch.id, { state: 'thrown_out' });
  }
  return {
    label: `Threw out ${count} ${recipe.name}`,
    preview: {
      title: `Throw out ${batchesWord(count)} of ${recipe.name}?`, usedUp: sumUp(ingredientLines(chosen.flatMap(batch => batch.parts))),
      before: ready.length, after: ready.length - count,
    },
  };
}

function stockedById(tx, id) {
  const stock = tx.get('stock', idOf(id, 'stockId'));
  if (stock?.state !== 'stocked') throw notFound(`There is no spare with stockId ${id}.`);
  return stock;
}

function throwOutSpare(tx, args) {
  if (given(args.recipeId)) throw invalid('recipeId is not used for kind "spare". Use stockId.');
  const stock = stockedById(tx, args.stockId);
  const have = spareIn(tx, stock);
  if (!have) throw invalid(`All of the ${stock.name} is set aside for meals.`);
  const amount = given(args.count) ? snap(amountOf(args.count, 'count'), have) : have;
  if (amount > have) throw invalid(`There is only ${shown(have)} ${stock.unit} of spare ${stock.name}.`.replace('  ', ' '));
  take(tx, stock.id, amount);
  return {
    label: `Threw out spare ${stock.name}`,
    preview: {
      title: `Throw out spare ${stock.name}?`, usedUp: [{ name: stock.name, amount: shown(amount), unit: stock.unit }],
      before: shown(have), after: shown(tidy(have - amount)),
    },
  };
}

function setSpare(tx, args, today) {
  fields(args, ['stockId', 'name', 'amount', 'unit', 'place', 'goodUntil', 'keeps'], 'setSpare');
  if (given(args.stockId)) return correctSpare(tx, args, today);

  const name = text(args.name, 'name', 80);
  const amount = tidy(amountOf(args.amount, 'amount'));
  const unit = unitOf(args.unit, 'unit');
  const goodUntil = given(args.goodUntil) ? dayOf(args.goodUntil, 'goodUntil') : null;
  // A place and a package date are enough on their own.
  const life = goodUntil && given(args.place) && !given(args.keeps)
    ? shelfLife(name) ?? { place: args.place, keeps: { fridge: null, freezer: null, pantry: null, source: 'estimate' } }
    : lifeOf(name, args.keeps, name);
  const place = given(args.place) ? placeOf(args.place, 'place') : life.place;
  const date = goodUntil ? { goodUntil, dateSource: 'package' } : dateIn(name, life.keeps, place, today);
  const stockId = tx.insert('stock', { name, amount, unit, place, state: 'stocked', keeps: life.keeps, ...date });
  return {
    label: `Added spare ${name}`,
    preview: { title: `Add spare ${name}?`, before: 0, after: shown(amount) },
    result: { stockId },
  };
}

/** `amount` is the spare part only, which is what the caller sees. What meals have set aside is never touched. */
function correctSpare(tx, args, today) {
  const stock = stockedById(tx, args.stockId);
  const reserved = reservedIn(tx, stock.id);
  const have = spareIn(tx, stock);

  const next = { ...stock };
  delete next.id;
  if (given(args.name)) next.name = text(args.name, 'name', 80);
  if (given(args.unit)) next.unit = unitOf(args.unit, 'unit');
  const sameUnit = unitKey(next.unit) === unitKey(stock.unit);
  if (!sameUnit && !given(args.amount)) throw invalid('Give the amount as well when changing the unit.');
  let amount = given(args.amount) ? amountOf(args.amount, 'amount', { zero: true }) : have;
  if (sameUnit) amount = snap(amount, have);

  const renamed = foodKey(next.name) !== foodKey(stock.name);
  if (renamed || given(args.keeps)) {
    const life = lifeOf(next.name, args.keeps, next.name);
    next.keeps = life.keeps;
    if (renamed && !given(args.place)) next.place = life.place;
  }
  if (given(args.place)) next.place = placeOf(args.place, 'place');

  // A form may send the current date back unchanged. Only a different one is a new package date.
  if (given(args.goodUntil) && dayOf(args.goodUntil, 'goodUntil') !== stock.goodUntil) {
    Object.assign(next, { goodUntil: args.goodUntil, dateSource: 'package' });
  } else if (renamed || given(args.keeps)) {
    Object.assign(next, dateIn(next.name, next.keeps, next.place, today));
  } else if (next.place !== stock.place) {
    Object.assign(next, movedDate(stock, next.place, today));
  }

  const changed = ['name', 'unit', 'place', 'goodUntil', 'dateSource'].some(key => next[key] !== stock[key])
    || JSON.stringify(next.keeps) !== JSON.stringify(stock.keeps);
  let stockId = stock.id;
  if (amount <= DUST) {
    if (have) take(tx, stock.id, have);
  } else if (reserved <= DUST) {
    tx.update('stock', stock.id, { ...next, amount });
  } else if (!changed) {
    tx.update('stock', stock.id, { amount: tidy(reserved + amount) });
  } else {
    // Meals share this pack, so the corrected spare becomes its own entry.
    tx.update('stock', stock.id, { amount: reserved });
    stockId = tx.insert('stock', { ...next, amount });
  }
  return {
    label: `Corrected spare ${next.name}`,
    preview: {
      title: `Correct spare ${next.name}?`, before: shown(have), after: shown(amount),
      usedUp: sameUnit && !renamed && amount < have ? [{ name: stock.name, amount: shown(tidy(have - amount)), unit: stock.unit }] : [],
    },
    result: { stockId },
  };
}

export const ACTIONS = { saveRecipe, planBatches, putAway, cancelBatches, thaw, cook, eat, useServings, throwOut, setSpare };
