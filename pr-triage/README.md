# PR triage

Every pull request in renyi, erdos, erdos-cli, erdos-compute and erdos-infra gets two labels, each with its own check:

| | Label | Who sets it | Blocks a merge? |
|---|---|---|---|
| **How much review** | `Review: none` · `light` · `careful` · `deep` | The triage agent. Anyone can change it. | Only `Review: deep`, until someone other than the author approves |
| **How soon** | `P0` · `P1` · `P2` · `P3` | Inherited from the issue the PR closes, or set by hand | Never |

## Review level

The triage agent reads the diff, the code around it, its callers and tests, and the PR's checks and comments. Then it picks one level:

- **Review: none.** Safe to merge once CI is green.
- **Review: light.** A few spots are worth checking: a light review from devs and agents.
- **Review: careful.** Multiple spots need checking, or it found a real issue (not a nit).
- **Review: deep.** Someone should read all of it: split brain, incorrect code, or it needs in-depth review.

Size alone never sets the level. The `Review level` check says why it chose that level and lists the places a reviewer should look. The agent runs again on every push and can move the level either way.

**To override it,** swap the `Review:` label. A person's choice wins until the next push. The check notes what the agent had said.

## Priority

1. **Set by hand wins.** Put a `P0`–`P3` label on the PR and it stays.
2. **Otherwise it's inherited.** The PR takes the most urgent P label among the issues it closes: `Closes #12` (or `Fixes`/`Resolves`) in the description, or an issue linked in the sidebar.
3. **Otherwise there is none.** The `Priority` check shows *Not set* and says how to add one.

The `Priority` check says where the label came from: `P1 · from #12` or `P1 · set by sgathrid`. A PR has at most one P label. Adding a second one replaces the first.

| Label | Meaning |
|---|---|
| `P0` | Drop other work: blocks a release, a customer or a live system |
| `P1` | This sprint: committed and unblocked |
| `P2` | Planned, but not this sprint |
| `P3` | Nice to have; no rush |

The same P labels mean the same thing on issues. Label names, colours and descriptions come from `config.json`. Each run puts them back in line, so every repository uses the same set.

## Adding it to a repository

Add `.github/workflows/pr-triage.yml`:

```yaml
name: PR triage

on:
  pull_request:
    types: [opened, reopened, ready_for_review, synchronize, edited, closed, labeled, unlabeled]
  pull_request_review:
    types: [submitted, dismissed]

permissions: {}

jobs:
  triage:
    uses: Krv-Labs/.github/.github/workflows/pr-triage.yml@<commit on main>
    permissions:
      contents: read
      checks: write
      pull-requests: write
      issues: write
      actions: read
      id-token: write
```

Pin a full commit SHA. The scripts run at that same commit, so bumping the pin is how a repository takes a change. The `concurrency` group is optional here, but erdos requires every workflow to have one:

```yaml
concurrency:
  group: pr-triage-${{ github.event.pull_request.number }}-${{ github.event_name }}-${{ github.event.action }}-${{ github.event.label.name }}
  cancel-in-progress: true
```

The repository also needs:

- The `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` variables (set for the org, or on the repository).
- A federation rule on the Anthropic side that accepts the repository's GitHub identity token.

Priority needs neither: it works as soon as the workflow is in.

## Files

- `triage.mjs`: the review level. It runs the agent, sets the label and writes the `Review level` check.
- `priority.mjs`: the priority. It sets the P label, writes the `Priority` check and keeps the standard labels in line.
- `config.json`: owners, labels, budget.
- `agent/`: the agent definition. After editing it, run `ant apply` from this folder and commit `claude-lock.json`.
- Tests: `node --test pr-triage/`.
