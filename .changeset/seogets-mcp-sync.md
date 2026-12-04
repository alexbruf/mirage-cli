---
"@mirage-cli/seogets-cli": minor
"@mirage-cli/seogets": patch
---

Fix `gsc-top` and `gsc-compare` ignoring everything past the top 1,000 rows by clicks, queries with no matching rows failing, and `isError` tool results being treated as success. Add `--row-limit`, `--source bing`, `discover`, `redirects list` and `setup status`. Add write commands for portfolios, content groups, topic clusters, annotations, redirects and setup behind a global `--allow-write` flag, which `call` now also requires for write tools.
