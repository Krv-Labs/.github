import assert from "node:assert/strict";
import test from "node:test";
import { closingRefs, decide, labelChanges, labelFixes, prioritySummary, standardLabels } from "./priority.mjs";

const repo = "Krv-Labs/erdos";
const labeled = (name, login) => ({ event: "labeled", label: { name }, actor: { login } });
const issue = (number, labels, other = repo) => ({ repo: other, number, labels });

test("a P label a person puts on the PR wins over the issues it closes", () => {
  const decision = decide({ repo, labels: ["P2"], events: [labeled("P2", "sgathrid")], issues: [issue(12, ["P0"])] });
  assert.deepEqual(decision, { priority: "P2", title: "P2 · set by sgathrid" });
});

test("the latest label a person adds wins, and one they removed no longer counts", () => {
  const events = [labeled("P1", "sgathrid"), labeled("P3", "eigensoup")];
  assert.equal(decide({ repo, labels: ["P1", "P3"], events, issues: [] }).title, "P3 · set by eigensoup");
  assert.equal(decide({ repo, labels: ["P1"], events, issues: [] }).priority, undefined);
});

test("otherwise the PR inherits the most urgent P label of the issues it closes", () => {
  const issues = [issue(12, ["bug", "P2"]), issue(14, ["P1"]), issue(3, ["P1"], "Krv-Labs/erdos-cli")];
  assert.deepEqual(decide({ repo, labels: [], events: [], issues }), { priority: "P1", title: "P1 · from #14, Krv-Labs/erdos-cli#3" });
});

test("a label the bot added is not a person's choice, so it follows the issue", () => {
  const events = [labeled("P3", "github-actions[bot]")];
  assert.equal(decide({ repo, labels: ["P3"], events, issues: [issue(12, ["P1"])] }).title, "P1 · from #12");
  assert.equal(decide({ repo, labels: ["P3"], events, issues: [] }).priority, undefined);
});

test("with no label and no labelled issue it is not set, and the check says how to set it", () => {
  const none = decide({ repo, labels: [], events: [], issues: [issue(12, ["bug"])] });
  assert.deepEqual(none, { priority: undefined, title: "Not set" });
  assert.match(prioritySummary(none, [issue(12, ["bug"])], repo), /closes \(#12\) have no P label/);
  assert.match(prioritySummary(none, [], repo), /closes no issue/);
  assert.match(prioritySummary(none, [], repo), /never blocks a merge/);
});

test("a PR keeps exactly one P label", () => {
  assert.deepEqual(labelChanges(["bug", "P1", "P3"], "P3"), { add: [], remove: ["P1"] });
  assert.deepEqual(labelChanges(["bug"], "P0"), { add: ["P0"], remove: [] });
  assert.deepEqual(labelChanges(["P2"], undefined), { add: [], remove: ["P2"] });
});

test("closing keywords in the description are found, including other repositories", () => {
  const body = "Closes #12. Fixes: Krv-Labs/erdos-cli#3, resolved #12 and refs #99. Not a match: closes#5";
  assert.deepEqual(closingRefs(body, repo), [
    { repo, number: 12 },
    { repo: "Krv-Labs/erdos-cli", number: 3 },
  ]);
  assert.deepEqual(closingRefs(null, repo), []);
});

test("labels are brought in line with the standard set", () => {
  const want = standardLabels();
  assert.deepEqual(want.map((label) => label.name), ["Review: none", "Review: light", "Review: careful", "Review: deep", "P0", "P1", "P2", "P3"]);
  assert.deepEqual(labelFixes(want), []);
  const fixes = labelFixes([
    { name: "p1", color: "8250DF", description: "This sprint: committed and unblocked" },
    { name: "Review: deep", color: "d93f0b", description: "old" },
    ...want.filter((label) => !["P1", "Review: deep", "P3"].includes(label.name)),
  ]);
  assert.deepEqual(fixes.map((fix) => [fix.method, fix.from, fix.label.name]), [
    ["PATCH", "Review: deep", "Review: deep"],
    ["PATCH", "p1", "P1"],
    ["POST", undefined, "P3"],
  ]);
});
