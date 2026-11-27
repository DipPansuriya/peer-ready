#!/usr/bin/env node
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`peer-ready needs Node.js 20 or newer (you have ${process.version}).`);
  process.exit(2);
}

const { main } = await import("../src/cli.js");
process.exitCode = await main(process.argv.slice(2));
