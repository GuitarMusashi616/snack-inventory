// The SQLite file, its transactions, and undo/redo built from row-level before/after copies.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalid, stale } from './errors.js';

const SCHEMA_VERSION = 1;

// AUTOINCREMENT matters: an old id must never come to mean different food.
const SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
  INSERT INTO meta VALUES ('rev', 0);
  CREATE TABLE recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sourceUrl TEXT, servings INTEGER NOT NULL,
    steps TEXT, icon TEXT, cookedDays INTEGER NOT NULL, ingredients TEXT NOT NULL) STRICT;
  CREATE TABLE stock (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0), unit TEXT NOT NULL,
    place TEXT NOT NULL CHECK (place IN ('fridge', 'freezer', 'pantry')),
    state TEXT NOT NULL CHECK (state IN ('on_the_way', 'stocked')),
    goodUntil TEXT, dateSource TEXT NOT NULL CHECK (dateSource IN ('usda', 'package', 'estimate')),
    keeps TEXT NOT NULL) STRICT;
  CREATE TABLE batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT, recipeId INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('on_the_way', 'ready', 'cooked', 'thrown_out')),
    servings INTEGER NOT NULL, cookedDays INTEGER NOT NULL, thawed INTEGER NOT NULL DEFAULT 0) STRICT;
  CREATE INDEX batches_state ON batches (state);
  CREATE TABLE reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, batchId INTEGER NOT NULL, stockId INTEGER NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0), unit TEXT NOT NULL) STRICT;
  CREATE TABLE cooked (
    id INTEGER PRIMARY KEY AUTOINCREMENT, recipeId INTEGER NOT NULL,
    portions INTEGER NOT NULL CHECK (portions > 0), goodUntil TEXT NOT NULL) STRICT;
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, who TEXT NOT NULL, label TEXT NOT NULL,
    changes TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('done', 'undone', 'dropped'))) STRICT;
`;
// history.status: 'undone' can still be redone. 'dropped' was undone and then overtaken by a new change.

const TABLES = {
  recipes: { cols: ['id', 'name', 'sourceUrl', 'servings', 'steps', 'icon', 'cookedDays', 'ingredients'], json: ['icon', 'ingredients'] },
  stock: { cols: ['id', 'name', 'amount', 'unit', 'place', 'state', 'goodUntil', 'dateSource', 'keeps'], json: ['keeps'] },
  // In stock, amount is in that stock's own unit. In reservations it is too; `unit` is only how the recipe wrote it.
  batches: { cols: ['id', 'recipeId', 'state', 'servings', 'cookedDays', 'thawed'], json: [] },
  reservations: { cols: ['id', 'batchId', 'stockId', 'amount', 'unit'], json: [] },
  cooked: { cols: ['id', 'recipeId', 'portions', 'goodUntil'], json: [] },
};

function open(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  // Switching to WAL can report "busy" straight away when two processes open a new file together.
  for (let tries = 0; ; tries++) {
    try { db.exec('PRAGMA journal_mode = WAL'); break; } catch (error) {
      if (tries >= 50 || !/locked|busy/i.test(error.message)) { db.close(); throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  return db;
}

export function openDb(path, now = () => new Date()) {
  const db = open(path);
  let seenVersion;
  let seenRev;
  const statements = new Map();
  const sql = text => {
    if (!statements.has(text)) statements.set(text, db.prepare(text));
    return statements.get(text);
  };

  function transaction(mode, fn) {
    db.exec(`BEGIN ${mode}`);
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction('IMMEDIATE', () => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > SCHEMA_VERSION) throw new Error('This food database was made by a newer version of the app.');
      if (version === 0) db.exec(`${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION};`);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const rev = () => sql("SELECT value FROM meta WHERE key = 'rev'").get().value;
  const bumpRev = () => {
    sql("UPDATE meta SET value = value + 1 WHERE key = 'rev'").run();
    seenRev = undefined; // data_version only moves for other connections' changes
  };
  const checkRev = expected => {
    if (expected === undefined || expected === null) return;
    if (!Number.isInteger(expected)) throw invalid('rev must be the whole number from the latest state.');
    if (expected !== rev()) throw stale();
  };

  const decode = (table, row) => {
    if (!row) return null;
    const out = { ...row };
    for (const col of TABLES[table].json) out[col] = out[col] === null ? null : JSON.parse(out[col]);
    return out;
  };
  const raw = (table, id) => {
    const row = sql(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    return row ? { ...row } : null;
  };
  const writeRaw = (table, id, row) => {
    if (!row) return sql(`DELETE FROM ${table} WHERE id = ?`).run(id);
    const { cols } = TABLES[table];
    return sql(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map(col => row[col] ?? null));
  };

  const reader = {
    get: (table, id) => decode(table, raw(table, id)),
    all: (table, where = '1', ...params) =>
      sql(`SELECT * FROM ${table} WHERE ${where} ORDER BY id`).all(...params).map(row => decode(table, row)),
  };

  /** Writes that remember what each row looked like before the transaction touched it. */
  function recorder() {
    const before = new Map();
    const remember = (table, id) => {
      const key = `${table}:${id}`;
      if (!before.has(key)) before.set(key, { table, id, before: raw(table, id) });
    };
    return {
      ...reader,
      insert(table, row) {
        const { cols, json } = TABLES[table];
        const used = cols.filter(col => col !== 'id' && row[col] !== undefined);
        const values = used.map(col => (json.includes(col) && row[col] !== null ? JSON.stringify(row[col]) : row[col]));
        const { lastInsertRowid } = sql(`INSERT INTO ${table} (${used.join(', ')}) VALUES (${used.map(() => '?').join(', ')})`).run(...values);
        const id = Number(lastInsertRowid);
        before.set(`${table}:${id}`, { table, id, before: null });
        return id;
      },
      update(table, id, patch) {
        remember(table, id);
        const cols = Object.keys(patch);
        const { json } = TABLES[table];
        const values = cols.map(col => (json.includes(col) && patch[col] !== null ? JSON.stringify(patch[col]) : patch[col]));
        sql(`UPDATE ${table} SET ${cols.map(col => `${col} = ?`).join(', ')} WHERE id = ?`).run(...values, id);
      },
      remove(table, id) {
        remember(table, id);
        writeRaw(table, id, null);
      },
      changes: () => [...before.values()]
        .map(change => ({ ...change, after: raw(change.table, change.id) }))
        .filter(change => JSON.stringify(change.before) !== JSON.stringify(change.after)),
    };
  }

  const nextUndo = () => sql("SELECT * FROM history WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  const nextRedo = () => sql("SELECT * FROM history WHERE status = 'undone' ORDER BY id LIMIT 1").get();

  function step(entry, side, status, nothing, expectedRev) {
    return transaction('IMMEDIATE', () => {
      checkRev(expectedRev);
      const found = entry();
      if (!found) throw invalid(nothing);
      for (const change of JSON.parse(found.changes)) writeRaw(change.table, change.id, change[side]);
      sql('UPDATE history SET status = ? WHERE id = ?').run(status, found.id);
      bumpRev();
    });
  }

  return {
    /** Runs fn(tx) as one change. fn returns { label, ... }, which is passed back. */
    change(fn, { who = 'you', rev: expected } = {}) {
      if (who !== 'you' && who !== 'claude') throw invalid('who must be "you" or "claude".');
      return transaction('IMMEDIATE', () => {
        checkRev(expected);
        const tx = recorder();
        const result = fn(tx);
        const changes = tx.changes();
        if (changes.length) {
          sql("UPDATE history SET status = 'dropped' WHERE status = 'undone'").run();
          sql("INSERT INTO history (at, who, label, changes, status) VALUES (?, ?, ?, ?, 'done')")
            .run(now().toISOString(), who, result.label, JSON.stringify(changes));
          bumpRev();
        }
        return result;
      });
    },

    /** Runs fn(tx) for its result, then throws every write away. */
    dryRun(fn, { rev: expected } = {}) {
      db.exec('BEGIN IMMEDIATE');
      try {
        checkRev(expected);
        return fn(recorder());
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    },

    /** Runs fn(reader) against one consistent snapshot. */
    read: fn => transaction('DEFERRED', () => fn(reader)),

    undo: ({ rev: expected } = {}) => step(nextUndo, 'before', 'undone', 'There is nothing to undo.', expected),
    redo: ({ rev: expected } = {}) => step(nextRedo, 'after', 'done', 'There is nothing to redo.', expected),

    rev,
    /** The current rev, read again only if this or another process may have changed it. */
    watchRev() {
      const { data_version: version } = sql('PRAGMA data_version').get();
      if (version !== seenVersion || seenRev === undefined) { seenVersion = version; seenRev = rev(); }
      return seenRev;
    },
    history: () => ({
      entries: sql('SELECT id, at, who, label, status FROM history ORDER BY id DESC LIMIT 50').all()
        .map(({ status, ...entry }) => ({ ...entry, undone: status !== 'done' })),
      canUndo: nextUndo()?.label ?? null,
      canRedo: nextRedo()?.label ?? null,
    }),
    close: () => { if (db.isOpen) db.close(); },
  };
}
