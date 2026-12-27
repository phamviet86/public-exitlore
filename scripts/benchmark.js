// Compares simple name matching with exitlore on the vectors and writes BENCHMARK.md.
// With --check it only verifies that the file is up to date.
import { readFileSync, writeFileSync } from 'node:fs';
import { classify } from '../src/exitlore.js';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const vectors = read('vectors/vectors.json').vectors.filter((v) => v.exit > 0 && v.exit < 256);
const never = read('vectors/never-harmless.json').cases.flatMap((c) => c.exits.map((exit) => ({ command: c.command, exit })));

// A table of the size that a harness might keep by hand. Written for this comparison.
const NAMES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'find', 'diff', 'test', '[', 'git diff', 'git grep']);
const benign = (words) => NAMES.has(words[0]) || NAMES.has(words.slice(0, 2).join(' '));
const firstWord = (command, exit) => exit === 1 && benign(command.trim().split(/\s+/));
const lastSegment = (command, exit) => exit === 1 && benign(command.split(/&&|\|\||[;|\n]/).pop().trim().split(/\s+/));
const exitlore = (command, exit, options) => classify(command, exit, options).class === 'answer';

function count(isAnswer) {
  const result = { falseFailures: 0, error: 0, finding: 0, unknown: 0, never: 0 };
  for (const { command, exit, options, expect } of vectors) {
    const answer = isAnswer(command, exit, options);
    if (expect.class === 'answer' && !answer) result.falseFailures++;
    if (expect.class !== 'answer' && answer) result[expect.class]++;
  }
  for (const { command, exit } of never) if (isAnswer(command, exit, {})) result.never++;
  return result;
}

const rows = [['First word of the command', firstWord], ['First word after the last separator (semicolon, pipe, and, or)', lastSegment], ['exitlore', exitlore]];
const results = rows.map(([name, method]) => [name, count(method)]);
const answers = vectors.filter((v) => v.expect.class === 'answer').length;

const text = `# Benchmark

Written by \`node scripts/benchmark.js\`. Do not edit by hand.

**Read the zeros with care.** An earlier version of this file also showed zero hidden
errors for exitlore. An independent review then found real failures with code 1 that
exitlore called an answer, in both classifiers. \`tests/review-cases.json\` holds these
commands and a few found while fixing them. A second independent check found five more
holes, which are fixed too, so more may exist. The vectors were written
by this project and did not contain those cases. They do now, and the classifier accepts only constructs on an allowlist, but the zeros still show no more
than that the tests pass. They are not an independent score. The useful part is what
simple name matching gets wrong on the same commands.

- ${vectors.length} vectors with a non-zero code, of which ${answers} expect \`answer\`.
- ${never.length} pairs of command and code from \`vectors/never-harmless.json\`.

| Method | Ordinary answers shown as failures (of ${answers}) | Hidden errors | Hidden findings | Undecided shown as harmless | Never-harmless pairs called harmless (of ${never.length}) |
| --- | ---: | ---: | ---: | ---: | ---: |
${results.map(([name, r]) => `| ${name} | ${r.falseFailures} | ${r.error} | ${r.finding} | ${r.unknown} | ${r.never} |`).join('\n')}

The two simple methods treat exit 1 as harmless for \`${[...NAMES].join('`, `')}\` and
everything else as a failure. The table was written for this comparison. It is not
a copy of a product, and a real harness may do better or worse.

"Undecided shown as harmless" counts commands such as \`grep x f > out\`, where the
shell may have failed to open a file with the same code 1.
`;

const target = new URL('../BENCHMARK.md', import.meta.url);
const [, own] = results[2];
if (own.error + own.finding + own.unknown + own.never > 0) {
  console.error('exitlore hid an error', own);
  process.exitCode = 1;
} else if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== text) {
    console.error('BENCHMARK.md is out of date: run "node scripts/benchmark.js"');
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, text);
  console.log(text);
}
