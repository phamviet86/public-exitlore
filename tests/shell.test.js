// Runs random compound commands in real shells. Every stub program pNN ends
// with code NN, so the real code tells which program was responsible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from '../src/exitlore.js';
import { random } from './helpers.js';

const CODES = Array.from({ length: 30 }, (_, i) => 11 + i);

function generate(rng, depth) {
  const sub = () => generate(rng, depth - 1);
  const stub = () => `p${rng.pick(CODES)}`;
  if (depth <= 0) return rng.pick([stub, stub, stub, () => 'true', () => `ok ${stub()}`])();
  return rng.pick([
    stub,
    () => `${rng.pick(['env A=1', 'nice -n 1', 'timeout 60', 'command', 'nohup', 'A=1', 'env -u B', 'time'])} ${stub()}`,
    () => `${sub()} && ${sub()}`,
    () => `${sub()} || ${sub()}`,
    () => `${sub()}; ${sub()}`,
    () => `${sub()}\n${sub()}`,
    () => `{ ${sub()} ; } | { ${sub()} ; }`,
    () => `( ${sub()} )`,
    () => `{ ${sub()} ; }`,
    () => `! ( ${sub()} )`,
    () => `! ${stub()}`,
    () => `if ${sub()}; then ${sub()}; else ${sub()}; fi`,
    () => `if ${sub()}; then ${sub()}; elif ${sub()}; then ${sub()}; fi`,
    () => `for i in 1 2; do ${sub()}; done`,
    () => `while true; do ${sub()}; break; done`,
    () => `until false; do ${sub()} || break; ${sub()}; break; done`,
    () => `case x in y) ${sub()};; *) ${sub()};; esac`,
    () => `v=$( ${sub()} )`,
    () => `ok "$( ${sub()} )"`,
    () => `exit ${rng.pick([0, 51, 52])}`,
    () => `(exit ${rng.pick([51, 52])})`,
    () => `set -e; ${sub()}`,
    () => `set -o pipefail; ${sub()}`,
    () => `f() { ${sub()}; }; ${stub()}`,
    () => `${stub()} > /no/such/dir/x`,
    () => `${stub()} 2>&1 >/dev/null`,
    () => `ok \${missing?}; ${sub()}`,
    () => `ok $((1/0)); ${sub()}`,
    () => `exec ${stub()}; ${sub()}`,
    () => `trap 'exit 51' EXIT; ${sub()}`,
    () => `eval '${stub()}'; ${sub()}`,
    () => `cat <<E | ${stub()}\n)\nE\n${sub()}`,
  ])();
}

for (const shell of ['bash', 'dash', 'zsh']) {
  test(`random compound commands in ${shell}`, (t) => {
    const binary = spawnSync('bash', ['-c', `command -v ${shell}`], { encoding: 'utf8' }).stdout.trim();
    if (!binary) return t.skip(`${shell} is not installed`);
    const folder = mkdtempSync(join(tmpdir(), 'exitlore-shell-'));
    try {
      for (const code of CODES) writeFileSync(join(folder, `p${code}`), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
      writeFileSync(join(folder, 'ok'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const rng = random(Number(process.env.EXITLORE_SEED ?? 7));
      let checked = 0;
      let decided = 0;
      for (let i = 0; i < 700; i++) {
        const command = generate(rng, 1 + rng.int(3));
        const args = shell === 'zsh' ? ['-f', '-c', command] : ['-c', command];
        const run = spawnSync(binary, args, { cwd: folder, input: '', env: { PATH: `${folder}:/usr/bin:/bin`, LC_ALL: 'C' }, encoding: 'utf8' });
        assert.equal(run.error, undefined);
        const exit = run.status;
        if (!exit) continue;
        const result = classify(command, exit, { shell });
        const label = `${JSON.stringify(command)} gave ${exit}: ${JSON.stringify(result.candidates.map((c) => [c.program, c.reason]))} ${run.stderr}`;
        assert.notEqual(result.reason, 'parse-error', label);
        assert.notEqual(result.class, 'answer', label);
        checked++;
        if (CODES.includes(exit)) {
          const possible = result.candidates.some((c) => c.program === `p${exit}` || ['shell-state', 'function'].includes(c.reason) || (shell === 'zsh' && c.reason === 'expansion'));
          assert.ok(possible, label);
          if (result.reason === 'unknown-program' && result.program?.startsWith('p')) {
            assert.equal(result.program, `p${exit}`, label);
            decided++;
          }
        } else assert.ok(result.candidates.length > 0, label);
      }
      t.diagnostic(`${checked} non-zero codes checked, ${decided} decided for one program`);
      assert.ok(checked > 200 && decided > 50, `only ${checked} checked, ${decided} decided`);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}
