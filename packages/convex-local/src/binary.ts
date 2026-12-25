import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  chmod,
  mkdir,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

export const BACKEND_VERSION = "precompiled-2026-08-25-7cce8fb";
export const CONVEX_VERSION = "1.37.0";

const RELEASES = {
  "darwin-arm64": {
    triple: "aarch64-apple-darwin",
    archiveSha256:
      "98831b0f511f6eed70b0b4dfca62015df57877e08017d2b2979b39d62ae7317b",
    binarySha256:
      "3fefa471e11eab56aabf86039ddf825ed1b4dbadadec2df6b88b6ffd9d604400",
  },
  "darwin-x64": {
    triple: "x86_64-apple-darwin",
    archiveSha256:
      "d142472d996f08907cd9fdf61cc154c36edee3039342f45fdd925cefedabea29",
    binarySha256:
      "19c7c5d32840e506e269b568f6d17a17cec19ac5d8574a713c5ad63bf9b8a997",
  },
  "linux-arm64": {
    triple: "aarch64-unknown-linux-gnu",
    archiveSha256:
      "a0601ec584fe9f514c473af6d57a4c209e4d2d775e4ac1b5d1b90bafd85b7e2f",
    binarySha256:
      "4298f015a44e1f3cf1559fc747fcf0efbde5e1d19228df5be358400f4f054fa1",
  },
  "linux-x64": {
    triple: "x86_64-unknown-linux-gnu",
    archiveSha256:
      "470250263fcf6c71b931219550c3705d9ab03d79c3b1e1e8364465c2b44eff9f",
    binarySha256:
      "97bab85225a860dfd5e9039d9899d76bd419ddc8d863a313f289992b25e82df9",
  },
  "win32-x64": {
    triple: "x86_64-pc-windows-msvc",
    archiveSha256:
      "e20e0bb2db04487706014f3270750db213a8ea0f3e5432e6294f0f8be08a9356",
    binarySha256:
      "b1e2b0920a36aaa43b4daccfdc04368308148485cd5b327a6146b226fae827ae",
  },
} as const;
export function backendTarget(
  platform: string = process.platform,
  arch: string = process.arch,
) {
  const key = `${platform}-${arch}`;
  if (!(key in RELEASES))
    throw new Error(`No pinned Convex backend is available for ${key}.`);
  const release = RELEASES[key as keyof typeof RELEASES];
  return {
    ...release,
    key,
    executable:
      platform === "win32"
        ? "convex-local-backend.exe"
        : "convex-local-backend",
    archive: `convex-local-backend-${release.triple}.zip`,
  };
}

export function backendExecutableName(): string {
  return backendTarget().executable;
}
export function defaultBinaryPath(
  target: { key: string; executable: string } = backendTarget(),
): string {
  return path.join(
    homedir(),
    ".cache",
    "convex",
    "binaries",
    BACKEND_VERSION,
    ...(target.key === "darwin-arm64" ? [] : [target.key]),
    target.executable,
  );
}

async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Never silently download or upgrade during application startup. */
export async function verifyBackendBinary(
  binaryPath = defaultBinaryPath(),
  target = backendTarget(),
): Promise<string> {
  let digest: string;
  try {
    digest = await fileSha256(binaryPath);
    await access(binaryPath, 1);
  } catch {
    throw new Error(
      "Pinned Convex backend is missing or not executable. Run bun --filter @dashframe/convex-local provision, or install the packaged backend resource.",
    );
  }
  if (digest !== target.binarySha256)
    throw new Error(
      "Convex backend checksum does not match the pinned release; refusing to start.",
    );
  return path.resolve(binaryPath);
}

const inflate = promisify(inflateRaw);

/**
 * Reads one file out of a zip archive. Done here because a computer that only
 * has Node may have no unzip program. The caller checks the result's digest.
 */
export async function extractZipEntry(
  archive: Uint8Array,
  name: string,
): Promise<Buffer> {
  const zip = Buffer.from(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength,
  );
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end === -1) throw new Error("Convex release archive is not a zip file.");
  const entries = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  for (let index = 0; index < entries; index += 1) {
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 46;
    if (zip.toString("utf8", nameStart, nameStart + nameLength) === name) {
      const local = zip.readUInt32LE(offset + 42);
      const start =
        local +
        30 +
        zip.readUInt16LE(local + 26) +
        zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + compressedSize);
      if (method === 0) return data;
      if (method === 8) return inflate(data);
      throw new Error("Convex release archive uses unsupported compression.");
    }
    offset =
      nameStart +
      nameLength +
      zip.readUInt16LE(offset + 30) +
      zip.readUInt16LE(offset + 32);
  }
  throw new Error(`Convex release archive has no ${name}.`);
}

export interface DownloadOptions {
  /** Replaces the global fetch, for a host that must go through a proxy. */
  fetch?: typeof fetch;
  onProgress?: (receivedBytes: number, totalBytes: number | undefined) => void;
}

const STALL_MS = 30_000;
const ATTEMPTS_WITHOUT_PROGRESS = 3;

/**
 * Appends to `partial` until it holds the whole file, continuing after a broken
 * connection and from what an earlier run left. The caller checks the digest.
 */
async function download(
  file: string,
  partial: string,
  { fetch: fetchImpl = fetch, onProgress }: DownloadOptions = {},
): Promise<Buffer> {
  const url = `https://github.com/get-convex/convex-backend/releases/download/${BACKEND_VERSION}/${file}`;
  const output = await open(partial, "a+", 0o600);
  try {
    let { size: received } = await output.stat();
    /** Returns whether the file is complete. */
    const resume = async (): Promise<boolean> => {
      const stalled = new AbortController();
      const timer = setTimeout(
        () => stalled.abort(new Error("the connection stalled")),
        STALL_MS,
      );
      try {
        const response = await fetchImpl(url, {
          signal: stalled.signal,
          headers: received ? { Range: `bytes=${received}-` } : {},
        });
        // Nothing is left to send: an earlier run stopped after the last byte.
        if (response.status === 416) return true;
        if (!response.ok || !response.body)
          throw new Error(`the server answered ${response.status}`);
        if (response.status !== 206 && received) {
          await output.truncate(0);
          received = 0;
        }
        const length = Number(response.headers.get("content-length"));
        const total = length ? received + length : undefined;
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          timer.refresh();
          await output.appendFile(chunk);
          received += chunk.byteLength;
          onProgress?.(received, total);
        }
        return total === undefined || received === total;
      } finally {
        clearTimeout(timer);
      }
    };
    for (let failures = 0; ;) {
      const before = received;
      try {
        if (await resume()) break;
        throw new Error("the connection closed early");
      } catch (error) {
        failures = received > before ? 0 : failures + 1;
        if (failures >= ATTEMPTS_WITHOUT_PROGRESS) throw error;
        await delay(1_000);
      }
    }
    // Through the same handle, so these are the bytes written above.
    const chunks: Buffer[] = [];
    for await (const chunk of output.createReadStream({
      start: 0,
      autoClose: false,
    }))
      chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  } finally {
    await output.close();
  }
}

/** A partial file is kept after a lost connection, never after a bad digest. */
async function downloadVerified(
  file: string,
  digest: string,
  folder: string,
  options?: DownloadOptions,
): Promise<Buffer> {
  const partial = path.join(folder, `${file}.partial`);
  const bytes = await download(file, partial, options);
  if (sha256(bytes) !== digest) {
    await rm(partial, { force: true });
    throw new Error(`${file} does not match its pinned checksum.`);
  }
  return bytes;
}

/** Explicit provisioning, separate from the offline runtime. */
export async function provisionBackendBinary(
  outputPath?: string,
  target: Pick<
    ReturnType<typeof backendTarget>,
    "key" | "executable" | "archive"
  > & { archiveSha256: string; binarySha256: string } = backendTarget(),
  options: DownloadOptions = {},
): Promise<string> {
  const destination = outputPath ?? defaultBinaryPath(target);
  const folder = path.dirname(destination);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const archive = await downloadVerified(
    target.archive,
    target.archiveSha256,
    folder,
    options,
  );
  const license = await downloadVerified(
    "LICENSE.md",
    "cee614f23a461cb4aba2910e7127ae0969bcf42a0a91a38d3e3449d843383086",
    folder,
    { fetch: options.fetch },
  );
  const executable = await extractZipEntry(archive, target.executable);
  if (sha256(executable) !== target.binarySha256)
    throw new Error("Convex executable checksum mismatch.");
  const temporary = `${destination}.${randomUUID()}`;
  try {
    await writeFile(temporary, executable, { mode: 0o700, flag: "wx" });
    await chmod(temporary, 0o700);
    await writeFile(
      path.join(path.dirname(destination), "LICENSE.md"),
      license,
      { mode: 0o600 },
    );
    await rename(temporary, destination);
    for (const file of [target.archive, "LICENSE.md"])
      await rm(path.join(folder, `${file}.partial`), { force: true });
    return destination;
  } finally {
    await rm(temporary, { force: true });
  }
}
