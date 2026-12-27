import test from 'node:test';
import assert from 'node:assert/strict';
import { json, toolFiles, validate } from './helpers.js';
import { spawnSync } from 'node:child_process';
import { cases, installed } from '../scripts/truth.js';

const tools = toolFiles.map((file) => [file, json(file)]);
const wrappers = json('data/wrappers.json').wrappers;
const shell = json('data/shell.json');
const allRules = [...tools.flatMap(([, t]) => t.rules), ...wrappers.flatMap((w) => w.rules), ...shell.codes, shell.signals];

test('data files match their schemas', () => {
  for (const [file, tool] of tools) assert.deepEqual(validate(json('schema/tool.schema.json'), tool), [], file);
  for (const name of ['shell', 'wrappers', 'verified']) assert.deepEqual(validate(json(`schema/${name}.schema.json`), json(`data/${name}.json`)), [], name);
  assert.deepEqual(validate(json('schema/vectors.schema.json'), json('vectors/vectors.json')), []);
});

test('the schema check notices mistakes', () => {
  const schema = json('schema/tool.schema.json');
  const broken = (change) => {
    const copy = structuredClone(tools[0][1]);
    change(copy);
    return validate(schema, copy).length > 0;
  };
  assert.ok(broken((t) => { t.rules[0].class = 'harmless'; }));
  assert.ok(broken((t) => { delete t.rules[0].evidence; }));
  assert.ok(broken((t) => { t.rules[0].exit = [300]; }));
  assert.ok(broken((t) => { t.surprise = 1; }));
});

test('names and rule ids are unique', () => {
  const ids = allRules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  const names = tools.flatMap(([, t]) => t.commands);
  assert.equal(new Set(names).size, names.length);
});

test('every rule for an answer lists the flags that were checked', () => {
  const conditions = ['test-false', 'double-bracket-false']; // src/verified.js checks their arguments
  for (const rule of allRules.filter((r) => r.class === 'answer' && !conditions.includes(r.id))) assert.ok(rule.when?.only_flags, rule.id);
});

test('programs listed as external are not built into a shell', (t) => {
  const { external_programs: programs, external_tools: listed } = json('data/verified.json');
  for (const shell of ['bash', 'zsh', 'dash']) {
    if (!installed(shell)) t.diagnostic(`${shell} is not installed`);
    else {
      const script = 'for n in "$@"; do type "$n" 2>/dev/null | grep -E "builtin|reserved|keyword"; done; true';
      const run = spawnSync(shell, [...(shell === 'zsh' ? ['-f'] : []), '-c', script, shell, ...programs, ...listed], { encoding: 'utf8' });
      assert.equal(run.stdout, '', shell);
    }
  }
});

test('no rule calls 124 or above an answer', () => {
  for (const rule of allRules.filter((r) => r.class === 'answer')) {
    for (const code of rule.exit) assert.ok((typeof code === 'number' ? code : code.to) < 124, rule.id);
  }
});

test('recorded evidence and truth cases agree', () => {
  const ids = new Set(allRules.map((r) => r.id));
  for (const c of cases) assert.ok(ids.has(c.rule), `unknown rule ${c.rule}`);
  for (const rule of allRules) {
    const expected = cases.filter((c) => c.rule === rule.id).map((c) => [c.command, c.exit]);
    const recorded = (rule.evidence.runs ?? []).map((r) => [r.command, r.exit]);
    assert.deepEqual(recorded, expected, rule.id);
  }
});
