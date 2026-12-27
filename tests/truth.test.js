// Runs the installed tools and compares the real code with the data.
// A missing tool is reported as skipped, never as passed. A case for another
// version is skipped too; its counterpart for the installed version then runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, installed, runCase, version } from '../scripts/truth.js';
import { classify } from '../src/exitlore.js';

for (const item of cases) {
  test(`${item.command} gives ${item.exit}`, (t) => {
    const seen = runCase(item);
    if (!seen.skipped) t.diagnostic(version(item.needs[0]));
    if (seen.skipped) return t.skip(seen.skipped);
    assert.equal(seen.status, item.exit, seen.output);
    const result = classify(item.command, item.exit);
    assert.ok(result.candidates.some((c) => c.rule === item.rule), `${item.rule} is not a candidate: ${JSON.stringify(result.candidates)}`);
  });
}

test('exactly one case applies to the installed version', () => {
  const groups = Map.groupBy(cases.filter((c) => c.version), (c) => c.command);
  for (const [command, group] of groups) {
    const program = group[0].needs[0];
    if (!installed(program)) continue;
    const found = version(program);
    assert.equal(group.filter((c) => new RegExp(c.version).test(found)).length, 1, `${command}: ${found}`);
  }
});
