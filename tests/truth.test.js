// Runs the installed tools and compares the real code with the data.
// A missing tool is reported as skipped, never as passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, runCase } from '../scripts/truth.js';
import { classify } from '../src/exitlore.js';

for (const item of cases) {
  test(`${item.command} gives ${item.exit}`, (t) => {
    const seen = runCase(item);
    if (seen.skipped) return t.skip(seen.skipped);
    assert.equal(seen.status, item.exit, seen.output);
    const result = classify(item.command, item.exit);
    assert.ok(result.candidates.some((c) => c.rule === item.rule), `${item.rule} is not a candidate: ${JSON.stringify(result.candidates)}`);
  });
}
