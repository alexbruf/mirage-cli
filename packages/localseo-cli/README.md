# @mirage-cli/localseo-cli

CLI for [LocalSEO.to](https://localseo.to): Google Maps geo-grid rankings, local SEO audits and citation coverage. It calls LocalSEO.to's MCP server (`https://localseo.to/api/mcp`) and needs only `fetch`.

## Environment

| Variable | Meaning |
|---|---|
| `LOCALSEO_API_KEY` | API key from LocalSEO.to, Settings, API & MCP (`lss_live_…`) |

The host is fixed and no flag can change it, so the key only ever goes to `localseo.to`.

## Commands

| Group | Free reads | Free writes | Paid, needs `--confirm` |
|---|---|---|---|
| top level | `account`, `tips`, `playbook`, `wait` | | |
| `businesses` | `list`, `get` | `add` | `search` |
| `clients` | `list`, `get` | | |
| `grids` | `list`, `summary`, `estimate` | `add-keywords`, `schedule` | `create`, `scan` |
| `runs`, `scans` | `get` | | |
| `audits` | `list`, `get` | | `run` |
| `citations` | `report`, `audit`, `next-sites`, `progress` | | `scan`, `run-audit`, `gap` |
| `report-links` | `list` | `create` | |

```bash
localseo businesses list --query roofing
localseo grids summary <business-id>
localseo scans get <scan-id>
localseo --format csv --output points.csv scans get <scan-id> --full
```

## Spending

Paid commands use the DataForSEO balance connected to the LocalSEO.to account.

- Without `--confirm`, they print the price and run nothing.
- With `--confirm`, they check the price and balance, then run once. A failed paid call is never retried.
- Spend is reported through `reportCost({ provider: "localseo" })`: the actual cost when the response has it, otherwise the estimate.
- LocalSEO.to schedules new grids weekly by default. This CLI creates them with no schedule. Adding or resuming a schedule needs `--confirm`, because every scheduled run is billed.
- `grids add-keywords` is free, but raises the cost of every later run of that grid.

## Left out

- Removing a grid keyword, which permanently deletes its scan history.
- The Citation Agent's `citation_build_start` and `citation_log_result`. The first returns a sign-up password, and the work needs a browser.

## Output

JSON by default. `--format csv|ndjson` prints a table, `--rows <path>` picks another array, and `--output <path>` writes a file. These flags go before the command. Errors are one JSON line on stderr and exit code 1.
