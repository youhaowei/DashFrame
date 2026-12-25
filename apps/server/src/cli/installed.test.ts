import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";

import { loadSecretKeyring } from "../secret-file-backend";
import { ensureComplete, withSecretKey } from "./installed";

it("keeps one key per computer, and makes none for secrets under another", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "dashframe-key-"));
  try {
    const first = await loadSecretKeyring(await withSecretKey(dataDir, {}));
    const again = await loadSecretKeyring(await withSecretKey(dataDir, {}));
    expect(first?.activeKeyId).toBeDefined();
    expect(again?.activeKeyId).toBe(first?.activeKeyId);

    const blobs = path.join(dataDir, "access-credentials", "blobs");
    await mkdir(blobs, { recursive: true });
    await writeFile(path.join(blobs, "secret"), "written under another key");
    await rm(path.join(dataDir, "secret.key"));
    expect(await withSecretKey(dataDir, {})).toEqual({});
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("removes only the npx copy that misses DuckDB's file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dashframe-npx-"));
  const installedAt = async (folder: string) => {
    const web = path.join(root, folder, "node_modules/dashframe/web");
    await mkdir(web, { recursive: true });
    return web;
  };
  const missing = () =>
    Promise.reject(
      Object.assign(new Error("no file"), { code: "MODULE_NOT_FOUND" }),
    );
  try {
    const broken = await installedAt("_npx/0a1b");
    await installedAt("_npx/2c3d");
    const local = await installedAt("project");
    await expect(ensureComplete(broken, missing)).rejects.toThrow("run the");
    await expect(ensureComplete(local, missing)).rejects.toThrow("install it");
    expect(await readdir(path.join(root, "_npx"))).toEqual(["2c3d"]);
    expect(await readdir(root)).toEqual(["_npx", "project"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
