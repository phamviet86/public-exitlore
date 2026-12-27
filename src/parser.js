// A small parser for the POSIX/bash command language. It keeps only what is
// needed to decide which command can set the exit status. Anything it does not
// understand raises ParseError, which the classifier turns into `unknown`.
// python/exitlore/parser.py is a port of this file: change both together.

export class ParseError extends Error {}

export const MAX_DEPTH = 25;
const CLOSERS = /(?:then|elif|else|fi|do|done|esac|\})(?=[ \t\n;&|()<>]|$)/y;
const OPENERS = /(?:if|while|until|for|case|function|select|coproc|\{|\[\[)(?=[ \t\n]|$)/y;
const REDIRECT = /([0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})?(&>>|&>|<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)/y;
const ASSIGN = /[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]\n]*\])?\+?=/y;
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const EMPTY_PARENS = /\([ \t]*\)/y;
// ${...} bodies that cannot abort the shell. Everything else is a risk.
const SAFE_PARAM = /^(?:[#!]?(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[[@*A-Za-z0-9_]+\])?|[A-Za-z_0-9@*]+(?:\[[@*A-Za-z0-9_]+\])?(?::?[-+=]|#|%|\/|\^|,)[^]*)$/;
const HAS_DEFAULT = /^[A-Za-z_0-9@*]+(?:\[[@*A-Za-z0-9_]+\])?:?[-+=]/;
const SAFE_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin']);
const DYN = '\u0000';

function newWord() {
  return {
    text: '', // literal text; every expansion is replaced by one NUL
    raw: '', // source text
    literal: true, // no expansion at all
    split: false, // an unquoted expansion: may become zero or many words
    glob: false, // a pattern that zsh (or failglob) rejects without a match
    risk: false, // an expansion that can abort the shell by itself
    param: false, // a plain parameter that `set -u` would reject
    subs: [], // parsed command substitutions, in order
  };
}

function special(text) {
  return { ...newWord(), text, raw: text };
}

class Parser {
  constructor(src, pos, depth) {
    this.src = src;
    this.pos = pos;
    this.depth = depth;
    this.pending = [];
    if (depth > MAX_DEPTH) this.fail('nested too deeply');
  }

  fail(message) {
    throw new ParseError(message);
  }

  has(text) {
    return this.src.startsWith(text, this.pos);
  }

  at(offset = 0) {
    return this.src[this.pos + offset] ?? '';
  }

  shown() {
    return this.end() ? '' : String.fromCodePoint(this.src.codePointAt(this.pos));
  }

  re(regex) {
    regex.lastIndex = this.pos;
    return regex.exec(this.src);
  }

  end() {
    return this.pos >= this.src.length;
  }

  // ---- blanks, newlines and here-documents ----

  blank() {
    for (;;) {
      if (this.at() === ' ' || this.at() === '\t') this.pos++;
      else if (this.has('\\\n')) this.pos += 2;
      else break;
    }
    if (this.at() === '#') while (!this.end() && this.at() !== '\n') this.pos++;
  }

  newline() {
    this.pos++;
    const pending = this.pending;
    this.pending = [];
    for (const doc of pending) this.heredoc(doc);
  }

  space() {
    for (;;) {
      this.blank();
      if (this.at() !== '\n') return;
      this.newline();
    }
  }

  heredoc(doc) {
    let body = '';
    for (;;) {
      if (this.end()) this.fail('here-document is not closed');
      let stop = this.src.indexOf('\n', this.pos);
      if (stop < 0) stop = this.src.length;
      let line = this.src.slice(this.pos, stop);
      this.pos = Math.min(stop + 1, this.src.length);
      if (doc.strip) line = line.replace(/^\t+/, '');
      if (line === doc.delimiter) break;
      body += line + '\n';
    }
    if (!doc.quoted) new Parser(body, 0, this.depth + 1).quotedText(doc.word, null);
  }

  // ---- words ----

  // Reads text with double-quote rules up to `close` (to the end when null).
  quotedText(word, close) {
    for (;;) {
      if (this.end()) {
        if (close === null) return;
        this.fail('a quote is not closed');
      }
      const c = this.at();
      if (c === close) {
        this.pos++;
        return;
      }
      if (c === '\\') {
        const next = this.at(1);
        if (next === '') word.text += '\\';
        else if (next === '\n') word.text += '';
        else word.text += '$`"\\'.includes(next) ? next : '\\' + next;
        this.pos += 2;
      } else if (c === '$') this.dollar(word, true);
      else if (c === '`') this.backtick(word, true);
      else {
        word.text += c;
        this.pos++;
      }
    }
  }

  singleQuote(word) {
    const stop = this.src.indexOf("'", this.pos + 1);
    if (stop < 0) this.fail('a quote is not closed');
    word.text += this.src.slice(this.pos + 1, stop);
    this.pos = stop + 1;
  }

  dynamic(word, quoted) {
    word.text += DYN;
    word.literal = false;
    if (!quoted) word.split = true;
  }

  // Parses a command list up to the ")" that closes it.
  nested(start) {
    const inner = new Parser(this.src, start, this.depth + 1);
    const list = inner.list();
    if (inner.at() !== ')') this.fail('a substitution is not closed');
    if (inner.pending.length) this.fail('here-document is not closed');
    this.pos = inner.pos + 1;
    return list;
  }

  backtick(word, quoted) {
    let inner = '';
    this.pos++;
    while (this.at() !== '`') {
      if (this.end()) this.fail('a backquote is not closed');
      if (this.at() === '\\' && this.at(1) !== '' && '$`\\'.includes(this.at(1))) this.pos++;
      inner += this.at();
      this.pos++;
    }
    this.pos++;
    word.subs.push(parseAt(inner, this.depth + 1));
    this.dynamic(word, quoted);
  }

  // Skips a balanced region, looking inside quotes and nested expansions.
  balanced(word, open, close) {
    const start = this.pos;
    let level = 1;
    for (;;) {
      if (this.end()) this.fail(`"${close}" is missing`);
      const c = this.at();
      if (c === '\\') this.pos += 2;
      else if (c === "'" && close === '}') this.singleQuote(word);
      else if (c === '"') {
        this.pos++;
        this.quotedText(word, '"');
      } else if (c === '$') this.dollar(word, true);
      else if (c === '`') this.backtick(word, true);
      else {
        this.pos++;
        if (c === close) level--;
        else if (c === open) level++;
        if (level === 0) return this.src.slice(start, this.pos - 1);
      }
    }
  }

  arithmetic(word) {
    this.balanced(word, '(', ')');
    if (this.at() !== ')') this.fail('arithmetic is not closed');
    this.pos++;
    word.risk = true;
  }

  dollar(word, quoted) {
    this.depth++;
    if (this.depth > MAX_DEPTH) this.fail('nested too deeply');
    this.expansion(word, quoted);
    this.depth--;
  }

  expansion(word, quoted) {
    const next = this.at(1);
    const scratch = newWord();
    if (this.has('$((')) {
      this.pos += 3;
      this.arithmetic(scratch);
      word.risk = true;
    } else if (next === '(') word.subs.push(this.nested(this.pos + 2));
    else if (next === '{') {
      this.pos += 2;
      const body = this.balanced(scratch, '{', '}');
      if (!SAFE_PARAM.test(body) || scratch.risk) word.risk = true;
      if (!HAS_DEFAULT.test(body) || scratch.param) word.param = true;
    } else if (next === '[') {
      this.pos += 2;
      this.balanced(scratch, '[', ']');
      word.risk = true;
    } else if (next === "'" && !quoted) {
      this.pos += 2;
      let plain = true;
      while (this.at() !== "'") {
        if (this.end()) this.fail('a quote is not closed');
        if (this.at() === '\\') {
          plain = false;
          this.pos += 2;
        } else {
          word.text += this.at();
          this.pos++;
        }
      }
      this.pos++;
      if (!plain) this.dynamic(word, true);
      return;
    } else if (next === '"' && !quoted) {
      this.pos += 2;
      this.quotedText(word, '"');
      return;
    } else if (/^[A-Za-z_]$/.test(next)) {
      this.pos++;
      this.pos += this.re(NAME)[0].length;
      word.param = true;
    } else if (/^[0-9]$/.test(next)) {
      this.pos += 2;
      word.param = true;
    } else if (next !== '' && '@*#?$!-'.includes(next)) this.pos += 2;
    else {
      word.text += '$';
      this.pos++;
      return;
    }
    this.dynamic(word, quoted);
  }

  word() {
    const word = newWord();
    const start = this.pos;
    let brace = false;
    while (!this.end()) {
      const c = this.at();
      if ((c === '<' || c === '>') && this.at(1) === '(') {
        this.nested(this.pos + 2);
        this.dynamic(word, true);
      } else if (' \t\n;&|()<>'.includes(c)) break;
      else if (c === '\\') {
        if (this.at(1) === '') this.fail('trailing backslash');
        if (this.at(1) !== '\n') word.text += this.at(1);
        this.pos += 2;
      } else if (c === "'") this.singleQuote(word);
      else if (c === '"') {
        this.pos++;
        this.quotedText(word, '"');
      } else if (c === '$') this.dollar(word, false);
      else if (c === '`') this.backtick(word, false);
      else {
        if ('*?['.includes(c)) word.glob = true;
        if (this.pos === start && (c === '=' || (c === '~' && !'/ \t\n;&|)'.includes(this.at(1) || ' ')))) word.glob = true;
        if (c === '{') brace = true;
        if (brace && (c === ',' || c === '.')) {
          word.literal = false; // brace expansion
          word.split = true;
        }
        word.text += c;
        this.pos++;
      }
    }
    if (this.pos === start) this.fail(`unexpected "${this.shown() || 'end of command'}"`);
    word.raw = this.src.slice(start, this.pos);
    if (word.raw === '[') word.glob = false; // the test command, not a pattern
    return word;
  }

  // ---- lists and pipelines ----

  atStop() {
    return this.end() || this.at() === ')' || this.has(';;') || this.has(';&') || this.re(CLOSERS) !== null;
  }

  list() {
    const items = [];
    for (;;) {
      this.space();
      if (this.atStop()) break;
      const item = { node: this.andor(), background: false };
      items.push(item);
      this.blank();
      if (this.end() || this.at() === '\n') continue;
      if (this.at() === ')' || this.has(';;') || this.has(';&')) break;
      if (this.at() === '&') item.background = true;
      else if (this.at() !== ';') this.fail(`unexpected "${this.shown()}"`);
      this.pos++;
    }
    return { type: 'list', items };
  }

  body() {
    const list = this.list();
    if (list.items.length === 0) this.fail('a command is missing');
    return list;
  }

  andor() {
    const items = [{ op: null, node: this.pipeline() }];
    for (;;) {
      this.blank();
      const op = this.has('&&') ? '&&' : this.has('||') ? '||' : null;
      if (!op) break;
      this.pos += 2;
      this.space();
      items.push({ op, node: this.pipeline() });
    }
    return items.length === 1 ? items[0].node : { type: 'andor', items };
  }

  pipeline() {
    let negated = false;
    for (;;) {
      this.blank();
      if (this.re(/!(?=[ \t\n(])/y)) {
        this.pos++;
        if (negated) this.fail('"! !" is not supported'); // zsh rejects it
        negated = true;
      } else if (this.re(/time(?=[ \t])/y)) {
        this.pos += 4;
        this.blank();
        if (this.re(/-p(?=[ \t])/y)) this.pos += 2;
      } else break;
    }
    const stages = [this.command()];
    for (;;) {
      this.blank();
      if (!this.has('|') || this.has('||')) break;
      this.pos += this.has('|&') ? 2 : 1;
      this.space();
      stages.push(this.command());
    }
    return stages.length === 1 && !negated ? stages[0] : { type: 'pipeline', negated, stages };
  }

  // ---- commands ----

  expect(word) {
    this.space();
    const match = this.re(/[a-z{}]+/y);
    if (!match || match[0] !== word) this.fail(`"${word}" is missing`);
    this.pos += word.length;
  }

  command() {
    this.blank();
    this.depth++;
    if (this.depth > MAX_DEPTH) this.fail('nested too deeply');
    const node = this.commandBody();
    this.depth--;
    return node;
  }

  commandBody() {
    if (this.has('((')) {
      const save = this.pos;
      const depth = this.depth;
      try {
        this.pos += 2;
        this.arithmetic(newWord());
        return this.redirects({ type: 'simple', assigns: [], words: [special('((')], redirs: [] });
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        this.pos = save; // "((" can also open two subshells
        this.depth = depth;
      }
    }
    if (this.has('(')) {
      this.pos++;
      const body = this.body();
      if (this.at() !== ')') this.fail('")" is missing');
      this.pos++;
      return this.redirects({ type: 'subshell', body, redirs: [] });
    }
    if (this.re(CLOSERS)) this.fail(`unexpected "${this.re(CLOSERS)[0]}"`);
    const opener = this.re(OPENERS);
    if (!opener) return this.simple();
    this.pos += opener[0].length;
    if (opener[0] === '{') {
      const body = this.body();
      this.expect('}');
      return this.redirects({ type: 'group', body, redirs: [] });
    }
    if (opener[0] === 'if') return this.ifBlock();
    if (opener[0] === 'while' || opener[0] === 'until') {
      const condition = this.body();
      return this.loopBody([condition], []);
    }
    if (opener[0] === 'for') return this.forLoop();
    if (opener[0] === 'case') return this.caseBlock();
    if (opener[0] === '[[') return this.conditional();
    if (opener[0] === 'function') {
      this.blank();
      const name = this.word();
      this.blank();
      const parens = this.re(EMPTY_PARENS);
      if (parens) this.pos += parens[0].length;
      return this.functionBody(name);
    }
    return this.fail(`"${opener[0]}" is not supported`);
  }

  functionBody(name) {
    this.space();
    if (!this.has('{') && !this.has('(')) this.fail('unsupported function body');
    return { type: 'function', name: name.text, body: this.command() };
  }

  loopBody(conditions, words) {
    this.expect('do');
    const body = this.body();
    this.expect('done');
    return this.redirects({ type: 'branches', conditions, words, bodies: [body], redirs: [] });
  }

  ifBlock() {
    const conditions = [this.body()];
    this.expect('then');
    const bodies = [this.body()];
    for (;;) {
      if (this.re(/elif(?=[ \t\n])/y)) {
        this.pos += 4;
        conditions.push(this.body());
        this.expect('then');
        bodies.push(this.body());
        continue;
      }
      if (this.re(/else(?=[ \t\n(])/y)) {
        this.pos += 4;
        bodies.push(this.body());
      }
      this.expect('fi');
      return this.redirects({ type: 'branches', conditions, words: [], bodies, redirs: [] });
    }
  }

  forLoop() {
    const words = [];
    this.blank();
    if (this.has('((')) {
      this.pos += 2;
      const word = newWord();
      this.arithmetic(word);
      words.push(word);
    } else {
      const name = this.re(NAME);
      if (!name) this.fail('loop variable is missing');
      this.pos += name[0].length;
      this.space();
      if (this.re(/in(?=[ \t\n;])/y)) {
        this.pos += 2;
        for (;;) {
          this.blank();
          if (this.end() || ';\n'.includes(this.at())) break;
          words.push(this.word());
        }
      }
    }
    this.blank();
    if (this.at() === ';' && !this.has(';;')) this.pos++;
    return this.loopBody([], words);
  }

  caseBlock() {
    this.blank();
    const words = [this.word()];
    this.expect('in');
    const bodies = [];
    for (;;) {
      this.space();
      if (this.re(/esac(?=[ \t\n;&|()<>]|$)/y)) break;
      if (this.at() === '(') this.pos++;
      for (;;) {
        this.blank();
        this.word();
        this.blank();
        if (this.at() !== '|') break;
        this.pos++;
      }
      if (this.at() !== ')') this.fail('")" is missing in case');
      this.pos++;
      bodies.push(this.list());
      if (this.has(';;&')) this.pos += 3;
      else if (this.has(';;') || this.has(';&')) this.pos += 2;
      else if (!this.re(/esac/y)) this.fail('"esac" is missing');
    }
    this.pos += 4;
    return this.redirects({ type: 'branches', conditions: [], words, bodies, redirs: [] });
  }

  conditional() {
    const words = [special('[[')];
    for (;;) {
      for (;;) {
        this.space();
        const operator = !this.end() && '&|<>()!'.includes(this.at()) && !this.has('<(') && !this.has('>(');
        if (!operator) break;
        this.pos++;
      }
      if (this.end()) this.fail('"]]" is missing');
      const word = this.word();
      word.glob = false;
      if (word.raw === ']]') break;
      words.push(word);
    }
    return this.redirects({ type: 'simple', assigns: [], words, redirs: [] });
  }

  redirects(node) {
    for (;;) {
      this.blank();
      const redirect = this.redirect();
      if (!redirect) return node;
      node.redirs.push(redirect);
    }
  }

  redirect() {
    const match = this.re(REDIRECT);
    if (!match) return null;
    const op = match[2];
    if ((op === '<' || op === '>') && !match[1] && this.at(match[0].length) === '(') return null;
    this.pos += match[0].length;
    this.blank();
    const target = this.word();
    if (op === '<<' || op === '<<-') {
      const word = newWord();
      this.pending.push({ delimiter: target.text, strip: op === '<<-', quoted: /['"\\]/.test(target.raw), word });
      return { word, safe: true };
    }
    let safe = op === '<<<' || (target.literal && SAFE_TARGETS.has(target.text));
    if ((op === '>&' || op === '<&') && target.literal && /^(?:[0-9]+-?|-)$/.test(target.text)) safe = true;
    return { word: target, safe };
  }

  simple() {
    const node = { type: 'simple', assigns: [], words: [], redirs: [] };
    for (;;) {
      this.blank();
      const redirect = this.redirect();
      if (redirect) {
        node.redirs.push(redirect);
        continue;
      }
      if (this.end() || '\n;&|)'.includes(this.at())) break;
      const assign = node.words.length === 0 ? this.re(ASSIGN) : null;
      if (assign && this.at(assign[0].length) === '(') {
        this.pos += assign[0].length + 1;
        for (;;) {
          this.space();
          if (this.at() === ')') break;
          node.assigns.push(this.word());
        }
        this.pos++;
        node.assigns.push(special('array'));
      } else if (assign) node.assigns.push(this.word());
      else {
        const parens = node.words.length === 1 && node.assigns.length === 0 ? this.re(EMPTY_PARENS) : null;
        if (parens) {
          this.pos += parens[0].length;
          return this.functionBody(node.words[0]);
        }
        node.words.push(this.word());
      }
    }
    if (!node.words.length && !node.assigns.length && !node.redirs.length) this.fail('a command is missing');
    return node;
  }
}

function parseAt(src, depth) {
  const parser = new Parser(src, 0, depth);
  const list = parser.list();
  parser.space();
  if (!parser.end()) parser.fail(`unexpected "${parser.shown()}"`);
  if (parser.pending.length) parser.fail('here-document is not closed');
  return list;
}

export function parse(src) {
  if (src.includes(DYN)) throw new ParseError('the command contains a NUL character');
  return parseAt(src, 0);
}
