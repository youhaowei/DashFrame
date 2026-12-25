#!/usr/bin/env node
// Kept apart from the bundle so an old Node gets this message, not a crash.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20 || (major === 20 && minor < 19)) {
  console.error(
    `DashFrame needs Node.js 20.19 or newer; this is ${process.versions.node}. Get a newer one at https://nodejs.org`,
  );
  process.exit(1);
}
await import("./dist/cli.js");
