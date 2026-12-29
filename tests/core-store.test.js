import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/core/db.js';
import { addDays, daysBetween, isDay, localDay } from '../src/core/dates.js';

const cook = (tx, portions) => tx.insert('cooked', { recipeId: 1, portions, goodUntil: '2027-01-01' });
const portions = db => db.read(r => r.all('cooked').map(row => row.portions));

test('undo and redo survive reopening the file, and a new change clears redo', t => {
  const dir = mkdtempSync(join(tmpdir(), 'snacks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'snacks.db');

  let db = openDb(path);
  db.change(tx => { cook(tx, 4); return { label: 'first' }; });
  db.change(tx => { tx.update('cooked', 1, { portions: 3 }); cook(tx, 9); return { label: 'second' }; });
  db.undo();
  db.close();

  db = openDb(path);
  t.after(() => db.close());
  assert.deepEqual(portions(db), [4]);
  assert.equal(db.history().canRedo, 'second');
  db.undo();
  assert.deepEqual(portions(db), []);
  db.redo();
  db.redo();
  assert.deepEqual(portions(db), [3, 9]);
  assert.equal(db.rev(), 6);

  db.undo();
  db.change(tx => { cook(tx, 1); return { label: 'third' }; });
  assert.throws(() => db.redo(), { code: 'invalid' });
  assert.deepEqual(db.history().entries.map(e => [e.label, e.undone]), [['third', false], ['second', true], ['first', false]]);
  // The overtaken change is skipped, not replayed.
  db.undo();
  db.undo();
  assert.deepEqual(portions(db), []);
});

test('a stale rev, a failure and a dry run all leave the file alone', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.change(tx => { cook(tx, 4); return { label: 'first' }; });
  assert.throws(() => db.change(tx => { cook(tx, 1); return { label: 'x' }; }, { rev: 0 }), { code: 'stale' });
  assert.throws(() => db.undo({ rev: 0 }), { code: 'stale' });
  assert.throws(() => db.change(tx => { cook(tx, 1); throw new Error('boom'); }), /boom/);
  db.dryRun(tx => cook(tx, 1));
  assert.deepEqual(portions(db), [4]);
  assert.equal(db.rev(), 1);
});

test('calendar days cross months, years and leap days', () => {
  assert.equal(addDays('2026-12-29', 3), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(daysBetween('2026-12-29', '2027-03-29'), 90);
  assert.equal(daysBetween('2027-01-02', '2026-12-31'), -2);
  assert.equal(localDay(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  assert.ok(isDay('2028-02-29'));
  assert.ok(!isDay('2027-02-29') && !isDay('2027-1-2') && !isDay('soon'));
});
