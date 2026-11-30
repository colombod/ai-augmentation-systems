# Sprint: an approved held regression can merge with its own red CI

Declared 2026-11-30. Closed round. Source: the owner's "Ship it" to the recommendation.

## Impact decided at declaration

2/8 live features (independent-review, standing-team-runtime): below 50%, nothing was asked.

## Deliverables

| ID | Done when |
| --- | --- |
| D1 | Story `held-ci-01` is merged at version 0.55.0, the sealed suite and CI pass, and the trial is rerun to the hold. |

## Bounds

Review rounds: 1 independent review, 1 fix round.

## Out of scope

Binding failing runs where pull requests are read without `gh pr view` (changing that reader reaches 8/8):
red CI stays refused there. A required status check in branch protection, which GitHub enforces itself.
