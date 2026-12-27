// Runs the commands in tests/truth-cases.json with the installed tools.
// With --record, writes what was seen into the evidence fields of data/.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const cases = JSON.parse(readFileSync(join(root, 'tests/truth-cases.json'), 'utf8')).cases;

const environment = {
  ...process.env,
  LC_ALL: 'C',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_EDITOR: 'true',
  GOFLAGS: '-mod=mod',
  NO_COLOR: '1',
  CHECKPOINT_DISABLE: '1',
};
delete environment.BASH_ENV;

export const installed = (program) =>
  spawnSync('bash', ['-c', 'command -v -- "$1"', 'bash', program], { env: environment }).status === 0;

/** Returns {status, output}, or {skipped} when a program is missing or has another version. */
export function runCase({ needs, setup, command, version: wanted }) {
  const missing = needs.find((program) => !installed(program));
  if (missing) return { skipped: `${missing} is not installed` };
  if (wanted && !new RegExp(wanted).test(version(needs[0]))) return { skipped: `for another version than ${version(needs[0])}` };
  const cwd = mkdtempSync(join(tmpdir(), 'exitlore-'));
  // HOME stays: tools such as cargo may be launchers that need it.
  const bash = (script) => spawnSync('bash', ['-c', script], { cwd, env: environment, encoding: 'utf8', input: '', timeout: 240000 });
  try {
    if (setup) {
      const made = bash(setup);
      if (made.status !== 0) return { status: null, output: `setup failed: ${made.stdout}${made.stderr}` };
    }
    // The extra shell gives signals as 128+n, as an agent harness sees them.
    const result = spawnSync('bash', ['-c', 'bash -c "$1"; exit $?', 'bash', command], { cwd, env: environment, encoding: 'utf8', input: '', timeout: 240000 });
    return { status: result.status, output: `${result.stdout}${result.stderr}`.slice(0, 500) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const VERSION_ARGUMENTS = { go: 'version', terraform: 'version' };
// These have no --version option, or only the one of the shell.
const PACKAGES = { dash: 'dash', '/usr/bin/test': 'coreutils', which: 'debianutils' };
export function version(program) {
  const item = PACKAGES[program];
  if (item) return spawnSync('dpkg-query', ['-W', '-f=${Package} ${Version}', item], { encoding: 'utf8' }).stdout || `${program}: version not known`;
  const result = spawnSync(program, [VERSION_ARGUMENTS[program] ?? '--version'], { encoding: 'utf8', env: environment });
  const lines = `${result.stdout}${result.stderr}`.split('\n').filter(Boolean);
  const line = program === 'shellcheck' ? lines.find((l) => l.startsWith('version:')) : lines[0];
  return `${program.split('/').pop()}: ${(line ?? 'unknown').slice(0, 70)}`;
}

function platform() {
  try {
    const release = readFileSync('/etc/os-release', 'utf8');
    return `${/PRETTY_NAME="([^"]*)"/.exec(release)[1]} ${process.arch}`;
  } catch {
    return `${process.platform} ${process.arch}`;
  }
}

function recordedRuns() {
  const read = (file) => JSON.parse(readFileSync(join(root, 'data', file), 'utf8'));
  const shell = read('shell.json');
  const rules = [...toolFiles().flatMap((file) => read(`tools/${file}`).rules), ...read('wrappers.json').wrappers.flatMap((w) => w.rules), ...shell.codes, shell.signals];
  return new Map(rules.map((rule) => [rule.id, rule.evidence.runs]));
}

function record() {
  const runs = new Map();
  const old = recordedRuns();
  for (const item of cases) {
    const seen = runCase(item);
    if (seen.skipped) {
      const kept = old.get(item.rule)?.find((run) => run.command === item.command && run.exit === item.exit);
      console.log(`skipped: ${item.command} (${seen.skipped})${kept ? `, kept the run with ${kept.version}` : ''}`);
      if (kept) runs.set(item.rule, [...(runs.get(item.rule) ?? []), kept]);
      continue;
    }
    if (seen.status !== item.exit) throw new Error(`${item.command}: expected ${item.exit}, got ${seen.status}\n${seen.output}`);
    const list = runs.get(item.rule) ?? [];
    list.push({ command: item.command, exit: seen.status, version: version(item.needs[0]), platform: platform() });
    runs.set(item.rule, list);
  }
  const update = (file, rulesOf) => {
    const path = join(root, 'data', file);
    const json = JSON.parse(readFileSync(path, 'utf8'));
    for (const rule of rulesOf(json)) {
      if (runs.has(rule.id)) rule.evidence = { method: 'run', runs: runs.get(rule.id) };
    }
    writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
  };
  for (const name of new Set(cases.map((c) => c.rule))) if (!runs.has(name)) console.log(`no run for ${name}`);
  for (const file of toolFiles()) update(`tools/${file}`, (json) => json.rules);
  update('wrappers.json', (json) => json.wrappers.flatMap((w) => w.rules));
  update('shell.json', (json) => [...json.codes, json.signals]);
  console.log(`recorded ${runs.size} rules`);
}

const toolFiles = () => spawnSync('ls', [join(root, 'data/tools')], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--record')) record();
  else console.log('Usage: node scripts/truth.js --record');
}
