---
"@mirage-cli/contentdynamite-cli": minor
"@mirage-cli/contentdynamite": minor
---

Add `ve-dynamite articles ai-check <id>`: scan a finished article again with the Copyleaks AI detector, store the result on the article, and print the share of words read as AI and as human, the score it replaced and the most AI-like phrases. Costs Copyleaks credits (1 for each 250 words) and reports one paid unit. `articles get` now shows the stored result as `ai_detection`. Also carries the error formatter fix that keeps a blocked request's details. Lockstep 1.2.0.
