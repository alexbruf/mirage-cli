---
"@mirage-cli/medialister-cli": minor
"@mirage-cli/medialister": minor
---

Add `@mirage-cli/medialister` + `@mirage-cli/medialister-cli`: a CLI for the Medialister client API (`https://api.medialister.com`, `apikey` header from `MEDIALISTER_API_KEY`). Covers all 52 routes of the published OpenAPI spec: `offers search` with every marketplace filter as a flag, `offers get`, `keyword-insights`, `balance`, `projects`, `campaigns`, API carts (`create`, `add`, `add-batch`, `set-quantity`, `update-item(s)`, `remove-item`, `checkout`, `external-checkout`), `orders` (`update-content`, `send-to-review`, `accept-conditions`, `approve-link`, `reject-link`, `cancel`, `cancellation-request`), order `chat` (with end-client variants), `media upload|download`, `webhooks`, and a raw `api` escape hatch. A test keeps the route table in step with the spec.

Orders accept a public number like `Q26030039`. Lists unwrap `hydra:member` and page with `--all`. `429` is retried after `Retry-After`. Checkout without `--yes` prints the items, fees and total and buys nothing; every other money-spending or irreversible command also needs `--yes`, and the wrapper's prompt lists them for write-gating.
