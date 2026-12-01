import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

export function loadPolicy(path) {
  const policy = JSON.parse(readFileSync(path, "utf8"));
  const problems = [];
  if (!Number.isInteger(policy.fast?.maxLines) || !Number.isInteger(policy.fast?.maxFiles)) problems.push("fast.maxLines and fast.maxFiles must be integers");
  if (!Array.isArray(policy.highApprovers) || !policy.highApprovers.length) problems.push("highApprovers must name at least one login");
  if (!Array.isArray(policy.trustedBots)) problems.push("trustedBots must be a list");
  if (typeof policy.aiReviewer !== "string") problems.push("aiReviewer must be a login");
  if (!Array.isArray(policy.paths) || policy.paths.some((rule) => !["low", "standard", "high"].includes(rule.lane) || typeof rule.glob !== "string" || typeof rule.why !== "string")) problems.push("every paths entry needs lane (low, standard or high), glob and why");
  if (policy.highLabels && policy.highLabels.some((rule) => typeof rule.label !== "string" || typeof rule.why !== "string")) problems.push("every highLabels entry needs label and why");
  if (policy.aiRisk !== undefined && !["head", "latest"].includes(policy.aiRisk)) problems.push('aiRisk must be "head" or "latest"');
  if (problems.length) throw new Error(`${path}: ${problems.join("; ")}`);
  return policy;
}

const rank = { low: 0, standard: 1, high: 2 };
const higher = (a, b) => (rank[b] > rank[a] ? b : a);
const trustedAssociations = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const aiHeading = /AI review \(round (\d+), [0-9a-f]+\)\D+(\d+) finding\(s\), (\d+) important · risk: \*\*(low|med|high)\*\*/;

export function classifyPath(path, rules) {
  const rule = rules.find(({ glob }) => matchesGlob(path, glob));
  return rule ? { lane: rule.lane, why: rule.why } : { lane: "standard", why: "code" };
}

export function classifyFile(file, rules) {
  const paths = [file.filename, file.previous_filename].filter(Boolean);
  let result = { lane: "low", why: "" };
  for (const path of paths) {
    const next = classifyPath(path, rules);
    if (rank[next.lane] >= rank[result.lane]) result = next;
  }
  if (file.status === "removed" && result.lane === "low") return { lane: "standard", why: `${result.why} removed` };
  return result;
}

export function parseAiReview(review) {
  const match = aiHeading.exec(review?.body ?? "");
  if (!match) return null;
  return { round: Number(match[1]), findings: Number(match[2]), important: Number(match[3]), risk: match[4], commit: review.commit_id };
}

export function latestAiReview(reviews, reviewer) {
  return reviews
    .filter((review) => review.user?.login === reviewer)
    .map(parseAiReview)
    .filter(Boolean)
    .at(-1) ?? null;
}

export function standingVerdicts(reviews, head) {
  const latest = new Map();
  for (const review of reviews) {
    if (review.user?.type === "Bot" || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) continue;
    latest.set(review.user.login, review);
  }
  const approvedOnHead = [];
  const changesRequested = [];
  for (const [login, review] of latest) {
    if (review.state === "APPROVED" && review.commit_id === head) approvedOnHead.push(login);
    if (review.state === "CHANGES_REQUESTED") changesRequested.push(login);
  }
  return { approvedOnHead, changesRequested };
}

function classifyFiles(files, rules) {
  let lane = "low";
  const byLane = { low: [], standard: [], high: [] };
  for (const file of files) {
    const { lane: fileLane, why } = classifyFile(file, rules);
    byLane[fileLane].push(`${file.filename} (${why})`);
    lane = higher(lane, fileLane);
  }
  return { lane, byLane };
}

function aiFastBlockers(ai, head) {
  if (!ai) return ["no AI review yet"];
  if (ai.commit !== head) return [`the AI review covers ${ai.commit.slice(0, 7)}, not the head ${head.slice(0, 7)}`];
  const blockers = [];
  if (ai.risk !== "low") blockers.push(`the AI review rated it risk:${ai.risk}`);
  if (ai.important) blockers.push(`the AI review has ${ai.important} important finding(s)`);
  return blockers;
}

function fastLaneBlockers({ pr, files, ai }, options) {
  const blockers = [];
  const lines = files.reduce((sum, file) => sum + (file.additions ?? 0) + (file.deletions ?? 0), 0);
  if (lines > options.fast.maxLines) blockers.push(`${lines} changed lines (fast lane max ${options.fast.maxLines})`);
  if (files.length > options.fast.maxFiles) blockers.push(`${files.length} files (fast lane max ${options.fast.maxFiles})`);
  if (pr.head.repo?.full_name !== pr.base.repo.full_name) blockers.push("opened from a fork");
  if (!trustedAssociations.has(pr.author_association) && !options.trustedBots.includes(pr.user.login)) {
    blockers.push(`author ${pr.user.login} is not a member or trusted bot`);
  }
  blockers.push(...aiFastBlockers(ai, pr.head.sha));
  return blockers;
}

function highRiskReasons(byLane, pr, ai, { highLabels = [], aiRisk = "head" }) {
  const reasons = [];
  if (byLane.high.length) reasons.push(`high-risk paths: ${byLane.high.join(", ")}`);
  const labels = (pr.labels ?? []).map((label) => label.name);
  for (const { label, why } of highLabels) {
    if (labels.includes(label)) reasons.push(`labelled ${label} (${why})`);
  }
  if (ai?.risk === "high") {
    if (ai.commit === pr.head.sha) reasons.push("the AI review rated it risk:high");
    else if (aiRisk === "latest") reasons.push(`the AI review of ${ai.commit.slice(0, 7)} rated it risk:high, and no later review has replaced it`);
  }
  return reasons;
}

function selectLane({ pr, files, ai }, options) {
  const { lane, byLane } = classifyFiles(files, options.paths);
  const highReasons = highRiskReasons(byLane, pr, ai, options);
  if (highReasons.length) return { lane: "high", reasons: highReasons };

  let notFast = [];
  if (lane === "standard" && byLane.standard.length) {
    const overflow = byLane.standard.length > 5 ? ` and ${byLane.standard.length - 5} more` : "";
    notFast = [`not docs or tests: ${byLane.standard.slice(0, 5).join(", ")}${overflow}`];
  } else if (lane === "low") {
    notFast = fastLaneBlockers({ pr, files, ai }, options);
  }

  if (!notFast.length) {
    return { lane: "fast", reasons: ["docs or tests only, small, trusted author, clean AI review of the head commit"] };
  }
  return { lane: "standard", reasons: notFast };
}

export function decide({ pr, files, reviews }, options) {
  const head = pr.head.sha;
  const author = pr.user.login;
  const ai = latestAiReview(reviews, options.aiReviewer);
  const { lane, reasons } = selectLane({ pr, files, ai }, options);

  const { approvedOnHead, changesRequested } = standingVerdicts(reviews, head);
  const others = approvedOnHead.filter((login) => login !== author);
  const missing = [];
  if (changesRequested.length) missing.push(`changes requested by ${changesRequested.join(", ")}`);
  if (lane === "standard" && !others.length) missing.push("a human approval of the head commit");
  if (lane === "high" && !others.some((login) => options.highApprovers.includes(login))) {
    missing.push(`an approval of the head commit from ${options.highApprovers.join(" or ")}`);
  }

  return { lane, reasons, wouldPass: !missing.length, missing, approvedBy: others, ai };
}

export function summary(result, pr) {
  const icon = { fast: "🟢", standard: "🟡", high: "🔴" }[result.lane];
  return [
    `## Review gate (shadow): ${icon} ${result.lane} lane`,
    "",
    "Shadow mode: this check never blocks a merge. It records the lane the gate would assign and whether it would pass.",
    "",
    `**Would pass now:** ${result.wouldPass ? "yes" : `no, waiting on ${result.missing.join("; ")}`}`,
    "",
    "**Why this lane:**",
    ...result.reasons.map((reason) => `- ${reason}`),
    "",
    `**AI review:** ${result.ai ? `round ${result.ai.round}, risk:${result.ai.risk}, ${result.ai.important} important, on ${result.ai.commit.slice(0, 7)}` : "none"}`,
    `**Human approvals of ${pr.head.sha.slice(0, 7)}:** ${result.approvedBy.join(", ") || "none"}`,
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [policyPath, prPath, filesPath, reviewsPath] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const pr = read(prPath);
  const result = decide({ pr, files: read(filesPath).flat(), reviews: read(reviewsPath).flat() }, loadPolicy(policyPath));
  console.log(JSON.stringify({ ...result, summary: summary(result, pr) }));
}
