import semver from "semver";

import { PackageNotFound } from "./registry.js";

// npm checks peer ranges with loose parsing and without opting into prereleases.
const satisfies = (version, range) => semver.satisfies(version, range, { loose: true });

export function parseTarget(arg) {
  const at = arg.indexOf("@", 1);
  if (at === -1) return { name: arg, spec: "latest" };
  return { name: arg.slice(0, at), spec: arg.slice(at + 1) || "latest" };
}

/** Pick the version npm would install for `spec` (a dist-tag, version or range). */
export function resolveVersion(packument, spec) {
  const tags = packument["dist-tags"] ?? {};
  if (tags[spec]) return tags[spec];
  const versions = Object.keys(packument.versions ?? {});
  if (semver.valid(spec, true)) return versions.includes(spec) ? spec : null;
  const range = semver.validRange(spec, true);
  if (!range) return null;
  if (tags.latest && satisfies(tags.latest, range)) return tags.latest;
  const live = versions.filter((v) => !packument.versions[v].deprecated);
  return (
    semver.maxSatisfying(live, range, true) ??
    semver.maxSatisfying(versions, range, { loose: true, includePrerelease: true })
  );
}

async function pool(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function targetPeers(manifest, targets) {
  return Object.entries(manifest?.peerDependencies ?? {})
    .filter(([name]) => targets.has(name))
    .map(([name, range]) => ({
      name,
      range,
      optional: Boolean(manifest.peerDependenciesMeta?.[name]?.optional),
    }));
}

function supportsTargets(manifest, targets) {
  return targetPeers(manifest, targets).every((peer) => satisfies(targets.get(peer.name).version, peer.range));
}

function issuesUrl(manifest, target) {
  const repo = typeof manifest?.repository === "string" ? manifest.repository : manifest?.repository?.url;
  const github = repo?.match(/github\.com[/:]([^/]+\/[^/#]+?)(?:\.git)?(?:[#/].*)?$/i);
  if (github) {
    const query = encodeURIComponent(`${target.name} ${semver.major(target.version)}`);
    return `https://github.com/${github[1]}/issues?q=${query}`;
  }
  const bugs = typeof manifest?.bugs === "string" ? manifest.bugs : manifest?.bugs?.url;
  return bugs ?? null;
}

function findFix(packument, current, targets) {
  const versions = Object.keys(packument.versions)
    .filter((v) => semver.valid(v, true) && semver.gt(v, current, true))
    .sort((a, b) => semver.compare(a, b, true));
  const live = versions.filter((v) => !packument.versions[v].deprecated);
  const works = (v) => supportsTargets(packument.versions[v], targets);

  const stable = live.filter((v) => !semver.prerelease(v, true));
  const first = stable.find(works);
  if (first) {
    const latest = stable.filter(works).pop();
    return { status: "upgrade", fix: { version: first, latest, breaking: !satisfies(first, `^${current}`) } };
  }

  const tags = Object.entries(packument["dist-tags"] ?? {});
  const prerelease = live.filter(works).pop();
  if (prerelease) {
    const tag = tags.find(([, v]) => v === prerelease)?.[0] ?? null;
    return { status: "prerelease", fix: { version: prerelease, tag, breaking: !satisfies(prerelease, `^${current}`) } };
  }
  return { status: "blocked" };
}

async function directPackages(project, registry, targets, warnings) {
  const entries = [...project.direct].filter(([name, { range }]) => !targets.has(name) && semver.validRange(range, true));
  const found = await pool(entries, 8, async ([name, { range }]) => {
    try {
      const packument = await registry.packument(name);
      const version = resolveVersion(packument, range);
      if (!version) {
        warnings.push(`skipped ${name}: no published version matches '${range}'`);
        return null;
      }
      const manifest = packument.versions[version];
      return {
        name,
        version,
        top: true,
        peerDependencies: manifest.peerDependencies ?? {},
        peerDependenciesMeta: manifest.peerDependenciesMeta ?? {},
        dependencies: {},
      };
    } catch (error) {
      if (!(error instanceof PackageNotFound)) throw error;
      warnings.push(`skipped ${name}: not in the registry (private package?)`);
      return null;
    }
  });
  return found.filter(Boolean);
}

const INSTALL = {
  npm: ["npm install", "npm install -D"],
  pnpm: ["pnpm add", "pnpm add -D"],
  yarn: ["yarn add", "yarn add -D"],
  bun: ["bun add", "bun add -d"],
};

function installCommands(project, changes) {
  const [prod, dev] = INSTALL[project.packageManager];
  const groups = { [prod]: [], [dev]: [] };
  for (const { name, spec } of changes) {
    groups[project.direct.get(name)?.type === "dev" ? dev : prod].push(`${name}@${spec}`);
  }
  return Object.entries(groups)
    .filter(([, specs]) => specs.length)
    .map(([command, specs]) => `${command} ${specs.join(" ")}`);
}

const ORDER = { blocked: 0, unknown: 1, prerelease: 2, upgrade: 3, ok: 4 };

/**
 * Check every installed (or declared) package that has a peer dependency on
 * one of the targets, and work out what has to change.
 */
export async function analyze({ project, targets: targetArgs, registry }) {
  const warnings = [];
  const topVersion = (name) => project.packages.find((p) => p.name === name && p.top)?.version ?? null;

  const targets = new Map();
  for (const arg of targetArgs) {
    const { name, spec } = parseTarget(arg);
    const packument = await registry.packument(name);
    const version = resolveVersion(packument, spec);
    if (!version) throw new Error(`no version of ${name} matches '${spec}'`);
    targets.set(name, {
      name,
      spec,
      version,
      current: topVersion(name) ?? project.direct.get(name)?.range ?? null,
      manifest: packument.versions[version],
    });
  }

  const candidates =
    project.source === "package.json" ? await directPackages(project, registry, targets, warnings) : project.packages;

  const seen = new Set();
  const relevant = candidates.filter((p) => {
    const key = `${p.name}@${p.version}`;
    if (targets.has(p.name) || seen.has(key) || !targetPeers(p, targets).length) return false;
    seen.add(key);
    return true;
  });

  const fixManifests = new Map();
  const results = await pool(relevant, 8, async (p) => {
    const direct = project.direct.has(p.name) && p.top;
    const result = {
      name: p.name,
      version: p.version,
      direct,
      requiredBy: direct
        ? []
        : [...new Set(project.packages.filter((q) => q.dependencies[p.name]).map((q) => q.name))].slice(0, 3),
      peers: targetPeers(p, targets),
      status: "ok",
    };
    if (supportsTargets(p, targets)) return result;

    let packument;
    try {
      packument = await registry.packument(p.name);
    } catch (error) {
      if (!(error instanceof PackageNotFound)) throw error;
      return { ...result, status: "unknown", reason: "not in the registry (private package?)" };
    }
    const { status, fix } = findFix(packument, p.version, targets);
    result.status = status;
    if (status === "blocked") {
      const latest = packument["dist-tags"]?.latest;
      result.latest = latest;
      result.latestPeers = latest ? targetPeers(packument.versions[latest], targets) : [];
      result.issues = latest ? issuesUrl(await registry.manifest(p.name, latest), [...targets.values()][0]) : null;
    } else {
      result.fix = fix;
      fixManifests.set(result, packument.versions[fix.version]);
    }
    return result;
  });

  const planned = new Map([...targets.values()].map((t) => [t.name, t.version]));
  for (const r of results) if (r.fix) planned.set(r.name, r.fix.version);

  // Peers that the new versions need besides the targets, e.g. a newer TypeScript.
  const unmet = (manifest) =>
    Object.entries(manifest?.peerDependencies ?? {}).flatMap(([name, range]) => {
      const have = planned.get(name) ?? topVersion(name);
      return have && !targets.has(name) && semver.valid(have, true) && !satisfies(have, range)
        ? [{ name, range, have }]
        : [];
    });
  for (const [r, manifest] of fixManifests) r.fix.alsoNeeds = unmet(manifest);

  // A transitive fix usually arrives with the upgrade of the package that depends on it.
  for (const child of results) {
    if (child.direct || !child.fix) continue;
    const childPackument = await registry.packument(child.name);
    for (const [parent, manifest] of fixManifests) {
      const range = parent.direct && manifest.dependencies?.[child.name];
      const fits =
        range &&
        Object.keys(childPackument.versions).some(
          (v) => satisfies(v, range) && supportsTargets(childPackument.versions[v], targets),
        );
      if (fits) {
        child.fix.comesWith = parent.name;
        break;
      }
    }
  }
  const targetNeeds = [...targets.values()].flatMap((t) => unmet(t.manifest).map((need) => ({ ...need, for: t.name })));

  results.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));

  const targetChanges = [...targets.values()].map((t) => ({
    name: t.name,
    spec: semver.prerelease(t.version) ? t.version : `^${t.version}`,
  }));
  const dependencyChanges = results
    .filter((r) => r.direct && r.fix)
    .map((r) => ({ name: r.name, spec: r.status === "upgrade" ? `^${r.fix.version}` : r.fix.version }));
  const blocked = results.some((r) => r.status === "blocked" || r.status === "unknown");

  return {
    targets: [...targets.values()].map(({ name, spec, version, current }) => ({ name, spec, version, current })),
    source: project.source,
    packageManager: project.packageManager,
    results,
    targetNeeds,
    warnings,
    ready: results.every((r) => r.status === "ok") && targetNeeds.length === 0,
    // When something blocks the upgrade, only suggest the dependency upgrades that already work.
    commands: installCommands(project, blocked ? dependencyChanges : [...targetChanges, ...dependencyChanges]),
  };
}
