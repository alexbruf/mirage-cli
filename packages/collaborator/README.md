# @mirage-cli/collaborator

[`@mirage-cli/collaborator-cli`](../collaborator-cli) (Collaborator.pro API v2) as an importable
Commander program and a ready-made Mirage command.

```ts
import { collaboratorCommand, collaboratorResource, buildProgram } from "@mirage-cli/collaborator";
```

- `buildProgram()`: the cached `collaborator` Commander program.
- `collaboratorCommand`: a Mirage `CommandFn`; plug it into `command({ fn: collaboratorCommand })`.
- `collaboratorResource()`: a Mirage `Resource` registering `collaborator`, with an agent prompt.

## Env vars

- `COLLABORATOR_API_KEY` (required): from https://collaborator.pro/user/api.
- `COLLABORATOR_API_BASE_URL` (optional): default `https://collaborator.pro/api/v2/public`.

## Write-gating

Read-only: `whoami`, `projects`, `articles list`, `creators search`, `cart list`, `deals list`,
`deals list-owner`, `dict *`, `api GET`.

Writes: `articles create`, `cart add`, `cart update`, `deals action-owner accept|submit`.

Spends money or can't be undone (the CLI also demands `--yes`): `cart complete`, `cart remove`,
`deals action approve|reject|cancel`, `deals action-owner reject`, `api POST|PUT|DELETE`.
