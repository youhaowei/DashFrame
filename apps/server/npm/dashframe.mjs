#!/usr/bin/env node
// Kept apart from the bundle so an old Node gets this message, not a crash.
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20 || (major === 20 && minor < 19)) {
  console.error(
    `DashFrame needs Node.js 20.19 or newer; this is ${process.versions.node}. Get a newer one at https://nodejs.org`,
  );
  process.exit(1);
}

// npm installs without a word when DuckDB's file for this computer could not be
// downloaded, and npx then keeps using that incomplete copy.
try {
  createRequire(import.meta.url)("@duckdb/node-api");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
  const npxCopy = /^.*[\\/]_npx[\\/][0-9a-f]+(?=[\\/]node_modules[\\/])/.exec(
    fileURLToPath(import.meta.url),
  )?.[0];
  if (npxCopy) rmSync(npxCopy, { recursive: true, force: true });
  console.error(
    `DashFrame was not downloaded completely. Check the connection and ${npxCopy ? "run the command again" : "install it again"}.`,
  );
  process.exit(1);
}

await import("./dist/cli.js");
