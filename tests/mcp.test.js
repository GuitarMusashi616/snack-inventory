// Runs the real MCP server as its own process and talks to it over stdio, as Claude Code does.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { EXAMPLES, openStore } from '../src/core/index.js';

const SERVER = fileURLToPath(new URL('../src/mcp.js', import.meta.url));
const BLT = { name: 'BLT', servings: 2, sourceUrl: 'https://example.com/blt', steps: 'Fry the bacon.\nStack it all.', icon: [...EXAMPLES.blt], ingredients: [
  { name: 'Bacon', amount: 6, unit: 'slices' }, { name: 'Tomato', amount: 1, unit: '' }, { name: 'Bread', amount: 4, unit: 'slices' }] };
const BURRITO = { name: 'Burrito', servings: 4, ingredients: [{ name: 'Ground beef', amount: 1, unit: 'lb' }, { name: 'Avocado', amount: 2, unit: '' }] };

async function connect(t) {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-mcp-'));
  const path = join(dir, 'food', 'snacks.db');
  const client = new Client({ name: 'test', version: '1.0.0' });
  const badLines = [];
  client.onerror = error => badLines.push(error); // anything on stdout that isn't the protocol lands here
  // The working directory is somewhere else on purpose.
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], cwd: dir, env: { ...process.env, SNACKS_DB: path }, stderr: 'pipe' }));
  let other;
  t.after(async () => {
    other?.close();
    await client.close();
    rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(badLines, []);
  });

  const raw = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { text: result.content[0].text, isError: result.isError === true };
  };
  return {
    client, path, raw,
    ok: async (name, args) => {
      const { text, isError } = await raw(name, args);
      assert.equal(isError, false, text);
      return text;
    },
    fails: async (name, args, pattern) => {
      const { text, isError } = await raw(name, args);
      assert.equal(isError, true, text);
      assert.match(text, pattern);
      return text;
    },
    /** A second connection to the same file, like the phone's web server. */
    phone: () => (other ??= openStore({ path })),
  };
}
const codeIn = text => /confirm_code "(\w+)"/.exec(text)[1];
const idIn = (text, kind = 'recipeId') => Number(new RegExp(`${kind} (\\d+)`).exec(text)[1]);

test('lists every tool, with usable schemas, and leaves the database alone until one is called', async t => {
  const { client, path, ok } = await connect(t);
  const { tools } = await client.listTools();
  const named = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  assert.deepEqual(Object.keys(named).sort(), ['cancel_batches', 'cook_batch', 'eat_portion', 'get_fridge', 'get_recipe', 'plan_batches', 'put_away',
    'redo', 'save_recipe', 'set_spare', 'thaw', 'throw_out', 'undo']);
  assert.deepEqual(tools.filter(tool => tool.annotations.readOnlyHint).map(tool => tool.name).sort(), ['get_fridge', 'get_recipe']);
  for (const name of ['cook_batch', 'eat_portion', 'throw_out', 'cancel_batches']) {
    assert.equal(named[name].annotations.destructiveHint, true);
    assert.ok(named[name].inputSchema.properties.confirm_code);
    assert.ok(!named[name].inputSchema.required.includes('confirm_code'));
  }
  // Claude Code cuts descriptions off at 2 KB.
  for (const tool of tools) assert.ok(tool.description.length > 40 && tool.description.length < 2000, tool.name);
  assert.ok(client.getInstructions().length < 2000);

  const { icon, ingredients } = named.save_recipe.inputSchema.properties;
  assert.deepEqual([icon.minItems, icon.maxItems, icon.items.minLength, icon.items.maxLength], [16, 16, 16, 16]);
  assert.match(icon.description, /k outline brown #3b2417/);
  assert.ok(icon.description.includes(EXAMPLES.burger[1]));
  assert.deepEqual(ingredients.items.required, ['name', 'amount', 'unit']);

  assert.equal(existsSync(path), false);
  assert.match(await ok('get_fridge'), /The fridge is empty/);
  assert.equal(existsSync(path), true);
});

test('saves, reads and changes a recipe', async t => {
  const { ok, fails } = await connect(t);
  const saved = await ok('save_recipe', BURRITO);
  assert.match(saved, /limited by Avocado/);
  assert.match(saved, /Goes in the freezer: Ground beef/);
  assert.match(saved, /One batch makes 4 portions/);
  assert.match(saved, /no icon yet/);
  const recipeId = idIn(saved);

  assert.doesNotMatch(await ok('save_recipe', { recipeId, icon: [...EXAMPLES.burrito] }), /no icon/);
  const read = await ok('get_recipe', { recipeId });
  assert.match(read, /Ground beef, 1 lb/);
  assert.ok(read.includes(EXAMPLES.burrito[3]));

  await fails('get_recipe', { recipeId: 99 }, /There is no recipe with id 99/);
  await fails('save_recipe', { ...BLT, icon: BLT.icon.with(2, 'kk') }, /row 3 \("kk"\) has 2 characters/);
  await fails('save_recipe', { ...BLT, ingredients: [{ name: 'Moon dust', amount: 1, unit: 'cup' }] }, /how long this keeps: Moon dust.*keeps/);
  await fails('save_recipe', { ...BLT, portions: 2 }, /"portions"/);
  await fails('save_recipe', { ...BLT, ingredients: [{ name: 'Bacon', amount: 'some', unit: '' }] }, /expected number.*ingredients/);
  assert.doesNotMatch(await ok('get_fridge'), /BLT/, 'failed saves leave nothing behind');
});

test('plans around spares, puts away with changes, thaws and corrects spares', async t => {
  const { ok, fails, phone } = await connect(t);
  const recipeId = idIn(await ok('save_recipe', BURRITO));
  const spare = await ok('set_spare', { name: 'Avocado', amount: 1, unit: '' });
  const plan = await ok('plan_batches', { items: [{ recipeId, batches: 1 }] });
  assert.match(plan, /Shopping list[^]*- Ground beef, 1 lb\n- Avocado, 1\n[^]*Taken from spares:\n- Avocado, 1/);

  const beef = phone().state().onTheWay.items.find(item => item.name === 'Ground beef');
  const partly = await ok('put_away', { items: [{ stockId: beef.stockId, missing: true }] });
  assert.match(partly, /Already here, held[^]*Avocado/);
  const all = await ok('put_away', { items: [{ stockId: beef.stockId, amount: 1.5 }] });
  assert.match(all, /Burrito \(recipeId \d+\): 1 batch to cook, 4 portions per batch/);
  assert.match(all, /Still frozen in the next batch: Ground beef/);
  assert.match(all, /Spares[^]*Ground beef, 0\.5 lb/);

  assert.match(await ok('thaw', { recipeId }), /Started thawing 1 Burrito[^]*Thawing or thawed: 1 batch/);
  await fails('thaw', { recipeId }, /Nothing in Burrito is frozen/);
  await fails('put_away', {}, /Nothing is on the way/);

  const left = phone().state().spares[0].stockId;
  assert.match(await ok('set_spare', { stockId: left, amount: 0.25 }), /Ground beef, 0\.25 lb/);
  await fails('set_spare', { stockId: left, amount: 0 }, /use throw_out/);
  await fails('set_spare', { stockId: idIn(spare, 'stockId') + 500, amount: 1 }, /There is no spare/);
  assert.ok(phone().state().history.every(entry => entry.who === 'claude'));
});

/** A fridge with 2 batches of BLT ready, saved, planned and put away through the tools. */
async function stocked(t) {
  const it = await connect(t);
  const recipeId = idIn(await it.ok('save_recipe', BLT));
  await it.ok('plan_batches', { items: [{ recipeId, batches: 2 }] });
  await it.ok('put_away');
  const count = kind => it.phone().state().meals.find(meal => meal.kind === kind)?.count ?? 0;
  return { ...it, recipeId, count };
}

test('cooks, eats and undoes, each removal after a preview', async t => {
  const { ok, phone, recipeId, count } = await stocked(t);
  const before = phone().rev();
  const preview = await ok('cook_batch', { recipeId });
  assert.match(preview, /PREVIEW ONLY[^]*Cook 1 batch of BLT[^]*- Bacon, 6 slices[^]*2 now, 1 after[^]*Makes 2 cooked portions[^]*ask/);
  assert.equal(phone().rev(), before, 'a preview changes nothing');

  assert.match(await ok('cook_batch', { recipeId, confirm_code: codeIn(preview) }), /Done: Cooked 1 BLT[^]*Cooked BLT[^]*2 portions to eat/);
  assert.deepEqual([count('batch'), count('cooked')], [1, 2]);
  await ok('eat_portion', { recipeId, confirm_code: codeIn(await ok('eat_portion', { recipeId })) });
  assert.equal(count('cooked'), 1);
  assert.equal(phone().state().history[0].who, 'claude');

  assert.match(await ok('undo'), /Undid: Ate 1 BLT/);
  assert.equal(count('cooked'), 2);
  assert.match(await ok('redo'), /Redid: Ate 1 BLT/);
  await ok('undo');
  await ok('undo');
  assert.deepEqual([count('batch'), count('cooked')], [2, 0]);
});

test('throws out and cancels, with matching codes only', async t => {
  const { ok, fails, phone, recipeId, count } = await stocked(t);
  const throwOne = { kind: 'batch', recipeId };

  await fails('cook_batch', { recipeId, confirm_code: 'made-up' }, /isn't valid[^]*Nothing was changed/);
  await fails('cook_batch', { recipeId, confirm_code: '' }, /isn't valid/);
  await fails('throw_out', { ...throwOne, confirm_code: codeIn(await ok('cook_batch', { recipeId })) }, /different action/);
  await fails('throw_out', { ...throwOne, count: 2, confirm_code: codeIn(await ok('throw_out', throwOne)) }, /different arguments/);
  // A refused code is spent, even for what it was made for.
  const spent = codeIn(await ok('throw_out', throwOne));
  await fails('cook_batch', { recipeId, confirm_code: spent }, /different action/);
  await fails('throw_out', { ...throwOne, confirm_code: spent }, /isn't valid/);
  assert.equal(count('batch'), 2);

  const code = codeIn(await ok('throw_out', throwOne));
  assert.match(await ok('throw_out', { recipeId, kind: 'batch', confirm_code: code }), /Threw out 1 BLT/);
  await fails('throw_out', { ...throwOne, confirm_code: code }, /used already/);
  assert.equal(count('batch'), 1);
  await fails('throw_out', { kind: 'cooked', recipeId }, /no cooked BLT left/);
  await fails('throw_out', { kind: 'spare' }, /stockId/);

  await ok('plan_batches', { items: [{ recipeId, batches: 2 }] });
  const cancel = { recipeId, count: 1 };
  assert.match(await ok('cancel_batches', { ...cancel, confirm_code: codeIn(await ok('cancel_batches', cancel)) }), /Cancelled 1 BLT[^]*1 batch/);
  await fails('cancel_batches', { recipeId, count: 5 }, /Only 1 batch of BLT is on the way/);

  const stockId = idIn(await ok('set_spare', { name: 'Bacon', amount: 4, unit: 'slices' }), 'stockId');
  const spare = { kind: 'spare', stockId };
  assert.match(await ok('throw_out', { ...spare, confirm_code: codeIn(await ok('throw_out', spare)) }), /no spares left/);
  assert.deepEqual(phone().state().spares, []);
});

test('notices changes from another connection, and refuses a code from before them', async t => {
  const { ok, fails, phone, recipeId, count } = await stocked(t);
  const code = codeIn(await ok('cook_batch', { recipeId }));
  phone().act('setSpare', { name: 'Bacon', amount: 3, unit: 'slices' }, { who: 'you' });
  await fails('cook_batch', { recipeId, confirm_code: code }, /changed since the preview[^]*Nothing was changed/);
  assert.equal(count('batch'), 2);
  const seen = await ok('get_fridge');
  assert.match(seen, /Bacon, 3 slices/);
  assert.match(seen, /Added spare Bacon \(by the user\)/);
  await ok('cook_batch', { recipeId, confirm_code: codeIn(await ok('cook_batch', { recipeId })) });
  assert.equal(count('batch'), 1);
});
