import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";

import { loadSecretKeyring } from "../secret-file-backend";
import { withSecretKey } from "./installed";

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
