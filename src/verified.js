// The last check before "answer". It is an allowlist: it reads the command text
// again, with its own small reader, and accepts only constructs that cannot end
// the shell, change its state or fail with the code of another program. For
// anything else it returns a short reason, and the result becomes `unknown`.
// python/exitlore/verified.py is a port of this file: change both together.

const REDIRECT = /(?:[12]?>>?[ \t]*\/dev\/null|0?<[ \t]*\/dev\/null|[12]?>&[12])(?=[ \t\n;&|)]|$)/y;
const REDIRECT_BOTH = /&>>?[ \t]*\/dev\/null(?=[ \t\n;&|)]|$)/y;
const CAPTURE = /[a-z_][a-z0-9_]*=\$\((?!\()/y;
const PARAMETER = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}|[0-9@*#?$])/y;
const PLAIN = /[A-Za-z0-9_.\/:@%+,=-]/;
const PLAIN_NOT_ZSH = /[\^~*?[\]{}!#]/;
const LONE = /(?:\[\[?|\]\]?|[!{}])(?=[ \t\n;&|()<>]|$)/y;
const SPLITS = /[*?[{]/;
const LOWER_NAME = /^[a-z_][a-z0-9_]*$/;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=/;
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '{', '!']);
const CLOSERS = new Set(['fi', 'done', '}']);
const SHELLS = ['bash', 'zsh', 'dash', 'sh'];
const OPTION_NAMES = ['errexit', 'nounset', 'pipefail', 'xtrace'];
const UNARY = ['-n', '-z', '-e', '-f', '-d', '-s', '-r', '-w', '-x', '-L', '-h', '-p', '-S', '-b', '-c', '-u', '-g', '-k'];
const BINARY = ['=', '!=', '-nt', '-ot', '-ef'];
const NUMERIC = ['-eq', '-ne', '-lt', '-le', '-gt', '-ge'];
const MAX_NESTING = 4;

class Unverified extends Error {}
const refuse = (what) => {
  throw new Unverified(what);
};

class Reader {
  constructor(source, shell, tools, nesting) {
    this.source = source;
    this.shell = shell;
    this.tools = tools;
    this.nesting = nesting;
    this.pos = 0;
  }

  match(regex) {
    regex.lastIndex = this.pos;
    const found = regex.exec(this.source);
    if (found) this.pos += found[0].length;
    return found;
  }

  // One word: {text, literal, split, quoted}. An expansion becomes one NUL.
  word() {
    const { source } = this;
    const zsh = this.shell === 'zsh';
    const word = { text: '', literal: true, split: false, quoted: false };
    const start = this.pos;
    let double = false;
    for (; ; this.pos++) {
      const c = source[this.pos] ?? '';
      const next = source[this.pos + 1] ?? '';
      if (c === '' && double) refuse('a quote that is not closed');
      if (!double && (c === '' || ' \t\n;&|()<>'.includes(c))) break;
      if (c === '"') {
        double = !double;
        word.quoted = true;
      } else if (c === "'" && !double) {
        const stop = source.indexOf("'", this.pos + 1);
        if (stop < 0) refuse('a quote that is not closed');
        word.text += source.slice(this.pos + 1, stop);
        word.quoted = true;
        this.pos = stop;
      } else if (c === '\\') {
        if (zsh || next === '' || next === '\n') refuse('a backslash in this place');
        if (double && !'$`"\\'.includes(next)) word.text += '\\';
        word.text += next;
        word.quoted = true;
        this.pos++;
      } else if (c === '$') {
        if (zsh) refuse('an expansion in zsh');
        if (this.match(PARAMETER)) {
          this.pos--;
          word.text += '\u0000';
          word.literal = false;
          if (!double) word.split = true;
        } else if (double ? next !== '' && '" |)'.includes(next) : next === '' || ' \t\n'.includes(next)) word.text += c;
        else refuse('an expansion other than a plain parameter');
      } else if (c === '`') refuse('a backquote');
      else if (double || PLAIN.test(c) || c > '\u007f') {
        if (zsh && !double && c === '=' && this.pos === start && !' \t'.includes(next)) refuse('a word that starts with "=" in zsh');
        word.text += c;
      } else if (PLAIN_NOT_ZSH.test(c) && !(c === '#' && this.pos === start)) {
        // zsh treats these characters in its own way, except in "[", "[[", "!", "{" and "}".
        if (zsh && !this.lone(start)) refuse('an unquoted special character in zsh');
        if (SPLITS.test(c)) word.split = true;
        word.text += c;
      } else refuse('a character that exitlore does not accept here');
    }
    if (this.pos === start) refuse('an operator in this place');
    return word;
  }

  lone(start) {
    LONE.lastIndex = start;
    return LONE.test(this.source);
  }

  check() {
    let words = [];
    let state = 'start'; // start: a command may begin; words: inside one; closed: after ")" or "fi"
    let after = null; // what the current "for" still needs
    const finish = () => {
      if (after === 'in') refuse('an unusual "for" loop');
      if (after === null && words.length) this.command(words);
      words = [];
      after = null;
      state = 'start';
    };
    while (this.pos < this.source.length) {
      const c = this.source[this.pos];
      const next = this.source[this.pos + 1] ?? '';
      const attached = this.pos > 0 && /[0-9}]/.test(this.source[this.pos - 1]);
      if (c === ' ' || c === '\t') this.pos++;
      else if (c === '\n' || (c === ';' && next !== ';' && next !== '&')) {
        finish();
        this.pos++;
      } else if ((c === '&' && next === '&') || (c === '|' && next === '|')) {
        finish();
        this.pos += 2;
      } else if (c === '|' && next !== '&') {
        finish();
        this.pos++;
      } else if (c === ')') {
        finish();
        this.pos++;
        if (!/[ \t\n;&|)]/.test(this.source[this.pos] ?? ' ')) refuse('text directly after ")"');
        state = 'closed';
      } else if (c === '(') {
        if (state !== 'start' || next === '(') refuse('a parenthesis in this place');
        this.pos++;
      } else if (state === 'start' && this.shell !== 'zsh' && this.match(CAPTURE)) continue;
      else if (after === null && (this.match(REDIRECT) || (['bash', 'zsh'].includes(this.shell) && this.match(REDIRECT_BOTH)))) {
        if (state === 'start') refuse('a redirection before the command');
        if (attached) refuse('a redirection of another file descriptor');
      } else if ('<>&;|'.includes(c)) refuse(c === '<' || c === '>' ? 'a redirection other than to /dev/null, 2>&1 or 1>&2' : `the operator "${c}" in this place`);
      else {
        if (state === 'closed') refuse('text after the end of a block');
        const begin = this.pos;
        const word = this.word();
        const raw = this.source.slice(begin, this.pos);
        if (after === 'in') {
          if (raw !== 'in') refuse('an unusual "for" loop');
          after = 'words';
        } else if (after === 'words') continue;
        else if (state === 'start' && KEYWORDS.has(raw)) continue;
        else if (state === 'start' && CLOSERS.has(raw)) state = 'closed';
        else if (state === 'start' && raw === 'for') {
          this.pos += /^[ \t]*/.exec(this.source.slice(this.pos, this.pos + 9))[0].length;
          const name = this.word();
          if (this.shell === 'zsh' || !LOWER_NAME.test(name.text) || name.quoted) refuse('an unusual "for" loop');
          state = 'words';
          after = 'in';
        } else {
          words.push(word);
          state = 'words';
        }
      }
    }
    finish();
  }

  assignment(word, before) {
    const name = ASSIGNMENT.exec(word.text)?.[1];
    if (!name) return false;
    if (before && this.tools.verified.environment_names.includes(name)) return true;
    if (this.shell === 'zsh' || !LOWER_NAME.test(name)) refuse('an assignment to a variable that may be special');
    return true;
  }

  command(all) {
    let words = all;
    const { verified, wrapperByName, skipOptions, programName } = this.tools;
    let count = 0;
    while (count < words.length && ASSIGNMENT.test(words[count].text)) this.assignment(words[count++], true);
    if (count === words.length) {
      for (const word of words) this.assignment(word, false);
      return;
    }
    words = words.slice(count);
    for (let wrapped = count > 0; ; wrapped = true) {
      const [first, ...args] = words;
      const { text } = first;
      if (!first.literal || first.quoted || (first.split && !['[', '[['].includes(text))) refuse('a program name that is not plain text');
      const name = programName(text);
      if (verified.wrappers.includes(name)) {
        if (name === 'command' && args[0]?.text === '-v') return;
        const skip = skipOptions(wrapperByName.get(name), args);
        if (skip === null || skip >= args.length) refuse(`these options of ${name}`);
        for (const word of args.slice(0, skip)) {
          if (!word.literal || word.split) refuse(`these options of ${name}`);
          if (name === 'time' && !['-p', '-f'].includes(word.text) && word.text.startsWith('-')) refuse(`these options of ${name}`);
          if (name === 'env') this.assignment(word, true);
        }
        words = args.slice(skip);
        continue;
      }
      if (SHELLS.includes(name)) return this.shellCommand(name, args);
      if (name === 'test' || name === '[' || text === '[[') return this.condition(text, args);
      if (verified.external_tools.includes(name) || verified.external_programs.includes(name) || text.includes('/')) return;
      if (verified.plain_builtins.includes(text) && !wrapped) return;
      if (text === 'type' && !wrapped && !args.some((w) => w.text.startsWith('-'))) return; // zsh: a bad option gives 1
      if (text === 'printf' && !wrapped && args.length && args[0].literal && !args[0].text.startsWith('-')) return;
      if (text === 'set' && !wrapped && this.options(args)) return;
      if (text === 'exit' && !wrapped && args.length === 1 && /^[0-9]{1,3}$/.test(args[0].text)) return;
      if (text === 'read' && this.shell !== 'zsh' && args.length && args.every((w, i) => (i === 0 && w.text === '-r') || LOWER_NAME.test(w.text))) return;
      refuse(`"${/^[A-Za-z0-9_.:+-]{1,40}$/.test(text) ? text : 'a program'}", which exitlore has not verified`);
    }
  }

  options(args) {
    let i = 0;
    for (; i < args.length; i++) {
      const { text } = args[i];
      if (/^-[eux]*o$/.test(text)) {
        if (!OPTION_NAMES.includes(args[++i]?.text)) return false;
      } else if (!/^-[eux]+$/.test(text)) return false;
    }
    return i > 0;
  }

  shellCommand(name, args) {
    const at = args.findIndex((w) => /^-[eux]*c$/.test(w.text));
    if (at < 0 || at !== args.length - 2 || !args[at + 1].literal || (at > 0 && !this.options(args.slice(0, at)))) refuse(`this use of ${name}`);
    if (this.nesting >= MAX_NESTING) refuse('shells that are nested too deeply');
    new Reader(args[at + 1].text, name, this.tools, this.nesting + 1).check();
  }

  condition(name, all) {
    const double = name === '[[';
    let args = all;
    if (name !== 'test' && !name.endsWith('/test')) {
      if (args.at(-1)?.text !== (double ? ']]' : ']')) refuse('a condition that exitlore has not verified');
      args = args.slice(0, -1);
    }
    if (args.length > 1 && args[0].text === '!' && !(args.length === 3 && BINARY.includes(args[1].text))) args = args.slice(1);
    const zsh = this.shell === 'zsh';
    const one = (w) => !w.split || (double && !w.literal && /^\u0000$/.test(w.text));
    const op = args.length > 1 ? args[args.length - 2] : null;
    const integer = (w) => /^-?[0-9]{1,9}$/.test(w.text);
    const good = args.every(one) && (!double || ['bash', 'zsh'].includes(this.shell)) && (args.length === 1
      || (args.length === 2 && op.literal && UNARY.includes(op.text))
      || (args.length === 3 && op.literal && (BINARY.includes(op.text)
        || (op.text === '==' && (double || this.shell === 'bash'))
        || (NUMERIC.includes(op.text) && ((!double && !zsh) || (integer(args[0]) && integer(args[2])))))));
    if (!good) refuse('a condition that exitlore has not verified');
  }
}

/** Returns null when every part of the command is on the allowlist, else what is not. */
export function unverified(command, shell, tools) {
  if (!SHELLS.includes(shell)) return `the shell "${/^[a-z0-9]{1,20}$/.test(shell) ? shell : 'unknown'}", which exitlore has not verified`;
  try {
    new Reader(command, shell, tools, 0).check();
    return null;
  } catch (error) {
    if (error instanceof Unverified) return error.message;
    throw error;
  }
}
