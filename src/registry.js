import { readFileSync } from "node:fs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

export class RegistryError extends Error {}

export class PackageNotFound extends RegistryError {
  constructor(name) {
    super(`package '${name}' not found in the registry`);
    this.packageName = name;
  }
}

/**
 * Small npm registry client with an in-memory cache.
 * `fetch` can be replaced in tests.
 */
export function createRegistry({ registry = DEFAULT_REGISTRY, token, fetch = globalThis.fetch } = {}) {
  const base = registry.endsWith("/") ? registry : `${registry}/`;
  const cache = new Map();

  async function get(path, accept) {
    const headers = { accept, "user-agent": `peer-ready/${VERSION}` };
    if (token) headers.authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(base + path, { headers });
    } catch (error) {
      throw new RegistryError(`cannot reach ${base}: ${error.cause?.code ?? error.message}`);
    }
    return response;
  }

  function cached(key, load) {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key);
  }

  return {
    /** Abbreviated packument: every version with its peerDependencies. */
    packument(name) {
      return cached(`p:${name}`, async () => {
        const response = await get(encode(name), "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8");
        if (response.status === 404) throw new PackageNotFound(name);
        if (!response.ok) throw new RegistryError(`${name}: registry answered HTTP ${response.status}`);
        return response.json();
      });
    },

    /** Full manifest of one version (has repository and bugs URLs). */
    manifest(name, version) {
      return cached(`m:${name}@${version}`, async () => {
        const response = await get(`${encode(name)}/${version}`, "application/json");
        return response.ok ? response.json() : null;
      });
    },
  };
}

function encode(name) {
  return name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
}
