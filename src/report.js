const useColor = (stream) => stream.isTTY && !process.env.NO_COLOR;

function palette(enabled) {
  const wrap = (code) => (text) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : String(text));
  return { bold: wrap(1), dim: wrap(2), red: wrap(31), green: wrap(32), yellow: wrap(33), cyan: wrap(36) };
}

const ranges = (peers) => peers.map((p) => (peers.length > 1 ? `${p.name} ${p.range}` : p.range)).join(", ");

export function renderText(report, stream = process.stdout) {
  const c = palette(useColor(stream));
  const lines = [];
  const label = report.targets.map((t) => `${t.name} ${t.version}`).join(" + ");

  for (const t of report.targets) {
    const action = t.current ? `Upgrading ${t.name} ${t.current} -> ${t.version}` : `Adding ${t.name} ${t.version}`;
    const note = t.current ? "" : ", not in this project yet";
    lines.push(c.bold(action) + c.dim(` (${t.name}@${t.spec}${note})`));
  }
  const names = report.targets.map((t) => t.name).join(" or ");
  lines.push(
    report.results.length
      ? c.dim(`Checked ${report.results.length} package(s) with a peer dependency on ${names}, using ${report.source}.`)
      : c.dim(`No package in this project has a peer dependency on ${names} (checked ${report.source}).`),
  );
  lines.push("");

  const ok = report.results.filter((r) => r.status === "ok");
  for (const r of report.results) {
    if (r.status === "ok") continue;
    const via = r.fix?.comesWith ? `comes with ${r.fix.comesWith}` : `via ${r.requiredBy.join(", ") || "a dependency"}`;
    const where = r.direct ? "" : c.dim(` (${via})`);
    const head = `${r.name} ${r.version}${where}`;
    if (r.status === "upgrade" || r.status === "prerelease") {
      const notes = [];
      if (r.fix.breaking) notes.push("major version");
      if (r.status === "prerelease") notes.push(r.fix.tag ? `prerelease, tag '${r.fix.tag}'` : "prerelease");
      if (r.fix.latest && r.fix.latest !== r.fix.version) notes.push(`latest ${r.fix.latest}`);
      const note = notes.length ? c.dim(` (${notes.join(", ")})`) : "";
      const icon = r.status === "upgrade" ? c.cyan("⬆") : c.yellow("⬆");
      lines.push(`  ${icon} ${head} -> ${c.bold(r.fix.version)}${note}`);
      for (const need of r.fix.alsoNeeds ?? []) {
        lines.push(c.yellow(`      also needs ${need.name} ${need.range} (you have ${need.have})`));
      }
    } else if (r.status === "blocked") {
      lines.push(`  ${c.red("✖")} ${head}: ${c.red(`no version supports ${label} yet`)}`);
      if (r.latest) lines.push(c.dim(`      latest ${r.latest} accepts ${ranges(r.latestPeers) || "no version"}`));
      if (r.issues) lines.push(c.dim(`      ${r.issues}`));
    } else {
      lines.push(`  ${c.yellow("?")} ${head}: ${r.reason}`);
    }
  }
  if (ok.length) lines.push(`  ${c.green("✔")} ${ok.length} package(s) already support ${label}`);
  for (const need of report.targetNeeds) {
    lines.push(c.yellow(`  ! ${need.for} ${report.targets.find((t) => t.name === need.for).version} needs ${need.name} ${need.range} (you have ${need.have})`));
  }
  for (const warning of report.warnings) lines.push(c.dim(`  warning: ${warning}`));

  const blocked = report.results.filter((r) => r.status === "blocked").length;
  const transitive = report.results.filter((r) => !r.direct && r.fix && !r.fix.comesWith);
  lines.push("");
  if (report.ready) {
    lines.push(c.green(`Ready: every package supports ${label}.`));
  } else if (blocked) {
    lines.push(c.red(`Blocked by ${blocked} package(s). Wait for a release, replace them, or remove them first.`));
  }
  if (report.commands.length) {
    lines.push(blocked ? "You can already upgrade these:" : report.ready ? "Run:" : "To upgrade, run:");
    for (const command of report.commands) lines.push(`  ${c.bold(command)}`);
  }
  if (transitive.length) {
    lines.push(
      c.dim(
        `${transitive.length} fix(es) are in transitive dependencies: upgrade the package that pulls them in, ` +
          `or pin them with ${overrideField(report.packageManager)} in package.json.`,
      ),
    );
  }
  stream.write(`${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`);
}

function overrideField(packageManager) {
  return { npm: '"overrides"', pnpm: '"pnpm.overrides"', yarn: '"resolutions"', bun: '"overrides"' }[packageManager];
}
