import { backendExecutableName } from "@dashframe/convex-local";
import {
  FileDataFrameStorage,
  NativeDuckDBEngine,
} from "@dashframe/engine-server";
import {
  ApiAccessCredentials,
  CREDENTIAL_CLASS,
  FileMappingStore,
  openLocalProject,
  type LocalProjectHandle,
} from "@dashframe/server-core";
import {
  createDashframeServer,
  type DashframeServer,
} from "@dashframe/server/app";
import { SecretRegistry, SecretVault } from "@wystack/secret-vault";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { randomBytes } from "node:crypto";
import path from "node:path";

import { parseExternalLinkUrl } from "./external-url.js";
import { Lifecycle } from "./lifecycle.js";
import { assertGoogleAuthorizationUrl } from "./oauth-external-url.js";
import {
  assertTrustedRendererUrl,
  isTrustedRendererUrl,
  rendererCorsOrigins,
} from "./renderer-trust.js";
import { ElectronKeychainBackend } from "./secret-keychain-backend.js";
import { provisionServeToken } from "./serve-token.js";

const DEV_URL = process.env.DEV_URL ?? "http://localhost:5173";
const isDev = !app.isPackaged;
const APP_ICON_FILE = path.join(
  import.meta.dirname,
  "..",
  "assets",
  "icon.png",
);
const PRODUCTION_RENDERER_FILE = path.join(
  import.meta.dirname,
  "..",
  "..",
  "renderer",
  "dist",
  "index.html",
);
const rendererTrustOptions = {
  dev: isDev,
  devUrl: DEV_URL,
  productionFile: PRODUCTION_RENDERER_FILE,
};

// Single owner of this launch's closable handles + the shutdown guard. main.ts
// holds exactly one instance; shutdown drains whatever has been registered so
// far, so a startup error that fired after engine init still disposes it.
const lifecycle = new Lifecycle((code) => app.exit(code));

// Module-level holders — assigned once in whenReady after the project dir is
// known. Must outlive the whenReady callback so they remain alive for the
// full process lifetime (secrets are resolved throughout the session).
let secretRegistry: SecretRegistry | null = null;
let secretVault: SecretVault | null = null;

/** Below the ephemeral ranges, so another program rarely holds it. */
const DESKTOP_PORT = 24680;

function createLoopbackToken(): string {
  return randomBytes(32).toString("base64url");
}

async function createWindow(): Promise<void> {
  if (process.platform === "darwin") {
    app.dock?.setIcon(APP_ICON_FILE);
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: APP_ICON_FILE,
    // macOS only: hide the title bar but keep the traffic lights, inset over the
    // app's chrome: the nav's top row while the nav is open, otherwise a
    // spacer the renderer reserves in AppTopBar.
    // On Windows/Linux `hiddenInset` would hide the title bar *without* giving
    // back window controls, so keep the standard frame there until the app
    // draws its own controls.
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const }
      : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererUrl(url, rendererTrustOptions)) {
      event.preventDefault();
    }
  });
  // `target="_blank"` links and `window.open` never get an in-app window: an
  // allowed external URL goes to the system browser, everything else is
  // dropped.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const external = parseExternalLinkUrl(url);
    if (external) {
      shell.openExternal(external).catch((err: unknown) => {
        console.error("[dashframe] could not open external link:", err);
      });
    } else {
      console.warn("[dashframe] blocked window.open for a disallowed URL");
    }
    return { action: "deny" };
  });

  try {
    await (isDev
      ? win.loadURL(DEV_URL)
      : win.loadFile(PRODUCTION_RENDERER_FILE));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[dashframe] window load failed:", err);
    dialog.showErrorBox(
      "DashFrame failed to start",
      `Could not load the application window: ${message}`,
    );
    // Window load failure is fatal — the app is running with an inert window
    // and cannot recover. Trigger graceful shutdown and exit.
    await lifecycle.shutdown(1);
  }
}

function registerIpc(
  handle: LocalProjectHandle,
  srv: DashframeServer,
  authToken: string,
): void {
  ipcMain.handle("dashframe:project:info", (event) => {
    assertTrustedRendererUrl(event.senderFrame?.url, rendererTrustOptions);
    return {
      workspaceId: handle.workspaceId,
      name: handle.name,
    };
  });
  ipcMain.handle("dashframe:project:reveal", (event) => {
    assertTrustedRendererUrl(event.senderFrame?.url, rendererTrustOptions);
    shell.showItemInFolder(handle.dir);
  });
  ipcMain.handle(
    "dashframe:oauth:open-authorization",
    async (event, url: unknown) => {
      assertTrustedRendererUrl(event.senderFrame?.url, rendererTrustOptions);
      await shell.openExternal(assertGoogleAuthorizationUrl(url));
    },
  );
  // Only application connection details cross IPC. The private Convex admin
  // client, deployment config, and instance secret remain in the host.
  ipcMain.handle("dashframe:server:info", (event) => {
    assertTrustedRendererUrl(event.senderFrame?.url, rendererTrustOptions);
    return {
      url: srv.url,
      token: authToken,
      convexUrl: srv.convexUrl,
    };
  });
}

/** Bring the existing window forward when the user launches DashFrame again. */
function revealMainWindow(): void {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) {
    // Startup still running: the window appears when it finishes. After
    // startup (macOS keeps running with no window) recreate it, as `activate`
    // does.
    if (windowsEnabled) {
      createWindow().catch((err: unknown) => {
        console.error("[dashframe] window re-creation failed:", err);
      });
    }
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  if (process.platform === "darwin") app.focus({ steal: true });
  win.focus();
}

/** True once startup finished and a window may be (re)created on demand. */
let windowsEnabled = false;

// One DashFrame per profile. Electron scopes this lock to the userData
// directory and it must be taken before anything touches the project: a second
// launch would otherwise fail on the project's runtime lock only after it had
// already started on the project's files. The losing launch exits before
// `whenReady`; Electron forwards it to the owner as `second-instance`.
if (app.requestSingleInstanceLock()) {
  startPrimaryInstance();
} else {
  console.log("[dashframe] DashFrame is already running; focusing it instead");
  app.quit();
}

function startPrimaryInstance(): void {
  console.log("[dashframe] main process started, waiting for app ready...");

  app.on("second-instance", () => {
    revealMainWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      lifecycle.shutdown(0);
    });
  }

  app.on("before-quit", (event) => {
    if (!lifecycle.hasProject()) return;
    event.preventDefault();
    lifecycle.shutdown(0).catch((err: unknown) => {
      console.error("[dashframe] shutdown failed:", err);
    });
  });

  app
    .whenReady()
    .then(async () => {
      console.log("[dashframe] app ready, opening project...");

      let project: LocalProjectHandle;
      let authToken: string;
      try {
        project = await openLocalProject();
        lifecycle.setProject(project);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[dashframe] failed to open project:", err);
        dialog.showErrorBox(
          "DashFrame failed to start",
          `Could not open project: ${message}`,
        );
        await lifecycle.shutdown(1);
        return;
      }

      console.log(`[dashframe] project ready at ${project.dir}`);

      // Register the OS-keychain backend for all credential classes.
      // The keychain blobs live alongside the project data so they survive moves
      // of the app binary while staying co-located with the project they protect.
      // This registration is Electron-main-only — it is never executed in web/CI.
      const keychainStorageDir = path.join(project.dir, "keychain");
      const { safeStorage } = await import("electron");
      const keychainBackend = new ElectronKeychainBackend(
        keychainStorageDir,
        safeStorage,
      );
      secretRegistry = new SecretRegistry();
      secretRegistry.register("electron-keychain", keychainBackend, {
        fallback: true,
      });
      secretRegistry.setClassDefault(
        CREDENTIAL_CLASS.ConnectorKey,
        "electron-keychain",
      );
      secretRegistry.setClassDefault(
        CREDENTIAL_CLASS.ServeToken,
        "electron-keychain",
      );
      // Opaque secret references map to encrypted host blobs. Convex stores the
      // references only; the mapping and keychain material remain host-local.
      secretVault = new SecretVault(
        secretRegistry,
        new FileMappingStore(path.join(project.dir, "secret-mappings.json")),
      );
      const vault = secretVault;
      console.log(
        `[dashframe] keychain backend registered, vault composed (storageDir=${keychainStorageDir})`,
      );

      let server: DashframeServer;
      try {
        const corsOrigin = rendererCorsOrigins({ dev: isDev, devUrl: DEV_URL });
        authToken = createLoopbackToken();

        // Placement is an availability ladder, resolved here rather than by a
        // per-surface policy table: a server engine is reachable in this process,
        // so the host binds it. (The WASM backing is the backup rung a caller
        // opts into explicitly; nothing platform-detects.) The engine backs the
        // dedicated Arrow IPC data path on the loopback server — Electron main
        // stays a thin host; the engine lives in the server process, not main
        // proper.
        const engine = new NativeDuckDBEngine();
        await engine.initialize();
        lifecycle.setEngine(engine);
        console.log("[dashframe] native DuckDB engine ready");

        // API access belongs to the current single-user Workspace, not to the
        // copiable Project. Keep both the keychain blobs and SecretVault's opaque
        // ref mappings in app data so switching or copying a Project cannot move
        // or invalidate Workspace access credentials.
        const accessRoot = path.join(
          app.getPath("userData"),
          "access-credentials",
        );
        const accessRegistry = new SecretRegistry();
        accessRegistry.register(
          "electron-keychain",
          new ElectronKeychainBackend(
            path.join(accessRoot, "keychain"),
            safeStorage,
          ),
          { fallback: true },
        );
        accessRegistry.setClassDefault(
          CREDENTIAL_CLASS.ServeToken,
          "electron-keychain",
        );
        const accessVault = new SecretVault(
          accessRegistry,
          new FileMappingStore(path.join(accessRoot, "mappings.json")),
        );

        server = await createDashframeServer({
          project: {
            dir: project.dir,
            workspaceId: project.workspaceId,
            name: project.name,
          },
          ...(app.isPackaged
            ? {
                convexRuntime: {
                  binaryPath: path.join(
                    process.resourcesPath,
                    "convex",
                    backendExecutableName(),
                  ),
                  functionsDirectory: path.join(
                    process.resourcesPath,
                    "convex",
                    "functions",
                  ),
                },
              }
            : {}),
          dataFrameStorage: new FileDataFrameStorage(
            path.join(project.dir, "dataframes"),
          ),
          accessCredentials: new ApiAccessCredentials(accessVault, accessRoot),
          corsOrigin,
          preferredPort: DESKTOP_PORT,
          // The server calls this only once it holds the project's runtime
          // lock, so a launch that loses the lock never writes the vault
          // mappings or serve-token.ref the running owner depends on. The
          // "serve-token" class routes to the OS keychain (registered above),
          // so the server resolves a ref rather than holding plaintext; if the
          // keychain is unavailable the token stays in process memory only.
          provisionAuth: () =>
            provisionServeToken(vault, project.dir, authToken),
          arrowEngine: engine,
          // Inject the fully-composed SecretVault. The server RECEIVES this vault;
          // it never instantiates a backend itself. Control-plane mutations
          // (create/update DataSource) call vault.store → ref; reads call
          // vault.has(ref) for presence flags.
          vault,
        });
        lifecycle.setServer(server);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[dashframe] failed to start server:", err);
        dialog.showErrorBox(
          "DashFrame failed to start",
          `Could not start the local server: ${message}`,
        );
        await lifecycle.shutdown(1);
        return;
      }
      console.log(`[dashframe] loopback server ready at ${server.url}`);

      registerIpc(project, server, authToken);

      console.log(`[dashframe] creating window with DEV_URL=${DEV_URL}...`);
      await createWindow();
      console.log("[dashframe] window created");

      windowsEnabled = true;
      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow().catch((err: unknown) => {
            console.error("[dashframe] window re-creation failed:", err);
          });
        }
      });
    })
    .catch((err: unknown) => {
      console.error("[dashframe] startup failed:", err);
      lifecycle.shutdown(1).catch((shutdownErr: unknown) => {
        console.error("[dashframe] shutdown failed:", shutdownErr);
      });
    });
}
