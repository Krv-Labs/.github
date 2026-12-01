import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONTRACT = 1;
export const REQUIRED_PROFILES = ["fast", "pr", "release"];
export const RESERVED_PROFILES = ["critical", "security", "property", "formal", "mutation", "nightly"];
export const EXIT_CODES = { passed: 0, failed: 1, infrastructure: 2, unverified: 3 };
export const STATUSES = ["verified", "partial", "unverified", "violated"];

function walk(root, dir = root, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "target") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(root, path, found);
    else found.push(relative(root, path).replaceAll("\\", "/"));
  }
  return found;
}

export function listFiles(root) {
  const git = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
  if (git.status === 0 && git.stdout.trim()) return git.stdout.split("\n").filter(Boolean);
  return walk(root);
}

function runJson(root, runner, args) {
  const child = spawnSync("node", [runner, ...args], { cwd: root, encoding: "utf8", timeout: 60000 });
  if (child.error) return { error: `could not run: ${child.error.message}` };
  if (child.status !== 0) return { error: `exited ${child.status}: ${(child.stderr || child.stdout).trim().split("\n").at(-1) ?? ""}` };
  try {
    return { value: JSON.parse(child.stdout) };
  } catch {
    return { error: "did not print JSON" };
  }
}

export function profileProblems(explained) {
  const found = [];
  if (explained?.contract !== CONTRACT) found.push(`explain --json must report "contract": ${CONTRACT}`);
  const profiles = explained?.profiles;
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) return [...found, 'explain --json must hold a "profiles" object'];
  for (const name of REQUIRED_PROFILES) {
    if (!profiles[name]) found.push(`profile ${name} is required`);
  }
  for (const [name, profile] of Object.entries(profiles)) {
    if (typeof profile.purpose !== "string" || !profile.purpose.trim()) found.push(`profile ${name} needs a purpose`);
    if (!Array.isArray(profile.steps)) found.push(`profile ${name} needs a steps list`);
    else if (!profile.steps.length && REQUIRED_PROFILES.includes(name)) found.push(`profile ${name} has no steps`);
  }
  const declared = explained.exit_codes ?? {};
  for (const [meaning, code] of Object.entries(EXIT_CODES)) {
    if (declared[meaning] !== code) found.push(`exit code for ${meaning} must be ${code}, but the runner declares ${JSON.stringify(declared[meaning])}`);
  }
  return found;
}

export function covers(entry, file) {
  return file === entry || file.startsWith(`${entry}/`) || matchesGlob(file, entry);
}

export function invariantProblems(listed, files) {
  const found = [];
  if (listed?.contract !== CONTRACT) found.push(`invariants --json must report "contract": ${CONTRACT}`);
  if (!Array.isArray(listed?.invariants)) return [...found, 'invariants --json must hold an "invariants" list'];
  if (!listed.invariants.length) found.push("the registry holds no invariants");
  const seen = new Set();
  for (const invariant of listed.invariants) {
    const id = invariant?.id;
    if (typeof id !== "string" || !id) {
      found.push("an invariant has no id");
      continue;
    }
    if (seen.has(id)) found.push(`${id} is listed twice`);
    seen.add(id);
    if (typeof invariant.statement !== "string" || !invariant.statement.trim()) found.push(`${id} needs a statement`);
    if (!STATUSES.includes(invariant.status)) found.push(`${id}: status must be one of ${STATUSES.join(", ")}, not ${JSON.stringify(invariant.status)}`);
    const scope = Array.isArray(invariant.scope) ? invariant.scope : [];
    if (!scope.length) found.push(`${id} needs a scope: the files it covers`);
    for (const glob of scope) {
      if (!files.some((file) => covers(glob, file))) found.push(`${id}: scope ${glob} matches no file`);
    }
    const evidence = Array.isArray(invariant.evidence) ? invariant.evidence : [];
    if (evidence.some((item) => typeof item?.kind !== "string" || typeof item?.ref !== "string")) found.push(`${id}: each evidence item needs kind and ref`);
    if ((invariant.status === "verified" || invariant.status === "partial") && !evidence.length) found.push(`${id} is ${invariant.status} but cites no evidence`);
  }
  return found;
}

export function guidanceProblems(text) {
  if (text === undefined) return ["AGENTS.md is missing"];
  const found = [];
  for (const profile of ["fast", "pr"]) {
    if (!new RegExp(`verify(\\s+--)?\\s+${profile}\\b`).test(text)) found.push(`AGENTS.md must tell agents to run the ${profile} profile (for example "verify -- ${profile}")`);
  }
  if (!/test[^.\n]*\b(first|before)\b|\bfailing test\b/i.test(text)) found.push("AGENTS.md must tell agents to write the failing test first");
  return found;
}

export function check(root) {
  const found = [];
  const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined);

  const manifest = read("package.json");
  const script = manifest ? JSON.parse(manifest).scripts?.verify : undefined;
  const runner = /^node (\S+)$/.exec(script ?? "")?.[1];
  if (!script) found.push('package.json needs a "verify" script');
  else if (!runner) found.push(`the verify script must be "node <runner>" so it runs before any install, but it is ${JSON.stringify(script)}`);
  else if (!existsSync(join(root, runner))) found.push(`the verify script names ${runner}, which does not exist`);

  if (runner && existsSync(join(root, runner))) {
    const explained = runJson(root, runner, ["explain", "--json"]);
    if (explained.error) found.push(`verify explain --json ${explained.error}`);
    else found.push(...profileProblems(explained.value));

    const listed = runJson(root, runner, ["invariants", "--json"]);
    if (listed.error) found.push(`verify invariants --json ${listed.error}`);
    else found.push(...invariantProblems(listed.value, listFiles(root)));

    const unknown = spawnSync("node", [runner, "no-such-profile-contract-probe"], { cwd: root, encoding: "utf8", timeout: 60000 });
    if (unknown.status !== EXIT_CODES.infrastructure) found.push(`an unknown profile must exit ${EXIT_CODES.infrastructure}, but the runner exited ${unknown.status}`);
  }

  found.push(...guidanceProblems(read("AGENTS.md")));

  const workflows = join(root, ".github/workflows");
  const gated = existsSync(workflows) && readdirSync(workflows).some((name) => /^\s*name:\s*ci gate\s*$/m.test(readFileSync(join(workflows, name), "utf8")));
  if (!gated) found.push('no workflow has a job named "ci gate", the one required check');

  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const report = args.includes("--report");
  const root = resolve(args.find((arg) => !arg.startsWith("--")) ?? ".");
  const found = check(root);
  if (!found.length) console.log(`verification contract v${CONTRACT}: conforms`);
  else {
    console.log(`verification contract v${CONTRACT}: ${found.length} gap(s)`);
    for (const problem of found) console.log(`- ${problem}`);
  }
  process.exitCode = found.length && !report ? 1 : 0;
}
