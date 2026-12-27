# Benchmark

Written by `node scripts/benchmark.js`. Do not edit by hand.

**Read the zeros with care.** An earlier version of this file also showed zero hidden
errors for exitlore. An independent review then found real failures with code 1 that
exitlore called an answer, in both classifiers. `tests/review-cases.json` holds these
commands and a few found while fixing them. A second independent check found five more
holes, which are fixed too, so more may exist. The vectors were written
by this project and did not contain those cases. They do now, and the classifier accepts only constructs on an allowlist, but the zeros still show no more
than that the tests pass. They are not an independent score. The useful part is what
simple name matching gets wrong on the same commands.

- 338 vectors with a non-zero code, of which 89 expect `answer`.
- 160 pairs of command and code from `vectors/never-harmless.json`.

| Method | Ordinary answers shown as failures (of 89) | Hidden errors | Hidden findings | Undecided shown as harmless | Never-harmless pairs called harmless (of 160) |
| --- | ---: | ---: | ---: | ---: | ---: |
| First word of the command | 64 | 1 | 0 | 51 | 20 |
| First word after the last separator (semicolon, pipe, and, or) | 53 | 1 | 0 | 64 | 26 |
| exitlore | 0 | 0 | 0 | 0 | 0 |

The two simple methods treat exit 1 as harmless for `grep`, `egrep`, `fgrep`, `rg`, `find`, `diff`, `test`, `[`, `git diff`, `git grep` and
everything else as a failure. The table was written for this comparison. It is not
a copy of a product, and a real harness may do better or worse.

"Undecided shown as harmless" counts commands such as `grep x f > out`, where the
shell may have failed to open a file with the same code 1.
