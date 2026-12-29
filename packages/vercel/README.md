# @mirage-cli/vercel

[`@mirage-cli/vercel-cli`](../vercel-cli) (read-only Vercel Observability) as an importable
Commander program and a ready-made Mirage command.

```ts
import { vercelCommand, vercelResource, buildProgram } from "@mirage-cli/vercel";
```

- `buildProgram()`: the cached `vercel-metrics` Commander program.
- `vercelCommand`: a Mirage `CommandFn`; plug it into `command({ fn: vercelCommand })`.
- `vercelResource()`: a Mirage `Resource` registering `vercel-metrics`, with an agent prompt.

## Env vars

- `VERCEL_TOKEN` (required): from https://vercel.com/account/settings/tokens.
- `VERCEL_TEAM`, `VERCEL_PROJECT` (optional): defaults for `--team` and `--project`.

## Write-gating

None needed: every command is read-only.
