import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, covers, guidanceProblems, invariantProblems, profileProblems } from "./check.mjs";

const profiles = () => ({
  contract: 1,
  exit_codes: { passed: 0, failed: 1, infrastructure: 2, unverified: 3 },
  profiles: {
    fast: { purpose: "after every edit", steps: ["lint"] },
    pr: { purpose: "before a pull request", steps: ["lint", "tests"] },
    release: { purpose: "before a tag", steps: ["lint", "tests"] },
  },
});
const invariants = () => ({
  contract: 1,
  invariants: [{ id: "CORE-001", statement: "a fact", status: "verified", scope: ["src/**"], evidence: [{ kind: "test", ref: "it_holds" }] }],
});
const guidance = "Run `npm run verify -- fast` after every edit and `npm run verify -- pr` before a pull request.\nWrite the failing test first.\n";

function repo({ explain = profiles(), listed = invariants(), agents = guidance, script = "node tools/verify.mjs", gate = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "contract-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("package.json", JSON.stringify({ scripts: script ? { verify: script } : {} }));
  write("src/lib.rs", "");
  write(
    "tools/verify.mjs",
    `const [command, flag] = process.argv.slice(2);
if (command === "explain" && flag === "--json") console.log(${JSON.stringify(JSON.stringify(explain))});
else if (command === "invariants" && flag === "--json") console.log(${JSON.stringify(JSON.stringify(listed))});
else process.exitCode = 2;
`,
  );
  if (agents !== null) write("AGENTS.md", agents);
  write(".github/workflows/ci.yml", gate ? "jobs:\n  gate:\n    name: ci gate\n" : "jobs:\n  test:\n    name: test\n");
  return root;
}

test("a repository that meets every clause conforms", () => {
  assert.deepEqual(check(repo()), []);
});

test("the verify script must be a plain node runner that exists", () => {
  assert.match(check(repo({ script: "" }))[0], /needs a "verify" script/);
  assert.match(check(repo({ script: "pnpm run verify:standard" }))[0], /must be "node <runner>"/);
  assert.match(check(repo({ script: "node tools/missing.mjs" }))[0], /does not exist/);
});

test("required profiles, purposes and exit codes are checked", () => {
  const missing = profiles();
  delete missing.profiles.release;
  assert.deepEqual(profileProblems(missing), ["profile release is required"]);
  const empty = profiles();
  empty.profiles.pr.steps = [];
  empty.profiles.fast.purpose = "";
  assert.deepEqual(profileProblems(empty), ["profile fast needs a purpose", "profile pr has no steps"]);
  const codes = profiles();
  codes.exit_codes = { passed: 0, failed: 1, infrastructure: 3, unverified: 2 };
  assert.equal(profileProblems(codes).length, 2);
  assert.match(profileProblems({ ...profiles(), contract: 2 })[0], /"contract": 1/);
  const extra = profiles();
  extra.profiles.formal = { purpose: "model checks", steps: [] };
  assert.deepEqual(profileProblems(extra), []);
});

test("invariants need a known status, a scope that matches files, and evidence when they claim to hold", () => {
  const files = ["src/lib.rs"];
  const one = (over) => ({ contract: 1, invariants: [{ ...invariants().invariants[0], ...over }] });
  assert.deepEqual(invariantProblems(invariants(), files), []);
  assert.match(invariantProblems(one({ status: "enforced" }), files)[0], /status must be one of/);
  assert.match(invariantProblems(one({ scope: [] }), files)[0], /needs a scope/);
  assert.match(invariantProblems(one({ scope: ["lib/**"] }), files)[0], /matches no file/);
  assert.match(invariantProblems(one({ evidence: [] }), files)[0], /cites no evidence/);
  assert.deepEqual(invariantProblems(one({ status: "violated", evidence: [] }), files), []);
  assert.match(invariantProblems(one({ evidence: [{ kind: "test" }] }), files)[0], /needs kind and ref/);
  const twice = { contract: 1, invariants: [invariants().invariants[0], invariants().invariants[0]] };
  assert.match(invariantProblems(twice, files)[0], /listed twice/);
  assert.match(invariantProblems({ contract: 1, invariants: [] }, files)[0], /holds no invariants/);
});

test("AGENTS.md must name the fast and pr profiles and the tests-first rule", () => {
  assert.deepEqual(guidanceProblems(guidance), []);
  assert.deepEqual(guidanceProblems("pnpm verify fast, then pnpm verify pr. Add a failing test before the fix."), []);
  assert.deepEqual(guidanceProblems(undefined), ["AGENTS.md is missing"]);
  assert.equal(guidanceProblems("Run the build and the linter.").length, 3);
});

test("the whole check reports a missing gate, missing guidance and a runner that answers wrongly", () => {
  assert.match(check(repo({ gate: false })).at(-1), /no workflow has a job named "ci gate"/);
  assert.ok(check(repo({ agents: null })).includes("AGENTS.md is missing"));
  const noInvariants = check(repo({ listed: { contract: 1, invariants: [] } }));
  assert.deepEqual(noInvariants, ["the registry holds no invariants"]);
});

test("a scope entry is a literal path, a directory or a glob", () => {
  const route = "app/api/users/[id]/route.ts";
  assert.equal(covers(route, route), true);
  assert.equal(covers("app/api/users/[id]", route), true);
  assert.equal(covers("app/api/users/[id]/**", route), false);
  assert.equal(covers("app/**/route.ts", route), true);
  assert.equal(covers("app/api/user", route), false);
  const one = { contract: 1, invariants: [{ ...invariants().invariants[0], scope: [route, "lib/{a,b}.ts"] }] };
  assert.deepEqual(invariantProblems(one, [route, "lib/a.ts"]), []);
});
