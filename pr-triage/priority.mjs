import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config, gh, ghAll, writeCheck } from "./triage.mjs";

export const PRIORITIES = Object.keys(config.priorities);
const isPriority = (name) => PRIORITIES.includes(name);
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/gi;

export const HOW = [
  "**How a PR gets its priority**",
  "1. A P0–P3 label someone puts on the PR wins.",
  "2. Otherwise the PR takes the most urgent P label of the issues it closes: `Closes #12` in the description, or an issue linked in the sidebar.",
  "3. Otherwise it has none. Priority never blocks a merge.",
];

export const mostUrgent = (names) => PRIORITIES.find((priority) => names.includes(priority));

export function closingRefs(body, repo) {
  const refs = [];
  for (const match of String(body ?? "").matchAll(CLOSING)) {
    const ref = { repo: match[1] ?? repo, number: Number(match[2]) };
    if (!refs.some((seen) => seen.repo.toLowerCase() === ref.repo.toLowerCase() && seen.number === ref.number)) refs.push(ref);
  }
  return refs;
}

export const refName = (issue, repo) => (issue.repo.toLowerCase() === repo.toLowerCase() ? `#${issue.number}` : `${issue.repo}#${issue.number}`);

export function personChoice(events, labels) {
  let last;
  for (const event of events) {
    if (event.event === "labeled" && isPriority(event.label?.name) && !config.bots.includes(event.actor?.login)) {
      last = { priority: event.label.name, actor: event.actor?.login };
    }
  }
  return last && labels.includes(last.priority) ? last : undefined;
}

export function decide({ repo, labels, events, issues }) {
  const person = personChoice(events, labels);
  if (person) return { priority: person.priority, title: `${person.priority} · set by ${person.actor}` };
  const priority = mostUrgent(issues.flatMap((issue) => issue.labels));
  if (!priority) return { priority: undefined, title: "Not set" };
  const from = issues.filter((issue) => issue.labels.includes(priority)).map((issue) => refName(issue, repo));
  return { priority, title: `${priority} · from ${from.join(", ")}` };
}

export function prioritySummary(decision, issues, repo) {
  const lines = [];
  if (!decision.priority) {
    lines.push(issues.length
      ? `The issues this PR closes (${issues.map((issue) => refName(issue, repo)).join(", ")}) have no P label.`
      : "No P label on this PR, and it closes no issue.");
    lines.push("Add a P0–P3 label to the PR, or link the issue it closes.");
  } else {
    lines.push(`**${decision.title}**`);
  }
  return [...lines, "", ...HOW].join("\n");
}

export function labelChanges(labels, priority) {
  return {
    add: priority && !labels.includes(priority) ? [priority] : [],
    remove: labels.filter((name) => isPriority(name) && name !== priority),
  };
}

export function standardLabels() {
  return [
    ...Object.values(config.tiers).map(({ label, color, description }) => ({ name: label, color, description })),
    ...Object.entries(config.priorities).map(([name, { color, description }]) => ({ name, color, description })),
  ];
}

export function labelFixes(existing) {
  const fixes = [];
  for (const want of standardLabels()) {
    const have = existing.find((label) => label.name.toLowerCase() === want.name.toLowerCase());
    if (!have) fixes.push({ method: "POST", label: want });
    else if (have.name !== want.name || have.color.toLowerCase() !== want.color || (have.description ?? "") !== want.description) fixes.push({ method: "PATCH", from: have.name, label: want });
  }
  return fixes;
}

async function syncLabels(repo) {
  for (const fix of labelFixes(await ghAll(`/repos/${repo}/labels`))) {
    if (fix.method === "POST") await gh("POST", `/repos/${repo}/labels`, fix.label);
    else await gh("PATCH", `/repos/${repo}/labels/${encodeURIComponent(fix.from)}`, { new_name: fix.label.name, color: fix.label.color, description: fix.label.description });
    console.log(`${fix.method === "POST" ? "Created" : "Updated"} label ${fix.label.name}`);
  }
}

async function graphql(query, variables) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL: ${response.status}`);
  return (await response.json()).data;
}

const LINKED = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { closingIssuesReferences(first: 25) {
    nodes { number repository { nameWithOwner } labels(first: 50) { nodes { name } } }
  } } }
}`;

async function closingIssues(repo, pr) {
  const [owner, name] = repo.split("/");
  const linked = await graphql(LINKED, { owner, name, number: pr.number }).catch(() => null);
  const issues = (linked?.repository?.pullRequest?.closingIssuesReferences?.nodes ?? [])
    .filter(Boolean)
    .map((node) => ({ repo: node.repository.nameWithOwner, number: node.number, labels: node.labels.nodes.map((label) => label.name) }));
  for (const ref of closingRefs(pr.body, repo)) {
    if (issues.some((issue) => issue.repo.toLowerCase() === ref.repo.toLowerCase() && issue.number === ref.number)) continue;
    const issue = await gh("GET", `/repos/${ref.repo}/issues/${ref.number}`).catch(() => null);
    if (issue && !issue.pull_request) issues.push({ ...ref, labels: issue.labels.map((label) => label.name) });
  }
  return issues;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const number = Number(process.env.PR);
  if (!repo || !number) throw new Error("GITHUB_REPOSITORY and PR are required");
  await syncLabels(repo);
  const pr = await gh("GET", `/repos/${repo}/pulls/${number}`);
  const labels = pr.labels.map((label) => label.name);
  const [events, issues] = await Promise.all([ghAll(`/repos/${repo}/issues/${number}/events`), closingIssues(repo, pr)]);
  const decision = decide({ repo, labels, events, issues });
  const { add, remove } = labelChanges(labels, decision.priority);
  for (const name of remove) await gh("DELETE", `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(name)}`);
  if (add.length) await gh("POST", `/repos/${repo}/issues/${number}/labels`, { labels: add });
  await writeCheck(repo, pr, {
    status: "completed",
    conclusion: decision.priority ? "success" : "neutral",
    output: { title: decision.title, summary: prioritySummary(decision, issues, repo) },
  }, config.priorityCheckName);
  console.log(decision.title);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
}
