# @mirage-cli/collaborator-cli

A CLI for the [Collaborator.pro](https://collaborator.pro) link-building marketplace over its
[API v2](https://collaborator.pro/api/v2/docs): search the site catalog with every filter, fill and pay
the cart, upload your own articles, and follow deals as a customer or as a site owner.

All 22 API v2 routes have a command. Commands are plain `fetch` calls, so the program also runs
in-process under Mirage and in Cloudflare Workers (see `@mirage-cli/collaborator`).

## Install

```sh
bunx @mirage-cli/collaborator-cli --help
# or
bun add -g @mirage-cli/collaborator-cli && collaborator --help
```

## Auth

| Env var | Required | What it is |
| --- | --- | --- |
| `COLLABORATOR_API_KEY` | yes | Your API key, sent as `X-Api-Key`. Copy it from **Personal profile → API** ([collaborator.pro/user/api](https://collaborator.pro/user/api)). |
| `COLLABORATOR_API_BASE_URL` | no | Default `https://collaborator.pro/api/v2/public`. |

Check the key with `collaborator whoami`; it returns your `account_role` (`customer` or `owner`).

- Write requests (`POST`, `PUT`, `DELETE`) need a confirmed email on the account, or they answer `403`.
- A `403` on every request means the account has no API v2 access. Ask Collaborator support to turn it
  on. (In API v1, catalog access also had to be requested from support.)

## Commands

```
whoami                                  check the key (alias: capabilities)
projects                                projects and their folders
articles list | create                  your own articles (create sends to moderation)
creators search [filters]               the site catalog (alias: catalog)
cart list | add | update | remove | complete
deals list | list-owner | action | action-owner
dict countries | regions <country-id> | cities <region-id> | languages | categories
     | sensitive-topics | reject-reasons | cancel-reasons
api <METHOD> <path> [-q k=v] [-d json|@file]    raw request
```

Lists take `--page`, `--per-page 20|40|60|100`, `--all` (follows pages, 100 per page, up to
`--max-pages`, default 20). Every command takes `-f table|json|jsonl|csv`. Table and csv show a few
useful columns; json and jsonl keep the full objects. `--language en|ua|pl|ru|es|fr|de` picks the
language of labels in answers.

### Catalog search

Every `GET /creator/list` filter is a flag: the API name with `_` turned into `-` and `[]` dropped
(`ahrefs_dr_min` → `--ahrefs-dr-min`, `country_ids[]` → `--country-ids`). List flags repeat or take
commas. A few coded filters take names: `--nofollow dofollow|nofollow|sponsored`,
`--google-news yes|no|any`, `--verified-by-gsc yes|no|any`, `--anons-single free|paid|none`,
`--spelling yes|no`, `--add-system 7d|15d|1m|3m`. Look up ids with `dict`.

```sh
collaborator dict countries united
collaborator creators search --country-ids 233 --ahrefs-dr-min 40 --ahrefs-traffic-min 1000 \
  --price-max 300 --nofollow dofollow --sort -ahrefs_dr --all -f csv > sites.csv
```

### Buying a placement

```sh
collaborator cart add 61204
collaborator projects                      # project and folder ids
collaborator cart update 129451 --project-id 12 --folder-id 34 --writing-type owner \
  --task "Review our hiking backpacks" --anchor "hiking backpacks|https://acme.example/backpacks"
collaborator cart list                     # totals and balance print below the table
collaborator cart complete --all-valid     # preview only: nothing is paid
collaborator cart complete --all-valid --yes
```

`PUT /cart/update` replaces every setting of a position. `cart update` therefore reads the position
first and applies your flags on top; `--replace` sends only what you pass. `--body json|@file` sets the
whole body.

### Deals

```sh
collaborator deals list --status ready
collaborator deals action 2332904 approve --yes
collaborator deals action 2332904 cancel --reason other --reason-other "Plans changed" --yes
collaborator deals list-owner --found 1 --index-google 0 --all     # links in place, pages not indexed
collaborator deals action-owner 2332904 submit --published-url https://site.example/post
```

## Safety

These spend money or can't be undone, and refuse to run without `--yes`:

| Command | Effect |
| --- | --- |
| `cart complete` | Pays for the positions. Without `--yes` it prints them and the total, then stops. |
| `cart remove` | Removes positions (all or nothing). |
| `deals action <id> approve` | Completes the deal and releases the money to the site owner. |
| `deals action <id> reject` | Sends the article back for rework. |
| `deals action <id> cancel` | Cancels the deal and refunds it. |
| `deals action-owner <id> reject` | Refuses a deal on your site and refunds the customer. |
| `api POST/PUT/DELETE ...` | Any raw write. |

Every write sends an `Idempotency-Key` (a new UUID, or `--idempotency-key`), so the automatic retries
after `429`/`503` can't repeat an action. Retries honour `Retry-After` (at most 60 s) up to 3 times.
The API allows 100 reads and 20 writes a minute per key.

## Library use

```ts
import { CollaboratorClient, buildProgram } from "@mirage-cli/collaborator-cli";

const client = new CollaboratorClient(process.env.COLLABORATOR_API_KEY!);
const page = await client.list("/creator/list", { "country_ids[]": [233], ahrefs_dr_min: 40 }, { all: true });
```

The OpenAPI spec the commands were built from is in `openapi/collaborator.json`; a test fails if a route
in it has no command.
