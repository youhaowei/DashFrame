/**
 * Builds the publishable `dashframe` npm package into apps/server/dist/npm.
 *
 * The server is bundled for Node, so installing it brings only what cannot be
 * bundled: DuckDB's native addon and the Convex CLI. Build @wystack/* and the
 * web app first; `bun run build:npm` at the repository root does all of it.
 */
import { build } from "esbuild";
import {
  chmod,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { stageConvexFunctions } from "./stage-convex-functions";

const server = path.resolve(import.meta.dirname, "..");
const root = path.resolve(server, "../..");
const output = path.join(server, "dist/npm");

const readJson = async (file: string) =>
  JSON.parse(await readFile(file, "utf8"));

/** Exact versions: the bundle was built and tested against these. */
async function installedVersion(name: string, from: string): Promise<string> {
  const manifest = Bun.resolveSync(`${name}/package.json`, from);
  return (await readJson(manifest)).version;
}

/** The license text of every npm package whose code is in the bundle. */
async function thirdPartyLicenses(inputs: string[]): Promise<string> {
  const folders = new Set<string>();
  for (const input of inputs) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) folders.add(path.resolve(root, match[1]!));
  }
  const sections: string[] = [];
  for (const folder of [...folders].sort()) {
    const { name, version, license } = await readJson(
      path.join(folder, "package.json"),
    );
    if (/^@(dashframe|wystack)\//.test(name)) continue;
    const files = (await readdir(folder)).filter((file) =>
      /^(licen[cs]e|notice)/i.test(file),
    );
    const texts = await Promise.all(
      files.map((file) => readFile(path.join(folder, file), "utf8")),
    );
    sections.push([`${name} ${version} (${license})`, ...texts].join("\n\n"));
  }
  const divider = `\n\n${"-".repeat(72)}\n\n`;
  return [...new Set(sections)].join(divider) + "\n";
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: { cli: path.join(server, "src/npm.ts") },
  outdir: path.join(output, "dist"),
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node20.19",
  conditions: ["bun"],
  external: ["@duckdb/node-api", "@duckdb/node-bindings", "convex", "convex/*"],
  // Only the package's own entry runs; the source entries are inlined modules.
  define: { "import.meta.main": "false" },
  // Bundled CommonJS packages call require() for Node's built-in modules.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  metafile: true,
  logLevel: "warning",
});

await stageConvexFunctions(path.join(output, "functions"));
await cp(path.join(root, "apps/web/dist"), path.join(output, "web"), {
  recursive: true,
});
await cp(path.join(root, "LICENSE"), path.join(output, "LICENSE"));
await cp(path.join(server, "npm/README.md"), path.join(output, "README.md"));
await cp(
  path.join(server, "npm/dashframe.mjs"),
  path.join(output, "dashframe.mjs"),
);
await chmod(path.join(output, "dashframe.mjs"), 0o755);
await writeFile(
  path.join(output, "THIRD_PARTY_LICENSES.txt"),
  await thirdPartyLicenses(Object.keys(metafile.inputs)),
);

const { version } = await readJson(path.join(root, "apps/web/package.json"));
const { license } = await readJson(path.join(root, "package.json"));
await writeFile(
  path.join(output, "package.json"),
  `${JSON.stringify(
    {
      name: "dashframe",
      version,
      license,
      description:
        "Local-first business intelligence: import data, chart it, and work on it together with an AI. Runs on your own computer.",
      type: "module",
      bin: { dashframe: "dashframe.mjs" },
      files: [
        "dashframe.mjs",
        "dist",
        "functions",
        "web",
        "THIRD_PARTY_LICENSES.txt",
      ],
      engines: { node: ">=20.19.0" },
      os: ["darwin", "linux", "win32"],
      cpu: ["x64", "arm64"],
      repository: {
        type: "git",
        url: "git+https://github.com/youhaowei/DashFrame.git",
      },
      dependencies: {
        "@duckdb/node-api": await installedVersion(
          "@duckdb/node-api",
          path.join(root, "packages/engine-server"),
        ),
        "@duckdb/node-bindings": await installedVersion(
          "@duckdb/node-bindings",
          path.join(root, "packages/engine-server"),
        ),
        convex: await installedVersion("convex", server),
      },
    },
    null,
    2,
  )}\n`,
);
console.log(`Built ${path.relative(root, output)} (dashframe ${version})`);
