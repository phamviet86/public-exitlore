---
name: exitlore
description: Explains what a non-zero exit code means before you retry or investigate. Use when a shell command "failed" and the output does not say why, for example exit 1 from grep, diff, git diff --quiet, jq -e, pgrep, test or which, or an unfamiliar code from a linter, test runner, curl, xargs or timeout.
---

# Explain an exit code

1. Run exitlore with the exact command string and code. It does not run the command.

   ```sh
   exitlore explain --exit 1 --json -- 'git diff --quiet'
   ```

   If `exitlore` is not on PATH, use `node <clone>/bin/exitlore.js`, or in
   `<clone>/python` use `python3 -m exitlore`. Add `--shell zsh`, `--pipefail`,
   `--errexit` or `--nounset` when they apply.

2. Act on `class`:

   | Class | Do this |
   | --- | --- |
   | `answer` | Take the code as the result of the question. Do not retry the same command. |
   | `finding` | The tool worked and found problems. Read them and report them. Never drop them. |
   | `error` | The command did not do its job. Read the output and fix the cause in `next`. |
   | `unknown` | Treat it as a possible error. Read the output. This is common for compound commands. With `ambiguous` or `unverified`, look at `candidates` or run the steps separately. |

3. When a message on standard error contradicts the class, believe the message.

An `answer` can still matter: `test -f config.json` with exit 1 means that the file
is missing. Say so when the task depends on it.

## Without the tool

- 1 is usually an ordinary answer for `grep`, `rg`, `diff`, `cmp`, `test`, `pgrep`,
  `git diff --quiet`, `git grep` and `jq -e`. Check standard error first for the last
  two. 2 is an error for the first five.
- In `a && b`, the code may come from `a`. In `a | b` it comes from `b`, unless
  `pipefail` is set.
- A failed redirection such as `grep x < missing` also gives 1 in bash.
- 124 is a `timeout`, 126 not executable, 127 not found. 128 from git is a fatal
  error. 128+n is usually signal n, for example 137 for SIGKILL.
