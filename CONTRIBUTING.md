# Contributing

A few verified rules are worth more than many guessed ones.

## Add or change a tool

1. Read the official documentation of the tool and note the page about exit codes.
2. Write `data/tools/<tool>.json`. Use an existing file as a model. The fields are
   described in `schema/tool.schema.json`. The first matching rule wins, so put the
   narrow rules first.
3. Choose the class with care:
   - Use `answer` only when the code cannot also mean an error in this use. If the
     tool uses the same code for both, use `unknown` and say so in `meaning`.
   - List the flags you checked in `only_flags`. Add `literal` unless no argument can turn
     an error into this code. Limit `operands` when more of them change the meaning.
   - Use `finding` when the tool worked and reports problems.
   - Leave a code out when you do not know it. The result is then `unknown`.
4. Set `"evidence": { "method": "documentation" }`.
5. Add a case to `tests/truth-cases.json` that makes the tool return the code. Also
   try the ways it can fail with the same code: a missing file, a bad option, a
   syntax error.
6. Run `node scripts/truth.js --record`. It runs all cases and writes command, code,
   version and platform into the data. It stops if a code differs. Cases for
   tools that are not installed are skipped and keep the evidence they had.
   If the code depends on the version, add one case per code, each with a `version`
   pattern, and record once with each version.
7. Add vectors to `vectors/vectors.json`, and error codes to `vectors/never-harmless.json`.
8. Run `npm test` and `node scripts/benchmark.js`.

Write your own text. Do not copy a table from another project.

## Change the classifier

`src/` and `python/exitlore/` must behave the same, including the texts. Change both
in one commit. The test "the Python port gives the same results" compares them.

When a command is not clear, add a candidate or return `unknown`. Never remove a
candidate to get a nicer result, unless you can show that it cannot set the code.

## Ideas

These forms are safe in many cases but give `unknown` today. Each needs proof that it
cannot fail with the code of another program, in both classifiers:

- assignments to upper-case variables that are not special
- comments before a command, and line continuations
- more programs that produce output before a pipe
- `[ -z "${X:-}" ]`

To try other random commands, set a seed: `EXITLORE_SEED=42 node --test tests/shell.test.js`.
