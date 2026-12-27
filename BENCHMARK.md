# Benchmark

Written by `node scripts/benchmark.js`. Do not edit by hand.

The vectors were written by this project, and exitlore is tested against the same
vectors, so its zeros show that the tests pass. They are not an independent score.
The useful part is what simple name matching gets wrong on the same commands.

- 221 vectors with a non-zero code, of which 87 expect `answer`.
- 112 pairs of command and code from `vectors/never-harmless.json`.

| Method | Ordinary answers shown as failures (of 87) | Hidden errors | Hidden findings | Undecided shown as harmless | Never-harmless pairs called harmless (of 112) |
| --- | ---: | ---: | ---: | ---: | ---: |
| First word of the command | 66 | 1 | 0 | 18 | 3 |
| First word after the last separator (semicolon, pipe, and, or) | 58 | 1 | 0 | 24 | 3 |
| exitlore | 0 | 0 | 0 | 0 | 0 |

The two simple methods treat exit 1 as harmless for `grep`, `egrep`, `fgrep`, `rg`, `find`, `diff`, `test`, `[`, `git diff`, `git grep` and
everything else as a failure. The table was written for this comparison. It is not
a copy of a product, and a real harness may do better or worse.

"Undecided shown as harmless" counts commands such as `grep x f > out`, where the
shell may have failed to open a file with the same code 1.
