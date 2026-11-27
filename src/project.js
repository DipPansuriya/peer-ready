import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

const DEPENDENCY_FIELDS = [
  ["dependencies", "prod"],
  ["devDependencies", "dev"],
  ["optionalDependencies", "optional"],
];

/**
 * @typedef {object} Installed
 * @property {string} name
 * @property {string} version
 * @property {boolean} top  installed at the root node_modules
 * @property {Record<string, string>} peerDependencies
 * @property {Record<string, {optional?: boolean}>} peerDependenciesMeta
 * @property {Record<string, string>} dependencies
 */

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`cannot read ${path}: ${error.message}`);
  }
}

function installed(manifest, top, fallbackName) {
  return {
    name: manifest.name ?? fallbackName,
    version: manifest.version,
    top,
    peerDependencies: manifest.peerDependencies ?? {},
    peerDependenciesMeta: manifest.peerDependenciesMeta ?? {},
    dependencies: { ...manifest.dependencies, ...manifest.optionalDependencies },
  };
}

function fromLockfile(lock) {
  const result = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    const at = key.lastIndexOf("node_modules/");
    if (at === -1 || entry.link || !entry.version) continue;
    const name = entry.name ?? key.slice(at + "node_modules/".length);
    result.push(installed(entry, at === 0, name));
  }
  return result;
}

async function fromNodeModules(root) {
  const result = [];
  /** @type {Map<string, ReturnType<typeof installed>>} */
  const seen = new Map();

  async function visit(dir, top) {
    let real;
    try {
      real = await realpath(dir);
    } catch {
      return;
    }
    if (seen.has(real)) {
      // pnpm links the same folder from many places; a root link makes it top level.
      const known = seen.get(real);
      if (known && top) known.top = true;
      return;
    }
    seen.set(real, null);
    const manifest = await readJson(join(real, "package.json")).catch(() => null);
    if (!manifest?.name || !manifest.version) return;
    const pkg = installed(manifest, top);
    seen.set(real, pkg);
    result.push(pkg);
    await walk(join(real, "node_modules"), false);
  }

  async function walk(dir, top) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Visit the root symlinks before pnpm's store so they count as top level.
    entries.sort((a, b) => Number(a.name === ".pnpm") - Number(b.name === ".pnpm"));
    for (const entry of entries) {
      if (entry.name === ".pnpm") {
        for (const store of await readdir(join(dir, ".pnpm")).catch(() => [])) {
          await walk(join(dir, ".pnpm", store, "node_modules"), false);
        }
      } else if (entry.name.startsWith(".")) {
        continue;
      } else if (entry.name.startsWith("@")) {
        for (const child of await readdir(join(dir, entry.name)).catch(() => [])) {
          await visit(join(dir, entry.name, child), top);
        }
      } else {
        await visit(join(dir, entry.name), top);
      }
    }
  }

  await walk(join(root, "node_modules"), true);
  return result;
}

export function detectPackageManager(dir) {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) return "bun";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

/**
 * Read a project's direct dependencies and, when available, everything installed.
 * `source` says where the installed versions came from.
 */
export async function readProject(dir) {
  const manifest = await readJson(join(dir, "package.json"));
  if (!manifest) throw new Error(`no package.json in ${dir}`);

  /** @type {Map<string, {range: string, type: string}>} */
  const direct = new Map();
  for (const [field, type] of DEPENDENCY_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (!direct.has(name)) direct.set(name, { range, type });
    }
  }

  let source = "package.json";
  /** @type {Installed[]} */
  let packages = [];
  const lock = (await readJson(join(dir, "package-lock.json"))) ?? (await readJson(join(dir, "npm-shrinkwrap.json")));
  if (lock?.packages) {
    source = "package-lock.json";
    packages = fromLockfile(lock);
  } else if (existsSync(join(dir, "node_modules"))) {
    source = "node_modules";
    packages = await fromNodeModules(dir);
  }

  return { dir, manifest, direct, packages, source, packageManager: detectPackageManager(dir) };
}
