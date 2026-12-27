// Reference classifier. All knowledge about programs is in data/.
// python/exitlore/classify.py is a port of this file: change both together.
import { readFileSync, readdirSync } from 'node:fs';
import { parse, ParseError } from './parser.js';
import { unverified } from './verified.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

function load() {
  const files = readdirSync(new URL('../data/tools/', import.meta.url)).filter((f) => f.endsWith('.json')).sort();
  const tools = files.map((file) => read(`../data/tools/${file}`));
  const { wrappers } = read('../data/wrappers.json');
  const index = (list) => new Map(list.flatMap((entry) => entry.commands.map((name) => [name, entry])));
  return { shell: read('../data/shell.json'), tools, wrappers, verified: read('../data/verified.json'), toolByName: index(tools), wrapperByName: index(wrappers) };
}

export const data = load();
const MAX_SHELL_NESTING = 4;
const MAX_BYTES = 65536;
// 124 to 127 and everything from 128 up are never reported as an answer.
const NEVER_ANSWER_FROM = 124;
const ZSH_KEEPS_STATUS = 'zsh may have stopped at a failed expansion, and then it ends with the code of an earlier command.';
const SET_FAILED = 'The shell may not know an option given to "set", which ends some shells.';

const inCodes = (codes, exit) =>
  codes.some((c) => (typeof c === 'number' ? c === exit : c.from <= exit && exit <= c.to));

function candidate(program, cls, reason, meaning, extra = {}) {
  return { program, class: cls, reason, rule: null, meaning, next: null, docs: null, ...extra };
}
const undecided = (reason, meaning, program = null) => [candidate(program, 'unknown', reason, meaning)];

// ---- flags and rules --------------------------------------------------------

function splitSubcommand(tool, args) {
  if (!tool.subcommands) return { subcommand: null, rest: args, globals: [] };
  const values = tool.global_value_flags ?? [];
  const globals = [];
  for (let i = 0; i < args.length; i++) {
    const { text, literal } = args[i];
    if (text.startsWith('-')) globals.push(text.split('=', 1)[0]);
    if (values.includes(text)) i++;
    else if (text.startsWith('-') || (tool.toolchain_prefix && text.startsWith(tool.toolchain_prefix))) continue;
    else return { subcommand: literal ? text : null, rest: args.slice(i + 1), globals };
  }
  return { subcommand: null, rest: [], globals };
}

// `split` is true when an unquoted expansion could add flags we cannot see.
function readArguments(tool, subcommand, args) {
  const values = [...(tool.value_flags ?? []), ...(Object.hasOwn(tool.subcommand_value_flags ?? {}, subcommand ?? '') ? tool.subcommand_value_flags[subcommand] : [])];
  const flags = [];
  const operands = [];
  let split = false;
  let i = 0;
  for (; i < args.length; i++) {
    const { text } = args[i];
    if (text === '--') break;
    if (args[i].split) split = true;
    if (!text.startsWith('-') || text === '-') {
      operands.push(args[i]);
    } else if (text.startsWith('--') || tool.single_dash_long) {
      const name = text.split('=', 1)[0];
      flags.push(name);
      if (values.includes(name) && !text.includes('=')) i++;
    } else {
      for (let j = 1; j < text.length; j++) {
        const flag = `-${text[j]}`;
        flags.push(flag);
        if (values.includes(flag)) {
          if (j === text.length - 1) i++;
          break;
        }
      }
    }
  }
  operands.push(...args.slice(i + 1));
  return { flags, operands, split };
}

function applies(rule, subcommand, { flags, operands, split }, args, shell, globalsKnown) {
  const when = rule.when ?? {};
  if (when.subcommand && !when.subcommand.includes(subcommand)) return false;
  if (when.shell && !when.shell.includes(shell)) return false;
  if (when.any_flag && !when.any_flag.some((f) => flags.includes(f))) return false;
  if (when.every_flag && !when.every_flag.every((f) => flags.includes(f))) return false;
  if (when.only_flags && !(globalsKnown && flags.every((f) => when.only_flags.includes(f)))) return false;
  if (when.literal && args.some((w) => !w.literal || w.split || w.glob)) return false;
  if (when.operands !== undefined && operands.length !== when.operands) return false;
  if (when.max_operands !== undefined && operands.length > when.max_operands) return false;
  if (when.no_flag) {
    // An unambiguous prefix of a long flag is accepted by many tools.
    const hit = (f) => flags.some((g) => g === f || (g.startsWith('--') && g.length > 4 && f.startsWith(g)));
    if (split || when.no_flag.some(hit)) return false;
  }
  if (when.no_text && args.some((w) => !w.literal || when.no_text.some((t) => w.text.includes(t)))) return false;
  if (when.operand_pattern) {
    const first = operands[0];
    if (!first || !first.literal || !new RegExp(`^(?:${when.operand_pattern})$`).test(first.text)) return false;
  }
  return true;
}

function rulesFor(tool, args, shell) {
  const { subcommand, rest, globals } = splitSubcommand(tool, args);
  const known = globals.every((flag) => (tool.only_global_flags ?? []).includes(flag));
  const parsed = readArguments(tool, subcommand, rest);
  return tool.rules.filter((rule) => applies(rule, subcommand, parsed, rest, shell, known));
}

const fromRule = (program, rule, reason) =>
  candidate(program, rule.class, reason, rule.meaning, { rule: rule.id, next: rule.next ?? null, docs: rule.docs });

function shellCode(program, exit) {
  const rule = data.shell.codes.find((c) => c.exit.includes(exit));
  if (rule) return fromRule(program, rule, 'shell-code');
  const signal = data.shell.signals.names.find((s) => 128 + s.number === exit);
  if (!signal) return null;
  const { docs, next } = data.shell.signals;
  return candidate(program, 'error', 'signal', `Probably ended by signal ${signal.number} (${signal.name}).`, { rule: 'signal', next, docs });
}

function programResult(name, args, exit, ctx) {
  const tool = data.toolByName.get(name);
  const rule = tool && rulesFor(tool, args, ctx.shell).find((r) => inCodes(r.exit, exit));
  if (rule) return fromRule(name, rule, 'rule');
  const general = shellCode(name, exit);
  if (general) return general;
  if (data.shell.output_only.includes(name)) return undecided('no-rule', `${name} fails only when its output cannot be written.`, name)[0];
  if (tool) return undecided('no-rule', `exitlore has no verified meaning for exit ${exit} of ${name} used this way.`, name)[0];
  return undecided('unknown-program', `exitlore has no data for ${name}.`, name)[0];
}

// ---- which program does a simple command run? -------------------------------

function programName(text) {
  if (!text.includes('/')) return text;
  const at = text.lastIndexOf('/');
  const folder = text.slice(0, at);
  const name = text.slice(at + 1);
  if (data.shell.system_directories.includes(folder)) return name;
  // "bin/test" is often a script of the project, so it never gives an answer.
  const tool = data.shell.program_directories.includes(folder.split('/').pop()) ? data.toolByName.get(name) : null;
  return tool && tool.rules.every((rule) => rule.class !== 'answer') ? name : text;
}

const isAssignment = (text) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(text);

// Index of the wrapped command inside args, or null when an option is unknown.
function skipOptions(wrapper, args) {
  let ready = !wrapper.required_flag;
  let i = 0;
  for (; i < args.length; i++) {
    const { text } = args[i];
    if (text === '--') {
      i++;
      break;
    }
    if (wrapper.assignments && isAssignment(text)) continue;
    if (!text.startsWith('-')) break;
    if (text === wrapper.required_flag) {
      ready = true;
      i++;
      break;
    }
    if (wrapper.numeric_flag && /^-[0-9]+$/.test(text)) continue;
    if (text === '-') {
      if (wrapper.lone_dash) continue;
      return null;
    }
    if (text.startsWith('--')) {
      const name = text.split('=', 1)[0];
      if (wrapper.value_flags.includes(name)) {
        if (!text.includes('=')) i++;
      } else if (!wrapper.flags.includes(name)) return null;
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (wrapper.value_flags.includes(flag)) {
        if (j === text.length - 1) i++;
        break;
      }
      if (!wrapper.flags.includes(flag)) return null;
    }
  }
  if (!ready) return null;
  if (wrapper.assignments) while (i < args.length && isAssignment(args[i].text)) i++;
  return i + (wrapper.positional ?? 0);
}

function applyOption(options, name) {
  if (['errexit', 'nounset', 'pipefail'].includes(name)) options[name] = true;
}

function shellProgram(name, args, exit, ctx) {
  const options = { ...ctx.options };
  let found = false;
  let i = 0;
  for (; i < args.length; i++) {
    const { text, literal } = args[i];
    if (!literal) return undecided('dynamic-command', `The arguments of ${name} are built at run time.`, name);
    if (!/^-[A-Za-z]+$/.test(text)) break;
    if (text.includes('e')) options.errexit = true;
    if (text.includes('u')) options.nounset = true;
    if (text.includes('c')) found = true;
    if (text.includes('o')) applyOption(options, args[++i]?.text);
  }
  if (!found) return undecided('script', `${name} runs a script or reads commands that exitlore cannot see.`, name);
  const script = args[i];
  if (!script) return undecided('no-command', `${name} -c has no command.`, name);
  if (!script.literal) return undecided('dynamic-command', `The command string of ${name} -c contains expansions.`, name);
  if (ctx.nesting >= MAX_SHELL_NESTING) return undecided('parse-error', 'Shells are nested too deeply.', name);
  return evaluate(script.text, exit, { shell: name, options, nesting: ctx.nesting + 1 });
}

function runWords(words, exit, ctx) {
  const extra = [];
  for (;;) {
    if (!words.length) return [...undecided('no-command', 'There is no command here that could have set the code.'), ...extra];
    const [first, ...args] = words;
    if (!first.literal || first.glob) {
      const general = shellCode(null, exit);
      return [...(general ? [general] : undecided('dynamic-command', 'The program name is built at run time.')), ...extra];
    }
    const name = programName(first.text);
    if (ctx.functions.has(name)) return [...undecided('function', `${name} is a function or alias defined in this command.`, name), ...extra];
    if (data.shell.shells.includes(name)) return [...shellProgram(name, args, exit, ctx), ...extra];
    if (data.shell.explicit_exit.includes(name)) return [...explicitExit(words, exit), ...extra];
    const wrapper = data.wrapperByName.get(name);
    if (!wrapper || (wrapper.tool_flags ?? []).includes(args[0]?.text)) return [programResult(name, args, exit, ctx), ...extra];
    const own = wrapper.rules.find((r) => inCodes(r.exit, exit));
    if (own) extra.push(fromRule(name, own, 'wrapper'));
    const skip = skipOptions(wrapper, args);
    // A shell can set the same code itself, and --preserve-status passes it on.
    if (own?.reserved && !passesOn(args.slice(0, skip ?? args.length), skip === null ? undefined : args[skip])) return extra;
    if (skip === null) {
      const general = shellCode(name, exit);
      return [...(general ? [general] : undecided('wrapper-options', `exitlore does not know these options of ${name}.`, name)), ...extra];
    }
    if (skip >= args.length) return [programResult(name, args, exit, ctx), ...extra];
    words = args.slice(skip);
  }
}

const passesOn = (options, inner) =>
  options.some((w) => w.text === '--preserve-status') || (inner !== undefined && (!inner.literal || data.shell.shells.includes(programName(inner.text))));

function explicitExit(words, exit) {
  const value = words[1];
  if (value?.literal && /^[0-9]{1,9}$/.test(value.text) && Number(value.text) % 256 !== exit) return [];
  return undecided('explicit-exit', `The command sets the code itself with "${words[0].text}".`, words[0].text);
}

// ---- which commands can set the final code? ---------------------------------

const allWords = (node) => [...(node.assigns ?? []), ...(node.words ?? []), ...(node.redirs ?? []).map((r) => r.word)];

function expansionRisk(node, exit, ctx, globAborts) {
  const words = allWords(node);
  const aborts = words.some((w) => w.risk || (w.param && ctx.options.nounset));
  if (aborts && ctx.shell === 'zsh') {
    // zsh stops here and keeps the status of the command before.
    return [shellCode(null, exit) ?? undecided('expansion', ZSH_KEEPS_STATUS)[0]];
  }
  if (![1, 2, 127].includes(exit) || !(aborts || (globAborts && words.some((w) => w.glob)))) return [];
  return [candidate(null, 'error', 'expansion', 'The shell may have rejected an expansion before the command ran.')];
}

function redirectRisk(node, exit) {
  if (![1, 2].includes(exit) || (node.redirs ?? []).every((r) => r.safe)) return [];
  return [candidate(null, 'error', 'redirection', 'The shell may have failed to open a redirected file, so the command never ran.')];
}

// Candidates for "this node finished last with status `exit`" (exit > 0).
function last(node, exit, ctx) {
  const risks = [
    ...expansionRisk(node, exit, ctx, ctx.shell === 'zsh' || ctx.options.failglob),
    ...redirectRisk(node, exit),
  ];
  if (node.type === 'simple') {
    if (node.words.length) {
      const [first] = node.words;
      const zero = first.literal && data.shell.always_zero.includes(first.text) && !ctx.functions.has(first.text);
      return zero ? risks : [...runWords(node.words, exit, ctx), ...risks];
    }
    const subs = node.assigns.flatMap((w) => w.subs);
    if (subs.length) return [...last(subs[subs.length - 1], exit, ctx), ...risks];
    return risks.length ? risks : undecided('no-command', 'There is no command here that could have set the code.');
  }
  if (node.type === 'subshell' || node.type === 'group') return [...last(node.body, exit, ctx), ...risks];
  if (node.type === 'branches') {
    return [
      ...node.conditions.flatMap((part) => early(part, exit, ctx)),
      ...node.bodies.flatMap((part) => [...early(part, exit, ctx), ...last(part, exit, ctx)]),
      ...risks,
    ];
  }
  if (node.type === 'pipeline') return pipeline(node, exit, ctx);
  if (node.type === 'andor') {
    // After "||" only the right side, or a shell that stopped earlier, can give
    // a non-zero status. After "&&" either side can.
    const from = Math.max(0, node.items.findLastIndex((item) => item.op === '||'));
    return node.items.flatMap((item, i) => [
      ...(i < node.items.length - 1 ? early(item.node, exit, ctx) : []),
      ...(i >= from ? last(item.node, exit, ctx) : []),
    ]);
  }
  if (node.type === 'list') {
    return node.items.flatMap((item, i) => {
      if (i === node.items.length - 1) {
        if (item.background) return undecided('background', 'The last command runs in the background, so its code is not the one reported.');
        return last(item.node, exit, ctx);
      }
      const stops = ctx.options.errexit && !item.background ? last(item.node, exit, ctx) : [];
      return [...early(item.node, exit, ctx), ...stops];
    });
  }
  return []; // a function definition
}

function pipeline(node, exit, ctx) {
  if (!node.negated) {
    const stages = ctx.options.pipefail ? node.stages : node.stages.slice(-1);
    return stages.flatMap((stage) => last(stage, exit, ctx));
  }
  // In zsh a pattern without a match gives 1 even after "!".
  const pattern = expansionRisk(node.stages[node.stages.length - 1], exit, ctx, ctx.shell === 'zsh');
  const aborts = [...node.stages.flatMap((stage) => early(stage, exit, ctx)), ...pattern];
  return exit === 1 ? [...negated(node.stages[node.stages.length - 1], ctx), ...aborts] : aborts;
}

// "! cmd" gives 1 only when cmd succeeded. That is an ordinary answer when cmd
// is itself a yes/no question; for any other program it is left undecided.
function negated(stage, ctx) {
  const meaning = 'The command after "!" succeeded, and "!" turned that into 1.';
  if (stage.type !== 'simple' || !stage.words.length || !stage.words[0].literal) return undecided('negated', meaning);
  const [first, ...args] = stage.words;
  const name = programName(first.text);
  const tool = ctx.functions.has(name) ? null : data.toolByName.get(name);
  if (tool && rulesFor(tool, args, ctx.shell).some((r) => r.class === 'answer')) return [candidate(name, 'answer', 'negated', meaning)];
  return undecided('negated', meaning, name);
}

// Candidates for "the shell stopped inside this node": exit, exec, a sourced
// file, or an expansion that aborts the whole shell.
function early(node, exit, ctx) {
  const result = expansionRisk(node, exit, ctx, ctx.options.failglob);
  if (node.type === 'simple' && node.words.length) {
    const prefix = ['command', 'builtin'].includes(node.words[0].text) && node.words.length > 1 ? 1 : 0;
    const words = node.words.slice(prefix);
    const name = words[0].text;
    if (data.shell.explicit_exit.includes(name)) result.push(...explicitExit(words, exit));
    else if (name === 'exec') result.push(...last(node, exit, ctx));
    // A failing "set" ends dash, for example "set -o pipefail".
    else if (name === 'set' && exit === 2 && !['bash', 'zsh'].includes(ctx.shell)) result.push(...undecided('shell-state', SET_FAILED, name));
    else if (data.shell.state_changers.includes(name)) {
      const general = shellCode(name, exit);
      result.push(general ?? undecided('shell-state', `${name} can change how the rest of the command runs, or end it.`, name)[0]);
    }
  }
  if (node.type === 'function') result.push(...early(node.body, exit, ctx));
  if (node.type === 'group') result.push(...early(node.body, exit, ctx));
  const parts = [...(node.conditions ?? []), ...(node.bodies ?? []), ...(node.stages ?? []), ...(node.items ?? []).map((item) => item.node)];
  for (const part of parts) result.push(...early(part, exit, ctx));
  return result;
}

// Finds functions, aliases and shell options anywhere in the command. Options
// count as on from the start, which can only add candidates.
function scan(node, ctx) {
  if (node.type === 'function') ctx.functions.add(node.name);
  if (node.type === 'simple' && node.words.length) {
    const [name, ...args] = node.words.map((w) => w.text);
    const hidden = args.some((t) => t.includes('\u0000'));
    if (name === 'set') {
      for (const text of args) {
        applyOption(ctx.options, text);
        if (hidden || /^-[A-Za-z]*e/.test(text)) ctx.options.errexit = true;
        if (hidden || /^-[A-Za-z]*u/.test(text)) ctx.options.nounset = true;
        if (hidden) ctx.options.pipefail = true;
      }
    }
    if (name === 'shopt' && (hidden || args.includes('failglob'))) ctx.options.failglob = true;
    if (name === 'alias') for (const text of args) ctx.functions.add(text.split('=', 1)[0]);
  }
  for (const word of allWords(node)) for (const sub of word.subs) scan(sub, ctx);
  if (node.body) scan(node.body, ctx);
  const parts = [...(node.conditions ?? []), ...(node.bodies ?? []), ...(node.stages ?? []), ...(node.items ?? []).map((item) => item.node)];
  for (const part of parts) scan(part, ctx);
}

function evaluate(command, exit, { shell, options, nesting }) {
  let tree;
  try {
    tree = parse(command);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    const general = shellCode(null, exit);
    return general ? [general] : undecided('parse-error', `exitlore could not parse the command: ${error.message}.`);
  }
  const ctx = { shell, options: { ...options }, nesting, functions: new Set() };
  scan(tree, ctx);
  return last(tree, exit, ctx);
}

// ---- public API -------------------------------------------------------------

function combine(found, exit) {
  const seen = new Set();
  const candidates = found.filter((c) => {
    const key = [c.program, c.class, c.reason, c.rule].join('\n');
    return seen.has(key) ? false : seen.add(key);
  });
  if (!candidates.length) return { ...undecided('no-candidate', `Nothing in this command is known to end with ${exit}.`)[0], candidates };
  if (candidates.length === 1) return { ...candidates[0], candidates };
  const same = (key) => candidates.every((c) => c[key] === candidates[0][key]);
  const program = same('program') ? candidates[0].program : null;
  const list = candidates.map((c) => `${c.program ?? 'the shell'} (${c.class}: ${c.meaning})`).join('; ');
  if (same('class') && candidates[0].class !== 'unknown') {
    return { ...candidate(program, candidates[0].class, 'agreement', `More than one command could have set the code, and all agree: ${list}`), candidates };
  }
  const next = 'Read the output to see which one it was, or run the steps separately.';
  return { ...candidate(program, 'unknown', 'ambiguous', `More than one command could have set the code: ${list}`, { next }), candidates };
}

// An answer needs a second, stricter reading of the whole command.
function confirm(result, command, shell) {
  const doubt = unverified(command, shell, { verified: data.verified, wrapperByName: data.wrapperByName, skipOptions, programName });
  if (doubt === null) return result;
  const meaning = `The command contains ${doubt}. Something other than the program named here may have set the code.`;
  const candidates = [...result.candidates, candidate(null, 'unknown', 'unverified', meaning)];
  const next = 'Read the output to see what happened.';
  return { ...candidate(null, 'unknown', 'unverified', `${meaning} If not: ${result.meaning}`, { next }), candidates };
}

/**
 * Explains an exit code. Never throws.
 * @param {string} command the command string as given to the shell
 * @param {number} exit the exit code, 0 to 255
 * @param {{shell?: string, pipefail?: boolean, errexit?: boolean, nounset?: boolean}} [options]
 */
export function classify(command, exit, options) {
  const finish = (result) => ({ command, exit, ...result });
  const plain = (...args) => finish({ ...candidate(null, ...args), candidates: [] });
  if (typeof command !== 'string') return plain('unknown', 'invalid-input', 'The command is not a string.');
  if (!Number.isInteger(exit) || exit < 0 || exit > 255) {
    return plain('unknown', 'invalid-input', 'The exit code is not an integer from 0 to 255.');
  }
  if (exit === 0) return plain('success', 'success', 'Exit 0. exitlore only explains other codes.');
  if (Buffer.byteLength(command) > MAX_BYTES) return plain('unknown', 'too-long', `The command is longer than ${MAX_BYTES} bytes.`);
  let result;
  try {
    const { shell, pipefail, errexit, nounset } = options ?? {};
    const start = {
      shell: (typeof shell === 'string' && shell ? shell : 'bash').split('/').pop(),
      options: { pipefail: !!pipefail, errexit: !!errexit, nounset: !!nounset, failglob: false },
      nesting: 0,
    };
    result = combine(evaluate(command, exit, start), exit);
    if (result.class === 'answer') result = confirm(result, command, start.shell);
  } catch (error) {
    return plain('unknown', 'internal-error', `exitlore failed on this command: ${error.message}`);
  }
  if (result.class === 'answer' && exit >= NEVER_ANSWER_FROM) result.class = 'unknown';
  return finish(result);
}
