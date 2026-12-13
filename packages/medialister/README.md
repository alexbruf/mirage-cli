# @mirage-cli/medialister

[`@mirage-cli/medialister-cli`](../medialister-cli) as an importable Commander program and a
ready-made mirage command.

```ts
import { medialisterCommand, medialisterResource, buildProgram } from "@mirage-cli/medialister";
```

- `buildProgram()`: the cached `medialister` Commander program.
- `medialisterCommand`: a `MirageCommandFn`, for `command({ fn: medialisterCommand })`.
- `medialisterResource()`: a remote mirage `Resource` with an agent prompt that lists the commands.

Set `MEDIALISTER_API_KEY` (and optionally `MEDIALISTER_API_BASE_URL`) in the environment.

Write-gate these in your host: they spend money or cannot be undone, and run only with
`--yes`: `cart checkout`, `cart external-checkout`, `orders approve-link`,
`orders accept-conditions`, `orders cancel`, `cart remove-item`, `projects delete`,
`campaigns delete`, `webhooks rotate-secret`, and `api` with any method but GET.
