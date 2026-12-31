# Snack inventory spec

A fridge shown as an inventory of planned meals. One user, home use only. Everything runs on this computer: a SQLite file, a small web server for phones on the home Wi-Fi, and an MCP server for Claude Code. No accounts, no cloud services.

`docs/plan.html` has the mockups the user chose from. Where it disagrees with this file, this file wins.

## What the user chose

1. Home screen: inventory grid, like a Minecraft chest
2. Icons: 16×16 pixel art, drawn by the AI when it saves a recipe
3. Eating a meal: a warning screen lists what will be used up, then confirm or cancel
4. A batch is cooked first, then eaten in portions
5. New groceries wait under "On the way" until put away, which starts their dates
6. The app plans around the freezer
7. Spare ingredients live on a separate "Fridge details" page
8. The AI may add freely, but must preview and check with the user before removing anything
9. MCP runs locally through Claude Code
10. One user

## Rules for the code

- Node 26, ES modules, plain JavaScript. No build step, no web framework, no TypeScript.
- SQLite through the built-in `node:sqlite`. Database at `data/snacks.db`, overridden by `SNACKS_DB`. WAL mode and a busy timeout, because the web server and MCP server open the same file at once.
- **Tests and experiments must never touch `data/`.** Set `SNACKS_DB` to a temp path, and use a spare port.
- Dependencies are already in `package.json`. Don't add more without a strong reason.
- All rules live in `src/core/`. The web server and MCP server are thin wrappers that call it, so both behave the same.
- Tests use `node --test`, in `tests/*.test.js`. Test behaviour that matters; don't pad.
- Text shown to the user is plain and short. Say "good until", "put away", "throw out". Never show ids, "lot" or "reservation".

## Files and owners

| Path | Owner |
|---|---|
| `src/core/**`, `src/server.js`, `tests/core*.test.js`, `tests/server.test.js` | Core |
| `public/**`, `tests/ui.test.js` | UI |
| `src/mcp.js`, `.mcp.json`, `tests/mcp.test.js`, `.claude/skills/**` | MCP |
| `scripts/**`, `tests/host.test.js` | Hosting |

Stay in your own files. If you need a change elsewhere, make it only if it is a small, clear bug fix, commit it separately, and mention it in your final report.

## Data

Dates are local calendar days, `YYYY-MM-DD`. "Good until" is the last good day. Core takes an injectable clock so tests can set today.

- **recipes**: id, name, sourceUrl, servings (portions per batch), steps, icon, cookedDays (default 3), ingredients `[{ name, amount, unit, keeps? }]` for ONE batch
- **stock**: a quantity of one ingredient. id, name, amount, unit, place (`fridge` | `freezer` | `pantry`), state (`on_the_way` | `stocked`), goodUntil, dateSource (`usda` | `package` | `estimate`), and the days it keeps in each place
- **batches**: one row per batch. id, recipeId, state (`on_the_way` | `ready` | `cooked` | `thrown_out`)
- **reservations**: batchId, stockId, amount. Each batch owns its ingredients, so one meal can never use another's.
- **cooked**: portions left from one cooking. id, recipeId, portions, goodUntil
- **history**: id, at, who (`you` | `claude`), label, row-level before/after, undone

A spare is stocked amount minus everything reserved.

### How long food keeps

`src/core/shelf-life.js` holds a table of common ingredients (aim for 60 to 90) with days in fridge, freezer and pantry, and whether it is `freezeFirst` (raw meat, poultry, fish). Use the **cautious (short) end** of USDA FoodKeeper ranges, using the after-opening number where there is one. The official JSON blocks scripted downloads. Published copies to work from: https://bitflap.app/otto/tools/food-storage-times/ and https://thewholefork.com/how-long-does-every-food-last/. Don't invent numbers and call them USDA; mark anything not backed by a source as an estimate.

Known values: ground beef 1 day fridge, 90 freezer. Bacon 7 fridge, 30 freezer. Avocado 3. Iceberg lettuce 7. Leaf lettuce 3. Tomato 7 (pantry). Shredded cheese 30. Cheddar 21. Bread and buns 14 (pantry). Flour tortillas 90.

- Names match loosely: case, plurals, and words like "fresh", "shredded" or "thick-cut". "Ground beef" must not match "beef broth", nor "tomato" match "tomato paste".
- For an ingredient not in the table, the AI supplies `keeps: { place, days, freezerDays? }`, saved as an estimate. With neither, reject the recipe and name the ingredient, so the AI can fix it.
- A date from the package always wins.
- A batch is good until its shortest-lived ingredient. Frozen ingredients use their freezer date.
- `freezeFirst` ingredients default to the freezer when they'd keep 3 days or less in the fridge. The user can change the place when putting away.

## Actions

Every change goes through `store.act(name, args, { who, rev? })`. It runs in one transaction, writes one history entry with a readable label ("Cooked 1 Extra crispy burrito"), and returns the new state. `rev` is a number that goes up with every change, including undo and redo. If a caller passes a `rev` that isn't current, nothing changes and it throws a `stale` error. Errors have a `code` (`stale`, `not_found`, `invalid`) and a message the user can read.

| Action | Args | Effect |
|---|---|---|
| `saveRecipe` | recipe, `id` to update | Validates and stores. Editing a recipe doesn't change batches already planned. |
| `planBatches` | `{ items: [{ recipeId, batches }] }` | Reserves spares first, then adds the rest as on-the-way stock. Batches start `on_the_way`, or `ready` if spares covered everything. The result includes `shoppingList`. |
| `putAway` | `{ items?: [{ stockId, amount?, place?, goodUntil?, missing?, substitute? }] }` | Stocks what's on the way; items not listed arrived as planned. Extra amount becomes a spare. `missing` items stay on the way, and so do the batches that need them. `substitute: { name, keeps? }` swaps the ingredient. If less arrived than needed, fill whole batches first. |
| `cancelBatches` | `{ recipeId, count }` | Removes on-the-way batches and their unbought ingredients. |
| `thaw` | `{ recipeId }` | Moves one batch's frozen ingredients to the fridge. Good until today + 1 day to thaw + its fridge days. |
| `cook` | `{ recipeId }` | Uses the ready batch that spoils first, preferring a thawed one. Its ingredients leave the fridge, and `servings` cooked portions appear, good for `cookedDays`. |
| `eat` | `{ recipeId, count? }` | Removes cooked portions, oldest first. Defaults to one. |
| `useServings` | `{ recipeId, count, source: 'batch' \| 'spares' }` | Records servings already used. For a planned batch, uses its reserved ingredients proportionally, in cooking order. For spares, uses within-date ingredients, earliest date first. The preview shows the servings and ingredients left. |
| `throwOut` | `{ kind: 'batch' \| 'cooked' \| 'spare', recipeId?, stockId?, count? }` | Removes without eating. A thrown-out batch takes its ingredients with it. |
| `setSpare` | `{ stockId?, name, amount, unit, place?, goodUntil?, keeps? }` | Adds or corrects a spare. Can't go below what meals have reserved. |
| `undo`, `redo` | none | Reverse or repeat the last change, whoever made it. They work after a restart. A new change clears redo. |

`store.preview(name, args)` returns `{ title, usedUp: [{ name, amount, unit }], before, after, gives?, warnings: [] }` and changes nothing. Warnings cover past-date food and beef that is still frozen.

Amounts add up across common units (g/kg/oz/lb and tsp/tbsp/cup/ml/l). Units that can't be converted never merge silently.

Choices made while building Core:

- `act` returns the state below plus `label`, and `shoppingList` (`[{ name, amount, unit }]`), `recipeId` or `stockId` where they apply. `preview` also returns the `rev` it was based on, and takes `{ rev }` to refuse a stale one. `gives` is `{ portions, goodUntil }`.
- `saveRecipe` args are the recipe's own fields, plus `id` to update. An update may leave out fields that don't change.
- A recipe's `keeps` is used only for food the table doesn't have. Renaming a recipe or changing its icon, link or steps shows on planned batches; amounts, portions and `cookedDays` don't change.
- Planning never uses past-date spares.
- If only part of an item arrives, the rest stays on the way. Food that came for a batch still waiting is held for it, not shown as spare. `amount: 0` means missing.
- A `goodUntil` equal to the date the form was showing isn't treated as a package date, so changing only the place gets the right date.
- Cancelling takes the newest batches first. Food already put away for them becomes spare.
- `cook` prefers any batch with nothing frozen, then the one that spoils first. A grid slot's `ingredients` describe that batch, but its `goodUntil` and `limitedBy` are always the soonest across the stack, so nothing spoils unseen. `dates` lists every date in the stack.
- `onTheWay.held` is food that has arrived for a meal still waiting on something else. Screens show it with its date.
- Moving or thawing past-date food keeps its old date.
- `throwOut` removes the soonest dates first. `count` defaults to 1, or for a spare is an amount and defaults to all of it.
- `setSpare` `amount` is the spare part only, as `state.spares` shows it, so it can't cut into what meals have set aside. 0 removes the spare. With `stockId`, fields left out stay the same, and correcting anything but the amount of a shared pack gives the spare its own entry.

### State

`store.state()`, also returned by `GET /api/state`:

```jsonc
{
  "rev": 12, "today": "2026-12-29",
  "meals": [            // the home grid: soonest date first
    { "key": "batch:3", "kind": "batch", "recipeId": 3, "name": "Extra crispy burrito", "icon": ["16 strings"],
      "count": 3, "servings": 4, "goodUntil": "2027-01-01", "daysLeft": 3, "dates": [{ "goodUntil": "2027-01-01", "count": 3 }], "limitedBy": ["Avocado"], "estimated": false,
      "frozen": ["Ground beef"], "thawedCount": 0,
      "ingredients": [ { "name": "Ground beef", "amount": 1, "unit": "lb", "place": "freezer", "goodUntil": "2027-03-29", "limiting": false } ],  // of the batch that would be used next
      "sourceUrl": "https://…", "steps": "…" },
    { "key": "cooked:3", "kind": "cooked", "recipeId": 3, "name": "Extra crispy burrito", "icon": [], "count": 4, "goodUntil": "2027-01-01", "daysLeft": 3, "limitedBy": [], "ingredients": [] }
  ],
  "onTheWay": { "meals": [ { "recipeId": 5, "name": "Grilled cheese", "count": 2 } ],
                "items": [ { "stockId": 9, "name": "Bread", "amount": 8, "unit": "slices", "place": "pantry", "goodUntil": "2027-01-12", "dateSource": "usda", "neededFor": ["Grilled cheese"] } ],
                "held": [ { "name": "Cheddar", "amount": 8, "unit": "slices", "place": "fridge", "goodUntil": "2027-01-19", "daysLeft": 21, "dateSource": "usda", "neededFor": ["Grilled cheese"] } ] },
  "spares": [ { "stockId": 4, "name": "Bacon", "amount": 2, "unit": "slices", "place": "fridge", "goodUntil": "2027-01-05", "daysLeft": 7, "dateSource": "usda" } ],
  "recipes": [ { "id": 3, "name": "…", "servings": 4, "sourceUrl": "…", "icon": [] } ],
  "history": [ { "id": 12, "at": "ISO time", "who": "claude", "label": "Planned 3 Extra crispy burrito", "undone": false } ],  // newest first, last 50
  "canUndo": "Cooked 1 BLT",   // label or null
  "canRedo": null
}
```

### Icons

An array of 16 strings, each 16 characters. `.` is transparent. The palette is in `src/core/icons.js`, starting from `PAL` in `docs/plan.html` and extended to about 30 colours so any dish can be drawn. That file also has the burger, BLT, burrito and grilled cheese from the plan as examples, plus a plain bowl used when a recipe has no icon. The server serves the palette at `/api/palette`.

## Web server

`node src/server.js`, with `PORT` (default 4748) and `HOST` (default `0.0.0.0`). Built on `node:http`.

- `GET /` and static files from `public/`, with no path escapes
- `GET /api/state`, `GET /api/palette`, `GET /api/health` → `{ ok: true, app: "snack-inventory" }`
- `POST /api/preview/:action` and `POST /api/act/:action`, JSON body `{ args, rev }`. `rev` is required for `cook`, `eat`, `useServings`, `throwOut` and `cancelBatches`, so a double tap can't remove two. Stale → 409 with the fresh state. Errors are `{ error: { code, message }, state? }`.
- `GET /api/events`: server-sent events that send `{ rev }` when anything changes, including changes from the MCP process (poll `PRAGMA data_version` about once a second), so the phone updates by itself.
- There is no login by the user's choice. Still protect against other websites: accept POST only as `application/json`, reject a cross-site `Origin`, and reject `Host` values that aren't an IP address, `localhost`, a bare hostname or `*.local`.

## Screens

Phone first, and good on a laptop. Follow the mockups in `docs/plan.html` (slots, colours, fonts, light and dark), using the options the user chose.

- **Home** has the meal grid, “On the way,” fridge details, history, and saved recipes. Each saved recipe opens its ingredient list and shows how many complete batches its spares can cover. Cooked portions show in the grid as “Cooked …”.
- **Meal**: date and what limits it, ingredients with places and dates, recipe link, steps. Batch: **Cook one**, and **Start thawing** when something is frozen. Cooked: **Eat one**. **Throw out** is present but quieter.
- **Adjust servings left** shows how many servings and ingredients would remain. **Commit** saves the preview against the inventory revision it came from. For cooked servings, the ingredients were deducted when the batch was cooked.
- **Warning** (cook, eat, throw out) shows what will be used up, the count before and after, and relevant warnings. It uses `/api/preview`.
- **Put away**: each item with amount, place and date, all editable, plus "didn't come".
- **Fridge details**: spares by place; add, correct or throw out.
- **History**: who did what, undone entries marked, undo and redo.
- After each change, a short message with **Undo**. If the server can't be reached, say so and keep retrying.

## MCP

`src/mcp.js`, stdio, using `@modelcontextprotocol/sdk`. It opens the database directly, so it works even when the web server is off. Registered in `.mcp.json` as `snack-inventory`. Changes are recorded as `claude`.

Tools: `get_fridge`, `get_recipe`, `save_recipe`, `plan_batches`, `put_away`, `cancel_batches`, `thaw`, `cook_batch`, `eat_portion`, `throw_out`, `set_spare`, `undo`, `redo`.

`cook_batch`, `eat_portion`, `throw_out` and `cancel_batches` never act on the first call. That call returns the preview, a one-use `confirm_code` tied to the current `rev`, and an instruction to check with the user. Only a second call with the code makes the change. If anything changed in between, the code is refused and a new preview is needed.

Results are short readable text, with ids only where a later call needs them.

A project skill, `plan-meals`, covers the whole flow: read recipe links (and YouTube videos through the user's `youtube-transcript` skill), ask when amounts are missing instead of guessing, scale nothing silently, draw an icon, save, plan, and hand the shopping list to a grocery cart MCP if one is connected.

## Hosting on the home network

`npm run host` starts the server in the background and prints the address for phones. `npm run stop` and `npm run status` do what they say.

This computer runs WSL2 in NAT mode, so phones can't reach WSL directly. Windows forwards `localhost` to WSL, so a one-time Windows setup is enough and survives restarts:

- port proxy: Windows `0.0.0.0:4747` → `127.0.0.1:4748`
- firewall rule: inbound TCP 4747, **Private** networks only, remote address `LocalSubnet`

Phones use `http://<Windows Wi-Fi address>:4747`. The setup needs a Windows admin prompt that the user approves. On plain Linux or macOS, no forwarding is needed.
