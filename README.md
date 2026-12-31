<img src="assets/icon.svg" width="64" height="64" alt="">

# Snack inventory

Your fridge, shown as an inventory of planned meals. It shows what you can cook, what's on the way and what to use first. Everything stays on this computer.

## Start and stop

You need Node 26. The first time, run `npm install` in this folder.

With Python 3, run `python3 host.py` to start the app and print the computer and phone addresses. On the phone, join the same Wi-Fi and open the address shown for phones or scan its QR code. Use `python3 host.py status` to see the addresses again or `python3 host.py stop` to stop the app.

The npm commands work the same way.

```sh
npm run host      # start in the background, and show the address for phones
npm run status    # check it, and show the address again
npm run stop
```

It keeps running after you close the terminal. After restarting the computer or WSL, run `npm run host` again.

## Set up phones (once)

On Windows with WSL in NAT mode, Windows has to let phones through. Run `python3 host.py setup` from WSL or use the npm command.

```sh
npm run host -- setup
```

Windows asks for permission. Choose **Yes**. Then scan the QR code with a phone on the home Wi-Fi.

This forwards port 4747 on this PC to the app, and adds a firewall rule that allows it only from the local network, and only while Windows treats the network as Private. It stays in place after a restart.

To undo it:

```sh
npm run host -- setup --remove
```

On Linux, macOS or WSL's mirrored networking, there's nothing to set up here, though a firewall may still need to allow port 4748.

If a phone stops connecting, run `npm run status`. The router may have given this computer a new address.

## Who can open it

There's no login. Anyone on your home Wi-Fi can open the app and make changes.

## Your data

Everything is in `data/snacks.db`. To back it up, stop the app, close any Claude Code session that uses it, and copy the whole `data` folder somewhere safe. To restore, do the same and copy it back.

## GitHub Pages snapshot

With the local app running, export the current inventory using `node scripts/export-pages.js <new output directory>`. Publish the exported directory to the root of the `gh-pages` branch. The Pages site shows the inventory as of the export date. Local changes appear there after a new export and push.

## Use it from Claude Code

Open Claude Code in this folder. `.mcp.json` connects it to your fridge, so you can ask it to plan meals from recipe links. This works even when the app is stopped.
