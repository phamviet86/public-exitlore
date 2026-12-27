# Changelog

## Unreleased

- An `answer` now needs every part of the command to be on an allowlist. An
  independent review had found failing commands that were called an `answer`,
  although the project's own benchmark showed zero hidden errors.
- Rules for answers list the flags that were checked. `jq -e` 4 is `unknown`,
  because jq 1.6 and 1.7 use it differently.
- `bin/test` and other project paths are no longer read as the system tool.
- `git grep` 1 and `jq -e` 1 without `-n` or `-s` are `unknown`, because an error can
  give the same code. `grep -m`, `rg --max-depth` and `make -k` are not on the list of
  checked flags.
- 124 and 125 are no longer credited to a wrapper that runs a shell.
- The hook does not state an answer when the command printed something, and copies
  nothing from the command.
- Limits for length and nesting; long `||` chains no longer take quadratic time.
- Cases that depend on the version of `tsc`, `pytest` and `jq`.

## 0.1.0 - 2026-12-27

First version.

- Data for exit codes of common command-line tools, with evidence for each rule.
- Classifier in JavaScript and Python, driven by the same data.
- Command line with `explain` and `list`.
- Test vectors and a never-harmless list for other implementations.
- Hook example for Claude Code and a skill for agents.
