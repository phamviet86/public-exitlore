"""Port of src/parser.js. Change both files together."""

import re


class ParseError(Exception):
    pass


MAX_DEPTH = 25
CLOSERS = re.compile(r"(?:then|elif|else|fi|do|done|esac|\})(?=[ \t\n;&|()<>]|\Z)")
OPENERS = re.compile(r"(?:if|while|until|for|case|function|select|coproc|\{|\[\[)(?=[ \t\n]|\Z)")
REDIRECT = re.compile(r"([0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})?(&>>|&>|<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)")
ASSIGN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]\n]*\])?\+?=")
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
EMPTY_PARENS = re.compile(r"\([ \t]*\)")
BANG = re.compile(r"!(?=[ \t\n(])")
TIME = re.compile(r"time(?=[ \t])")
TIME_P = re.compile(r"-p(?=[ \t])")
RESERVED = re.compile(r"[a-z{}]+")
ELIF = re.compile(r"elif(?=[ \t\n])")
ELSE = re.compile(r"else(?=[ \t\n(])")
IN = re.compile(r"in(?=[ \t\n;])")
ESAC = re.compile(r"esac(?=[ \t\n;&|()<>]|\Z)")
ESAC_START = re.compile(r"esac")
# ${...} bodies that cannot abort the shell. Everything else is a risk.
SAFE_PARAM = re.compile(
    r"(?:[#!]?(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[[@*A-Za-z0-9_]+\])?"
    r"|[A-Za-z_0-9@*]+(?:\[[@*A-Za-z0-9_]+\])?(?::?[-+=]|#|%|/|\^|,)[\s\S]*)\Z"
)
HAS_DEFAULT = re.compile(r"[A-Za-z_0-9@*]+(?:\[[@*A-Za-z0-9_]+\])?:?[-+=]")
SAFE_TARGETS = {"/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin"}
FD_TARGET = re.compile(r"(?:[0-9]+-?|-)\Z")
DYN = "\0"


class Word:
    """See newWord() in src/parser.js for the meaning of each field."""

    __slots__ = ("text", "raw", "literal", "split", "glob", "risk", "param", "subs")

    def __init__(self, text=""):
        self.text = text
        self.raw = text
        self.literal = True
        self.split = False
        self.glob = False
        self.risk = False
        self.param = False
        self.subs = []


def simple_node(words=None):
    return {"type": "simple", "assigns": [], "words": words or [], "redirs": []}


class Parser:
    def __init__(self, src, pos, depth):
        self.src = src
        self.pos = pos
        self.depth = depth
        self.pending = []
        if depth > MAX_DEPTH:
            self.fail("nested too deeply")

    def fail(self, message):
        raise ParseError(message)

    def has(self, text):
        return self.src.startswith(text, self.pos)

    def at(self, offset=0):
        index = self.pos + offset
        return self.src[index] if index < len(self.src) else ""

    def re(self, regex):
        return regex.match(self.src, self.pos)

    def end(self):
        return self.pos >= len(self.src)

    def is_in(self, chars, offset=0):
        c = self.at(offset)
        return c != "" and c in chars

    # ---- blanks, newlines and here-documents ----

    def blank(self):
        while True:
            if self.is_in(" \t"):
                self.pos += 1
            elif self.has("\\\n"):
                self.pos += 2
            else:
                break
        if self.at() == "#":
            while not self.end() and self.at() != "\n":
                self.pos += 1

    def newline(self):
        self.pos += 1
        pending, self.pending = self.pending, []
        for doc in pending:
            self.heredoc(*doc)

    def space(self):
        while True:
            self.blank()
            if self.at() != "\n":
                return
            self.newline()

    def heredoc(self, delimiter, strip, quoted, word):
        body = ""
        while True:
            if self.end():
                self.fail("here-document is not closed")
            stop = self.src.find("\n", self.pos)
            if stop < 0:
                stop = len(self.src)
            line = self.src[self.pos : stop]
            self.pos = min(stop + 1, len(self.src))
            if strip:
                line = line.lstrip("\t")
            if line == delimiter:
                break
            body += line + "\n"
        if not quoted:
            Parser(body, 0, self.depth + 1).quoted_text(word, None)

    # ---- words ----

    def quoted_text(self, word, close):
        while True:
            if self.end():
                if close is None:
                    return
                self.fail("a quote is not closed")
            c = self.at()
            if c == close:
                self.pos += 1
                return
            if c == "\\":
                following = self.at(1)
                if following == "":
                    word.text += "\\"
                elif following != "\n":
                    word.text += following if following in '$`"\\' else "\\" + following
                self.pos += 2
            elif c == "$":
                self.dollar(word, True)
            elif c == "`":
                self.backtick(word, True)
            else:
                word.text += c
                self.pos += 1

    def single_quote(self, word):
        stop = self.src.find("'", self.pos + 1)
        if stop < 0:
            self.fail("a quote is not closed")
        word.text += self.src[self.pos + 1 : stop]
        self.pos = stop + 1

    def dynamic(self, word, quoted):
        word.text += DYN
        word.literal = False
        if not quoted:
            word.split = True

    def nested(self, start):
        inner = Parser(self.src, start, self.depth + 1)
        result = inner.list()
        if inner.at() != ")":
            self.fail("a substitution is not closed")
        if inner.pending:
            self.fail("here-document is not closed")
        self.pos = inner.pos + 1
        return result

    def backtick(self, word, quoted):
        inner = ""
        self.pos += 1
        while self.at() != "`":
            if self.end():
                self.fail("a backquote is not closed")
            if self.at() == "\\" and self.is_in("$`\\", 1):
                self.pos += 1
            inner += self.at()
            self.pos += 1
        self.pos += 1
        word.subs.append(parse_at(inner, self.depth + 1))
        self.dynamic(word, quoted)

    def balanced(self, word, opening, closing):
        start = self.pos
        level = 1
        while True:
            if self.end():
                self.fail(f'"{closing}" is missing')
            c = self.at()
            if c == "\\":
                self.pos += 2
            elif c == "'" and closing == "}":
                self.single_quote(word)
            elif c == '"':
                self.pos += 1
                self.quoted_text(word, '"')
            elif c == "$":
                self.dollar(word, True)
            elif c == "`":
                self.backtick(word, True)
            else:
                self.pos += 1
                if c == closing:
                    level -= 1
                elif c == opening:
                    level += 1
                if level == 0:
                    return self.src[start : self.pos - 1]

    def arithmetic(self, word):
        self.balanced(word, "(", ")")
        if self.at() != ")":
            self.fail("arithmetic is not closed")
        self.pos += 1
        word.risk = True

    def dollar(self, word, quoted):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            self.fail("nested too deeply")
        self.expansion(word, quoted)
        self.depth -= 1

    def expansion(self, word, quoted):
        following = self.at(1)
        scratch = Word()
        if self.has("$(("):
            self.pos += 3
            self.arithmetic(scratch)
            word.risk = True
        elif following == "(":
            word.subs.append(self.nested(self.pos + 2))
        elif following == "{":
            self.pos += 2
            body = self.balanced(scratch, "{", "}")
            if not SAFE_PARAM.match(body) or scratch.risk:
                word.risk = True
            if not HAS_DEFAULT.match(body) or scratch.param:
                word.param = True
        elif following == "[":
            self.pos += 2
            self.balanced(scratch, "[", "]")
            word.risk = True
        elif following == "'" and not quoted:
            self.pos += 2
            plain = True
            while self.at() != "'":
                if self.end():
                    self.fail("a quote is not closed")
                if self.at() == "\\":
                    plain = False
                    self.pos += 2
                else:
                    word.text += self.at()
                    self.pos += 1
            self.pos += 1
            if not plain:
                self.dynamic(word, True)
            return
        elif following == '"' and not quoted:
            self.pos += 2
            self.quoted_text(word, '"')
            return
        elif NAME.match(following):
            self.pos += 1
            self.pos = self.re(NAME).end()
            word.param = True
        elif following != "" and following in "0123456789":
            self.pos += 2
            word.param = True
        elif following != "" and following in "@*#?$!-":
            self.pos += 2
        else:
            word.text += "$"
            self.pos += 1
            return
        self.dynamic(word, quoted)

    def word(self):
        word = Word()
        start = self.pos
        brace = False
        while not self.end():
            c = self.at()
            if c in "<>" and self.at(1) == "(":
                self.nested(self.pos + 2)
                self.dynamic(word, True)
            elif c in " \t\n;&|()<>":
                break
            elif c == "\\":
                if self.at(1) == "":
                    self.fail("trailing backslash")
                if self.at(1) != "\n":
                    word.text += self.at(1)
                self.pos += 2
            elif c == "'":
                self.single_quote(word)
            elif c == '"':
                self.pos += 1
                self.quoted_text(word, '"')
            elif c == "$":
                self.dollar(word, False)
            elif c == "`":
                self.backtick(word, False)
            else:
                if c in "*?[":
                    word.glob = True
                if self.pos == start and (c == "=" or (c == "~" and (self.at(1) or " ") not in "/ \t\n;&|)")):
                    word.glob = True
                if c == "{":
                    brace = True
                if brace and c in ",.":
                    word.literal = False  # brace expansion
                    word.split = True
                word.text += c
                self.pos += 1
        if self.pos == start:
            self.fail(f'unexpected "{self.at() or "end of command"}"')
        word.raw = self.src[start : self.pos]
        if word.raw == "[":
            word.glob = False  # the test command, not a pattern
        return word

    # ---- lists and pipelines ----

    def at_stop(self):
        return self.end() or self.at() == ")" or self.has(";;") or self.has(";&") or self.re(CLOSERS) is not None

    def list(self):
        items = []
        while True:
            self.space()
            if self.at_stop():
                break
            item = {"node": self.andor(), "background": False}
            items.append(item)
            self.blank()
            if self.end() or self.at() == "\n":
                continue
            if self.at() == ")" or self.has(";;") or self.has(";&"):
                break
            if self.at() == "&":
                item["background"] = True
            elif self.at() != ";":
                self.fail(f'unexpected "{self.at()}"')
            self.pos += 1
        return {"type": "list", "items": items}

    def body(self):
        result = self.list()
        if not result["items"]:
            self.fail("a command is missing")
        return result

    def andor(self):
        items = [{"op": None, "node": self.pipeline()}]
        while True:
            self.blank()
            op = "&&" if self.has("&&") else "||" if self.has("||") else None
            if not op:
                break
            self.pos += 2
            self.space()
            items.append({"op": op, "node": self.pipeline()})
        return items[0]["node"] if len(items) == 1 else {"type": "andor", "items": items}

    def pipeline(self):
        negated = False
        while True:
            self.blank()
            if self.re(BANG):
                self.pos += 1
                if negated:
                    self.fail('"! !" is not supported')  # zsh rejects it
                negated = True
            elif self.re(TIME):
                self.pos += 4
                self.blank()
                if self.re(TIME_P):
                    self.pos += 2
            else:
                break
        stages = [self.command()]
        while True:
            self.blank()
            if not self.has("|") or self.has("||"):
                break
            self.pos += 2 if self.has("|&") else 1
            self.space()
            stages.append(self.command())
        if len(stages) == 1 and not negated:
            return stages[0]
        return {"type": "pipeline", "negated": negated, "stages": stages}

    # ---- commands ----

    def expect(self, word):
        self.space()
        match = self.re(RESERVED)
        if not match or match.group() != word:
            self.fail(f'"{word}" is missing')
        self.pos += len(word)

    def command(self):
        self.blank()
        self.depth += 1
        if self.depth > MAX_DEPTH:
            self.fail("nested too deeply")
        node = self.command_body()
        self.depth -= 1
        return node

    def command_body(self):
        if self.has("(("):
            save, depth = self.pos, self.depth
            try:
                self.pos += 2
                self.arithmetic(Word())
                return self.redirects(simple_node([Word("((")]))
            except ParseError:
                self.pos, self.depth = save, depth  # "((" can also open two subshells
        if self.has("("):
            self.pos += 1
            body = self.body()
            if self.at() != ")":
                self.fail('")" is missing')
            self.pos += 1
            return self.redirects({"type": "subshell", "body": body, "redirs": []})
        closer = self.re(CLOSERS)
        if closer:
            self.fail(f'unexpected "{closer.group()}"')
        opener = self.re(OPENERS)
        if not opener:
            return self.simple()
        keyword = opener.group()
        self.pos += len(keyword)
        if keyword == "{":
            body = self.body()
            self.expect("}")
            return self.redirects({"type": "group", "body": body, "redirs": []})
        if keyword == "if":
            return self.if_block()
        if keyword in ("while", "until"):
            condition = self.body()
            return self.loop_body([condition], [])
        if keyword == "for":
            return self.for_loop()
        if keyword == "case":
            return self.case_block()
        if keyword == "[[":
            return self.conditional()
        if keyword == "function":
            self.blank()
            name = self.word()
            self.blank()
            parens = self.re(EMPTY_PARENS)
            if parens:
                self.pos = parens.end()
            return self.function_body(name)
        return self.fail(f'"{keyword}" is not supported')

    def function_body(self, name):
        self.space()
        if not self.has("{") and not self.has("("):
            self.fail("unsupported function body")
        return {"type": "function", "name": name.text, "body": self.command()}

    def branches(self, conditions, words, bodies):
        return self.redirects(
            {"type": "branches", "conditions": conditions, "words": words, "bodies": bodies, "redirs": []}
        )

    def loop_body(self, conditions, words):
        self.expect("do")
        body = self.body()
        self.expect("done")
        return self.branches(conditions, words, [body])

    def if_block(self):
        conditions = [self.body()]
        self.expect("then")
        bodies = [self.body()]
        while True:
            if self.re(ELIF):
                self.pos += 4
                conditions.append(self.body())
                self.expect("then")
                bodies.append(self.body())
                continue
            if self.re(ELSE):
                self.pos += 4
                bodies.append(self.body())
            self.expect("fi")
            return self.branches(conditions, [], bodies)

    def for_loop(self):
        words = []
        self.blank()
        if self.has("(("):
            self.pos += 2
            word = Word()
            self.arithmetic(word)
            words.append(word)
        else:
            name = self.re(NAME)
            if not name:
                self.fail("loop variable is missing")
            self.pos = name.end()
            self.space()
            if self.re(IN):
                self.pos += 2
                while True:
                    self.blank()
                    if self.end() or self.at() in ";\n":
                        break
                    words.append(self.word())
        self.blank()
        if self.at() == ";" and not self.has(";;"):
            self.pos += 1
        return self.loop_body([], words)

    def case_block(self):
        self.blank()
        words = [self.word()]
        self.expect("in")
        bodies = []
        while True:
            self.space()
            if self.re(ESAC):
                break
            if self.at() == "(":
                self.pos += 1
            while True:
                self.blank()
                self.word()
                self.blank()
                if self.at() != "|":
                    break
                self.pos += 1
            if self.at() != ")":
                self.fail('")" is missing in case')
            self.pos += 1
            bodies.append(self.list())
            if self.has(";;&"):
                self.pos += 3
            elif self.has(";;") or self.has(";&"):
                self.pos += 2
            elif not self.re(ESAC_START):
                self.fail('"esac" is missing')
        self.pos += 4
        return self.branches([], words, bodies)

    def conditional(self):
        words = [Word("[[")]
        while True:
            while True:
                self.space()
                if not (self.is_in("&|<>()!") and not self.has("<(") and not self.has(">(")):
                    break
                self.pos += 1
            if self.end():
                self.fail('"]]" is missing')
            word = self.word()
            word.glob = False
            if word.raw == "]]":
                break
            words.append(word)
        return self.redirects(simple_node(words))

    def redirects(self, node):
        while True:
            self.blank()
            redirect = self.redirect()
            if not redirect:
                return node
            node["redirs"].append(redirect)

    def redirect(self):
        match = self.re(REDIRECT)
        if not match:
            return None
        op = match.group(2)
        if op in ("<", ">") and not match.group(1) and self.at(len(match.group())) == "(":
            return None
        self.pos = match.end()
        self.blank()
        target = self.word()
        if op in ("<<", "<<-"):
            word = Word()
            quoted = any(c in target.raw for c in "'\"\\")
            self.pending.append((target.text, op == "<<-", quoted, word))
            return {"word": word, "safe": True}
        safe = op == "<<<" or (target.literal and target.text in SAFE_TARGETS)
        if op in (">&", "<&") and target.literal and FD_TARGET.match(target.text):
            safe = True
        return {"word": target, "safe": safe}

    def simple(self):
        node = simple_node()
        while True:
            self.blank()
            redirect = self.redirect()
            if redirect:
                node["redirs"].append(redirect)
                continue
            if self.end() or self.at() in "\n;&|)":
                break
            assign = self.re(ASSIGN) if not node["words"] else None
            if assign and self.at(len(assign.group())) == "(":
                self.pos = assign.end() + 1
                while True:
                    self.space()
                    if self.at() == ")":
                        break
                    node["assigns"].append(self.word())
                self.pos += 1
                node["assigns"].append(Word("array"))
            elif assign:
                node["assigns"].append(self.word())
            else:
                parens = self.re(EMPTY_PARENS) if len(node["words"]) == 1 and not node["assigns"] else None
                if parens:
                    self.pos = parens.end()
                    return self.function_body(node["words"][0])
                node["words"].append(self.word())
        if not node["words"] and not node["assigns"] and not node["redirs"]:
            self.fail("a command is missing")
        return node


def parse_at(src, depth):
    parser = Parser(src, 0, depth)
    result = parser.list()
    parser.space()
    if not parser.end():
        parser.fail(f'unexpected "{parser.at()}"')
    if parser.pending:
        parser.fail("here-document is not closed")
    return result


def parse(src):
    if DYN in src:
        raise ParseError("the command contains a NUL character")
    return parse_at(src, 0)
