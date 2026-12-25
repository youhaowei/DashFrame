# DashFrame

**Dashboards you build with your AI agent, on your own computer.** The agent drafts. You see the real numbers before and after, then decide what to publish.

![A draft in review: monthly revenue before, and split by channel after, with the note the draft rewrites](docs/images/draft-review.png)

## Why DashFrame

- **Nothing changes until you publish.** An agent's work arrives as a draft. Review shows each chart, table and note before and after, computed from your data.
- **Every number can be checked.** A chart is a saved definition: its source, fields, metrics and filters. You can open it, read it and change it, and it runs again when the data changes.
- **Your data stays with you.** Files, queries and dashboards live on your computer, and DuckDB runs the queries there. An agent you connect sends what it reads to the AI service behind it.
- **Use the agent you already have.** Claude Code, Cursor and other MCP clients can read your tables and draft dashboards. DashFrame also works without one.

It suits you if you look at the same numbers every week, keep them in spreadsheets or a database, and would rather not upload them to a cloud BI service.

![The sample dashboard: revenue by month and by channel](docs/images/dashboard.png)

## Try it

You need [Bun](https://bun.sh) 1.4.2 and Node.js 20.19+, 22.18+ or 24.11+.

```bash
git clone https://github.com/youhaowei/DashFrame.git
cd DashFrame
bun run setup
bun --filter @dashframe/convex-local provision
bun dev
```

The desktop app opens on a welcome page. Choose **Explore sample data** for a finished dashboard with a draft waiting for your review, or drop in a file of your own. To use a browser instead, see [Running the app](#running-the-app).

## Bring your data

CSV, Excel and JSON files, Postgres, BigQuery, Google Analytics 4, Notion, Convex, and JSON APIs.

## Connect your agent

Choose **Set up** on the welcome page, or open **Settings → Agents**, and follow the steps for your client. Then ask for what you want to see, for example:

> Look at the sample orders in DashFrame. Why did revenue drop in August? Draft a chart that shows it.

The draft appears under **Drafts**, where you review, publish or discard it.

---

## Development

DashFrame ships as **two surfaces of the same UI** (`packages/app`): an Electron **desktop** app and a browser **web** app, both backed by local Convex and the same Hono host API. [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md), and [GLOSSARY.md](GLOSSARY.md) cover the product, its UI conventions, and its vocabulary; architecture specs are maintained separately.

### Stack

- **Electron** desktop app + **Vite/React 19** web app — one shared UI (`packages/app`)
- **Convex** stores artifact metadata and drafts and serves reactive queries; each project owns a local backend process
- **Hono** host API (`apps/server`, `packages/server-core`) owns sessions, connectors, secrets, and data access
- **DuckDB** for query — native (`@duckdb/node-api`) in the host process, which the desktop app embeds and the web app connects to
- **WyStack** (`libs/wystack`) — shared identity and secret-vault support; **stdui** (`libs/stdui`) — the `@wystack/ui-*` design system (both git submodules)
- **Bun** for package management and runtime, **Turborepo** for workspace orchestration
- **Tailwind CSS v4**, **Vega-Lite** for declarative chart rendering
- Connectors for CSV, Notion, Postgres, BigQuery, and REST sources

### Project Layout

```text
apps/
  desktop/          # Electron shell (main process + packaging)
  renderer/         # Electron renderer entry
  web/              # Vite web app
  server/           # Standalone Hono server (`dashframe serve`)
packages/
  app/              # The shared React UI (desktop + web render the same code)
  types/            # Pure type contracts
  core/             # Shared client utilities and query planning
  convex-backend/   # Native Convex schema, queries, and mutations
  convex-local/     # Pinned local backend provisioning and process ownership
  engine/           # Abstract engine interfaces (TS-only)
  engine-browser/   # Browser Arrow helpers for local file ingest
  engine-server/    # Native DuckDB implementation
  server-core/      # Server runtime shared by apps/server and the Electron main
  connector-bigquery/ # BigQuery connector
  connector-local/  # Local file (CSV/JSON) connector
  connector-notion/ # Notion API connector
  connector-postgres/ # Postgres connector
  connector-rest/   # REST connector
  visualization/    # Chart rendering system
  ui/               # App-local UI primitives
libs/
  wystack/          # Identity, permissions, and secret-vault support (submodule)
  stdui/            # @wystack/ui-* design system (submodule)
```

### Naming Conventions

- Use `DashFrame` for user-facing copy, branding, React components, and TypeScript types.
- Use `dashframe` for package names, config identifiers, workspace scopes (e.g. `@dashframe/app`), directories, and persisted storage keys.
- Keep new packages under the `@dashframe/*` scope so tooling and imports remain consistent.

### Quick start

```bash
bun run setup     # init submodules, install deps, build the vendored @wystack/* packages
bun --filter @dashframe/convex-local provision # download and verify the pinned local backend
bun dev           # launch the Electron desktop app (embeds the server; renderer on Vite)
bun check         # lint + typecheck + tests + convention guards (the project gate)
bun format:check  # formatting only — separate from `bun check`, also required to merge
bun run test      # run all tests
```

`bun run setup` is required on a fresh clone — it initializes the `libs/wystack`
and `libs/stdui` git submodules and builds the `@wystack/*` packages the app
depends on. Provision Convex once before running either surface. Startup uses the
verified cached binary without downloading or registering a cloud deployment.
New projects store metadata in `.convex/`; existing WyStack/PGlite projects are
not migrated. See [local runtime details](packages/convex-local/README.md).

Metadata deletion and credential rotation record host cleanup in the same Convex
transaction. The host checks remaining references before deleting Arrow files,
unregistering DuckDB tables, or releasing vault entries, and retries unfinished
cleanup while running and after restart. Resources still used by a draft remain
available. Cleanup fails closed if a reference table exceeds 1,000 rows.

Credential-bearing host batches carry an operation ID. After an uncertain
response, retry the same payload with the same ID; `HostOperationError.operationId`
preserves it for browser callers. Startup cancels unfinished batches before
recovering connector setup sessions. Unreferenced Arrow generations from an
unconfirmed materialization are outside this cleanup process.

### Working on the libraries

`libs/wystack` and `libs/stdui` are full clones of their own repos. Edit them
in place, on a branch, like any repo. **The one rule: the library commit must
be on its upstream before the pointer bump leaves this machine** — the
pre-push hook blocks the superproject push until it is (nothing checks at
commit time, so an early commit is fine; it just cannot be pushed), and CI
can only fetch commits that exist upstream.

- Nothing syncs submodules automatically. There is no post-checkout hook, so a
  library checkout stays on whatever branch you put it on; only
  `scripts/ensure-worktree.sh` (fresh worktrees) and `bun run setup` touch it.
- Create worktrees through `scripts/ensure-worktree.sh` — a hand-rolled
  `git worktree add` leaves `libs/` empty (nothing initializes submodules for
  you anymore), which surfaces later as a confusing
  `@wystack/*@workspace:* failed to resolve` from `bun install`. If you do
  add one by hand, run `git submodule update --init --recursive` in it.
- `git status` hides in-progress library edits (`ignore = dirty`) but still
  shows pointer differences as `modified: libs/* (new commits)`. That line has
  two possible meanings now: a pending bump you made, or a stale library
  checkout after switching branches whose pointers differ. Check with
  `git diff --submodule` before staging it; to sync a stale checkout
  deliberately, run `git submodule update -- libs/<name>`.
- `bun link` can point an `@wystack/*` package at a checkout that lives
  elsewhere, but **any `bun install` (including `bun run setup`) silently
  undoes the link** — every `@wystack/*` dependency is `workspace:*`, and
  install re-resolves it to the in-repo submodule. Re-link after installs, or
  prefer editing the submodule clone in place.
- Remove worktrees with `scripts/remove-worktree.sh <path>` — never with
  `git worktree remove --force` directly, in scripts or briefs either. The
  wrapper refuses while the worktree or a submodule holds uncommitted or
  unpushed work, a detached-HEAD commit, or a paused rebase/bisect/merge
  (both the worktree's own gitdir and each submodule's are per-worktree, so
  removal destroys detached commits, stashes, and local branches alike),
  then removes. Gitignored files (a hand-made `.env`) are the one documented
  exemption — they go with the worktree. Automation cleaning up a worktree
  it created moments ago may pass `--throwaway` to verify locally instead of
  against the remotes. Plain `git worktree remove` always balks at populated
  submodules.

### Running the app

- **Desktop (default):** `bun dev` runs `@dashframe/desktop` — the Electron shell with
  the host server embedded in-process, an owned local Convex process, and native DuckDB.
- **Web + server:** the web app needs the backend API running, or data import fails
  with `404` on `/api/*`. Start the server on a fixed port
  (`cd apps/server && bun run src/index.ts --host 127.0.0.1 --port 4000 --public-origin http://127.0.0.1:3000`)
  and point the web app at it
  (`cd apps/web && VITE_DASHFRAME_URL=http://127.0.0.1:4000 bun run dev:direct`).
  `--public-origin` names the address the browser opens; without it the server
  names the one Vite proxies to and the client refuses the reply.

### Command line

`dashframe` works with a running server from a terminal, for people and agents.
Run `bun link` in `apps/server` to put it on your `PATH`, or use
`bun run dashframe` from the repository root.

```sh
dashframe serve                       # start a server; later commands find it
dashframe import samples/revenue.csv  # returns the table and column ids
dashframe help                        # every command this server offers
dashframe propose-insight --help
dashframe review                      # open the waiting draft in the browser
```

`review` needs a server that has a web address: start the web app as in
[Running the app](#running-the-app), and give `serve` the same
`--public-origin http://127.0.0.1:3000`.

Every command except `serve`, `import` and `review` is one of the server's MCP
tools, so the two always offer the same abilities. Shared tools are defined once
in `packages/assistant/src/shared-tools`. Changes go into a draft, and only a
person can publish it, on its review page.

With more than one project open, name the one you mean with
`--project <folder>`; a command stops instead of guessing.

For a server that needs a token, or one started elsewhere (such as the desktop
app), set `DASHFRAME_URL` and `DASHFRAME_TOKEN`. Importing a file needs the
server's own token; a named access credential cannot import.

### The npm package

`npx dashframe` runs the published package: the same server and web app, bundled
for Node, with the setup a checkout does by hand (backend download, encryption
key, fixed port 3274). Its version is `apps/web`'s.

```sh
bun run build:npm        # writes apps/server/dist/npm
node apps/server/scripts/smoke-npm.mjs  # packs, installs and starts it
```

DuckDB is its only dependency. The Convex functions ship as `push.json`, the
deployment that the pinned Convex CLI prepared during the build.

What a user reads on npm is `apps/server/npm/README.md`. Publishing is manual:
`npm publish` in `apps/server/dist/npm`. Raising `BACKEND_VERSION` after a release needs an upgrade
path first, because existing projects refuse to start on another version.

### Packages

Each package is a TypeScript-first workspace member that exposes its source through
`src/`. Turbo treats `build` / `lint` / `typecheck` / `test` as common tasks
(`bun run build`, `bun run lint`, `bun run typecheck`, `bun run test`). See
**Project Layout** above for what each package owns.

## Using Notion Integration

DashFrame supports importing data directly from Notion databases:

1. **Create a Notion Integration**:
   - Visit [notion.so/my-integrations](https://www.notion.so/my-integrations)
   - Click "+ New integration"
   - Give it a name (e.g., "DashFrame")
   - Copy the "Internal Integration Token" (starts with `secret_`)

2. **Share a Database with Your Integration**:
   - Open the Notion database you want to import
   - Click the "..." menu in the top right
   - Select "Connections" → "Connect to" → Find your integration

3. **Import Data in DashFrame**:
   - Click the "Notion DB" tab in the web app
   - Paste your API key (the host stores it in SecretVault)
   - Click "Connect" to see your databases
   - Select a database from the dropdown
   - Choose which properties (columns) to import
   - Click "Import Data" to load into DashFrame
   - Use the "Refresh" button to sync latest data from Notion

**Security Note**: The host stores your Notion API key in SecretVault. Convex stores only its opaque reference; connector requests resolve the key on the host.

## Contributing

- Run `bun check` before committing to validate lint + typecheck + tests + the
  convention guards, and `bun format:check` for formatting — the two are separate
  gates in CI, and `bun check` does not run Oxfmt
- Follow the shared Vite+ lint and format config (`bun lint` / `bun format`)
- Product, design, and vocabulary live in [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md), and [GLOSSARY.md](GLOSSARY.md); architecture specs are maintained separately (the release process stays in `docs/release-checklist.md`)
- Prefer incremental commits per module (app, packages)

## License

DashFrame is licensed under the AGPL-3.0-only license.

You are welcome to:

- use it locally or in production,
- view and modify the code,
- fork and redistribute it,
- and build open-source products with it.

You must:

- include the copyright notice and AGPL-3.0-only license in copies or substantial portions of the software.
- share derivative works under the same AGPL-3.0-only license.

See the full text in the [`LICENSE`](./LICENSE) file.

### FAQ

**Can I run DashFrame locally for my personal projects or learning?**  
Yes — the AGPL-3.0-only License permits personal and educational use.

**Can I use DashFrame at my company or in commercial products?**  
Commercial use is permitted under AGPL-3.0-only, but any modifications must be shared under the same license.

**Can I host DashFrame or offer it as SaaS?**  
Yes. You can host and integrate it, provided you share the source code of your modifications under AGPL-3.0-only and comply with any third-party API terms.

**Can I fork the project?**  
Yes. AGPL-3.0-only allows forking and redistribution as long as the license and copyright notice remain and derivative works are shared under the same license.

**Do I need to attribute DashFrame?**  
AGPL-3.0-only requires preserving the copyright notice and license. Additional attribution is appreciated but not required.
