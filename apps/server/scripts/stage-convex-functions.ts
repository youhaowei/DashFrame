import { FUNCTIONS_DIGEST_FILE } from "@dashframe/convex-local";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

/** Bundles the Convex functions into a directory the Convex CLI can deploy. */
export async function stageConvexFunctions(functions: string): Promise<void> {
  const require = createRequire(import.meta.url);
  const source = path.dirname(
    require.resolve("@dashframe/convex-backend/package.json"),
  );
  await mkdir(functions, { recursive: true });
  await writeFile(
    path.join(functions, "package.json"),
    JSON.stringify({
      name: "dashframe-convex-functions",
      private: true,
      type: "module",
      dependencies: { convex: "1.37.0" },
    }),
  );
  await writeFile(
    path.join(functions, "convex.json"),
    await readFile(path.join(source, "convex.json")),
  );
  const entries = (await readdir(path.join(source, "convex")))
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map((file) => path.join(source, "convex", file));
  const { outputFiles } = await build({
    entryPoints: entries,
    outdir: path.join(functions, "convex"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["import", "default"],
    external: ["convex/*"],
    sourcemap: false,
    write: false,
  });
  const hash = createHash("sha256");
  await mkdir(path.join(functions, "convex"));
  for (const { path: file, contents } of outputFiles) {
    hash.update(path.basename(file)).update(contents);
    await writeFile(file, contents);
  }
  // Lets a start that finds these functions already deployed skip deploying.
  await writeFile(
    path.join(functions, FUNCTIONS_DIGEST_FILE),
    `${hash.digest("hex")}\n`,
  );
}
