import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { main } from "../src/cli.js";
import { analyze, parseTarget, readProject } from "../src/index.js";
import { PackageNotFound } from "../src/registry.js";

const pkg = (versions, tags = {}) => ({
  "dist-tags": { latest: Object.keys(versions).at(-1), ...tags },
  versions: Object.fromEntries(Object.entries(versions).map(([v, m]) => [v, { version: v, ...m }])),
});
const peer = (range, extra = {}) => ({ peerDependencies: { eslint: range, ...extra } });

const REGISTRY = {
  eslint: pkg({ "9.0.0": {}, "10.0.0": {}, "10.1.0": {} }),
  typescript: pkg({ "5.0.0": {}, "5.8.0": {} }),
  "plugin-ok": pkg({ "1.0.0": peer("^9 || ^10") }),
  "plugin-up": pkg({
    "2.0.0": peer("^9"),
    "2.1.0": peer("^9"),
    "3.0.0": peer("^9 || ^10", { typescript: ">=5.8" }),
    "3.1.0": peer("^9 || ^10"),
  }),
  "plugin-old": pkg({ "1.0.0": peer("^8 || ^9"), "1.1.0": peer("^8 || ^9") }),
  "plugin-pre": pkg({ "4.0.0": peer("^9"), "5.0.0-rc.1": peer("^9 || ^10") }, { latest: "4.0.0", next: "5.0.0-rc.1" }),
  "plugin-parent": pkg({
    "1.0.0": { ...peer("^9"), dependencies: { "plugin-child": "1.0.0" } },
    "1.1.0": { ...peer("^9 || ^10"), dependencies: { "plugin-child": "^1.1.0" } },
  }),
  "plugin-child": pkg({ "1.0.0": peer("^9"), "1.1.0": peer("^10") }),
};
const MANIFESTS = { "plugin-old@1.1.0": { repository: { url: "git+https://github.com/acme/plugin-old.git" } } };

const registry = {
  async packument(name) {
    if (!REGISTRY[name]) throw new PackageNotFound(name);
    return REGISTRY[name];
  },
  async manifest(name, version) {
    return MANIFESTS[`${name}@${version}`] ?? null;
  },
};

function lockProject(devDependencies, installed) {
  const dir = mkdtempSync(join(tmpdir(), "peer-ready-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies }));
  const packages = { "": {} };
  for (const [key, entry] of Object.entries(installed)) packages[`node_modules/${key}`] = entry;
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  return dir;
}

async function run(dir, ...targets) {
  return analyze({ project: await readProject(dir), targets, registry });
}

test("parses scoped and versioned targets", () => {
  assert.deepEqual(parseTarget("eslint@10"), { name: "eslint", spec: "10" });
  assert.deepEqual(parseTarget("@types/react@^19"), { name: "@types/react", spec: "^19" });
  assert.deepEqual(parseTarget("@types/react"), { name: "@types/react", spec: "latest" });
});

test("finds the first version that supports the target and builds the install command", async () => {
  const dir = lockProject(
    { eslint: "^9.0.0", "plugin-ok": "^1.0.0", "plugin-up": "^2.0.0", typescript: "^5.0.0" },
    {
      eslint: { version: "9.0.0" },
      typescript: { version: "5.0.0" },
      "plugin-ok": { version: "1.0.0", ...peer("^9 || ^10") },
      "plugin-up": { version: "2.0.0", ...peer("^9") },
    },
  );
  const report = await run(dir, "eslint@10");
  assert.equal(report.targets[0].version, "10.1.0");
  assert.equal(report.targets[0].current, "9.0.0");
  const up = report.results.find((r) => r.name === "plugin-up");
  assert.equal(up.status, "upgrade");
  assert.deepEqual(up.fix, {
    version: "3.0.0",
    latest: "3.1.0",
    breaking: true,
    alsoNeeds: [{ name: "typescript", range: ">=5.8", have: "5.0.0" }],
  });
  assert.equal(report.results.find((r) => r.name === "plugin-ok").status, "ok");
  assert.equal(report.ready, false);
  assert.deepEqual(report.commands, ["npm install -D eslint@^10.1.0 plugin-up@^3.0.0"]);
});

test("reports blocked packages with an issues link and leaves the target out of the command", async () => {
  const dir = lockProject(
    { eslint: "^9.0.0", "plugin-old": "^1.0.0", "plugin-up": "^2.0.0" },
    {
      eslint: { version: "9.0.0" },
      "plugin-old": { version: "1.0.0", ...peer("^8 || ^9") },
      "plugin-up": { version: "2.1.0", ...peer("^9") },
    },
  );
  const report = await run(dir, "eslint@10");
  const old = report.results[0];
  assert.equal(old.status, "blocked");
  assert.equal(old.latest, "1.1.0");
  assert.equal(old.issues, "https://github.com/acme/plugin-old/issues?q=eslint%2010");
  assert.deepEqual(report.commands, ["npm install -D plugin-up@^3.0.0"]);
});

test("suggests a prerelease when only a prerelease supports the target", async () => {
  const dir = lockProject({ eslint: "^9.0.0", "plugin-pre": "^4.0.0" }, {
    eslint: { version: "9.0.0" },
    "plugin-pre": { version: "4.0.0", ...peer("^9") },
  });
  const report = await run(dir, "eslint@10");
  assert.equal(report.results[0].status, "prerelease");
  assert.equal(report.results[0].fix.tag, "next");
  assert.deepEqual(report.commands, ["npm install -D eslint@^10.1.0 plugin-pre@5.0.0-rc.1"]);
});

test("links a transitive fix to the direct upgrade that brings it", async () => {
  const dir = lockProject({ eslint: "^9.0.0", "plugin-parent": "^1.0.0" }, {
    eslint: { version: "9.0.0" },
    "plugin-parent": { version: "1.0.0", ...peer("^9"), dependencies: { "plugin-child": "1.0.0" } },
    "plugin-child": { version: "1.0.0", ...peer("^9") },
  });
  const report = await run(dir, "eslint@10");
  const child = report.results.find((r) => r.name === "plugin-child");
  assert.equal(child.direct, false);
  assert.deepEqual(child.requiredBy, ["plugin-parent"]);
  assert.equal(child.fix.comesWith, "plugin-parent");
  assert.deepEqual(report.commands, ["npm install -D eslint@^10.1.0 plugin-parent@^1.1.0"]);
});

test("reads a pnpm node_modules layout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "peer-ready-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { "plugin-ok": "1.0.0" } }));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const store = join(dir, "node_modules/.pnpm/plugin-ok@1.0.0/node_modules/plugin-ok");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "package.json"), JSON.stringify({ name: "plugin-ok", version: "1.0.0", ...peer("^9 || ^10") }));
  symlinkSync(store, join(dir, "node_modules/plugin-ok"), "junction");
  const report = await run(dir, "eslint@10");
  assert.equal(report.source, "node_modules");
  assert.deepEqual(report.results.map((r) => [r.name, r.direct, r.status]), [["plugin-ok", true, "ok"]]);
  assert.equal(report.ready, true);
  assert.deepEqual(report.commands, ["pnpm add eslint@^10.1.0"]);
});

test("counts a pnpm package as top level even if a workspace links it first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "peer-ready-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { eslint: "catalog:" } }));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const store = join(dir, "node_modules/.pnpm/eslint@9.0.0/node_modules/eslint");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "package.json"), JSON.stringify({ name: "eslint", version: "9.0.0" }));
  const workspace = join(dir, "packages/tool");
  mkdirSync(join(workspace, "node_modules"), { recursive: true });
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ name: "@scope/tool", version: "1.0.0" }));
  symlinkSync(store, join(workspace, "node_modules/eslint"), "junction");
  mkdirSync(join(dir, "node_modules/@scope"));
  symlinkSync(workspace, join(dir, "node_modules/@scope/tool"), "junction");
  symlinkSync(store, join(dir, "node_modules/eslint"), "junction");
  const report = await run(dir, "eslint@10");
  assert.equal(report.targets[0].current, "9.0.0");
});

test("falls back to package.json ranges when nothing is installed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "peer-ready-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ devDependencies: { eslint: "^9", "plugin-up": "~2.0.0", "plugin-ok": "^7", "private-thing": "^1", local: "file:../x" } }),
  );
  const report = await run(dir, "eslint@10");
  assert.equal(report.source, "package.json");
  assert.deepEqual(report.results.map((r) => [r.name, r.version, r.status]), [["plugin-up", "2.0.0", "upgrade"]]);
  assert.deepEqual(report.warnings.sort(), [
    "skipped plugin-ok: no published version matches '^7'",
    "skipped private-thing: not in the registry (private package?)",
  ]);
});

test("cli exits 1 when upgrades are needed and prints JSON", async () => {
  const dir = lockProject({ eslint: "^9.0.0", "plugin-up": "^2.0.0" }, {
    eslint: { version: "9.0.0" },
    "plugin-up": { version: "2.0.0", ...peer("^9") },
  });
  let out = "";
  const fakeFetch = async (url) => {
    const name = decodeURIComponent(url.replace("https://registry.npmjs.org/", ""));
    return REGISTRY[name] ? new Response(JSON.stringify(REGISTRY[name])) : new Response("{}", { status: 404 });
  };
  const code = await main(["eslint@10", "--cwd", dir, "--json"], { stdout: { write: (s) => (out += s) }, fetch: fakeFetch });
  assert.equal(code, 1);
  assert.equal(JSON.parse(out).results[0].fix.version, "3.0.0");
});

test("cli exits 2 without a target", async () => {
  let err = "";
  assert.equal(await main([], { stderr: { write: (s) => (err += s) } }), 2);
  assert.match(err, /name the package to upgrade/);
});
