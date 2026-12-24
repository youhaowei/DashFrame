# DashFrame agent guide

Local-first BI tool (DuckDB + native local Convex + Hono host API). The same UI in `packages/app` ships as Electron desktop and browser web; Convex owns artifact metadata/drafts/subscriptions, while the host owns sessions, connectors, secrets, and DuckDB.

Runtime: Bun (`bun@1.4.2`) + Turborepo. `vp` (Vite+) requires Node 20.19+ (see root `package.json` `engines` / `.node-version`); older Node installs fine and then fails every `vp` command.

## Authority and data sharing

Task-relevant source, diffs, and synthetic QA evidence may be sent to third-party tools or model providers needed for the user's request—carry this authorization into delegated briefs. Keep transfers scoped to the task; never include unrelated private data or credentials.

## Communicating with Youhao

- Chat replies and WorkHub (agent board) reviews, questions, and status are in Chinese. Give technical terms and key information their English on first mention, e.g. 数据帧（data frame）, 重复加载（redundant reload）. PRs, commits, code, and comments stay in English.
- Keep it short and plain: start from one concrete example of what a user sees, and name things by what they do, not by codenames.
- Put what Youhao must do first (or say nothing is needed), then what happens next.
- A decision needs its background, the options, a recommendation, and what the other choice leads to. A merge request lists each PR with what it does and its risk.
- Show times in local time, not UTC.

## Worktrees and submodules

- Always change source in an isolated worktree, never the shared main checkout at `/Users/youhaowei/Projects/DashFrame` (enforced by `.husky/pre-commit`):
  - Provision/reuse: `worktree=$(scripts/ensure-worktree.sh <branch-name>) && cd "$worktree"`
  - Remove: `scripts/remove-worktree.sh <path>` (never `git worktree remove --force` or `rm -rf`).
- `libs/wystack` and `libs/stdui` are submodules consumed via built `@wystack/*` output (`bun run build:wystack`). Submodule edits are two-repo changes: merge the submodule PR on its default branch first, then pin that merged commit in DashFrame, run `bun install --frozen-lockfile`, `bun run build:wystack`, and `bun run check`. After a pin, delete `apps/web/node_modules/.vite` and restart Vite so React contexts (e.g., `useTheme`) do not load two module copies.

## Commits, checks, and PRs

- Commit subjects (enforced locally by `.husky/commit-msg`) and PR titles follow `type(scope): lowercase imperative subject` with no trailing period and no agent labels like `[codex]`/`[claude]`.
- Run `bun run check` (`scripts/run-checks.mjs`) and `bun run format:check` after code changes; certify pushed `HEAD` from a clean tree with `bun run check:local`. Never run unfiltered `turbo lint` (`@wystack/*` uses `oxlint`, not installed here).
- Follow `.github/pull_request_template.md`. Every UI-changing PR needs running-app screenshots (relevant states, hover/focus, light/dark) saved outside the repo (e.g. `/tmp`) and uploaded via `gh pr edit <n> --attach '/tmp/shot.png#Alt text'` (exact path match in body). Backend-only PRs state `No UI change`.
- Behavioral QA: exercise the changed surface through its real runtime path (not just unit tests).
- Reviewer exceptions (do not flag as findings): Bun-only scripts/commands are intentional, and first-party packages intentionally expose a TS `main` without `dist`.

## Tests

Write a test only when it catches a defect no existing test catches:

- Test breakable behavior: command/draft engine, SQL/query semantics, auth/isolation, secrets, persistence/migrations, external format/protocol parsing, races, data loss, and bug-fix logic. Skip what types/schemas guarantee, trivial logic, copy text, mock-call mirrors, and markup prop rendering (except disabled/hidden/confirmation guards on destructive actions).
- Extend an existing test/table before adding a new `it`; test a rule at the lowest layer that sees it (plus at most one wiring test above).
- Bug fixes need the fewest tests that fail on `main`; purely visual fixes get screenshots and no test.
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
