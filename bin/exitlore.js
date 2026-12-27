#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { classify, data } from '../src/exitlore.js';

const USAGE = `Usage:
  exitlore explain --exit <code> [options] -- '<command>'
  exitlore list [--json]

Options for explain:
  --shell <name>   shell that ran the command (default: bash)
  --pipefail       the shell had "set -o pipefail"
  --errexit        the shell had "set -e"
  --nounset        the shell had "set -u"
  --json           print the full result as JSON

Give the command as one quoted string. exitlore never runs it.
exitlore ends with 0 when it printed a result, also for "unknown",
and with 2 when it was called incorrectly.`;

const codes = (list) => list.map((c) => (typeof c === 'number' ? c : `${c.from}-${c.to}`)).join(',');

function explain(args) {
  const flag = { type: 'boolean', default: false };
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { exit: { type: 'string' }, shell: { type: 'string' }, pipefail: flag, errexit: flag, nounset: flag, json: flag },
  });
  if (!/^[0-9]{1,3}$/.test(values.exit ?? '') || Number(values.exit) > 255) throw new Error('--exit needs a number from 0 to 255');
  if (positionals.length !== 1) throw new Error('give the command as one quoted string after "--"');
  const result = classify(positionals[0], Number(values.exit), values);
  if (values.json) return console.log(JSON.stringify(result, null, 2));
  console.log(`${result.class}: ${result.program ?? '(no single program)'}, exit ${result.exit} (${result.reason})`);
  console.log(`  ${result.meaning}`);
  if (result.next) console.log(`  Next: ${result.next}`);
  if (result.docs) console.log(`  Docs: ${result.docs}`);
}

function list(args) {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean', default: false } } });
  if (values.json) return console.log(JSON.stringify(data.tools, null, 2));
  for (const tool of data.tools) {
    console.log(`${tool.commands.join(', ')}: ${tool.summary}`);
    for (const rule of tool.rules) {
      console.log(`  ${codes(rule.exit).padEnd(7)} ${rule.class.padEnd(8)} ${rule.id} [${rule.evidence.method}]`);
    }
  }
}

const [action, ...rest] = process.argv.slice(2);
try {
  if (action === 'explain') explain(rest);
  else if (action === 'list') list(rest);
  else if (action === '--help' || action === '-h' || action === 'help') console.log(USAGE);
  else throw new Error(action ? `unknown command "${action}"` : 'a command is missing');
} catch (error) {
  console.error(`exitlore: ${error.message}\n\n${USAGE}`);
  process.exitCode = 2;
}
