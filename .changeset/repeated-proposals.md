---
"@dashframe/server": patch
---

An agent that sends a proposal again after losing the connection gets its first draft back instead of making a second one. With more than one project open, `dashframe` commands ask which one to use (`--project`) instead of picking the newest.
