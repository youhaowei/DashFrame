/**
 * EncryptedFileSecretBackend acceptance tests.
 *
 *   AC-1  round-trip / presence / deletion
 *   AC-2  plaintext never rests on disk
 *   AC-3  has() never decrypts
 *   AC-4  locator and symlink defenses
 *   AC-5  authenticated-envelope tamper detection
 *   AC-6  startup key validation
 *   AC-7  keyring rotation behavior
 *   AC-8  durable atomic-write cleanup
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  deriveKeyId,
  ENCRYPTED_FILE_BACKEND_NAME,
  EncryptedFileSecretBackend,
  loadSecretKeyring,
  type SecretKeyringConfig,
} from "./secret-file-backend";

const HEADER = {
  version: 4,
  nonce: 7,
  authTag: 19,
  keyId: 35,
  locator: 51,
  ciphertext: 83,
} as const;

let root: string;
let blobs: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "encrypted-file-test-"));
  blobs = path.join(root, "blobs");
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function key(fill: number): Buffer {
  return Buffer.alloc(32, fill);
}

function keyring(active: Buffer, old: Buffer[] = []): SecretKeyringConfig {
  const entries = [active, ...old].map(
    (material) => [deriveKeyId(material), material] as const,
  );
  return { activeKeyId: deriveKeyId(active), keys: new Map(entries) };
}

function backend(config = keyring(key(1))): EncryptedFileSecretBackend {
  return new EncryptedFileSecretBackend(blobs, config);
}

async function rawBlob(locator: string): Promise<Buffer> {
  return fs.readFile(path.join(blobs, locator));
}

describe("AC-1: round-trip (store → withSecret → has → delete)", () => {
  it("deletes a blob and rejects subsequent reads", async () => {
    const subject = backend();
    const locator = await subject.store("remove-me");
    await subject.delete(locator);
    expect(await subject.has(locator)).toBe(false);
    await expect(
      subject.withSecret(locator, async (value) => value),
    ).rejects.toThrow(/No encrypted blob found/);
  });
});

describe("AC-2: plaintext never at rest", () => {
  it("keeps plaintext out of the locator, every directory entry, and every entry's contents", async () => {
    const plaintext = "another-api-key-98765";
    const subject = backend();
    const locator = await subject.store(plaintext, plaintext);
    expect(locator).not.toContain(plaintext);
    for (const entry of await fs.readdir(blobs)) {
      expect(entry).not.toContain(plaintext);
      expect(
        (await fs.readFile(path.join(blobs, entry))).includes(
          Buffer.from(plaintext, "utf8"),
        ),
      ).toBe(false);
    }
  });

  it("uses a fresh 12-byte nonce so identical plaintexts encrypt differently", async () => {
    const subject = backend();
    const first = await rawBlob(await subject.store("same-plaintext"));
    const second = await rawBlob(await subject.store("same-plaintext"));
    const firstNonce = first.subarray(7, 19);
    const secondNonce = second.subarray(7, 19);
    expect(firstNonce).toHaveLength(12);
    expect(secondNonce).toHaveLength(12);
    expect(firstNonce.equals(secondNonce)).toBe(false);
  });

  it("refuses a symlinked storage directory", async () => {
    const real = path.join(root, "elsewhere");
    await fs.mkdir(real, { mode: 0o700 });
    await fs.symlink(real, blobs);
    await expect(backend().store("secret")).rejects.toThrow(
      /Storage path is not a real directory/,
    );
    expect(await fs.readdir(real)).toEqual([]);
  });
});

describe("on-disk contract (frozen once blobs exist)", () => {
  it("pins the backend registration name", () => {
    // Persisted in vault mappings — changing it orphans every stored secret.
    expect(ENCRYPTED_FILE_BACKEND_NAME).toBe("dashframe-encrypted-file");
  });

  it("pins the envelope layout byte-for-byte", async () => {
    // magic[4] | version[1] | keyIdLength[1] | locatorLength[1] |
    // nonce[12] | authTag[16] | keyId[16] | locator[32] | ciphertext
    //
    // The nonce and tag fields are pinned by VALUE, not just by width. Both are
    // opaque 12/16-byte runs, so a transposition of the two fields is
    // self-consistent — written and read back through the same wrong offsets,
    // every round-trip test still passes. Only a known nonce catches it.
    const plaintext = "layout-probe";
    const nonce = Buffer.alloc(12, 0xab);
    const subject = new EncryptedFileSecretBackend(blobs, keyring(key(1)), {
      crypto: { randomBytes: (size) => Buffer.alloc(size, 0xab) },
    });
    const locator = await subject.store(plaintext);
    const blob = await rawBlob(locator);

    expect(blob.subarray(0, 4).toString("ascii")).toBe("DFSB");
    expect(blob[4]).toBe(1);
    expect(blob[5]).toBe(16);
    expect(blob[6]).toBe(32);
    expect(blob.subarray(HEADER.nonce, HEADER.authTag)).toEqual(nonce);
    // The tag is whatever GCM produced, but it must live in [19,35) — and it
    // must not be the nonce, which is what a transposed layout would put here.
    expect(blob.subarray(HEADER.authTag, HEADER.keyId)).toHaveLength(16);
    expect(blob.subarray(HEADER.authTag, HEADER.authTag + 12)).not.toEqual(
      nonce,
    );
    expect(blob.subarray(HEADER.keyId, HEADER.locator).toString("ascii")).toBe(
      deriveKeyId(key(1)),
    );
    expect(
      blob.subarray(HEADER.locator, HEADER.ciphertext).toString("ascii"),
    ).toBe(locator);
    // GCM ciphertext is the same length as the plaintext; the tag lives in the
    // fixed header, not appended.
    expect(blob).toHaveLength(HEADER.ciphertext + plaintext.length);
  });

  it("pins the key-ID derivation as domain-separated, not a bare key hash", async () => {
    // Recorded in every blob and bound into the AAD — this derivation can never
    // change once blobs exist.
    const material = key(1);
    expect(deriveKeyId(material)).toBe(
      createHash("sha256")
        .update(Buffer.from("dashframe-secret-key-id\0", "ascii"))
        .update(material)
        .digest("hex")
        .slice(0, 16),
    );
    expect(deriveKeyId(material)).not.toBe(
      createHash("sha256").update(material).digest("hex").slice(0, 16),
    );
  });
});

describe("AC-3: has() never decrypts", () => {
  it("returns false, rather than throwing, for an unusable entry", async () => {
    // `has()` runs in a loop over every stored credential during
    // authentication. One poisoned entry must mean "this one is unusable", not
    // "authentication fails for everybody". The read path still fails loudly on
    // the same entry — proven below.
    await fs.mkdir(blobs, { recursive: true, mode: 0o700 });
    const symlinked = "a".repeat(32);
    const outside = path.join(root, "outside");
    await fs.writeFile(outside, "not-a-secret", { mode: 0o600 });
    await fs.symlink(outside, path.join(blobs, symlinked));

    const wideOpen = "b".repeat(32);
    await fs.writeFile(path.join(blobs, wideOpen), "irrelevant", {
      mode: 0o600,
    });
    // oxlint-disable-next-line sonarjs/file-permissions -- deliberately insecure mode under test
    await fs.chmod(path.join(blobs, wideOpen), 0o644);

    const directory = "c".repeat(32);
    await fs.mkdir(path.join(blobs, directory), { mode: 0o700 });

    const subject = backend();
    expect(await subject.has(symlinked)).toBe(false);
    expect(await subject.has(wideOpen)).toBe(false);
    expect(await subject.has(directory)).toBe(false);

    // Same entries, read path: every one is still a hard failure. `has()`
    // downgrading these to "unusable" must never mean the read path will hand
    // the value over.
    await expect(
      subject.withSecret(symlinked, async (value) => value),
    ).rejects.toThrow(/Refusing to follow symbolic link/);
    await expect(
      subject.withSecret(wideOpen, async (value) => value),
    ).rejects.toThrow(/must not be group- or world-accessible/);
    await expect(
      subject.withSecret(directory, async (value) => value),
    ).rejects.toThrow(/not a regular file/);
  });
});

describe("AC-4: locator validation and symlink defense", () => {
  it.each(["../../etc/passwd", "a".repeat(31), "g".repeat(32)])(
    "rejects malformed locator %j before filesystem access",
    async (locator) => {
      const lstat = vi.fn();
      const readFile = vi.fn();
      const unlink = vi.fn();
      const subject = new EncryptedFileSecretBackend(blobs, keyring(key(1)), {
        fs: { lstat, readFile, unlink },
      });

      await expect(subject.has(locator)).rejects.toThrow(
        /Invalid secret locator/,
      );
      await expect(
        subject.withSecret(locator, async (value) => value),
      ).rejects.toThrow(/Invalid secret locator/);
      await expect(subject.delete(locator)).rejects.toThrow(
        /Invalid secret locator/,
      );
      expect(lstat).not.toHaveBeenCalled();
      expect(readFile).not.toHaveBeenCalled();
      expect(unlink).not.toHaveBeenCalled();
    },
  );

  it("refuses a symlink planted at the generated write locator", async () => {
    await fs.mkdir(blobs, { recursive: true, mode: 0o700 });
    const locatorBytes = Buffer.alloc(16, 0xaa);
    const locator = locatorBytes.toString("hex");
    const outside = path.join(root, "outside");
    await fs.writeFile(outside, "untouched");
    await fs.symlink(outside, path.join(blobs, locator));
    const random = vi.fn((size: number) =>
      size === 12 ? Buffer.alloc(12, 0xbb) : locatorBytes,
    );
    const subject = new EncryptedFileSecretBackend(blobs, keyring(key(1)), {
      crypto: { randomBytes: random },
    });

    await expect(subject.store("secret")).rejects.toThrow(
      /Refusing to write through a symbolic link/,
    );
    expect(await fs.readFile(outside, "utf8")).toBe("untouched");
  });
});

describe("AC-5: authenticated envelope detects tampering", () => {
  it("rejects swapping an otherwise-valid blob onto another locator", async () => {
    const subject = backend();
    const first = await subject.store("first");
    const second = await subject.store("second");
    await fs.writeFile(path.join(blobs, second), await rawBlob(first), {
      mode: 0o600,
    });
    await expect(
      subject.withSecret(second, async (value) => value),
    ).rejects.toThrow();
  });
});

describe("AC-6: key validation at startup", () => {
  it("rejects a symlinked key file", async () => {
    const target = path.join(root, "real-key");
    const link = path.join(root, "key-link");
    await fs.writeFile(target, key(1).toString("base64"), { mode: 0o600 });
    await fs.symlink(target, link);
    await expect(
      loadSecretKeyring({ DASHFRAME_SECRET_KEY_FILE: link }),
    ).rejects.toThrow(/must not be a symbolic link/);
  });

  it("rejects group/world-readable key-file permissions", async () => {
    const file = path.join(root, "wide-key");
    await fs.writeFile(file, key(1).toString("base64"), { mode: 0o600 });
    // oxlint-disable-next-line sonarjs/file-permissions -- deliberately insecure mode under test
    await fs.chmod(file, 0o644);
    await expect(
      loadSecretKeyring({ DASHFRAME_SECRET_KEY_FILE: file }),
    ).rejects.toThrow(/must not be group- or world-accessible/);
  });

  it("loads a mode-0600 key file with one trailing newline", async () => {
    const file = path.join(root, "key");
    await fs.writeFile(file, `${key(1).toString("base64")}\n`, { mode: 0o600 });
    await fs.chmod(file, 0o600);
    const loaded = await loadSecretKeyring({ DASHFRAME_SECRET_KEY_FILE: file });
    expect(loaded?.activeKeyId).toBe(deriveKeyId(key(1)));
    expect(loaded?.keys.get(deriveKeyId(key(1)))?.equals(key(1))).toBe(true);
  });
});

describe("AC-7: keyring rotation", () => {
  it("survives a full rotation and then fails closed when the old key is dropped", async () => {
    // The operator-facing rotation sequence, end to end through the env-var
    // loader: issue under A → rotate to B keeping A in PREVIOUS → the old blob
    // still reads → drop A → it fails closed rather than returning garbage.
    const oldKey = key(1);
    const newKey = key(2);

    const before = await loadSecretKeyring({
      DASHFRAME_SECRET_KEY: oldKey.toString("base64"),
    });
    const locator = await new EncryptedFileSecretBackend(blobs, before!).store(
      "issued-before-rotation",
    );

    const during = await loadSecretKeyring({
      DASHFRAME_SECRET_KEY: newKey.toString("base64"),
      DASHFRAME_SECRET_KEY_PREVIOUS: oldKey.toString("base64"),
    });
    const rotating = new EncryptedFileSecretBackend(blobs, during!);
    expect(await rotating.withSecret(locator, async (value) => value)).toBe(
      "issued-before-rotation",
    );
    // New writes always use the active key, never a retired one.
    const rewritten = await rotating.store("issued-after-rotation");
    expect((await rawBlob(rewritten)).subarray(35, 51).toString("ascii")).toBe(
      deriveKeyId(newKey),
    );

    const after = await loadSecretKeyring({
      DASHFRAME_SECRET_KEY: newKey.toString("base64"),
    });
    const dropped = new EncryptedFileSecretBackend(blobs, after!);
    await expect(
      dropped.withSecret(locator, async (value) => value),
    ).rejects.toThrow(/not present in the configured keyring/);
    expect(await dropped.withSecret(rewritten, async (value) => value)).toBe(
      "issued-after-rotation",
    );
  });
});

describe("AC-8: durable atomic writes", () => {
  it("keeps a stored secret when the post-rename directory fsync fails", async () => {
    // Some filesystems refuse to open a directory for fsync. That happens
    // AFTER the blob is durably renamed into place, so it must not fail the
    // store — and above all must not trigger the rollback that unlinks the
    // blob. Regression guard against losing an already-persisted secret.
    const realOpen = fs.open.bind(fs);
    const subject = new EncryptedFileSecretBackend(blobs, keyring(key(1)), {
      fs: {
        open: (async (
          target: string,
          flags: string | number,
          mode?: number,
        ) => {
          if (target === blobs)
            throw new Error("EISDIR: cannot fsync directory");
          return realOpen(target, flags as never, mode);
        }) as never,
      },
    });

    const locator = await subject.store("survives-the-fsync-quirk");
    expect(await subject.has(locator)).toBe(true);
    expect(
      await subject.withSecret(locator, async (plaintext) => plaintext),
    ).toBe("survives-the-fsync-quirk");
  });
});

/**
 * These errors surface through the access-credentials RPC handlers to a remote
 * caller. A locator is a live handle to a stored secret, and the host
 * filesystem layout is not the caller's to learn — so neither may appear in the
 * message. The detail is expected to live in `cause` instead.
 */
function expectsNoPathOrLocator(locator?: string): unknown {
  return expect.objectContaining({
    message: expect.not.stringMatching(
      new RegExp(
        [
          escapeRegExp(root),
          escapeRegExp(os.tmpdir()),
          "[/\\\\]",
          ...(locator ? [escapeRegExp(locator)] : []),
        ].join("|"),
      ),
    ),
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("AC-9: error-message hygiene", () => {
  it("never echoes the locator back in a lookup or validation failure", async () => {
    const subject = backend();
    const absent = "a".repeat(32);

    // A locator is a live handle to a stored secret; these errors reach a
    // remote caller through the access-credentials RPC handlers.
    await expect(
      subject.withSecret(absent, async (plaintext) => plaintext),
    ).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(absent) }),
    );
    await expect(subject.has("../../etc/passwd")).rejects.toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining("etc/passwd"),
      }),
    );
  });

  it("never leaks the storage path when the directory is mis-permissioned", async () => {
    await fs.mkdir(blobs, { recursive: true, mode: 0o700 });
    // oxlint-disable-next-line sonarjs/file-permissions -- deliberately insecure mode under test
    await fs.chmod(blobs, 0o755);
    await expect(backend().store("secret")).rejects.toThrow(
      expectsNoPathOrLocator(),
    );
  });
});
