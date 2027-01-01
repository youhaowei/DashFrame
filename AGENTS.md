# DashFrame agent guide

Local-first BI tool (DuckDB + native local Convex + Hono host API). The same UI in `packages/app` ships as Electron desktop and browser web; Convex owns artifact metadata/drafts/subscriptions, while the host owns sessions, connectors, secrets, and DuckDB.

Runtime: Bun (`bun@1.4.2`) + Turborepo. `vp` (Vite+) requires Node 20.19+ (see root `package.json` `engines` / `.node-version`); older Node installs fine and then fails every `vp` command.

## Authority and data sharing

Task-relevant source, diffs, and synthetic QA evidence may be sent to third-party tools or model providers needed for the user's request—carry this authorization into delegated briefs. Keep transfers scoped to the task; never include unrelated private data or credentials.

## Worktrees and submodules

- Always change source in an isolated worktree, never the shared main checkout at `/Users/youhaowei/Projects/DashFrame` (enforced by `.husky/pre-commit`):
  - Provision/reuse: `worktree=$(scripts/ensure-worktree.sh <branch-name>) && cd "$worktree"`
  - Remove: `scripts/remove-worktree.sh <path>` (never `git worktree remove --force` or `rm -rf`).
- `libs/wystack` and `libs/stdui` are submodules consumed via built `@wystack/*` output (`bun run build:wystack`). Submodule edits are two-repo changes: merge the submodule PR on its default branch first, then pin that merged commit in DashFrame, run `bun install --frozen-lockfile`, `bun run build:wystack`, and `bun run check`. After a pin, delete `apps/web/node_modules/.vite` and restart Vite so React contexts (e.g., `useTheme`) do not load two module copies.

## Commits, checks, and PRs

- Commit subjects (enforced locally by `.husky/commit-msg`) and PR titles follow `type(scope): lowercase imperative subject` with no trailing period and no agent labels like `[codex]`/`[claude]`.
- Run `bun run check` (`scripts/run-checks.mjs`) and `bun run format:check` after code changes; certify pushed `HEAD` from a clean tree with `bun run check:local`. Never run unfiltered `turbo lint` (`@wystack/*` uses `oxlint`, not installed here).
- Explain code where it lives: a comment beside it, a type, or a check whose failure says what to do instead. Do not add Markdown files or restate exports in a README (`check:docs`).
- Follow `.github/pull_request_template.md`. Every UI-changing PR needs running-app screenshots (relevant states, hover/focus, light/dark) saved outside the repo (e.g. `/tmp`) and uploaded via `gh pr edit <n> --attach '/tmp/shot.png#Alt text'` (exact path match in body). Backend-only PRs state `No UI change`.
- Behavioral QA: exercise the changed surface through its real runtime path (not just unit tests).
- Reviewer exceptions (do not flag as findings): Bun-only scripts/commands are intentional, and first-party packages intentionally expose a TS `main` without `dist`.

## Tests

- Prove every fix: reproduce the problem, then show that it is gone. A run of the real app, a before/after screenshot or a temporary test all count; put the result in the PR. The proof stays in the repository only when it meets the bar below.
- Keep no new test by default. Keep one when, and only when, types, lint, schemas and the existing tests would miss the break, and it either fails on a problem that reached `main` or that review found in the code (name it), or guards something that would lose data or a draft, run a destructive action without its confirmation, show a wrong number or chart, leak a credential or private data, get past a read-only limit, keep the app from opening, ship a broken build, or make a check report a false pass. A purely visual fix never keeps one, even for a problem that really happened: it gets screenshots.
- Prefer a flow in `e2e/web/tests`. Keep a unit test only for what a flow cannot trigger reliably: races, session and draft conflicts, parsing, SQL, type mapping, precision.
- A kept unit test runs the real code. Do not keep tests that check what one of our own mocks received, style values, copy, or how a component is put together, nor tests of developer scripts, unless a broken script would report a false pass or ship a broken build.
- At most one guard per defect, the smallest that fails when the defect comes back. Two symptoms fixed in one PR are two defects. Testing a helper does not cover the code that calls it.
- Delete an existing test below this bar instead of repairing it, and say so in the PR. Before deleting one that records a real problem in its commit or review, or guards anything on the list above, break that behavior in the code and confirm that one of the remaining tests fails; reading alone misses the second problem a fix often carries. Skip that check for a test that only guards a purely visual fix.
- Never assert on elapsed wall-clock time; delete unused exports instead of testing them.

## Product and design docs

Load the matching file before acting (do not restate `libs/stdui` framework primitives here):

- `PRODUCT.md` — before deciding if a feature/element belongs or writing product copy.
- `DESIGN.md` — before changing UI (layout, components, styling, interaction). For non-trivial UI/layout/copy changes, build materially distinct static HTML mocks first.
- `GLOSSARY.md` — before naming user-facing concepts or model types.

## Run locally

- Provision local Convex once per checkout: `bun --filter @dashframe/convex-local provision`.
- Browser/headless (preferred for agents): `bun run dev:web:agent` (inspect with `bun run dev:web:status`).
- Manual loopback: start `apps/server` with `--host 127.0.0.1 --port 4000 --public-origin http://127.0.0.1:3000` (omitting `--public-origin` causes "Couldn't check access" because Vite rewrites `Host`) and `apps/web` with `PORT=3000 VITE_DASHFRAME_URL=http://127.0.0.1:4000 bun run dev:direct`.
- Desktop: `bun run dev` (inspect with `bun run dev:desktop:status`; needs a display). Use `bun run dev:status` to inspect owned endpoints/PIDs; stop the owning foreground terminal rather than killing guessed processes.
- Named credentials require `DASHFRAME_SECRET_KEY` (base64 32-byte key) or `DASHFRAME_SECRET_KEY_FILE`.
