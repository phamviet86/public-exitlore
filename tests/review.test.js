// Commands from an independent review, and a few found while fixing them. Each one
// fails, and an earlier version of exitlore called the code an answer. They run in real bash here, to show that
// the failure is real. The same commands are in vectors/vectors.json, so the
// Python port is checked with them too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from '../src/exitlore.js';
import { installed } from '../scripts/truth.js';
import { json } from './helpers.js';

const { cases } = json('tests/review-cases.json');
const { vectors } = json('vectors/vectors.json');

for (const { command, needs, setup, silent } of cases) {
  test(`fails, and is not an answer: ${JSON.stringify(command)}`, (t) => {
    const vector = vectors.find((v) => v.command === command && v.exit === 1);
    assert.ok(vector, 'the command is missing in vectors/vectors.json');
    assert.notEqual(vector.expect.class, 'answer');
    for (const shell of ['bash', 'zsh', 'dash', 'sh']) assert.notEqual(classify(command, 1, { shell }).class, 'answer', shell);
    const missing = needs.find((program) => !installed(program));
    if (missing) return t.skip(`${missing} is not installed`);
    const cwd = mkdtempSync(join(tmpdir(), 'exitlore-review-'));
    try {
      const environment = { PATH: process.env.PATH, LC_ALL: 'C', HOME: cwd };
      const script = setup ? `${setup}\n` : '';
      if (script) assert.equal(spawnSync('bash', ['-c', script], { cwd, env: environment }).status, 0);
      const run = spawnSync('bash', ['-c', command], { cwd, env: environment, encoding: 'utf8', input: 'root\n', timeout: 60000 });
      assert.equal(run.status, 1, run.stderr);
      if (!silent) assert.notEqual(run.stderr, '', 'no error message');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
