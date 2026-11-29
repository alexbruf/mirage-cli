---
"@mirage-cli/openrouter-cli": minor
"@mirage-cli/openrouter": minor
---

Add embeddings and the async Batch API to the OpenRouter CLI. `embeddings models` lists embedding models and `embeddings create` creates embeddings synchronously (billable), with `--input`, `--input-file`, `--dimensions`, `--encoding-format`, `--input-type`, and `--output`. The new `batch` group (alias `batches`) adds `create`, `list`, `status`, `wait`, `results`, and `delete`. `batch create --input-file` builds an embeddings batch from a text file at about half the sync price; `batch results --all --output` pages through every result row into a JSONL file.
