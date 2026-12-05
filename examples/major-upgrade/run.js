import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const registry = JSON.parse(await readFile(new URL("./registry.json", import.meta.url), "utf8"));
const cli = fileURLToPath(new URL("../../bin/peer-ready.js", import.meta.url));
const project = await mkdtemp(join(tmpdir(), "peer-ready-example-"));
let requests = 0;
const server = createServer((request, response) => {
  const [name, version] = decodeURIComponent(new URL(request.url, "http://localhost").pathname).slice(1).split("/");
  const packument = Object.hasOwn(registry, name) ? registry[name] : null;
  const result = version ? packument?.versions[version] : packument;
  requests++;
  response.writeHead(result ? 200 : 404, { "content-type": "application/json" });
  response.end(JSON.stringify(result ?? { error: "No such fixture" }));
});

async function writeProject(versions) {
  const manifest = { name: "fictional-dashboard", version: "1.0.0", private: true, devDependencies: versions };
  const packages = { "": manifest };
  for (const [name, version] of Object.entries(versions)) {
    packages[`node_modules/${name}`] = { ...registry[name].versions[version], dev: true };
  }
  await writeFile(join(project, "package.json"), JSON.stringify(manifest, null, 2));
  await writeFile(join(project, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }, null, 2));
}

async function check(label, expectedExit, statuses) {
  const env = { ...process.env };
  delete env.NPM_TOKEN;
  const files = await Promise.all(["package.json", "package-lock.json"].map((name) => readFile(join(project, name), "utf8")));
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      cli, "example-ui@3", "--cwd", project, "--registry", `http://127.0.0.1:${server.address().port}`, "--json",
    ], { env, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, expectedExit, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.source, "package-lock.json");
  assert.equal(report.targets[0].version, "3.0.0");
  assert.deepEqual(Object.fromEntries(report.results.map((entry) => [entry.name, entry.status])), statuses);
  assert.equal(report.ready, expectedExit === 0);
  assert.deepEqual(
    await Promise.all(["package.json", "package-lock.json"].map((name) => readFile(join(project, name), "utf8"))),
    files,
    "The checker must not edit the project",
  );
  console.log(`${label}: exit ${result.code}, ${report.ready ? "ready" : "not ready"}`);
  for (const item of report.results) {
    console.log(`  ${item.name}: ${item.status}${item.fix ? ` -> ${item.fix.version}` : ""}`);
  }
  console.log(`  Suggested: ${report.commands.join("; ") || "(none)"}`);
  return report;
}

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const versions = {
    "example-ui": "2.0.0", "example-calendar": "1.0.0", "example-theme": "1.0.0", "example-legacy-widget": "1.0.0",
  };
  await writeProject(versions);
  const before = await check("Before", 1, {
    "example-legacy-widget": "blocked", "example-calendar": "upgrade", "example-theme": "ok",
  });
  assert.deepEqual(before.commands, ["npm install -D example-calendar@^1.1.0"]);

  versions["example-calendar"] = "1.1.0";
  await writeProject(versions);
  await check("After available plugin update", 1, {
    "example-legacy-widget": "blocked", "example-calendar": "ok", "example-theme": "ok",
  });

  // The fictional app owner chooses to drop this optional feature, not bypass its peer constraint.
  delete versions["example-legacy-widget"];
  await writeProject(versions);
  const after = await check("After removing optional legacy widget", 0, {
    "example-calendar": "ok", "example-theme": "ok",
  });
  assert.deepEqual(after.commands, ["npm install -D example-ui@^3.0.0"]);
  assert.ok(requests > 0, "The real CLI must query the local registry");
  console.log("PASS: found the blocker, suggested the compatible plugin version, and verified the revised upgrade plan.");
} finally {
  if (server.listening) {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  await rm(project, { recursive: true, force: true });
}
