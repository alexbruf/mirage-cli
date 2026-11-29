# @mirage-cli/openrouter

## 0.3.0

### Minor Changes

- Expose OpenRouter embeddings and the async Batch API through the Mirage
  wrapper, and document `embeddings create`, `batch create`, and
  `batch delete` as commands hosts should gate on read-only mounts.
## 0.2.0

### Minor Changes

- Expose the OpenRouter image model catalog and image-generation commands
  through the Mirage and Cloudflare Workers wrapper.
- Document `images generate` as a billable command that hosts must gate on
  read-only mounts.
