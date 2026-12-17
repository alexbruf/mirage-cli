# @mirage-cli/posthog

Use `posthogCommand` with Mirage or mount `await posthogResource()`.
The hosted wrapper requires a fresh `POSTHOG_ACCESS_TOKEN` on each invocation.
It never reads a local session. The mount owner must refresh and persist rotated
OAuth tokens outside the runner, then inject only the access token.
Set `POSTHOG_PROJECT_ID` per mount. Allow HTTPS to `mcp.posthog.com`.
Use only read-scoped credentials. The wrapper blocks destructive tools and
tools without an explicit read-only hint. Keep mount credentials and project
selection under host control.

See [the CLI](../posthog-cli/README.md) for examples.
