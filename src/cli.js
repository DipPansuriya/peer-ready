import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { analyze } from "./analyze.js";
import { readProject } from "./project.js";
import { createRegistry, DEFAULT_REGISTRY } from "./registry.js";
import { renderText } from "./report.js";

const HELP = `Usage: peer-ready <package>[@version] [more packages...] [options]

Check which packages in your project block upgrading <package>, and which
versions fix them. Run it before upgrading, instead of fighting ERESOLVE.

Examples:
  peer-ready eslint@10
  peer-ready react@19 react-dom@19
  peer-ready typescript@next --json

Options:
  --cwd <dir>         project directory (default: current directory)
  --registry <url>    npm registry (default: npm_config_registry or ${DEFAULT_REGISTRY})
  --json              print the report as JSON
  -v, --version       print the version
  -h, --help          show this help

Exit codes: 0 ready, 1 upgrades needed or blocked, 2 error.
`;

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, fetch } = {}) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        cwd: { type: "string", default: "." },
        registry: { type: "string" },
        json: { type: "boolean", default: false },
        version: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    stderr.write(`peer-ready: ${error.message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    stdout.write(`${version}\n`);
    return 0;
  }
  if (!positionals.length) {
    stderr.write(`peer-ready: name the package to upgrade, e.g. 'peer-ready eslint@10'\n\n${HELP}`);
    return 2;
  }

  try {
    const project = await readProject(resolve(values.cwd));
    const registry = createRegistry({
      registry: values.registry ?? process.env.npm_config_registry ?? DEFAULT_REGISTRY,
      token: process.env.NPM_TOKEN,
      fetch,
    });
    const report = await analyze({ project, targets: positionals, registry });
    if (values.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else renderText(report, stdout);
    return report.ready ? 0 : 1;
  } catch (error) {
    stderr.write(`peer-ready: ${error.message}\n`);
    return 2;
  }
}
