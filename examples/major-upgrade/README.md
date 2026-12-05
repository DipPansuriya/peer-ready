# Plan a UI-framework upgrade without bypassing peer constraints

A dashboard maintainer wants to upgrade a UI framework from major version 2 to 3.
One plugin already supports it, another needs an update, and an optional legacy
widget has no compatible release. Updating the fixable plugin alone is not enough.

## Run

From the peer-ready checkout, with Node.js 20+:

```sh
npm ci
node examples/major-upgrade/run.js
```

`npm ci` installs this tool's locked development dependency and requires registry
access unless already cached. After installation, the example itself uses only
an ephemeral loopback HTTP server and temporary project files. It does not call
the public registry, install the fictional application, modify your checkout, or
use your npm token. The server and temporary files are cleaned up on exit.

## Expected outcome

| Phase | Result | Exit |
|---|---|---:|
| Before | Calendar can upgrade to 1.1.0; legacy widget still blocks UI 3 | 1 |
| After calendar update | Legacy widget still blocks UI 3 | 1 |
| After owner removes the optional legacy widget | Remaining peer ranges support UI 3 | 0 |

The first suggested command updates **only the calendar**, not the blocked
framework. The final suggestion is:

```text
npm install -D example-ui@^3.0.0
```

These are illustrative commands, **not commands to run**: every `example-*`
package and version in `registry.json` is synthetic. The script runs the real
CLI in child processes with `--registry` pointing to the fixture server. It
asserts statuses, suggestions, exit codes and that the checker leaves both
project files unchanged. Any mismatch fails the example.

## Applying it to your work

In an actual public project, use a real target, for example:

```sh
npx peer-ready@0.1.1 eslint@10
```

Review the suggested plugin updates. If a necessary plugin is blocked, wait for
support or find a suitable replacement; remove it only if the feature is not
needed. This demonstration models that last decision explicitly rather than
using `--legacy-peer-deps`.

The example proves metadata analysis, not a successful installation or working
UI. "Ready" means the inspected peer ranges allow the target, not that there are
no application-breaking API changes. Install the chosen versions and run your
application's tests separately. Real registry results change over time.

Do not run against private/internal projects with the public registry: queried
package names can disclose information about your dependency inventory.
