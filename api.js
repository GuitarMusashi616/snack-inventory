// Talks to the server and keeps one copy of the fridge that every screen draws from.
const RETRY_MS = 2500;
const TIMEOUT_MS = 8000;

const readOnly = document.documentElement.hasAttribute('data-read-only');
export const app = { state: null, palette: null, online: true, readOnly };
const listeners = new Set();
/** fn() runs whenever the fridge or the connection changes. */
export const onChange = fn => listeners.add(fn);
const tell = () => { for (const fn of listeners) fn(); };

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function call(path, body) {
  if (readOnly && body) throw new ApiError('read_only', 'This inventory snapshot is read-only.');
  let res;
  let data;
  try {
    res = await fetch(path, {
      signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store',
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    data = await res.json();
  } catch {
    lost();
    // Every change carries the version it was based on, so sending it twice can't do it twice.
    throw new ApiError('offline', "No answer from your fridge. It's safe to try again.");
  }
  if (res.ok) return data;
  if (data.state) accept(data.state);
  throw new ApiError(data.error?.code ?? 'server', data.error?.message ?? 'Something went wrong.');
}

let accepted = 0;
let shown = '';
function accept({ rev, today, meals, onTheWay, spares, recipes, history, canUndo, canRedo }) {
  accepted++;
  const state = { rev, today, meals, onTheWay, spares, recipes, history, canUndo, canRedo };
  const text = JSON.stringify(state);
  if (text === shown) return;
  shown = text;
  app.state = state;
  tell();
}

/** Gets the latest fridge. Returns false when the server can't be reached. */
export async function load() {
  if (readOnly) {
    try {
      const { state, palette } = await call('./inventory.json');
      app.palette = palette;
      app.online = true;
      accept(state);
      return true;
    } catch { return false; }
  }
  const before = accepted;
  try {
    app.palette ??= await call('/api/palette');
    const state = await call('/api/state');
    // A slow answer must not put an older fridge back over a newer one.
    if (accepted === before || state.rev >= app.state.rev) accept(state);
  } catch { return false; }
  if (!app.online) { app.online = true; tell(); }
  return true;
}

export const preview = (action, args) => call(`/api/preview/${action}`, { args });

/** Makes a change, as long as the fridge is still at `rev`. */
export async function act(action, args, rev) {
  const result = await call(`/api/act/${action}`, { args, rev });
  accept(result);
  return result;
}

// ---------- staying up to date ----------

let events;
let retry;

function listen() {
  events?.close();
  events = new EventSource('/api/events');
  events.onmessage = event => { if (JSON.parse(event.data).rev !== app.state?.rev) load(); };
  events.onerror = () => { load(); }; // finds out whether it's a blip or the server is gone
}

function lost() {
  if (app.online) { app.online = false; tell(); }
  if (!readOnly) {
    clearTimeout(retry);
    retry = setTimeout(refresh, RETRY_MS);
  }
}

async function refresh() {
  if (await load()) listen();
}

export function start() {
  if (readOnly) {
    load();
    return;
  }
  refresh();
  addEventListener('online', refresh);
  addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  // A phone that was asleep may hold a dead connection and yesterday's dates.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden && app.online) load(); }, 60_000);
}
