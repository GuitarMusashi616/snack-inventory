# Snack inventory

The user's fridge at home, shown as an inventory of planned meals. One user, home network only, no cloud. A small web server serves phones, and an MCP server (`snack-inventory`) serves Claude Code. Both are thin wrappers over `src/core/`, where all the rules live. `docs/SPEC.md` is the source of truth.

## Commands

- `npm test`: run the tests
- `npm run host`: start the app in the background and print the address for phones
- `npm run stop`, `npm run status`: stop it, or check it and print the address again

"Run it on the network" or "open it on my phone" means: run `npm run host`, then give the user the address it prints.

If it says phones need a one-time setup, that is `npm run host -- setup`. It opens a Windows admin prompt and changes the firewall, so **ask the user first**.

## Rules

- `data/` holds the user's real fridge. Never use it for tests or experiments, and never edit or delete it. Set `SNACKS_DB` to a file in a temp folder, and use a spare `PORT`.
- To plan meals or change food for the user, use the `snack-inventory` tools and the `plan-meals` skill, not SQL or scripts.
- Get the user's yes before anything that removes food. The tools give a preview and a code for this.
- Plain JavaScript on Node 26, with no build step. Don't add dependencies without a strong reason.
