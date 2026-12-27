# Instructions for agents

exitlore is a data set about exit codes with two equal classifiers. No build step
and no dependencies. Needs Node.js 22 and Python 3.10 or later.

## Commands

- All tests: `npm test`
- Fast tests: `node --test tests/data.test.js tests/classify.test.js tests/hook.test.js`
- Python only: `python3 -m unittest discover -s tests -p 'test_*.py'`
- Rewrite `BENCHMARK.md`: `node scripts/benchmark.js`
- Run the real tools and record evidence: `node scripts/truth.js --record`

## Layout

- `data/tools/*.json`, `data/wrappers.json`, `data/shell.json`: all knowledge about programs
- `src/parser.js` and `python/exitlore/parser.py`: shell parser, kept equal
- `src/verified.js` and `python/exitlore/verified.py`: the allowlist check before `answer`, kept equal
- `src/exitlore.js` and `python/exitlore/classify.py`: classifier, kept equal
- `tests/truth-cases.json`: commands that prove the rules
- `vectors/`: expected results for any implementation

## Rules

- Change both classifiers together, including message texts.
- When in doubt, do not extend the allowlist. A missing construct gives `unknown`, which is safe.
- Do not write tool names into the classifiers. Put them in `data/`.
- Never call a code `answer` when it can also mean an error in the same use.
- Do not edit `evidence.runs` or `BENCHMARK.md` by hand.
- Every fact needs the URL of the official documentation or a recorded run.
- Follow CONTRIBUTING.md to add a tool.
