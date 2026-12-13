---
"@mirage-cli/collaborator-cli": minor
"@mirage-cli/collaborator": minor
---

Add `@mirage-cli/collaborator` + `@mirage-cli/collaborator-cli`: a Collaborator.pro CLI over API v2 (`https://collaborator.pro/api/v2/public`, `X-Api-Key` from `COLLABORATOR_API_KEY`). All 22 routes have a command: `whoami`, `projects`, `articles list|create`, `creators search` (every catalog filter as a kebab-case flag), `cart list|add|update|remove|complete`, `deals list|list-owner|action|action-owner`, `dict *`, and a raw `api` command. Lists page with `--all`; output is table, json, jsonl or csv. `cart complete` (pays), `cart remove`, customer deal actions, owner reject and raw writes need `--yes`; without it `cart complete` previews the positions and total. Writes send an `Idempotency-Key`, and `429`/`503` answers are retried after `Retry-After`. `cart update` merges your flags into the position's current settings, since the API replaces them in full. Lockstep 0.1.0.
