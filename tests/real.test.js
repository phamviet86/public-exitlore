// Runs real grep, diff and test inside random shapes. These tools write to
// standard error when something is wrong and are silent when the answer is just
// "no", so a result of `answer` together with a message there is a hidden error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from '../src/exitlore.js';
import { random } from './helpers.js';

const CORES = ['grep zz a', 'grep hi a', 'grep zz missing', "grep '\\(' a", 'grep hi "$unset" a', 'grep zz *.none', 'grep zz ~nobodyhere', 'grep =zz a',
  'diff a b >/dev/null', 'diff a missing', 'test -f missing', 'test 1 -eq x', '[ 1 = 2 ]', '[ 1 = 2', '[ 1 == 2 ]', '[ $unset = 1 ]', '[ -f a ]',
  'cmp -s a b', 'cmp a missing', '/usr/bin/grep zz a', 'grep zz $((1/zero)) a', 'grep zz ${unset?no} a', 'grep zz ${unset:-a}', 'grep zz ${un!set}', 'cd missing', 'no-such-program', './a',
  // From an independent review: constructs that fail with 1 by themselves.
  'grep hi ${!unset}', 'grep hi ${1:=x}', "test -v 'a[1/0]'", '[[ -- == -- && 1/0 -eq 3 ]]', '[[ -f missing ]]', '[ "$unset" = 1 ]', 'builtin grep hi a',
  "grep hi 'a'", 'grep "hi$" a', 'grep -c zz a', 'test ! -f a', 'which no-such-program', 'command -v no-such-program', 'x=$(grep zz a)', 'x=$(grep zz a)${v:-$(cd missing)}', 'UID=$(grep zz a)'];
// Put around the tool itself.
const WRAPPERS = [(c) => `env A=1 ${c}`, (c) => `timeout 60 ${c}`, (c) => `nice -n 1 ${c}`, (c) => `command ${c}`, (c) => `exec ${c}`,
  (c) => `env --bad ${c}`, (c) => `timeout bad ${c}`, (c) => `python3 -m no_such_module ${c}`];
const REDIRECTS = [(c) => `${c} < missing`, (c) => `${c} > /no/such/x`, (c) => `${c} </dev/null`, (c) => `${c} 2>&1 1>&2`, (c) => `${c} <<< hi`, (c) => `${c} 9>&- <&9`, (c) => `${c} 0<&- </dev/stdin`, (c) => `${c} &>/dev/null`,
  (c) => `${c} {UID}>/dev/null`,
  (c) => `${c} <<E\nhi\nE\n`];
// Put around a whole command. Nothing here may print a message and go on.
const SHAPES = [(c) => `( ${c}\n)`, (c) => `{ ${c}\n}`, (c) => `for i in 1 2; do ${c}\ndone`, (c) => `if true; then ${c}\nfi`, (c) => `true && { ${c}\n}`,
  (c) => `cd . && { ${c}\n}`, (c) => `cd missing && { ${c}\n}`, (c) => `false || { ${c}\n}`, (c) => `true; ${c}`, (c) => `echo hi | { ${c}\n}`,
  (c) => `! { ${c}\n}`, (c) => `x=$( ${c}\n)`, (c) => `set -u; ${c}`, (c) => `set -e; ${c}`, (c) => `case a in a) ${c}\n;; esac`,
  (c) => `command set -e; cd missing; ${c}`, (c) => `builtin set -o pipefail; cd missing | ${c}`, (c) => `command eval 'cd missing || exit 1'; ${c}`,
  (c) => `readonly x; x=$( ${c}\n)`, (c) => `case x in $((1/0))) ${c}\n;; esac`, (c) => `for UID in 1; do ${c}\ndone`, (c) => `printf -v 'a[1/0]' x; ${c}`,
  (c) => `f() { ${c}\n}; f`, (c) => (c.includes("'") ? c : `bash -c '${c}'`), (c) => (c.includes("'") ? c : `sh -c '${c}'`)];

for (const shell of ['bash', 'dash', 'zsh']) {
  test(`real tools in ${shell}: no hidden error`, (t) => {
    const binary = spawnSync('bash', ['-c', `command -v ${shell}`], { encoding: 'utf8' }).stdout.trim();
    if (!binary) return t.skip(`${shell} is not installed`);
    const folder = mkdtempSync(join(tmpdir(), 'exitlore-real-'));
    try {
      writeFileSync(join(folder, 'a'), 'hi\n');
      writeFileSync(join(folder, 'b'), 'ho\n');
      const rng = random(Number(process.env.EXITLORE_SEED ?? 3));
      const count = { answer: 0, finding: 0, error: 0, unknown: 0 };
      for (let i = 0; i < 900; i++) {
        let command = rng.pick(CORES);
        if (rng.int(4) === 0) command = rng.pick(WRAPPERS)(command);
        if (rng.int(4) === 0) command = rng.pick(REDIRECTS)(command);
        if (rng.int(6) === 0) command = `! ${command}`;
        for (let n = rng.int(3); n > 0; n--) command = rng.pick(SHAPES)(command);
        const run = spawnSync(binary, shell === 'zsh' ? ['-f', '-c', command] : ['-c', command], {
          cwd: folder, input: '', encoding: 'utf8', env: { PATH: '/usr/local/bin:/usr/bin:/bin', LC_ALL: 'C', zero: '0' },
        });
        assert.equal(run.error, undefined);
        if (!run.status) continue;
        const result = classify(command, run.status, { shell });
        count[result.class]++;
        const label = `${JSON.stringify(command)} gave ${run.status} (${result.program}, ${result.reason}): ${run.stderr}`;
        if (result.class === 'answer') assert.equal(run.stderr, '', label);
      }
      t.diagnostic(JSON.stringify(count));
      assert.ok(count.answer > 50 && count.error > 50, JSON.stringify(count));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}
