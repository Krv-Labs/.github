# PR triage

Every Krv pull request carries two labels:

| | Label | Meaning |
|---|---|---|
| **How much review** | `Review: none` · `light` · `careful` · `deep` | How much a person needs to look. `deep` needs an approval from someone other than the author. |
| **How soon** | `P0` · `P1` · `P2` · `P3` | How urgent the work is. The same P labels mean the same thing on issues. |

How they get set depends on the repository:

| Repository | Review level | Priority |
|---|---|---|
| renyi, erdos | The triage agent, a Claude Managed Agent session started through Krv's Anthropic API for each PR. Anyone can override it. | This workflow: inherited from the issue the PR closes, or set by hand |
| every other repo | The author, when opening the PR | The author: copied from the issue the PR closes, or set by hand |

In the other repositories it is a writing convention: no workflow and no API calls. Their AGENTS.md or README says so.

## Review level

In renyi and erdos, each PR gets one Claude Managed Agent session for as long as it is open. The session runs on Krv's Anthropic workspace and authenticates with GitHub's identity token (workload identity federation; no key is stored). It has a $25 spending cap per PR. The triage agent reads the diff, the code around it, its callers and tests, and the PR's checks and comments. Then it picks one level:

- **Review: none.** Safe to merge once CI is green.
- **Review: light.** A few spots are worth checking: a light review from devs and agents.
- **Review: careful.** Multiple spots need checking, or it found a real issue (not a nit).
- **Review: deep.** Someone should read all of it: split brain, incorrect code, or it needs in-depth review.

Size alone never sets the level. The `Review level` check says why it chose that level and lists the places a reviewer should look. The same text is on the triage run's Summary page, since GitHub may list the check under another workflow in the Checks tab. The agent runs again on every push and can move the level either way.

**To override it,** swap the `Review:` label. A person's choice wins until the next push. The check notes what the agent had said.

## Priority

In renyi and erdos, the `Priority` job applies these rules on every PR change. Elsewhere, the author follows them by hand:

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

## Adding the agent to a repository

For a repository that should run the agent (today renyi and erdos), add `.github/workflows/pr-triage.yml`:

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
