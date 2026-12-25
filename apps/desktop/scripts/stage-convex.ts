import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  backendExecutableName,
  verifyBackendBinary,
} from "@dashframe/convex-local";
import { stageConvexFunctions } from "../../server/scripts/stage-convex-functions";

// The normal build stages a complete resources/convex tree for package:dir.
const destination = path.resolve(
  process.argv[2] ?? path.join(import.meta.dirname, "../dist/convex"),
);
const require = createRequire(import.meta.url);
const convex = path.dirname(require.resolve("convex/package.json"));
const binary = await verifyBackendBinary(process.env.DASHFRAME_CONVEX_BINARY);
// Build in a fresh sibling so stale files cannot survive a successful stage.
// Replace the prior output only after the functions have bundled successfully.
await mkdir(path.dirname(destination), { recursive: true });
const staging = await mkdtemp(`${destination}.stage-`);
try {
  const functions = path.join(staging, "functions");
  await mkdir(functions, { recursive: true });
  await cp(binary, path.join(staging, backendExecutableName()));
  await cp(
    path.join(path.dirname(binary), "LICENSE.md"),
    path.join(staging, "LICENSE.md"),
  );
  await cp(convex, path.join(functions, "node_modules/convex"), {
    recursive: true,
  });
  await stageConvexFunctions(functions);
  await rm(destination, { recursive: true, force: true });
  await rename(staging, destination);
} finally {
  await rm(staging, { recursive: true, force: true });
}
console.log(`Staged local Convex resources at ${destination}`);
