# Sprint: test affected features before merge

Declared 2026-11-29. Closed round. Source: the owner's "ship it" on this step.

## Impact decided at declaration

3/8 live features (feature-map, independent-review, standing-team-runtime) on the committed files: nothing
to ask. On the planned files, before the new file existed, the share read "at least 3/8" and the command
said to ask; it was measured again once the file existed, and the owner was told the figure.

## Deliverables

| ID | Done when |
| --- | --- |
| D1 | Story `feature-checks-01` is merged at version 0.51.0, the sealed suite and CI pass, and the released code runs a real feature check on this repository. |

## Bounds

Review rounds: 1 independent review, 1 fix round.

## Out of scope

Requiring a check where none exists (fences), holding an unfixable regression, checks in CI.
