# @mirage-cli/medialister-cli

A CLI for the [Medialister](https://medialister.com) client API: search media offers, buy
placements through API carts, send each order its article, follow the order chat and approve
the published link. Fetch-only, so it also runs inside Mirage / Cloudflare Workers through
[`@mirage-cli/medialister`](../medialister).

## Setup

```bash
bunx @mirage-cli/medialister-cli --help
```

| Env var | Required | What it is |
| --- | --- | --- |
| `MEDIALISTER_API_KEY` | yes | Client API key, sent in the `apikey` header |
| `MEDIALISTER_API_BASE_URL` | no | Defaults to `https://api.medialister.com` |

Getting a key: create one in the Medialister dashboard under **API keys**, or write to
support@medialister.com saying which organization will use it and what you plan to build.
Medialister must also turn the API on for your organization; until then every route except
`offers search` answers `403` ("The API is not turned on for …").

Checkout charges the organization's balance first and, for `cart external-checkout`, the saved
card for the rest. Save a card and billing details once in the dashboard under
**Settings → Billing**. There is no sandbox: every checkout books real orders. Ask support for
test credits and the media to test on.

## Commands

```
offers search [query] [filters]   every filter of GET /api/offers as a flag (--location, --ahrefs-dr-min, --price-max, ...)
offers get <offer>
keyword-insights <domain>         striking-distance keywords + offers whose media cover them
balance
projects list|get|create|update|delete
campaigns list|get|create|update|delete
cart create|get|items|add|add-batch|set-quantity|update-item|update-items|remove-item|checkout|external-checkout
orders list|get|update-content|send-to-review|accept-conditions|approve-link|reject-link|cancel|cancellation-request
chat list|send|read-all|read      (--external-customer <id> for your end clients' view)
media upload|download
webhooks list|get|create|update|ping|rotate-secret|events
api <METHOD> <path>               any route, e.g. api GET /api/orders -q search=acme
```

Orders take a uuid, an IRI (`/api/orders/<id>`) or a public number like `Q26030039`. Other
objects take a uuid or their IRI.

Output: `-f table|json|jsonl|csv`. Lists default to a table of the useful columns; single
objects default to the full JSON. Lists page with `--page` / `--per-page`; `--all` follows
`hydra:next` up to `--max-pages` (20).

## Examples

```bash
medialister offers search fintech --location "United States" --ahrefs-dr-min 50 --price-max 300
medialister offers search --format-type Article --hyperlinks-type do-follow --sort-by ahrefsDr --sort-order desc -f csv > offers.csv

medialister cart create                                     # prints the cart id
medialister cart add <cart> <offer> --campaign <campaign>
medialister cart checkout <cart>                            # preview: items, fees, total; buys nothing
medialister cart checkout <cart> --yes                      # pays from the balance

medialister orders update-content Q26030039 --title "Our launch" --body-file article.html
medialister orders send-to-review Q26030039
medialister chat list Q26030039
medialister orders reject-link Q26030039 --message "Please use the anchor from the brief"
medialister orders approve-link Q26030039 --yes
```

## Safety

These commands refuse to run without `--yes`:

| Spends money | Cannot be undone |
| --- | --- |
| `cart checkout`, `cart external-checkout`, `orders approve-link` (pays the publisher), `orders accept-conditions` (may reserve more) | `orders cancel`, `cart remove-item`, `projects delete`, `campaigns delete`, `webhooks rotate-secret`, `api` with any method but GET |

Without `--yes`, `cart checkout` and `cart external-checkout` print the cart's items, fees and
total (and, for external checkout, an estimate of the card charge: the available-balance shortfall plus the top-up fee, since the overdraft is not used), then stop with
`Nothing was bought. Re-run with --yes to pay <total>.` The paying organization defaults to
the only one your key's client balances belong to; pass `--organization <id>` otherwise.

## Limits

| Route | Per minute | Per hour |
| --- | --- | --- |
| `offers search` | 20 | 600 |
| everything else | 3,000 | 100,000 |

A `429` is retried up to 3 times after the `Retry-After` wait (capped at 60 seconds).
