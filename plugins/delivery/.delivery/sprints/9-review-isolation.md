# Sprint: isolate review runs

Declared 2026-11-29. Closed round. Source: the owner's "yes to both".

## Impact decided at declaration

2/8 live features, below 50%: nothing was asked.

## Deliverables

| ID | Done when |
| --- | --- |
| D1 | Story `review-isolation-01` is merged at version 0.53.0, the sealed suite and CI pass, and a probe on the released runner shows nothing escapes. |

## Bounds

Review rounds: 1 independent review, 1 fix round.

## Out of scope

Windows and hosts without bubblewrap; limiting the network; files outside the home directory that the
reviewer's user can read.
