---
description: Renamed — confirming a role session is now /delivery:team join. This alias is kept for one version.
disable-model-invocation: true
argument-hint: ""
---

Renamed to `team join`: run `/delivery:team join` in the role session. The plugin registers no hook: `team join` registers the session with `team-join.js register`, checks that it shows `live`, and reports to the Chief of Staff.
