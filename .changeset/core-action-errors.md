---
"@mirage-cli/core": patch
---

A command whose action throws now exits 1 and, through `toMirageCommandFn`, prints the error message on stderr. It used to exit 0 with no output, so failures looked like success.
