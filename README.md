<img src="assets/icon.svg" width="64" height="64" alt="">

# Snack inventory

Your fridge, shown as an inventory of planned meals. It shows what you can cook, what's on the way and what to use first. Everything stays on this computer.

## Start and stop

You need Node 26. The first time, run `npm install` in this folder.

```sh
npm run host      # start in the background, and show the address for phones
npm run status    # check it, and show the address again
npm run stop
```

It keeps running after you close the terminal. After restarting the computer or WSL, run `npm run host` again.

## Set up phones (once)

On Windows with WSL, Windows has to let phones through:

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

## Use it from Claude Code

Open Claude Code in this folder. `.mcp.json` connects it to your fridge, so you can ask it to plan meals from recipe links. This works even when the app is stopped.
