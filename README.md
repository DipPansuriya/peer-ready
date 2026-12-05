# peer-ready

Find out which packages block a major upgrade, and which versions fix them, before `npm install` fails with `ERESOLVE` or leaves you with an invalid dependency tree.

```console
$ npx peer-ready eslint@10
Upgrading eslint 9.20.0 -> 10.16.0 (eslint@10)
Checked 9 package(s) with a peer dependency on it, using package-lock.json.

  ✖ eslint-plugin-import 2.31.0: no version supports eslint 10.16.0 yet
      latest 2.32.0 accepts ^2 || ^3 || ^4 || ^5 || ^6 || ^7.2.0 || ^8 || ^9
      https://github.com/import-js/eslint-plugin-import/issues?q=eslint%2010
  ✖ eslint-plugin-react 7.37.4: no version supports eslint 10.16.0 yet
      latest 7.37.5 accepts ^3 || ^4 || ^5 || ^6 || ^7 || ^8 || ^9.7
      https://github.com/jsx-eslint/eslint-plugin-react/issues?q=eslint%2010
  ⬆ @typescript-eslint/eslint-plugin 8.20.0 -> 8.56.0 (latest 8.74.0)
  ⬆ @typescript-eslint/parser 8.20.0 -> 8.56.0 (latest 8.74.0)
  ⬆ @typescript-eslint/utils 8.20.0 (comes with @typescript-eslint/eslint-plugin) -> 8.56.0 (latest 8.74.0)
  ⬆ eslint-plugin-react-hooks 5.1.0 -> 7.1.0 (major version, latest 7.1.1)
  ✔ 2 package(s) already support eslint 10.16.0

Blocked by 2 package(s). Wait for a release, replace them, or remove them first.
You can already upgrade these:
  npm install -D @typescript-eslint/eslint-plugin@^8.56.0 @typescript-eslint/parser@^8.56.0 eslint-plugin-react-hooks@^7.1.0
```

## Why

When you upgrade a tool like ESLint, React or TypeScript to a new major version, every plugin that lists it in `peerDependencies` has to support the new version too. If one doesn't, npm either stops with `ERESOLVE unable to resolve dependency tree`, or prints a wall of warnings and installs a tree that doesn't satisfy the peers:

```text
$ npm install -D eslint@10
npm warn ERESOLVE overriding peer dependency
npm warn While resolving: demo@undefined
npm warn Found: eslint@9.20.0
...
$ npm ls eslint
eslint@10.16.0 deduped invalid: "^8.57.0 || ^9.0.0" from node_modules/@typescript-eslint/parser, ...
```

Neither tells you whether a newer version of each plugin would work. So you end up checking changelogs one plugin at a time, or reach for `--legacy-peer-deps` and hope for the best.

`peer-ready` checks every package at once and tells you, for each one:

- **✔** it already supports the new version,
- **⬆** the first version that does (and whether that is a major upgrade for the plugin),
- **⬆** (yellow) only a prerelease supports it so far, with its dist-tag,
- **✖** no version supports it yet, with a link to search the plugin's issues.

It then prints the install command for everything that can be upgraded.

## Usage

### Reproducible walkthrough

[Plan a UI-framework upgrade without bypassing peer constraints](examples/major-upgrade/)
uses a synthetic local registry and temporary project. It shows an available
plugin fix, a blocker that survives that fix, and a revised plan that is ready.
All statuses and suggested commands are automatically checked.

```sh
npm ci
node examples/major-upgrade/run.js
```

The example itself makes no external network requests; initial dependency
installation may need the npm registry.

### Your project

```sh
npx peer-ready eslint@10                # a major version
npx peer-ready react@19 react-dom@19    # upgrade several packages together
npx peer-ready typescript@next          # a dist-tag
npx peer-ready vite@^7 --json           # machine-readable report
```

| Option | Description |
| --- | --- |
| `--cwd <dir>` | Project directory. Default: the current directory. |
| `--registry <url>` | npm registry. Default: `npm_config_registry` or `https://registry.npmjs.org/`. `NPM_TOKEN` is sent if set. |
| `--json` | Print the full report as JSON. |

Exit codes: `0` ready to upgrade, `1` upgrades needed or blocked, `2` error. That makes it usable in CI, for example in a scheduled job that tells you when every plugin finally supports the next major version:

```yaml
- run: npx peer-ready eslint@10
```

## How it works

1. Reads what you have installed: `package-lock.json` if present, otherwise `node_modules` (npm, pnpm, Yarn with `node_modules`, Bun), otherwise the ranges in `package.json`.
2. Finds every package, direct or transitive, that has a peer dependency on a package you are upgrading.
3. Checks the peer range against the new version the way npm does, and for the ones that fail, looks through the registry for the first version that passes.
4. Flags new peer requirements of those versions that your project doesn't meet, for example `also needs typescript >=5.8 (you have 5.4.5)`.
5. Notices when a transitive package is fixed by upgrading the direct dependency that brings it.

It only downloads package metadata from the registry. It never installs or changes anything.

## Compared with other tools

- **`npm install --dry-run`** fails at the first conflict and doesn't suggest fixes.
- **`npm-check-updates --peer`** answers a different question: which upgrades of your dependencies are compatible with the peers you have *now*. `peer-ready` works the other way around: given the upgrade you want, which dependencies have to change and to what.

## License

MIT
