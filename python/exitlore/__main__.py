"""Command line: python -m exitlore explain --exit 1 -- 'git diff --quiet'"""

import argparse
import json
import sys

from .classify import classify


def main():
    parser = argparse.ArgumentParser(prog="exitlore")
    commands = parser.add_subparsers(dest="action", required=True)
    explain = commands.add_parser("explain", help="explain one exit code")
    explain.add_argument("--exit", type=int, required=True, dest="code")
    explain.add_argument("--shell", default="bash")
    for name in ("pipefail", "errexit", "nounset", "json"):
        explain.add_argument(f"--{name}", action="store_true")
    explain.add_argument("command", help="the whole command as one quoted string")
    args = parser.parse_args()
    if not 0 <= args.code <= 255:
        parser.error("--exit needs a number from 0 to 255")
    result = classify(args.command, args.code, args.shell, args.pipefail, args.errexit, args.nounset)
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0
    print(f"{result['class']}: {result['program'] or '(no single program)'}, exit {result['exit']} ({result['reason']})")
    print(f"  {result['meaning']}")
    if result["next"]:
        print(f"  Next: {result['next']}")
    if result["docs"]:
        print(f"  Docs: {result['docs']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
