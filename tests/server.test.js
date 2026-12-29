import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/core/index.js';
import { createServer } from '../src/server.js';

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir);
  writeFileSync(join(publicDir, 'index.html'), '<title>Snacks</title>');
  writeFileSync(join(dir, 'secret.txt'), 'secret');
  mkdirSync(join(dir, 'public-old'));
  writeFileSync(join(dir, 'public-old', 'x.txt'), 'secret');
  const path = join(dir, 'snacks.db');
  const store = openStore({ path });
  const server = createServer({ store, publicDir, pollMs: 30 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // node:http rather than fetch, which would tidy up the paths and Host headers under test.
  const request = (method, url, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, method, path: url, headers }, async res => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, type: res.headers['content-type'], text, json: () => JSON.parse(text) });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = (url, body, headers = {}) => request('POST', url, { headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { store, path, port, request, post };
}
const TOAST = { name: 'Toast', servings: 2, ingredients: [{ name: 'Bread', amount: 2, unit: 'slices' }] };

test('a meal goes from recipe to plate over the API, and a double tap is refused', async t => {
  const { post, request } = await setup(t);
  const { recipeId } = (await post('/api/act/saveRecipe', { args: TOAST })).json();
  const planned = (await post('/api/act/planBatches', { args: { items: [{ recipeId, batches: 2 }] } })).json();
  assert.equal(planned.shoppingList[0].amount, 4);
  const { rev } = (await post('/api/act/putAway', {})).json();

  const preview = (await post('/api/preview/cook', { args: { recipeId }, rev })).json();
  assert.deepEqual([preview.title, preview.before, preview.after], ['Cook 1 batch of Toast?', 2, 1]);
  assert.equal((await post('/api/act/cook', { args: { recipeId } })).status, 400, 'rev is required');
  const taps = await Promise.all([1, 2].map(() => post('/api/act/cook', { args: { recipeId }, rev })));
  assert.deepEqual(taps.map(tap => tap.status).sort(), [200, 409]);
  const late = taps.find(tap => tap.status === 409).json();
  assert.equal(late.error.code, 'stale');
  assert.equal(late.state.rev, rev + 1);

  const state = (await request('GET', '/api/state')).json();
  assert.deepEqual(state.meals.map(m => [m.key, m.count]).sort(), [[`batch:${recipeId}`, 1], [`cooked:${recipeId}`, 2]]);
  assert.equal(state.history[0].who, 'you');
  assert.equal((await post('/api/act/cook', { args: { recipeId: 99 }, rev: state.rev })).status, 404);
  assert.equal((await post('/api/act/nope', {})).status, 400);
});

test('other websites are kept out', async t => {
  const { store, port, request, post } = await setup(t);
  const save = headers => post('/api/act/saveRecipe', { args: TOAST }, headers);
  assert.equal((await save({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await save({ origin: 'null' })).status, 403);
  assert.equal((await save({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await save({ 'content-type': 'text/plain' })).status, 415);
  for (const host of ['evil.example', 'evil.example:4748', '127.0.0.1.evil.example', 'x.local.evil.example']) {
    assert.equal((await request('GET', '/api/state', { headers: { host } })).status, 403, host);
  }
  assert.equal(store.state().recipes.length, 0);
  for (const host of ['192.168.1.20:4747', 'localhost', 'my-pc', 'my-pc.local:4747', '[::1]:4748']) {
    assert.equal((await request('GET', '/api/health', { headers: { host } })).status, 200, host);
  }
  assert.equal((await save({ origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` })).status, 200);
});

test('static files are served, and nothing outside the folder is', async t => {
  const { request } = await setup(t);
  const home = await request('GET', '/?x=1');
  assert.deepEqual([home.status, home.type], [200, 'text/html; charset=utf-8']);
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/../public-old/x.txt', '/%', '/%00', '/missing.js', '/api/missing']) {
    const res = await request('GET', path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.text.includes('secret'), path);
  }
  assert.equal((await request('GET', '/api/palette')).json().k, '#3b2417');
  assert.equal((await request('DELETE', '/api/state')).status, 405);
  assert.equal((await request('POST', '/api/act/undo', { headers: { 'content-type': 'application/json' }, body: 'x'.repeat(1_100_000) }).catch(() => ({ status: 413 }))).status, 413);
});

test('open pages hear about changes from here and from another process', { timeout: 5000 }, async t => {
  const { path, port, post } = await setup(t);
  const [res] = await once(http.get({ port, path: '/api/events' }), 'response');
  let seen = '';
  res.setEncoding('utf8').on('data', chunk => { seen += chunk; }).on('error', () => {});
  const waitFor = async rev => { while (!seen.includes(`data: {"rev":${rev}}\n\n`)) await once(res, 'data'); };
  await waitFor(0);
  await post('/api/act/saveRecipe', { args: TOAST });
  await waitFor(1);
  const other = openStore({ path }); // a second connection, as the MCP server has
  other.act('undo', {}, { who: 'claude' });
  other.close();
  await waitFor(2);
});
