import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classify, data } from '../src/exitlore.js';
import { garbage, json, random } from './helpers.js';

const { vectors } = json('vectors/vectors.json');
const root = fileURLToPath(new URL('..', import.meta.url));

test(`all ${vectors.length} vectors`, () => {
  for (const { command, exit, options, expect } of vectors) {
    const { program, class: cls, reason } = classify(command, exit, options);
    assert.deepEqual({ program, class: cls, reason }, expect, `${command} [${exit}] ${JSON.stringify(options)}`);
  }
});

test('never harmless', () => {
  for (const { command, exits } of json('vectors/never-harmless.json').cases) {
    for (const exit of exits) {
      for (const shell of ['bash', 'zsh', 'dash']) {
        assert.notEqual(classify(command, exit, { shell }).class, 'answer', `${command} [${exit}] ${shell}`);
      }
    }
  }
  for (const name of data.toolByName.keys()) {
    for (let exit = 124; exit < 256; exit++) assert.notEqual(classify(`${name} x`, exit).class, 'answer');
  }
});

test('bad input gives unknown', () => {
  for (const command of [undefined, null, 5, {}, []]) assert.equal(classify(command, 1).reason, 'invalid-input');
  for (const exit of [undefined, null, '1', 1.5, NaN, -1, 256]) assert.equal(classify('grep x f', exit).reason, 'invalid-input');
  for (const options of [undefined, null, 5, 'x', { shell: 5 }, { shell: null }]) assert.equal(classify('grep x f', 1, options).class, 'answer');
  assert.equal(classify('('.repeat(5000), 1).class, 'unknown');
  assert.equal(classify('$('.repeat(5000), 1).class, 'unknown');
  assert.equal(classify('"'.repeat(5001), 1).class, 'unknown');
});

test('long commands stay fast and have a limit', () => {
  const start = Date.now();
  for (const piece of ['true || ', 'x && ', 'x; ', 'x | ', '! x || ', '((1)) || ', '$(', '((', '(( $( ', '${x:-', '"$(']) {
    classify(`${piece.repeat(Math.floor(60000 / piece.length))}grep x f`, 1);
  }
  assert.ok(Date.now() - start < 20000, `${Date.now() - start} ms`);
  assert.equal(classify(`grep x ${'f'.repeat(65536)}`, 1).reason, 'too-long');
  assert.equal(classify(`grep x ${'\u00e9'.repeat(32765)}`, 1).reason, 'too-long');
});

test('random text never breaks the classifier', () => {
  const rng = random(1);
  const known = (c) => data.toolByName.has(c.program);
  for (let i = 0; i < 20000; i++) {
    const command = garbage(rng);
    const result = classify(command, rng.pick([1, 1, 1, 2, 5, 127, 137]), { shell: rng.pick(['bash', 'zsh', 'dash']) });
    assert.notEqual(result.reason, 'internal-error', JSON.stringify([command, result.meaning]));
    if (result.class === 'answer') assert.ok(result.candidates.length > 0 && result.candidates.every(known), JSON.stringify(command));
  }
});

test('an unknown last program is never an answer', () => {
  const answers = vectors.filter((v) => v.expect.class === 'answer' && !/#|EOF/.test(v.command));
  assert.ok(answers.length > 50);
  for (const { command, exit, options } of answers) {
    for (const tail of [' ; mystery', ' | mystery', ' && mystery', ' || mystery', '\nmystery x', ' ; ( mystery )', ' ; bash -c mystery', ' ; sudo mystery']) {
      assert.notEqual(classify(command + tail, exit, options).class, 'answer', command + tail);
    }
  }
});

test('the Python port gives the same results', () => {
  const rng = random(2);
  const inputs = vectors.map((v) => [v.command, v.exit, v.options]);
  for (let i = 0; i < 8000; i++) {
    const options = { shell: rng.pick(['bash', 'zsh', 'dash']), pipefail: rng.int(2) === 1, errexit: rng.int(2) === 1, nounset: rng.int(2) === 1 };
    if (i % 4 === 0) inputs.push([`${'${x:-'.repeat(i / 4)}a${'}'.repeat(i / 4)}`.slice(0, 9000), 1, {}]);
    inputs.push([garbage(rng), rng.pick([1, 1, 1, 2, 4, 126, 137]), options]);
  }
  const script = 'import json,sys\nfrom exitlore import classify\nprint(json.dumps([classify(c, e, **o) for c, e, o in json.load(sys.stdin)]))';
  const run = spawnSync('python3', ['-c', script], {
    input: JSON.stringify(inputs), encoding: 'utf8', env: { ...process.env, PYTHONPATH: `${root}python` }, maxBuffer: 1 << 28,
  });
  assert.equal(run.status, 0, run.stderr);
  JSON.parse(run.stdout).forEach((python, i) => assert.deepEqual(python, classify(...inputs[i]), JSON.stringify(inputs[i])));
});

test('command line', () => {
  const cli = (...args) => spawnSync(process.execPath, [`${root}bin/exitlore.js`, ...args], { encoding: 'utf8' });
  assert.match(cli('explain', '--exit', '1', '--', 'git diff --quiet').stdout, /^answer: git, exit 1/);
  assert.equal(JSON.parse(cli('explain', '--exit', '2', '--json', '--', 'grep x f').stdout).class, 'error');
  assert.match(cli('list').stdout, /grep-no-match/);
  assert.equal(cli('explain', '--', 'grep x f').status, 2);
  for (const code of ['256', '999', '-1', 'x', '1.5']) assert.equal(cli('explain', `--exit=${code}`, '--', 'grep x f').status, 2, code);
  assert.equal(cli('explain', '--exit', '1', '--', 'grep', 'x').status, 2);
  assert.equal(cli().status, 2);
});
