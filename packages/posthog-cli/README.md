# @mirage-cli/posthog-cli

Run PostHog MCP tools from a shell. Output is JSON by default.

```sh
posthog login
posthog api search sql
posthog api info execute-sql
posthog execute-sql --help
posthog execute-sql --query 'select 1'
posthog api call execute-sql --input '{"query":"select 1"}'
posthog query run 'select event, count() from events group by event limit 10'
```

Each invocation reads the live catalog at https://mcp.posthog.com/mcp.
Use exact schema keys as flags with explicit values, including `--truncate false`.
Use `--input` with a JSON object for nested or union schemas. The query shortcut
calls `execute-sql` and returns MCP results. It does not normalize to hog's REST output.

## Credentials

`posthog login` registers an OAuth client and uses PKCE with a loopback callback
on port 53685. Use `--no-browser` to open the printed URL yourself. The local
session is in `~/.config/posthog-cli/config.json` (override with `POSTHOG_CLI_CONFIG`).
The CLI refreshes within a minute of expiry and retries once on HTTP 401.
`posthog logout` clears local credentials. Revoke access separately in PostHog.

`POSTHOG_ACCESS_TOKEN`, `HOG_PERSONAL_API_KEY` or `POSTHOG_PERSONAL_API_KEY`
override the local login in that order. Their issuer handles refresh.
Set `POSTHOG_PROJECT_ID` or `HOG_PROJECT_ID` to select a project.
Use a scoped credential for access control. Project selection is a routing hint.

Local login requests read scopes. The client also requests read-only tools mode from PostHog. Every command requires an explicit MCP read-only
hint and rejects destructive tools. There is no write override. Use read-only
credentials as well because PostHog supplies the tool annotations.
