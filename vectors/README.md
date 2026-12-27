# Test vectors

`vectors.json` holds cases of this form:

```json
{
  "command": "cat f | grep zz",
  "exit": 1,
  "options": { "pipefail": true },
  "expect": { "program": null, "class": "unknown", "reason": "ambiguous" }
}
```

- `options` may hold `shell` (default `bash`), `pipefail`, `errexit` and `nounset`.
- `program` is `null` when no single program is responsible.
- `class` is the part that matters most. `reason` uses the names in the main README.
  Another implementation can use other reasons and still agree on `program` and `class`.

`never-harmless.json` lists commands and codes that no implementation may call
`answer`. If your classifier only knows "harmless" and "failed", check it with this
file first.

This project wrote all cases by hand. They show the intended behaviour and are not a
sample of real commands.
