# Verification contract, v1

Every repository that adopts this contract verifies work the same way from the outside, whatever its language or tools. The contract fixes the interface, not the implementation: each repository keeps its own runner and its own checks.

`check.mjs` tests the clauses marked ✔ mechanically. `node verify-contract/check.mjs <repo> --report` lists a repository's gaps without failing.

## 1. One entry point

- ✔ `package.json` has a `verify` script of the form `node <runner>`. The runner uses no installed dependencies, so it works on a fresh checkout.
- `<package manager> run verify -- <profile>` runs a profile. People, agents and CI all use it.

## 2. Profiles

✔ Required in every repository:

| Profile | Meaning |
|---|---|
| `fast` | Seconds to a few minutes. Run after every edit |
| `pr` | Everything CI requires of a pull request |
| `release` | Everything that must hold before a version tag |

Reserved: a repository declares one of these only when it has checks for it, and never uses the name for anything else.

| Profile | Meaning |
|---|---|
| `critical` | The tests that guard the highest-severity invariants |
| `security` | The checks that guard authorization, secrets and what leaves the system |
| `property` | Generative tests of pure logic |
| `formal` | Model checks of state machines and protocols |
| `mutation` | Mutation tests |
| `nightly` | The full programme, including the slow checks |

✔ Every profile has a `purpose` and a list of `steps`. A repository may add profiles of its own.

## 3. Exit codes

✔ The same in every runner:

| Code | Name | Meaning |
|---|---|---|
| 0 | `passed` | Every selected step passed |
| 1 | `failed` | A check failed: the change is wrong |
| 2 | `infrastructure` | A step could not start or was killed, or the arguments were wrong. ✔ An unknown profile exits 2 |
| 3 | `unverified` | A required step did not run (a tool or service was missing, or the check is only planned), so nothing was proved |

A skipped or unavailable check is never reported as a pass. When several apply, the lowest non-zero code wins.

## 4. Two machine-readable commands

✔ `verify explain --json` prints:

```json
{
  "contract": 1,
  "exit_codes": { "passed": 0, "failed": 1, "infrastructure": 2, "unverified": 3 },
  "profiles": { "fast": { "purpose": "…", "steps": ["…"] } }
}
```

✔ `verify invariants --json` prints:

```json
{
  "contract": 1,
  "invariants": [
    {
      "id": "AREA-001",
      "statement": "A fact the system must uphold.",
      "status": "verified",
      "scope": ["src/area/**"],
      "evidence": [{ "kind": "test", "ref": "the_test_name" }]
    }
  ]
}
```

A repository may store its invariants in any format. These two commands translate it.

## 5. Invariants

- ✔ `status` is one of `verified`, `partial`, `unverified`, `violated`.
- ✔ `scope` lists the files the invariant covers. Each entry is a file path, a directory, or a glob, and must cover at least one file. A change to those files is a change to the invariant. A path is tried literally first, so one that contains glob characters, such as a Next.js segment `users/[id]/route.ts`, needs no escaping. Inside a glob, `[id]` is a character class, and backslash escapes do not work: write the literal path or directory instead.
- ✔ A `verified` or `partial` invariant cites at least one piece of evidence: a test, a model, a static rule or a named check.
- The repository's own registry check fails when cited evidence no longer exists: a renamed, deleted or skipped test is not evidence. That check runs in `fast` and in CI.
- A `partial`, `unverified` or `violated` invariant says what is missing and what happens next.

## 6. Evidence of a run

Each run writes a record with the profile, the verdict, the commit, whether the tree was dirty, and for every step its status and the command that reproduces it.

## 7. Guidance for agents

- ✔ `AGENTS.md` exists, names the `fast` and `pr` profiles with the command to run them, and says to write the failing test first.
- It says not to weaken a check to make a change pass.

## 8. CI

- ✔ One job named `ci gate` is the required check. It passes only when every job it needs passed or was skipped.
- A pull request runs the checks of the `pr` profile. A repository with a `nightly` profile runs it on a schedule; one with a `release` profile runs it before publishing.

## Using the check in CI

```yaml
- uses: Krv-Labs/.github/verify-contract@<commit sha>
```

Set `report: "true"` while a repository is still closing its gaps: the step then lists them in the job summary and passes.
