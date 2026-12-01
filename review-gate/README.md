# Review gate

Sorts a pull request into a review lane (`fast`, `standard` or `high`) from the files it touches, and says whether the gate would pass. It runs in shadow mode: it labels the PR and writes a job summary, and never blocks a merge.

- `review-lane.mjs`: the rules. Plain Node, no dependencies.
- `review-lane.test.mjs`: `node --test review-gate/`.
- `action.yml`: the composite action that fetches the PR, runs the rules and sets the label.

## How a lane is chosen

1. Each changed file takes the lane of the first `paths` rule whose glob matches it, or `standard` if none does. A rename takes the riskier of its old and new paths. Removing a low file is `standard`.
2. The PR takes the highest lane among its files.
3. A label in `highLabels`, or an AI review of the head commit at `risk:high`, raises it to `high`. Nothing lowers a lane.
4. A PR whose files are all low is `fast` only if it is within `fast.maxLines` and `fast.maxFiles`, comes from a member or a `trustedBots` login, is not from a fork, and has an AI review of the head commit at `risk:low` with no Important findings. Otherwise it is `standard`.

Approvals count only for the head commit, and so does a clean AI review. An AI review at `risk:high` raises the lane only while it covers the head commit, unless the policy sets `"aiRisk": "latest"`: then a high rating stays until a newer AI review replaces it, so a push cannot clear it. Use `latest` where the AI review does not run again on every push.

## Policy file

Each repository keeps its own policy, by default at `.github/review-lane-policy.json` (the `policy-path` input changes that). The action reads it from the default branch, never from the PR.

```json
{
  "fast": { "maxLines": 150, "maxFiles": 10 },
  "highApprovers": ["a-login", "another-login"],
  "trustedBots": ["some-app[bot]"],
  "aiReviewer": "github-actions[bot]",
  "highLabels": [{ "label": "crosses-boundary", "why": "spans two modules" }],
  "paths": [
    { "lane": "high", "glob": ".github/**", "why": "CI, release and the gate policy" },
    { "lane": "standard", "glob": "AGENTS.md", "why": "agent instructions" },
    { "lane": "low", "glob": "docs/**", "why": "docs" }
  ]
}
```

`highLabels` and `aiRisk` (`"head"` by default, or `"latest"`) are optional. Order matters in `paths`: put high rules first, then standard exceptions, then low. List `.github/**` as high so that edits to the policy and to the caller workflow need a high approver.

## Calling it

Pin the action to a commit SHA. The rules that run are the ones at that commit.

```yaml
name: review gate
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, edited, labeled, unlabeled]
  pull_request_review:
    types: [submitted, dismissed]
  # The AI review posts with the workflow token, which fires no
  # pull_request_review event, so its completion re-runs the gate instead.
  workflow_run:
    workflows: ["AI review"]
    types: [completed]
permissions:
  contents: read
  pull-requests: write
  issues: write
concurrency:
  group: review-gate-${{ github.event.pull_request.number || github.event.workflow_run.pull_requests[0].number || github.run_id }}
  cancel-in-progress: true
jobs:
  lane:
    name: review gate (shadow)
    if: ${{ (github.event.pull_request && !github.event.pull_request.draft) || (github.event.workflow_run && github.event.workflow_run.pull_requests[0]) }}
    runs-on: blacksmith-2vcpu-ubuntu-2404
    timeout-minutes: 5
    steps:
      - uses: Krv-Labs/.github/review-gate@<commit sha>
```

It is not a required check, and it never fails: each run sets one `lane:fast|standard|high` label and writes its reasoning to the job summary. Labels set with the workflow token start no other workflow.

## Changing the rules

Change `review-lane.mjs` and its tests here, then move each caller's pinned SHA forward. A caller keeps the rules it pinned until then.
