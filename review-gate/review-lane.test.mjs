import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyFile as classify, decide as decideWith, loadPolicy, parseAiReview } from "./review-lane.mjs";

const policy = {
  fast: { maxLines: 150, maxFiles: 10 },
  highApprovers: ["alice", "bob"],
  trustedBots: ["helper-app[bot]"],
  aiReviewer: "github-actions[bot]",
  highLabels: [{ label: "crosses-boundary", why: "spans two modules" }],
  paths: [
    { lane: "high", glob: ".github/**", why: "CI" },
    { lane: "high", glob: "scripts/review-lane*", why: "the review gate policy" },
    { lane: "high", glob: "scripts/gate.test.mjs", why: "a repository check" },
    { lane: "high", glob: "crates/licence/**", why: "licence signing" },
    { lane: "high", glob: "crates/db/**", why: "the data store" },
    { lane: "standard", glob: "AGENTS.md", why: "agent instructions" },
    { lane: "low", glob: "docs/**", why: "docs" },
    { lane: "low", glob: "**/*.md", why: "docs" },
    { lane: "low", glob: "scripts/*.test.mjs", why: "tests" },
    { lane: "low", glob: "crates/*/tests/**", why: "tests" },
  ],
};
const classifyFile = (entry) => classify(entry, policy.paths);
const decide = (input) => decideWith(input, policy);

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const repo = { full_name: "acme/app" };

const pr = (over = {}) => ({
  user: { login: "carol" },
  author_association: "MEMBER",
  head: { sha: HEAD, repo },
  base: { repo },
  labels: [],
  ...over,
});
const file = (filename, over = {}) => ({ filename, status: "modified", additions: 5, deletions: 2, ...over });
const ai = (risk, important = 0, commit_id = HEAD) => ({
  user: { login: policy.aiReviewer, type: "Bot" },
  state: "COMMENTED",
  commit_id,
  body: `### 🤖 AI review (round 1, ${commit_id.slice(0, 7)}) — 2 finding(s), ${important} important · risk: **${risk}**\n\nsummary`,
});
const human = (login, state, commit_id = HEAD) => ({ user: { login, type: "User" }, state, commit_id, body: "" });

test("paths map to lanes, first rule wins", () => {
  assert.equal(classifyFile(file("docs/guide.md")).lane, "low");
  assert.equal(classifyFile(file("scripts/dates.test.mjs")).lane, "low");
  assert.equal(classifyFile(file("crates/core/tests/queue.rs")).lane, "low");
  assert.equal(classifyFile(file("AGENTS.md")).lane, "standard");
  assert.equal(classifyFile(file("src/App.tsx")).lane, "standard");
  assert.equal(classifyFile(file(".github/workflows/ci.yml")).lane, "high");
  assert.equal(classifyFile(file(".github/README.md")).lane, "high");
  assert.equal(classifyFile(file("scripts/gate.test.mjs")).lane, "high");
  assert.equal(classifyFile(file("crates/licence/src/lib.rs")).lane, "high");
  assert.equal(classifyFile(file("scripts/review-lane-policy.json")).lane, "high");
});

test("a rename takes the riskier of its two paths, and removing a test is not low", () => {
  assert.equal(classifyFile(file("docs/old.md", { previous_filename: "crates/db/src/x.rs", status: "renamed" })).lane, "high");
  assert.equal(classifyFile(file("scripts/dates.test.mjs", { status: "removed" })).lane, "standard");
});

test("a small docs change with a clean AI review of the head is fast and passes without a human", () => {
  const result = decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("low")] });
  assert.equal(result.lane, "fast");
  assert.equal(result.wouldPass, true);
});

test("fast needs the AI review on the head commit, low risk and no important findings", () => {
  assert.equal(decide({ pr: pr(), files: [file("docs/a.md")], reviews: [] }).lane, "standard");
  assert.equal(decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("low", 0, OLD)] }).lane, "standard");
  assert.equal(decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("med")] }).lane, "standard");
  assert.equal(decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("low", 1)] }).lane, "standard");
});

test("fast needs a small change from a trusted author in this repo", () => {
  const big = [file("docs/a.md", { additions: 200 })];
  assert.equal(decide({ pr: pr(), files: big, reviews: [ai("low")] }).lane, "standard");
  const many = Array.from({ length: policy.fast.maxFiles + 1 }, (_, i) => file(`docs/${i}.md`, { additions: 1, deletions: 0 }));
  assert.equal(decide({ pr: pr(), files: many, reviews: [ai("low")] }).lane, "standard");
  assert.equal(decide({ pr: pr({ author_association: "CONTRIBUTOR" }), files: [file("docs/a.md")], reviews: [ai("low")] }).lane, "standard");
  assert.equal(decide({ pr: pr({ head: { sha: HEAD, repo: { full_name: "someone/app" } } }), files: [file("docs/a.md")], reviews: [ai("low")] }).lane, "standard");
  const bot = pr({ user: { login: "helper-app[bot]" }, author_association: "NONE" });
  assert.equal(decide({ pr: bot, files: [file("docs/a.md")], reviews: [ai("low")] }).lane, "fast");
});

test("code is standard and passes on another person's approval of the head", () => {
  const files = [file("src/App.tsx")];
  assert.equal(decide({ pr: pr(), files, reviews: [ai("low")] }).wouldPass, false);
  assert.equal(decide({ pr: pr(), files, reviews: [human("alice", "APPROVED", OLD)] }).wouldPass, false);
  assert.equal(decide({ pr: pr(), files, reviews: [human("carol", "APPROVED")] }).wouldPass, false);
  const ok = decide({ pr: pr(), files, reviews: [human("alice", "APPROVED")] });
  assert.equal(ok.lane, "standard");
  assert.equal(ok.wouldPass, true);
});

test("a later request for changes or a dismissal withdraws an approval", () => {
  const files = [file("src/App.tsx")];
  assert.equal(decide({ pr: pr(), files, reviews: [human("alice", "APPROVED"), human("alice", "CHANGES_REQUESTED")] }).wouldPass, false);
  assert.equal(decide({ pr: pr(), files, reviews: [human("alice", "APPROVED"), human("alice", "DISMISSED")] }).wouldPass, false);
  assert.equal(decide({ pr: pr(), files, reviews: [human("alice", "APPROVED"), human("alice", "COMMENTED")] }).wouldPass, true);
});

test("high needs an approval from a high approver", () => {
  const files = [file(".github/workflows/ci.yml")];
  assert.equal(decide({ pr: pr(), files, reviews: [human("someone-else", "APPROVED")] }).wouldPass, false);
  const ok = decide({ pr: pr(), files, reviews: [human("alice", "APPROVED")] });
  assert.equal(ok.lane, "high");
  assert.equal(ok.wouldPass, true);
});

test("the AI review and the crosses-boundary label can only raise the lane", () => {
  assert.equal(decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("high")] }).lane, "high");
  assert.equal(decide({ pr: pr({ labels: [{ name: "crosses-boundary" }] }), files: [file("docs/a.md")], reviews: [ai("low")] }).lane, "high");
  assert.equal(decide({ pr: pr(), files: [file("crates/db/src/x.rs")], reviews: [ai("low")] }).lane, "high");
});

test("the AI review heading parses, and other bodies do not", () => {
  assert.deepEqual(parseAiReview(ai("med", 2)), { round: 1, findings: 2, important: 2, risk: "med", commit: HEAD });
  assert.equal(parseAiReview({ body: "looks fine", commit_id: HEAD }), null);
});

test("an AI review rating an older commit high does not force the new head into high", () => {
  const docsResult = decide({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("high", 0, OLD)] });
  assert.equal(docsResult.lane, "standard");
  const codeResult = decide({ pr: pr(), files: [file("src/App.tsx")], reviews: [ai("high", 0, OLD), human("someone-else", "APPROVED")] });
  assert.equal(codeResult.lane, "standard");
  assert.equal(codeResult.wouldPass, true);
});

test("with aiRisk latest, a high rating stays until a newer AI review replaces it", () => {
  const sticky = { ...policy, aiRisk: "latest" };
  const stale = decideWith({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("high", 0, OLD)] }, sticky);
  assert.equal(stale.lane, "high");
  assert.match(stale.reasons[0], /no later review has replaced it/);
  const replaced = decideWith({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("high", 0, OLD), ai("low")] }, sticky);
  assert.equal(replaced.lane, "fast");
  assert.equal(decideWith({ pr: pr(), files: [file("docs/a.md")], reviews: [ai("high")] }, sticky).lane, "high");
});

test("a policy file loads when valid and is refused when a field is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "lane-"));
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify(policy));
  assert.equal(loadPolicy(good).highApprovers.length, 2);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ ...policy, highApprovers: [], paths: [{ lane: "fast", glob: "x" }] }));
  assert.throws(() => loadPolicy(bad), /highApprovers must name at least one login; every paths entry/);
  const odd = join(dir, "odd.json");
  writeFileSync(odd, JSON.stringify({ ...policy, aiRisk: "sticky" }));
  assert.throws(() => loadPolicy(odd), /aiRisk must be "head" or "latest"/);
});

test("a repo with no highLabels ignores labels", () => {
  const { highLabels, ...plain } = policy;
  const labelled = pr({ labels: [{ name: "crosses-boundary" }] });
  assert.equal(decideWith({ pr: labelled, files: [file("docs/a.md")], reviews: [ai("low")] }, plain).lane, "fast");
});
