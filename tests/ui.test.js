// The screens in a real browser, against a real server and a temporary database.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { openStore } from '../src/core/index.js';
import { createServer } from '../src/server.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const BURRITO = {
  name: 'Crispy burrito', servings: 4, sourceUrl: 'https://example.com/burrito', steps: '1. Brown the beef.\n2. Roll.',
  ingredients: [{ name: 'Ground beef', amount: 1, unit: 'lb' }, { name: 'Avocado', amount: 2, unit: '' }],
};
const TOAST = { name: 'Toast', servings: 2, ingredients: [{ name: 'Bread', amount: 2, unit: 'slices' }] };

let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser?.close());

async function setup(t, { width = 390, height = 844, now } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-ui-'));
  const path = join(dir, 'snacks.db');
  const store = openStore({ path, now });
  let server;
  const listen = async (port = 0) => {
    server = createServer({ store, publicDir, pollMs: 40 });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  };
  const stop = async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  };
  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('request', request => { if (!request.url().startsWith(origin)) problems.push(`Asked for ${request.url()}`); });
  t.after(async () => {
    await context.close();
    if (server.listening) await stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(problems, []);
  });

  const plan = (recipe, batches) => {
    const { recipeId } = store.act('saveRecipe', recipe, { who: 'claude' });
    store.act('planBatches', { items: [{ recipeId, batches }] }, { who: 'claude' });
    return recipeId;
  };
  const stocked = (recipe, batches) => {
    const recipeId = plan(recipe, batches);
    store.act('putAway');
    return recipeId;
  };
  const open = async () => { await page.goto(origin); await page.locator('.slots').waitFor(); };
  const button = (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' });
  const meal = name => page.locator('.slotbtn').filter({ has: page.locator('.nm', { hasText: new RegExp(`^${name}$`) }) });
  const countOf = name => store.state().meals.find(one => (one.kind === 'cooked' ? `Cooked ${one.name}` : one.name) === name)?.count ?? 0;
  return { store, path, page, open, button, meal, countOf, plan, stocked, stop, listen, port, warning: page.locator('#warn'), panel: page.locator('#panel'), toast: page.locator('#toast') };
}

test('plan, put away, thaw, cook, eat, undo and redo', async t => {
  const { store, page, open, button, meal, plan, warning, panel, toast, countOf } = await setup(t);
  await open();
  await page.getByText('No meals yet. Ask Claude to plan some').waitFor();

  plan(BURRITO, 2);
  await button('Put away').click();
  await button("It's put away").click();
  await toast.getByText('Put away 2 Crispy burrito').waitFor();

  await meal('Crispy burrito').click();
  await panel.getByText('Ground beef is in the freezer').waitFor();
  await button('Start thawing').click();
  await panel.getByText('1 batch moved from the freezer').waitFor();
  await panel.getByText('All dates').waitFor();
  assert.equal(await panel.locator('.dates li').count(), 2, 'both dates in the stack are listed');

  await button('Cook one').click();
  await warning.getByText('Cook 1 batch of Crispy burrito?').waitFor();
  assert.match(await warning.innerText(), /Ground beef\s+1 lb[\s\S]*Avocado\s+2[\s\S]*You have 2 now and will have 1[\s\S]*4 cooked portions/);
  assert.equal(countOf('Crispy burrito'), 2, 'nothing happens before the yes');
  await button('Yes, cook it').click();
  await toast.getByText('Cooked 1 Crispy burrito').waitFor();

  await meal('Cooked Crispy burrito').click();
  await button('Eat one').click();
  await button('Yes, eat it').click();
  await toast.getByText('Ate 1 Crispy burrito').waitFor();
  assert.equal(countOf('Cooked Crispy burrito'), 3);

  await button('Undo', toast).click();
  await toast.getByText('Undid: Ate 1 Crispy burrito').waitFor();
  assert.equal(countOf('Cooked Crispy burrito'), 4);
  await button('Redo: Ate 1 Crispy burrito').click();
  await toast.getByText('Redid: Ate 1 Crispy burrito').waitFor();
  assert.equal(countOf('Cooked Crispy burrito'), 3);
  assert.equal(store.state().history[0].who, 'you');
});

test('a warning that is out of date is shown again with new numbers', async t => {
  const { path, open, button, meal, stocked, warning, countOf } = await setup(t);
  const recipeId = stocked(TOAST, 3);
  await open();
  await meal('Toast').click();
  await button('Cook one').click();
  await warning.getByText('You have 3 now and will have 2').waitFor();

  const other = openStore({ path });
  t.after(() => other.close());
  other.act('cook', { recipeId }, { who: 'claude' });
  await meal('Cooked Toast').waitFor({ state: 'attached' }); // the page behind has updated
  assert.ok(await warning.getByText('You have 3 now').isVisible(), 'the warning stays open');

  await button('Yes, cook it').click();
  await warning.getByText('Something changed in your fridge').waitFor();
  await warning.getByText('You have 2 now and will have 1').waitFor();
  assert.equal(countOf('Toast'), 2, 'nothing was removed yet');
  await button('Yes, cook it').click();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(countOf('Toast'), 1);
});

test('a saved recipe shows ingredient coverage and previews serving adjustments until Commit', async t => {
  const { store, page, open, button, warning, panel } = await setup(t, { now: () => new Date(2026, 11, 29, 12) });
  store.act('saveRecipe', { ...TOAST, servings: 4, ingredients: [{ name: 'Bread', amount: 4, unit: 'slice' }] });
  store.act('setSpare', { name: 'Bread', amount: 8, unit: 'slice', goodUntil: '2027-01-03' });
  await open();
  await button('Toast').click();
  await panel.getByText('2 batches from spare ingredients').waitFor();
  await panel.getByText('8/4 slices').waitFor();
  assert.match(await panel.locator('.ingredient-lines').innerText(), /Until Jan\s+3/);

  await button('Adjust servings left').click();
  await warning.getByText('8 servings now · 7 servings after committing').waitFor();
  await button('One fewer serving left', warning).click();
  await warning.getByText('8 servings now · 6 servings after committing').waitFor();
  await button('One fewer serving left', warning).click();
  await warning.getByText('8 servings now · 5 servings after committing').waitFor();
  assert.equal(store.state().spares[0].amount, 8);
  await button('Cancel', warning).click();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(store.state().spares[0].amount, 8);

  await button('Adjust servings left').click();
  await button('Commit', warning).click();
  await panel.getByText('7/4 slices').waitFor();
  assert.equal(store.state().spares[0].amount, 7);
});

test('a double tap removes only one', async t => {
  const { page, open, button, meal, stocked, toast, countOf } = await setup(t);
  stocked(TOAST, 3);
  await open();
  await meal('Toast').click();
  await button('Cook one').dblclick();
  await button('Yes, cook it').waitFor();
  assert.equal(countOf('Toast'), 3, "the second tap can't answer the warning");
  const sent = [];
  page.on('request', request => { if (request.url().includes('/api/act/')) sent.push(request.url()); });
  await button('Yes, cook it').dblclick();
  await toast.getByText('Cooked 1 Toast').waitFor();
  await page.waitForTimeout(500);
  assert.equal(countOf('Toast'), 2);
  assert.equal(sent.length, 1);
  await button(/^Undo: /).dblclick();
  await toast.getByText('Undid').waitFor();
  await page.waitForTimeout(500);
  assert.equal(countOf('Toast'), 3);
});

test('live changes keep what is being typed, and nothing unseen is put away', async t => {
  const { store, path, page, open, button, plan, panel, toast } = await setup(t);
  plan(BURRITO, 1);
  await open();
  const other = openStore({ path });
  t.after(() => other.close());

  await button('Put away').click();
  const beef = panel.locator('.arrivals li', { hasText: 'Ground beef' });
  await beef.getByText('Change').click();
  await beef.getByLabel('Place').selectOption('fridge');
  await panel.getByRole('checkbox', { name: /Avocado/ }).uncheck();

  const { recipeId } = other.act('saveRecipe', TOAST, { who: 'claude' });
  other.act('planBatches', { items: [{ recipeId, batches: 1 }] }, { who: 'claude' });
  await page.getByText('Toast ×1').waitFor({ state: 'attached' });
  assert.equal(await beef.getByLabel('Place').inputValue(), 'fridge');

  await button("It's put away").click();
  await panel.getByText('The list changed while this was open').waitFor();
  assert.equal(store.state().onTheWay.items.length, 3, 'nothing was put away');
  await panel.getByText('Bread, 2 slices').waitFor();
  assert.equal(await panel.getByRole('checkbox', { name: /Avocado/ }).isChecked(), false);
  await button("It's put away").click();
  await toast.getByText('Put away 1 Toast').waitFor();

  const { onTheWay, meals } = store.state();
  assert.deepEqual(onTheWay.items.map(item => item.name), ['Avocado']);
  assert.deepEqual(onTheWay.held.map(item => [item.name, item.place]), [['Ground beef', 'fridge']]);
  assert.deepEqual(meals.map(one => one.name), ['Toast']);
});

test('a planned meal can be cancelled, after a warning', async t => {
  const { store, open, button, plan, warning, toast } = await setup(t);
  plan(TOAST, 3);
  await open();
  await button('See the list').click();
  await button('Cancel Toast').click();
  await button('One more').click();
  await warning.getByText('Cancel 2 batches of Toast?').waitFor();
  assert.equal(store.state().onTheWay.meals[0].count, 3);
  await button('Yes, cancel 2').click();
  await toast.getByText('Cancelled 2 Toast').waitFor();
  assert.equal(store.state().onTheWay.meals[0].count, 1);
});

test('spare food can be added and corrected, and is never lowered or thrown out without the warning', async t => {
  const { store, open, button, panel, warning, toast } = await setup(t);
  await open();
  await button('Fridge details').click();
  await button('Add food').click();
  await panel.getByLabel('Name').fill('Bacon');
  await button('Save').click();
  await panel.getByText('Enter an amount').waitFor();
  await panel.getByLabel('Amount').fill('6');
  await panel.getByLabel('Unit').fill('slices');
  await button('Save').click();
  await toast.getByText('Added spare Bacon').waitFor();

  await button(/^Bacon, 6 slices/).click();
  await panel.getByLabel('Amount').fill('2');
  await button('Save').click();
  await warning.getByText('4 slices').waitFor();
  assert.equal(store.state().spares[0].amount, 6);
  await button('Yes, change it').click();
  await button(/^Bacon, 2 slices/).click();
  await button('Throw out').click();
  await warning.getByText('2 slices').waitFor();
  await button('Yes, throw it out').click();
  await panel.getByText('No spare food').waitFor();
  assert.deepEqual(store.state().spares, []);
});

test('says when the server is gone, keeps trying, and a retry is safe', async t => {
  const { page, open, button, meal, stocked, warning, stop, listen, port, countOf } = await setup(t);
  stocked(TOAST, 2);
  await open();
  await meal('Toast').click();
  await button('Cook one').click();
  await warning.getByText('You have 2 now').waitFor();
  await stop();
  await button('Yes, cook it').click();
  await warning.getByText('No answer from your fridge').waitFor();
  await page.getByText("Can't reach your fridge").waitFor({ state: 'attached' });
  await listen(port);
  await page.waitForFunction(() => document.getElementById('offline').textContent === '');
  await button('Yes, cook it').click();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(countOf('Toast'), 1);
});

test('days left are right after midnight', async t => {
  let today = new Date(2026, 11, 29, 23, 50);
  const { page, open, meal, stocked } = await setup(t, { now: () => today });
  stocked({ ...TOAST, ingredients: [{ name: 'Avocado', amount: 1, unit: '' }] }, 1);
  await open();
  await meal('Toast').getByText('Until Jan 1').waitFor();
  today = new Date(2026, 11, 31, 0, 10);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await meal('Toast').getByText('Eat by Jan 1').waitFor();
});

test('text from recipes is never run, and focus comes back', async t => {
  const name = '<img src=x onerror=alert(1)> stew';
  const { page, open, button, meal, stocked, panel, warning } = await setup(t);
  stocked({ ...TOAST, name, steps: '<script>alert(2)</script>', sourceUrl: 'https://example.com/a?b="><i>' }, 1);
  await open();
  assert.equal(await page.locator('main img, main script').count(), 0);
  await page.locator('.slotbtn').press('Enter');
  await panel.getByText('<script>alert(2)</script>').waitFor();
  assert.match(await panel.getByRole('link').getAttribute('href'), /^https:\/\/example\.com\//);

  await button('Cook one').focus();
  await button('Cook one').press('Enter');
  await warning.getByText('You have 1 now').waitFor();
  assert.ok(await page.evaluate(() => document.getElementById('warn').contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await warning.waitFor({ state: 'hidden' });
  assert.ok(await panel.isVisible(), 'Escape closes one thing at a time');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cook one');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('slotbtn')));
});

test('a small phone with a full fridge: nothing scrolls sideways and everything is big enough to tap', async t => {
  const { page, open, button, stocked, plan } = await setup(t, { width: 360, height: 640 });
  for (let i = 0; i < 16; i++) stocked({ ...TOAST, name: `Slow-cooked lamb tagine with supercalifragilisticexpialidocious couscous ${i}` }, 1);
  plan(BURRITO, 2);
  await open();
  const check = async where => {
    const found = await page.evaluate(() => ({
      wide: [document.documentElement, ...document.querySelectorAll('.sheet-body')].filter(el => el.scrollWidth > el.clientWidth).length,
      small: [...document.querySelectorAll('button, a, summary, select, input, .came')].filter(el => el.checkVisibility() && el.type !== 'checkbox')
        .filter(el => { const box = el.getBoundingClientRect(); return box.height < 43.5 || box.width < 43.5; }).map(el => el.outerHTML.slice(0, 90)),
    }));
    assert.deepEqual(found, { wide: 0, small: [] }, where);
  };
  await check('home');
  await page.locator('.slotbtn').first().click();
  await check('meal');
  await button('Cook one').click();
  await button('Yes, cook it').waitFor();
  await check('warning');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  for (const [name, key] of [['See the list', 'way'], ['Put away', 'put'], ['History', 'history'], ['Fridge details', 'details']]) {
    await page.locator(`[data-key="${key}"]`).click();
    if (key === 'put') await page.locator('#panel summary').first().click();
    if (key === 'details') await button('Add food').click();
    await check(name);
    await page.keyboard.press('Escape');
  }
});
