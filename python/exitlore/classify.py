"""Reference classifier, port of src/exitlore.js. Change both files together.

All knowledge about programs is in data/. Set EXITLORE_DATA to use another copy.
"""

import json
import os
import re
from pathlib import Path

from .parser import ParseError, parse
from .verified import unverified

MAX_SHELL_NESTING = 4
MAX_BYTES = 65536
# 124 to 127 and everything from 128 up are never reported as an answer.
NEVER_ANSWER_FROM = 124
ZSH_KEEPS_STATUS = (
    "zsh may have stopped at a failed expansion, and then it ends with the code of an earlier command."
)
SET_FAILED = 'The shell may not know an option given to "set", which ends some shells.'
ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")
NUMERIC_FLAG = re.compile(r"-[0-9]+\Z")
LETTER_FLAGS = re.compile(r"-[A-Za-z]+\Z")
DIGITS = re.compile(r"[0-9]{1,9}\Z")
SET_E = re.compile(r"-[A-Za-z]*e")
SET_U = re.compile(r"-[A-Za-z]*u")

_data = None


def load_data():
    """Returns the data set: shell, tools, wrappers and two name indexes."""
    global _data
    if _data is None:
        root = Path(os.environ.get("EXITLORE_DATA") or Path(__file__).resolve().parents[2] / "data")

        def read(path):
            return json.loads(path.read_text(encoding="utf-8"))

        tools = [read(path) for path in sorted((root / "tools").glob("*.json"))]
        wrappers = read(root / "wrappers.json")["wrappers"]
        _data = {
            "shell": read(root / "shell.json"),
            "tools": tools,
            "wrappers": wrappers,
            "verified": read(root / "verified.json"),
            "tool_by_name": {name: tool for tool in tools for name in tool["commands"]},
            "wrapper_by_name": {name: wrapper for wrapper in wrappers for name in wrapper["commands"]},
        }
    return _data


def in_codes(codes, code):
    return any(c == code if isinstance(c, int) else c["from"] <= code <= c["to"] for c in codes)


def candidate(program, cls, reason, meaning, rule=None, next=None, docs=None):
    return {
        "program": program,
        "class": cls,
        "reason": reason,
        "rule": rule,
        "meaning": meaning,
        "next": next,
        "docs": docs,
    }


def undecided(reason, meaning, program=None):
    return [candidate(program, "unknown", reason, meaning)]


class Context:
    def __init__(self, shell, options, nesting):
        self.shell = shell
        self.options = dict(options)
        self.nesting = nesting
        self.functions = set()


# ---- flags and rules --------------------------------------------------------


def split_subcommand(tool, args):
    if not tool.get("subcommands"):
        return None, args, []
    values = tool.get("global_value_flags", [])
    found = []
    prefix = tool.get("toolchain_prefix")
    i = 0
    while i < len(args):
        text = args[i].text
        if text.startswith("-"):
            found.append(text.split("=", 1)[0])
        if text in values:
            i += 2
        elif text.startswith("-") or (prefix and text.startswith(prefix)):
            i += 1
        else:
            return (text if args[i].literal else None), args[i + 1 :], found
    return None, [], found


def read_arguments(tool, subcommand, args):
    values = tool.get("value_flags", []) + tool.get("subcommand_value_flags", {}).get(subcommand, [])
    flags, operands, split = [], [], False
    i = 0
    while i < len(args):
        text = args[i].text
        if text == "--":
            break
        if args[i].split:
            split = True
        if not text.startswith("-") or text == "-":
            operands.append(args[i])
        elif text.startswith("--") or tool.get("single_dash_long"):
            name = text.split("=", 1)[0]
            flags.append(name)
            if name in values and "=" not in text:
                i += 1
        else:
            for j in range(1, len(text)):
                flag = "-" + text[j]
                flags.append(flag)
                if flag in values:
                    if j == len(text) - 1:
                        i += 1
                    break
        i += 1
    operands.extend(args[i + 1 :])
    return flags, operands, split


def applies(rule, subcommand, flags, operands, split, args, shell, globals_known):
    when = rule.get("when", {})
    if "subcommand" in when and subcommand not in when["subcommand"]:
        return False
    if "shell" in when and shell not in when["shell"]:
        return False
    if "any_flag" in when and not any(f in flags for f in when["any_flag"]):
        return False
    if "every_flag" in when and not all(f in flags for f in when["every_flag"]):
        return False
    if "only_flags" in when and not (globals_known and all(f in when["only_flags"] for f in flags)):
        return False
    if when.get("literal") and any(not w.literal or w.split or w.glob for w in args):
        return False
    if "operands" in when and len(operands) != when["operands"]:
        return False
    if "max_operands" in when and len(operands) > when["max_operands"]:
        return False
    if "no_flag" in when:
        # An unambiguous prefix of a long flag is accepted by many tools.
        def hit(f):
            return any(g == f or (g.startswith("--") and len(g) > 4 and f.startswith(g)) for g in flags)

        if split or any(hit(f) for f in when["no_flag"]):
            return False
    if "no_text" in when and any(not w.literal or any(t in w.text for t in when["no_text"]) for w in args):
        return False
    if "operand_pattern" in when:
        if not operands or not operands[0].literal or not re.fullmatch(when["operand_pattern"], operands[0].text):
            return False
    return True


def rules_for(tool, args, shell):
    subcommand, rest, found = split_subcommand(tool, args)
    known = all(flag in tool.get("only_global_flags", []) for flag in found)
    flags, operands, split = read_arguments(tool, subcommand, rest)
    return [r for r in tool["rules"] if applies(r, subcommand, flags, operands, split, rest, shell, known)]


def from_rule(program, rule, reason):
    return candidate(program, rule["class"], reason, rule["meaning"], rule["id"], rule.get("next"), rule["docs"])


def shell_code(program, code):
    shell = load_data()["shell"]
    for rule in shell["codes"]:
        if code in rule["exit"]:
            return from_rule(program, rule, "shell-code")
    signals = shell["signals"]
    for signal in signals["names"]:
        if 128 + signal["number"] == code:
            meaning = f"Probably ended by signal {signal['number']} ({signal['name']})."
            return candidate(program, "error", "signal", meaning, "signal", signals["next"], signals["docs"])
    return None


def program_result(name, args, code, ctx):
    tool = load_data()["tool_by_name"].get(name)
    if tool:
        for rule in rules_for(tool, args, ctx.shell):
            if in_codes(rule["exit"], code):
                return from_rule(name, rule, "rule")
    general = shell_code(name, code)
    if general:
        return general
    if name in load_data()["shell"]["output_only"]:
        return undecided("no-rule", f"{name} fails only when its output cannot be written.", name)[0]
    if tool:
        meaning = f"exitlore has no verified meaning for exit {code} of {name} used this way."
        return undecided("no-rule", meaning, name)[0]
    return undecided("unknown-program", f"exitlore has no data for {name}.", name)[0]


# ---- which program does a simple command run? -------------------------------


def program_name(text):
    if "/" not in text:
        return text
    data = load_data()
    folder, name = text.rsplit("/", 1)
    if folder in data["shell"]["system_directories"]:
        return name
    # "bin/test" is often a script of the project, so it never gives an answer.
    known = folder.split("/")[-1] in data["shell"]["program_directories"]
    tool = data["tool_by_name"].get(name) if known else None
    return name if tool and all(rule["class"] != "answer" for rule in tool["rules"]) else text


def skip_options(wrapper, args):
    """Index of the wrapped command inside args, or None when an option is unknown."""
    required = wrapper.get("required_flag")
    ready = not required
    values, known = wrapper["value_flags"], wrapper["flags"]
    i = 0
    while i < len(args):
        text = args[i].text
        if text == "--":
            i += 1
            break
        if wrapper.get("assignments") and ASSIGNMENT.match(text):
            i += 1
            continue
        if not text.startswith("-"):
            break
        if text == required:
            ready = True
            i += 1
            break
        if wrapper.get("numeric_flag") and NUMERIC_FLAG.match(text):
            i += 1
            continue
        if text == "-":
            if not wrapper.get("lone_dash"):
                return None
            i += 1
            continue
        if text.startswith("--"):
            name = text.split("=", 1)[0]
            if name in values:
                if "=" not in text:
                    i += 1
            elif name not in known:
                return None
            i += 1
            continue
        for j in range(1, len(text)):
            flag = "-" + text[j]
            if flag in values:
                if j == len(text) - 1:
                    i += 1
                break
            if flag not in known:
                return None
        i += 1
    if not ready:
        return None
    if wrapper.get("assignments"):
        while i < len(args) and ASSIGNMENT.match(args[i].text):
            i += 1
    return i + wrapper.get("positional", 0)


def apply_option(options, name):
    if name in ("errexit", "nounset", "pipefail"):
        options[name] = True


def shell_program(name, args, code, ctx):
    options = dict(ctx.options)
    found = False
    i = 0
    while i < len(args):
        text = args[i].text
        if not args[i].literal:
            return undecided("dynamic-command", f"The arguments of {name} are built at run time.", name)
        if not LETTER_FLAGS.match(text):
            break
        if "e" in text:
            options["errexit"] = True
        if "u" in text:
            options["nounset"] = True
        if "c" in text:
            found = True
        if "o" in text:
            i += 1
            apply_option(options, args[i].text if i < len(args) else None)
        i += 1
    if not found:
        return undecided("script", f"{name} runs a script or reads commands that exitlore cannot see.", name)
    if i >= len(args):
        return undecided("no-command", f"{name} -c has no command.", name)
    if not args[i].literal:
        return undecided("dynamic-command", f"The command string of {name} -c contains expansions.", name)
    if ctx.nesting >= MAX_SHELL_NESTING:
        return undecided("parse-error", "Shells are nested too deeply.", name)
    return evaluate(args[i].text, code, name, options, ctx.nesting + 1)


def run_words(words, code, ctx):
    data = load_data()
    extra = []
    while True:
        if not words:
            return undecided("no-command", "There is no command here that could have set the code.") + extra
        first, args = words[0], words[1:]
        if not first.literal or first.glob:
            general = shell_code(None, code)
            found = [general] if general else undecided("dynamic-command", "The program name is built at run time.")
            return found + extra
        name = program_name(first.text)
        if name in ctx.functions:
            return undecided("function", f"{name} is a function or alias defined in this command.", name) + extra
        if name in data["shell"]["shells"]:
            return shell_program(name, args, code, ctx) + extra
        if name in data["shell"]["explicit_exit"]:
            return explicit_exit(words, code) + extra
        wrapper = data["wrapper_by_name"].get(name)
        if not wrapper or (args and args[0].text in wrapper.get("tool_flags", [])):
            return [program_result(name, args, code, ctx)] + extra
        own = next((r for r in wrapper["rules"] if in_codes(r["exit"], code)), None)
        if own:
            extra.append(from_rule(name, own, "wrapper"))
        skip = skip_options(wrapper, args)
        # A shell can set the same code itself, and --preserve-status passes it on.
        inner = args[skip] if skip is not None and skip < len(args) else None
        if own and own["reserved"] and not passes_on(args[:skip], inner):
            return extra
        if skip is None:
            general = shell_code(name, code)
            meaning = f"exitlore does not know these options of {name}."
            return ([general] if general else undecided("wrapper-options", meaning, name)) + extra
        if skip >= len(args):
            return [program_result(name, args, code, ctx)] + extra
        words = args[skip:]


def passes_on(options, inner):
    if any(w.text == "--preserve-status" for w in options):
        return True
    return inner is not None and (not inner.literal or program_name(inner.text) in load_data()["shell"]["shells"])


def explicit_exit(words, code):
    if len(words) > 1 and words[1].literal and DIGITS.match(words[1].text) and int(words[1].text) % 256 != code:
        return []
    return undecided("explicit-exit", f'The command sets the code itself with "{words[0].text}".', words[0].text)


# ---- which commands can set the final code? ---------------------------------


def all_words(node):
    return node.get("assigns", []) + node.get("words", []) + [r["word"] for r in node.get("redirs", [])]


def parts_of(node):
    return (
        node.get("conditions", [])
        + node.get("bodies", [])
        + node.get("stages", [])
        + [item["node"] for item in node.get("items", [])]
    )


def expansion_risk(node, code, ctx, glob_aborts):
    words = all_words(node)
    aborts = any(w.risk or (w.param and ctx.options["nounset"]) for w in words)
    if aborts and ctx.shell == "zsh":
        # zsh stops here and keeps the status of the command before.
        return [shell_code(None, code) or undecided("expansion", ZSH_KEEPS_STATUS)[0]]
    if code not in (1, 2, 127) or not (aborts or (glob_aborts and any(w.glob for w in words))):
        return []
    return [candidate(None, "error", "expansion", "The shell may have rejected an expansion before the command ran.")]


def redirect_risk(node, code):
    if code not in (1, 2) or all(r["safe"] for r in node.get("redirs", [])):
        return []
    meaning = "The shell may have failed to open a redirected file, so the command never ran."
    return [candidate(None, "error", "redirection", meaning)]


def last(node, code, ctx):
    """Candidates for "this node finished last with status `code`" (code > 0)."""
    kind = node["type"]
    glob_aborts = ctx.shell == "zsh" or ctx.options["failglob"]
    risks = expansion_risk(node, code, ctx, glob_aborts) + redirect_risk(node, code)
    if kind == "simple":
        if node["words"]:
            first = node["words"][0]
            always_zero = load_data()["shell"]["always_zero"]
            if first.literal and first.text in always_zero and first.text not in ctx.functions:
                return risks
            return run_words(node["words"], code, ctx) + risks
        subs = [sub for word in node["assigns"] for sub in word.subs]
        if subs:
            return last(subs[-1], code, ctx) + risks
        return risks or undecided("no-command", "There is no command here that could have set the code.")
    if kind in ("subshell", "group"):
        return last(node["body"], code, ctx) + risks
    if kind == "branches":
        result = []
        for part in node["conditions"]:
            result += early(part, code, ctx)
        for part in node["bodies"]:
            result += early(part, code, ctx) + last(part, code, ctx)
        return result + risks
    if kind == "pipeline":
        return pipeline(node, code, ctx)
    if kind == "andor":
        # After "||" only the right side, or a shell that stopped earlier, can
        # give a non-zero status. After "&&" either side can.
        items = node["items"]
        start = max((i for i, item in enumerate(items) if item["op"] == "||"), default=0)
        result = []
        for i, item in enumerate(items):
            if i < len(items) - 1:
                result += early(item["node"], code, ctx)
            if i >= start:
                result += last(item["node"], code, ctx)
        return result
    if kind == "list":
        result = []
        for i, item in enumerate(node["items"]):
            if i == len(node["items"]) - 1:
                if item["background"]:
                    meaning = "The last command runs in the background, so its code is not the one reported."
                    result += undecided("background", meaning)
                else:
                    result += last(item["node"], code, ctx)
                continue
            result += early(item["node"], code, ctx)
            if ctx.options["errexit"] and not item["background"]:
                result += last(item["node"], code, ctx)
        return result
    return []  # a function definition


def pipeline(node, code, ctx):
    if not node["negated"]:
        stages = node["stages"] if ctx.options["pipefail"] else node["stages"][-1:]
        return [c for stage in stages for c in last(stage, code, ctx)]
    aborts = [c for stage in node["stages"] for c in early(stage, code, ctx)]
    # In zsh a pattern without a match gives 1 even after "!".
    aborts += expansion_risk(node["stages"][-1], code, ctx, ctx.shell == "zsh")
    return negated(node["stages"][-1], ctx) + aborts if code == 1 else aborts


def negated(stage, ctx):
    """ "! cmd" gives 1 only when cmd succeeded: an answer when cmd is a yes/no question."""
    meaning = 'The command after "!" succeeded, and "!" turned that into 1.'
    if stage["type"] != "simple" or not stage["words"] or not stage["words"][0].literal:
        return undecided("negated", meaning)
    name = program_name(stage["words"][0].text)
    tool = None if name in ctx.functions else load_data()["tool_by_name"].get(name)
    if tool and any(r["class"] == "answer" for r in rules_for(tool, stage["words"][1:], ctx.shell)):
        return [candidate(name, "answer", "negated", meaning)]
    return undecided("negated", meaning, name)


def early(node, code, ctx):
    """Candidates for "the shell stopped inside this node"."""
    shell = load_data()["shell"]
    result = expansion_risk(node, code, ctx, ctx.options["failglob"])
    if node["type"] == "simple" and node["words"]:
        prefix = 1 if node["words"][0].text in ("command", "builtin") and len(node["words"]) > 1 else 0
        words = node["words"][prefix:]
        name = words[0].text
        if name in shell["explicit_exit"]:
            result += explicit_exit(words, code)
        elif name == "exec":
            result += last(node, code, ctx)
        elif name == "set" and code == 2 and ctx.shell not in ("bash", "zsh"):
            # A failing "set" ends dash, for example "set -o pipefail".
            result += undecided("shell-state", SET_FAILED, name)
        elif name in shell["state_changers"]:
            meaning = f"{name} can change how the rest of the command runs, or end it."
            result.append(shell_code(name, code) or undecided("shell-state", meaning, name)[0])
    if node["type"] in ("function", "group"):
        result += early(node["body"], code, ctx)
    for part in parts_of(node):
        result += early(part, code, ctx)
    return result


def scan(node, ctx):
    """Finds functions, aliases and shell options anywhere in the command."""
    options = ctx.options
    if node["type"] == "function":
        ctx.functions.add(node["name"])
    if node["type"] == "simple" and node["words"]:
        name, *args = [w.text for w in node["words"]]
        hidden = any("\0" in t for t in args)
        if name == "set":
            for text in args:
                apply_option(options, text)
                if hidden or SET_E.match(text):
                    options["errexit"] = True
                if hidden or SET_U.match(text):
                    options["nounset"] = True
                if hidden:
                    options["pipefail"] = True
        if name == "shopt" and (hidden or "failglob" in args):
            options["failglob"] = True
        if name == "alias":
            ctx.functions.update(text.split("=", 1)[0] for text in args)
    for word in all_words(node):
        for sub in word.subs:
            scan(sub, ctx)
    if node.get("body"):
        scan(node["body"], ctx)
    for part in parts_of(node):
        scan(part, ctx)


def evaluate(command, code, shell, options, nesting):
    try:
        tree = parse(command)
    except ParseError as error:
        general = shell_code(None, code)
        if general:
            return [general]
        return undecided("parse-error", f"exitlore could not parse the command: {error}.")
    ctx = Context(shell, options, nesting)
    scan(tree, ctx)
    return last(tree, code, ctx)


# ---- public API -------------------------------------------------------------


def combine(found, code):
    candidates, seen = [], set()
    for c in found:
        key = (c["program"], c["class"], c["reason"], c["rule"])
        if key not in seen:
            seen.add(key)
            candidates.append(c)
    if not candidates:
        meaning = f"Nothing in this command is known to end with {code}."
        return {**undecided("no-candidate", meaning)[0], "candidates": candidates}
    if len(candidates) == 1:
        return {**candidates[0], "candidates": candidates}
    first = candidates[0]
    program = first["program"] if all(c["program"] == first["program"] for c in candidates) else None
    listing = "; ".join(
        f"{'the shell' if c['program'] is None else c['program']} ({c['class']}: {c['meaning']})" for c in candidates
    )
    if first["class"] != "unknown" and all(c["class"] == first["class"] for c in candidates):
        meaning = f"More than one command could have set the code, and all agree: {listing}"
        return {**candidate(program, first["class"], "agreement", meaning), "candidates": candidates}
    meaning = f"More than one command could have set the code: {listing}"
    advice = "Read the output to see which one it was, or run the steps separately."
    return {**candidate(program, "unknown", "ambiguous", meaning, next=advice), "candidates": candidates}


def confirm(result, command, shell):
    """An answer needs a second, stricter reading of the whole command."""
    data = load_data()
    doubt = unverified(command, shell, data["verified"], data["wrapper_by_name"], skip_options, program_name)
    if doubt is None:
        return result
    meaning = f"The command contains {doubt}. Something other than the program named here may have set the code."
    candidates = result["candidates"] + [candidate(None, "unknown", "unverified", meaning)]
    advice = "Read the output to see what happened."
    full = f"{meaning} If not: {result['meaning']}"
    return {**candidate(None, "unknown", "unverified", full, next=advice), "candidates": candidates}


def classify(command, exit, shell="bash", pipefail=False, errexit=False, nounset=False):
    """Explains an exit code and returns a dict. Never raises."""

    def plain(cls, reason, meaning):
        return {"command": command, "exit": exit, **candidate(None, cls, reason, meaning), "candidates": []}

    if not isinstance(command, str):
        return plain("unknown", "invalid-input", "The command is not a string.")
    if not isinstance(exit, int) or isinstance(exit, bool) or not 0 <= exit <= 255:
        return plain("unknown", "invalid-input", "The exit code is not an integer from 0 to 255.")
    if exit == 0:
        return plain("success", "success", "Exit 0. exitlore only explains other codes.")
    if len(command.encode("utf-8", "surrogatepass")) > MAX_BYTES:
        return plain("unknown", "too-long", f"The command is longer than {MAX_BYTES} bytes.")
    shell = (shell if isinstance(shell, str) and shell else "bash").split("/")[-1]
    options = {"pipefail": bool(pipefail), "errexit": bool(errexit), "nounset": bool(nounset), "failglob": False}
    try:
        result = combine(evaluate(command, exit, shell, options, 0), exit)
        if result["class"] == "answer":
            result = confirm(result, command, shell)
    except Exception as error:  # a wrong explanation must never break the caller
        return plain("unknown", "internal-error", f"exitlore failed on this command: {error!r}")
    if result["class"] == "answer" and exit >= NEVER_ANSWER_FROM:
        result["class"] = "unknown"
    return {"command": command, "exit": exit, **result}
