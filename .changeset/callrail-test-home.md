---
"@mirage-cli/callrail-cli": patch
---

Find the saved profiles file from `HOME` each time it is read, so the tests can use an empty temp folder and never read or print a developer's real API key.
