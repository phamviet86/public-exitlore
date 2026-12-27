import { readFileSync, readdirSync } from 'node:fs';

export const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
export const toolFiles = readdirSync(new URL('../data/tools/', import.meta.url)).map((f) => `data/tools/${f}`);

// A small JSON Schema validator for the keywords used in schema/.
export function validate(schema, value, root = schema, path = '$') {
  if (schema.$ref) return validate(schema.$ref.split('/').slice(1).reduce((s, k) => s[k], root), value, root, path);
  const errors = [];
  const known = ['$schema', '$id', '$defs', 'title', 'description', 'type', 'const', 'enum', 'anyOf', 'pattern', 'minLength',
    'minimum', 'maximum', 'items', 'minItems', 'properties', 'required', 'additionalProperties'];
  for (const key of Object.keys(schema)) if (!known.includes(key)) throw new Error(`validator does not know "${key}"`);
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  if (schema.type && ![schema.type].flat().includes(type)) return [`${path}: ${type} instead of ${schema.type}`];
  if ('const' in schema && value !== schema.const) errors.push(`${path}: not ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: ${value} is not allowed`);
  if (schema.anyOf && !schema.anyOf.some((s) => validate(s, value, root, path).length === 0)) errors.push(`${path}: no variant fits`);
  if (type === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: "${value}" does not match`);
    if (value.length < (schema.minLength ?? 0)) errors.push(`${path}: too short`);
  }
  if (type === 'integer' && (value < schema.minimum || value > schema.maximum)) errors.push(`${path}: out of range`);
  if (type === 'array') {
    if (value.length < (schema.minItems ?? 0)) errors.push(`${path}: too few items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, root, `${path}[${i}]`)));
  }
  if (type === 'object') {
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}: "${key}" is missing`);
    for (const [key, v] of Object.entries(value)) {
      const child = schema.properties?.[key] ?? schema.additionalProperties;
      if (child === false) errors.push(`${path}: "${key}" is not allowed`);
      else if (child && child !== true) errors.push(...validate(child, v, root, `${path}.${key}`));
    }
  }
  return errors;
}

// Repeatable pseudo-random numbers (mulberry32), so a failure can be replayed.
export function random(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

const PIECES = ['grep zz f', 'git diff --quiet', 'jq -e .a f', 'mystery', '/usr/bin/diff a b', 'test -f x', '[ a = b ]', '[[ a == b ]]',
  '((1+2))', 'sudo ', 'env A=1 ', 'timeout 5 ', 'nice -n 3 ', 'command ', 'bash -c ', "'grep a b'", '"grep $x"', '&&', '||', ';', '|', '|&', '&', '!',
  '(', ')', '{ ', '; }', 'if ', '; then ', '; else ', '; fi', 'for f in a b; do ', '; done', 'while ', '; do ', 'case x in a) ', ';; esac',
  '$(', '`', '"', "'", '\\', '\n', '<<EOF\n', '\nEOF\n', '<<<', '<', '>', '2>&1', '&>', '>/dev/null', '<(', '$((', '))', '${', '}', '${a:-b}', '${a?}', '$x', '$',
  '#', '*', '?', '[', ']', '=', 'x=1 ', 'x=$(', 'f() ', 'function f ', 'exit 1', 'exit', 'set -e', 'set -o pipefail', 'eval ', 'trap ', '. x', 'exec ',
  '--', '-q', '-', ' ', ' ', ' ', '\t', '\u0000', '\u00e9', '\ud83d\ude00', '~a', '==', 'time ', 'alias grep=x', 'xargs ', '\r\n'];

export function garbage(rng) {
  let text = '';
  for (let n = 1 + rng.int(9); n > 0; n--) text += rng.pick(PIECES) + rng.pick(['', ' ']);
  return text;
}
