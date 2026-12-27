# exitlore

exitlore says what the exit code of a command means. It is for people who build
AI agent harnesses, for the agents themselves, and for scripts that run commands.

A code other than 0 is often shown as "command failed". For many commands that is
wrong: `grep` ends with 1 when nothing matches, and `git diff --quiet` ends with 1
when there are changes. The opposite mistake is worse: a table that calls too much
harmless hides real errors. exitlore holds the facts in JSON files, says how each
one was checked, and answers `unknown` when the command does not settle the matter.

```console
$ exitlore explain --exit 1 -- 'git diff --quiet'
answer: git, exit 1 (rule)
  There are differences.
  Next: Run the command without --quiet to see them.
  Docs: https://git-scm.com/docs/git-diff

$ exitlore explain --exit 1 -- 'cd /srv && grep -q x f'
unknown: (no single program), exit 1 (ambiguous)
  More than one command could have set the code: cd (error: The directory could not be entered.); grep (answer: No line was selected.)
  Next: Read the output to see which one it was, or run the steps separately.
```

exitlore never runs the command. It only reads the text.

## What is in the repository

| Path | Content |
| --- | --- |
| `data/tools/` | One JSON file per tool: 30 files with 113 rules |
| `data/wrappers.json` | Programs that run another program, such as `env`, `sudo` and `timeout` |
| `data/shell.json` | Codes that belong to the shell: 126, 127 and 128+n |
| `data/verified.json` | Programs, wrappers and variables that a command may contain when its code is called an answer |
| `schema/` | JSON Schema for the data and the vectors |
| `vectors/` | 341 test cases for any implementation, and a never-harmless list |
| `src/`, `bin/` | Classifier and command line in JavaScript (Node.js 22, no dependencies) |
| `python/exitlore/` | The same classifier in Python 3.10 or later (standard library) |
| `examples/claude-code/` | Hook that adds one line of context to a failed command |
| `skills/exitlore/` | Skill for agents without a hook |

Of the 113 tool rules, 97 were confirmed by running the tool. The other 16 come
from the documentation only. Each rule says which in its `evidence` field, with
the command, version and platform.

## Install

There is no npm or PyPI package yet. Clone the repository:

```sh
git clone https://github.com/phamviet86/public-exitlore.git
cd public-exitlore
node bin/exitlore.js explain --exit 1 -- 'grep -q x file'
npm link   # optional: puts "exitlore" on your PATH
```

## Classes

| Class | Meaning | Example |
| --- | --- | --- |
| `answer` | A normal negative result | `grep` 1, `diff` 1, `test` 1 |
| `finding` | The tool worked and reports problems that must stay visible | `pytest` 1, `eslint` 1 |
| `error` | The command did not do its job | `grep` 2, `curl` 7, 127, 137 |
| `unknown` | Not known, or the command does not settle it. This is the default | `cd x && grep y f` 1 |

Exit 0 gives the extra class `success`, without further explanation.

No class is a reason to hide output. An `answer` can still matter: when
`test -f config.json` ends with 1, the file is missing.

## Use it in code

```js
import { classify } from './src/exitlore.js';

const result = classify('/usr/bin/grep -c zzz /etc/hosts', 1, { shell: 'bash' });
result.class;      // 'answer'
result.program;    // 'grep'
result.reason;     // 'rule'
result.candidates; // every command that could have set the code
```

```python
# with python/ on PYTHONPATH
from exitlore import classify

classify("ls | grep zzz", 1, pipefail=True)["class"]  # 'unknown'
```

`answer` is given only for bash, dash, sh and zsh.

The options are `shell` (default `bash`), `pipefail`, `errexit` and `nounset`.
Give the real shell when you know it, because shells differ. Neither function
throws an exception. A command that cannot be parsed, or is longer than 64 KiB, gives
`unknown`.

### Command line

```text
exitlore explain --exit <code> [--shell <name>] [--pipefail] [--errexit] [--nounset] [--json] -- '<command>'
exitlore list [--json]
```

### Reasons

| Reason | Meaning |
| --- | --- |
| `rule` | A rule in the data matched; `rule` holds its id |
| `wrapper` | The code came from `timeout`, `env` or another wrapper |
| `shell-code`, `signal` | 126 or 127; 128+n |
| `negated` | The command after `!` succeeded |
| `agreement` | Several commands could have set the code, and all have the same class |
| `ambiguous` | Several commands could have set the code, and they differ |
| `unverified` | The code would be an `answer`, but the command contains something that is not on the allowlist |
| `no-rule`, `unknown-program` | The data does not cover this use, or this program |
| `redirection`, `expansion` | In `candidates`: the shell may have failed before the command ran |
| `parse-error`, `dynamic-command`, `function`, `script`, `background`, `explicit-exit`, `shell-state`, `wrapper-options`, `no-command`, `no-candidate`, `invalid-input`, `too-long` | Why nothing could be decided |

## Use only the data

Read `data/tools/*.json`. For a given program, take the first rule whose `when`
conditions and `exit` code match. The conditions are described in
`schema/tool.schema.json`. Your own classifier can check itself with
`vectors/vectors.json`; see [vectors/README.md](vectors/README.md).

## How it decides

exitlore parses the command and lists every part that could have set the code:

- `a | b` gives `b`, or any part with `pipefail`. `a; b` gives `b`, unless `set -e`
  is on or `a` can end the shell. `a && b` gives both. `a || b` gives `b`.
- `if`, `for`, `while`, `case`, `( )`, `{ }`, `!`, `x=$(…)` and `bash -c '…'` are followed.
- `env`, `sudo`, `nice`, `nohup`, `stdbuf`, `time`, `timeout`, `command`, `exec`,
  `busybox` and `python -m` are looked through to find the program. Their own codes count too: `sudo`
  uses 1 when it fails itself, so `sudo grep x f` with exit 1 is `unknown`.
- For an `answer`, a program must be a bare name or an absolute path in a system folder
  such as `/usr/bin` or `/usr/local/bin` (`system_directories` in `data/shell.json`).
  `bin/test` is often a script of the project, so it is never read as `test`. Tools
  without an `answer` rule, such as `eslint`, also count in any `bin`, `sbin`, `.bin` or
  `gnubin` folder.
- A redirection to or from a file can fail with 1 before the command starts, so
  `grep x f > out` with exit 1 is `unknown`. `/dev/null` and `2>&1` are fine.

If all of these parts have the same class, that is the result. If not, it is `unknown`.

An `answer` must pass one more check. A second, small reader goes through the whole
command text and accepts only what is on an allowlist: known programs, a few built-in
commands, plain parameters such as `"$file"`, simple conditions, `x=$(…)` with a
lower-case name, and redirections to `/dev/null`, `2>&1` and `1>&2`. Each rule for an
answer also lists the flags that were checked. Anything else gives `unknown`, for
example here-documents, `case`, `eval`, `export`, `&`, comments, `$(…)` inside an
argument, or an unlisted program before the last one. Many commands that are in fact
harmless are therefore `unknown`, also `grep -q x f && echo yes`, because `echo` can
fail when its output cannot be written.

### What an independent review found

The first version followed bash in more detail and had no such check. Its own
benchmark showed zero hidden errors. An independent review then found commands that
fail with 1 and that both classifiers called an `answer`: among them
`git diff --quiet absent /dev/null`, `grep x f 9>&- <&9`, `grep ${!missing}`,
`pgrep -F /dev/null` and `command set -e; cd absent; grep x f`. The cause was the
approach: it listed what can go wrong, and the list was incomplete. The allowlist
replaces it. The commands are now vectors, and `tests/review.test.js` runs them in
real bash. A second independent check then found five more, in tool rules and in how program paths
were read. They are fixed too, so more may exist. Please report one
if you find it.

The price is coverage. On a reviewer's list of 180 everyday commands, the allowlist
turned about 30% of the answers into `unknown` (from 123 to 86, counted before the
last five fixes).

## Limits

- 128+n is only a guess at signal n. A program can choose the same number: git uses
  128 for a fatal error and 129 for wrong usage. `terraform` without a subcommand
  returns 127, although it was found.
- Aliases, functions and variables from outside the command string are not visible.
  If `grep` is an alias for something else, the result is about the real `grep`.
- The result is about the program that set the code. In `cat missing | grep x`, `cat`
  fails, but the code 1 comes from `grep`, which got no input. The same holds for
  `$(...)` in an argument. Always read standard error as well.
- `x=$(grep y f)` is read as the result of `grep`. If the shell started with a
  read-only `x`, the assignment itself fails with 1, and exitlore does not notice.
- Errors of earlier steps joined with `;` or a newline are not seen. In
  `cd absent; grep x f`, the result is about `grep`, although `cd` failed.
- The allowlist protects only the class `answer`. A `finding` or an `error` can still
  name the wrong program, for example after `command set -e`.
- `answer` relies on the GNU versions of `env`, `nice`, `nohup`, `stdbuf` and
  `timeout`, which report their own failures with 125. Other versions can use 1.
- `timeout` 124 and the 125 of a wrapper are read as the code of the wrapper, unless
  it runs a shell or has `--preserve-status`. A program can return the same number.
- PowerShell and cmd.exe are not covered. zsh is parsed as far as its syntax agrees
  with bash; the rest gives `unknown`.
- The checks ran on one Linux system. macOS and BSD notes come from documentation.
- Options in the environment, such as `PYTEST_ADDOPTS`, and plugins can change codes.

See [BENCHMARK.md](BENCHMARK.md) for a comparison with simple name matching.

## Tests

```sh
npm test
```

The tests run every vector in both classifiers, compare both on random text, run the
real tools in temporary folders (missing tools are reported as skipped), and run
random compound commands in bash, dash and zsh. One of these checks that the program
blamed is the one that set the code. The other runs real `grep`, `diff`, `cmp` and
`test`, and fails when an `answer` comes together with an error message. The commands
from the independent review run in real bash too.

## Why this exists

- [claude-code #119972](https://github.com/anthropics/claude-code/issues/119972): exit 1 of
  `grep` counts as a failure when it is written as `/usr/bin/grep`, `command grep`,
  in a loop or in a subshell.
- [claude-code #64346](https://github.com/anthropics/claude-code/issues/64346): one `grep`
  without a match cancelled 26 parallel calls.
- [pi #3051](https://github.com/earendil-works/pi/issues/3051): `grep` and `diff` exit 1
  stored as errors.
- [hermes-agent #5144](https://github.com/NousResearch/hermes-agent/pull/5144) added a table
  with notes for curl 6, 7, 22 and 28 and git 1.
  [#49019](https://github.com/NousResearch/hermes-agent/pull/49019), open when read in
  December 2026, proposes to remove them, because they are real failures.

## Prior art

- [dsh-benign-exit](https://github.com/Eric-s-dev/dsh-benign-exit) (MIT) explains harmless
  codes inside one harness. It accepts only single, simple commands and says clearly
  what it leaves out. exitlore covers compound commands, findings and errors, and is
  not tied to a harness.
- [programmes.net/exit](https://programmes.net/exit) is a good reference for people, with
  shell, signal, sysexits and tool codes.
- [staticdata.dev](https://staticdata.dev/datasets/exit-codes/) offers general exit codes
  (POSIX, bash, sysexits) as JSON, CSV and TypeScript, without codes per command.
- [CLI Agent Spec](https://cli-agent-spec.github.io/schemas/exit-code-entry/) defines how a
  new tool can declare its own codes. exitlore describes tools that already exist.
- Several agents keep a small table in their own code, for example
  [CowAgent](https://github.com/zhayujie/CowAgent/blob/master/agent/tools/bash/exit_codes.py).

The entries here were written from each tool's documentation and from running it.
No table was copied from these projects.

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md) to add a tool. MIT licence, see [LICENSE](LICENSE).
