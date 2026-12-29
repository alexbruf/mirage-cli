# @mirage-cli/localseo

`@mirage-cli/localseo-cli` as an importable Mirage command: `buildProgram`, `localseoCommand` and `localseoResource()`. See that package for commands, costs and environment.

To serve several workspaces from one process, bind each key: `buildProgram({ LOCALSEO_API_KEY: key })` or `localseoResource({ LOCALSEO_API_KEY: key })`. Without an argument, and in `localseoCommand`, the key comes from `process.env`.
