"""The last check before "answer": an allowlist. Port of src/verified.js, change both together.

It reads the command text again, with its own small reader, and accepts only
constructs that cannot end the shell, change its state or fail with the code of
another program. For anything else it returns a short reason.
"""

import re

REDIRECT = re.compile(r"(?:[12]?>>?[ \t]*/dev/null|0?<[ \t]*/dev/null|[12]?>&[12])(?=[ \t\n;&|)]|\Z)")
REDIRECT_BOTH = re.compile(r"&>>?[ \t]*/dev/null(?=[ \t\n;&|)]|\Z)")
CAPTURE = re.compile(r"[a-z_][a-z0-9_]*=\$\((?!\()")
PARAMETER = re.compile(r"\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}|[0-9@*#?$])")
PLAIN = re.compile(r"[A-Za-z0-9_./:@%+,=-]")
PLAIN_NOT_ZSH = re.compile(r"[\^~*?[\]{}!#]")
LONE = re.compile(r"(?:\[\[?|\]\]?|[!{}])(?=[ \t\n;&|()<>]|\Z)")
BLANKS = re.compile(r"[ \t]{0,9}")
LOWER_NAME = re.compile(r"[a-z_][a-z0-9_]*")
ASSIGNMENT = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)=")
SHOWN = re.compile(r"[A-Za-z0-9_.:+-]{1,40}")
KEYWORDS = {"if", "then", "elif", "else", "do", "while", "until", "{", "!"}
CLOSERS = {"fi", "done", "}"}
SHELLS = ("bash", "zsh", "dash", "sh")
OPTION_NAMES = ("errexit", "nounset", "pipefail", "xtrace")
UNARY = "-n -z -e -f -d -s -r -w -x -L -h -p -S -b -c -u -g -k".split()
BINARY = "= != -nt -ot -ef".split()
NUMERIC = "-eq -ne -lt -le -gt -ge".split()
MAX_NESTING = 4


class Unverified(Exception):
    pass


def refuse(what):
    raise Unverified(what)


class Word:
    __slots__ = ("text", "literal", "split", "quoted")

    def __init__(self):
        self.text = ""
        self.literal = True
        self.split = False
        self.quoted = False


class Reader:
    def __init__(self, source, shell, tools, nesting):
        self.source = source
        self.shell = shell
        self.tools = tools
        self.nesting = nesting
        self.pos = 0

    def at(self, index):
        return self.source[index] if index < len(self.source) else ""

    def match(self, regex):
        found = regex.match(self.source, self.pos)
        if found:
            self.pos = found.end()
        return found

    def word(self):
        """One word. An expansion becomes one NUL."""
        zsh = self.shell == "zsh"
        word = Word()
        start = self.pos
        double = False
        while True:
            c, following = self.at(self.pos), self.at(self.pos + 1)
            if c == "" and double:
                refuse("a quote that is not closed")
            if not double and (c == "" or c in " \t\n;&|()<>"):
                break
            if c == '"':
                double = not double
                word.quoted = True
            elif c == "'" and not double:
                stop = self.source.find("'", self.pos + 1)
                if stop < 0:
                    refuse("a quote that is not closed")
                word.text += self.source[self.pos + 1 : stop]
                word.quoted = True
                self.pos = stop
            elif c == "\\":
                if zsh or following in ("", "\n"):
                    refuse("a backslash in this place")
                if double and following not in '$`"\\':
                    word.text += "\\"
                word.text += following
                word.quoted = True
                self.pos += 1
            elif c == "$":
                if zsh:
                    refuse("an expansion in zsh")
                literal = '" |)' if double else " \t\n"
                if self.match(PARAMETER):
                    self.pos -= 1
                    word.text += "\0"
                    word.literal = False
                    if not double:
                        word.split = True
                elif (following != "" or not double) and following in literal:
                    word.text += c
                else:
                    refuse("an expansion other than a plain parameter")
            elif c == "`":
                refuse("a backquote")
            elif double or PLAIN.match(c) or c > "\x7f":
                if zsh and not double and c == "=" and self.pos == start and (following == "" or following not in " \t"):
                    refuse('a word that starts with "=" in zsh')
                word.text += c
            elif PLAIN_NOT_ZSH.match(c) and not (c == "#" and self.pos == start):
                # zsh treats these characters in its own way, except in "[", "[[", "!", "{" and "}".
                if zsh and not LONE.match(self.source, start):
                    refuse("an unquoted special character in zsh")
                if c in "*?[{":
                    word.split = True
                word.text += c
            else:
                refuse("a character that exitlore does not accept here")
            self.pos += 1
        if self.pos == start:
            refuse("an operator in this place")
        return word

    def check(self):
        words = []
        state = "start"  # start: a command may begin; words: inside one; closed: after ")" or "fi"
        after = None  # what the current "for" still needs
        while True:
            c, following = self.at(self.pos), self.at(self.pos + 1)
            attached = self.pos > 0 and self.source[self.pos - 1] in "0123456789}"
            ends = (
                c in ("", "\n", ")")
                or (c == ";" and following not in (";", "&"))
                or (c in ("&", "|") and following == c)
                or (c == "|" and following != "&")
            )
            if ends:
                if after == "in":
                    refuse('an unusual "for" loop')
                if after is None and words:
                    self.command(words)
                words, after, state = [], None, "start"
                if c == "":
                    return
                self.pos += 2 if c in "&|" and following == c else 1
                if c == ")":
                    following = self.at(self.pos)
                    if following != "" and following not in " \t\n;&|)":
                        refuse('text directly after ")"')
                    state = "closed"
            elif c in " \t":
                self.pos += 1
            elif c == "(":
                if state != "start" or following == "(":
                    refuse("a parenthesis in this place")
                self.pos += 1
            elif state == "start" and self.shell != "zsh" and self.match(CAPTURE):
                continue
            elif after is None and (
                self.match(REDIRECT) or (self.shell in ("bash", "zsh") and self.match(REDIRECT_BOTH))
            ):
                if state == "start":
                    refuse("a redirection before the command")
                if attached:
                    refuse("a redirection of another file descriptor")
            elif c in "<>":
                refuse("a redirection other than to /dev/null, 2>&1 or 1>&2")
            elif c in "&;|":
                refuse(f'the operator "{c}" in this place')
            else:
                if state == "closed":
                    refuse("text after the end of a block")
                begin = self.pos
                word = self.word()
                raw = self.source[begin : self.pos]
                if after == "in":
                    if raw != "in":
                        refuse('an unusual "for" loop')
                    after = "words"
                elif after == "words" or (state == "start" and raw in KEYWORDS):
                    continue
                elif state == "start" and raw in CLOSERS:
                    state = "closed"
                elif state == "start" and raw == "for":
                    self.match(BLANKS)
                    name = self.word()
                    if self.shell == "zsh" or not LOWER_NAME.fullmatch(name.text) or name.quoted:
                        refuse('an unusual "for" loop')
                    state, after = "words", "in"
                else:
                    words.append(word)
                    state = "words"

    def assignment(self, word, before):
        found = ASSIGNMENT.match(word.text)
        if not found:
            return
        if before and found.group(1) in self.tools["verified"]["environment_names"]:
            return
        if self.shell == "zsh" or not LOWER_NAME.fullmatch(found.group(1)):
            refuse("an assignment to a variable that may be special")

    def command(self, words):
        verified = self.tools["verified"]
        count = 0
        while count < len(words) and ASSIGNMENT.match(words[count].text):
            self.assignment(words[count], True)
            count += 1
        if count == len(words):
            for word in words:
                self.assignment(word, False)
            return
        words = words[count:]
        wrapped = count > 0
        while True:
            first, args = words[0], words[1:]
            text = first.text
            if not first.literal or first.quoted or (first.split and text not in ("[", "[[")):
                refuse("a program name that is not plain text")
            name = self.tools["program_name"](text)
            if name in verified["wrappers"]:
                if name == "command" and args and args[0].text == "-v":
                    return
                skip = self.tools["skip_options"](self.tools["wrapper_by_name"][name], args)
                if skip is None or skip >= len(args):
                    refuse(f"these options of {name}")
                for word in args[:skip]:
                    if not word.literal or word.split:
                        refuse(f"these options of {name}")
                    if name == "time" and word.text.startswith("-") and word.text not in ("-p", "-f"):
                        refuse(f"these options of {name}")
                    if name == "env":
                        self.assignment(word, True)
                words, wrapped = args[skip:], True
                continue
            if name in SHELLS:
                return self.shell_command(name, args)
            if name in ("test", "[") or text == "[[":
                return self.condition(text, args)
            if name in verified["external_tools"] or name in verified["external_programs"] or "/" in text:
                return
            if not wrapped and text in verified["plain_builtins"]:
                return
            if text == "type" and not wrapped and not any(w.text.startswith("-") for w in args):
                return  # zsh: a bad option gives 1
            if text == "printf" and not wrapped and args and args[0].literal and not args[0].text.startswith("-"):
                return
            if text == "set" and not wrapped and self.options(args):
                return
            if text == "exit" and not wrapped and len(args) == 1 and re.fullmatch(r"[0-9]{1,3}", args[0].text):
                return
            if text == "read" and self.shell != "zsh" and args:
                if all((i == 0 and w.text == "-r") or LOWER_NAME.fullmatch(w.text) for i, w in enumerate(args)):
                    return
            refuse(f'"{text if SHOWN.fullmatch(text) else "a program"}", which exitlore has not verified')

    def options(self, args):
        i = 0
        while i < len(args):
            if re.fullmatch(r"-[eux]*o", args[i].text):
                i += 1
                if i >= len(args) or args[i].text not in OPTION_NAMES:
                    return False
            elif not re.fullmatch(r"-[eux]+", args[i].text):
                return False
            i += 1
        return i > 0

    def shell_command(self, name, args):
        at = next((i for i, w in enumerate(args) if re.fullmatch(r"-[eux]*c", w.text)), -1)
        if at < 0 or at != len(args) - 2 or not args[at + 1].literal or (at > 0 and not self.options(args[:at])):
            refuse(f"this use of {name}")
        if self.nesting >= MAX_NESTING:
            refuse("shells that are nested too deeply")
        Reader(args[at + 1].text, name, self.tools, self.nesting + 1).check()

    def condition(self, name, args):
        what = "a condition that exitlore has not verified"
        double = name == "[["
        if name != "test" and not name.endswith("/test"):
            if not args or args[-1].text != ("]]" if double else "]"):
                refuse(what)
            args = args[:-1]
        if len(args) > 1 and args[0].text == "!" and not (len(args) == 3 and args[1].text in BINARY):
            args = args[1:]

        def one(word):
            return not word.split or (double and not word.literal and word.text == "\0")

        def integer(word):
            return re.fullmatch(r"-?[0-9]{1,9}", word.text) is not None

        good = all(one(w) for w in args) and (not double or self.shell in ("bash", "zsh"))
        if len(args) == 2:
            good = good and args[0].literal and args[0].text in UNARY
        elif len(args) == 3:
            op = args[1]
            numeric = (not double and self.shell != "zsh") or (integer(args[0]) and integer(args[2]))
            good = good and op.literal and (
                op.text in BINARY
                or (op.text == "==" and (double or self.shell == "bash"))
                or (op.text in NUMERIC and numeric)
            )
        elif len(args) != 1:
            good = False
        if not good:
            refuse(what)


def unverified(command, shell, verified, wrapper_by_name, skip_options, program_name):
    """Returns None when every part of the command is on the allowlist, else what is not."""
    if shell not in SHELLS:
        shown = shell if re.fullmatch(r"[a-z0-9]{1,20}", shell) else "unknown"
        return f'the shell "{shown}", which exitlore has not verified'
    tools = {
        "verified": verified,
        "wrapper_by_name": wrapper_by_name,
        "skip_options": skip_options,
        "program_name": program_name,
    }
    try:
        Reader(command, shell, tools, 0).check()
        return None
    except Unverified as reason:
        return str(reason)
