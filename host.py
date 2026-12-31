#!/usr/bin/env python3
"""Start Snack Inventory and print its address for devices on the same Wi-Fi."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "command",
        choices=("start", "status", "stop", "setup"),
        default="start",
        nargs="?",
        help="start in the background (default), check status, stop, or set up Windows phone access",
    )
    parser.add_argument("--remove", action="store_true", help="undo the Windows setup")
    args = parser.parse_args()
    if args.remove and args.command != "setup":
        parser.error("--remove requires the setup command")

    node = shutil.which("node")
    if node is None:
        print("Node.js 26 is required. Install it, then run npm install here.", file=sys.stderr)
        return 1

    root = Path(__file__).resolve().parent
    command = [node, str(root / "scripts" / "host.js"), args.command]
    if args.remove:
        command.append("--remove")

    try:
        return subprocess.run(command, cwd=root, check=False).returncode
    except OSError as error:
        print(f"Could not launch Snack Inventory: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
