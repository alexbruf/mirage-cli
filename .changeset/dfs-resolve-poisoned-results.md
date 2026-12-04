---
"@mirage-cli/dataforseo-cli": minor
---

Google SERP calls now turn on two DataForSEO fixes by default:

- `resolve_poisoned_results` (Google Organic) detects poisoned SERPs and restores the affected results. **Cost change:** DataForSEO adds the price of one SERP page to every task.
- `resolve_goto_urls` (Google Organic, News and Local Finder) returns the real URLs instead of `google.com/goto` redirect links. Live calls are slower and can take up to 260 seconds, so the timeout for these calls is now 300 seconds.

This covers `dfs serp google organic`, `dfs serp google news`, their API functions, and `dfs raw` calls to the same endpoints, including `task_post` batches. Opt out with `--resolve-poisoned-results false` and `--resolve-goto-urls false`, or by setting the field to `false` on a raw task.
