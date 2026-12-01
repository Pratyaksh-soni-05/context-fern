# Context Fern

## What this is
Context Fern is a free, local, open-source context router for coding agents. It splits a session into a fern of topic fronds, sends the model only the stem plus the active frond (in isolate mode), keeps each frond as a markdown brief that survives compaction, and logs every routing decision so the user can see it, undo it or merge it. Apache-2.0. No account, no hosted service, no content telemetry.

Source of truth for scope and acceptance: `docs/spec.md`. If a request contradicts the spec, say so and stop; do not implement it.

Name and design are locked. Import `PRODUCT_NAME`, `CLI_NAME`, `CONFIG_DIR` (`.fern`), `ENV_PREFIX` (`FERN_`), `NPM_PACKAGE` and `PYPI_PACKAGE` from `packages/core/src/brand.ts`; never hard-code any of them. The CLI name `fern` may still change before launch per `docs/spec.md`'s header — if it does, that one file is the only place it lives.

Solo maintainer. There is one human reviewer. Before saying a PR is ready, run the `reviewer` subagent and fix what it finds. Flag in the PR description any change to the proxy, auth headers, installer or journal so it waits a day before merge.

## Design
UI and site work must follow `docs/design/DESIGN.md` and `docs/design/tokens.css` — they are the source of truth for layout, colour, type and motion. Files under `docs/design/blueprint/` are reference boards (open them in a browser to read the markup); they are design references, not production code to copy verbatim.

**Vocabulary rule.** User-facing text (UI, CLI, docs) says frond, leaflet, stray, root, graft, stem — never "branch" or "trunk", except where `docs/design/DESIGN.md`'s own tagline exception applies.

## Stack and commands
- Bun (latest stable), TypeScript strict, Biome for lint and format.
- SQLite via `bun:sqlite`, `sqlite-vec`, FTS5.
- Web UI: React + Vite, plain CSS variables (tokens in `docs/design/tokens.css`).
- Benchmark: Python 3.12 with uv, in `bench/`.

```
bun install              # install workspace deps
bun run test             # all TS tests (UI tests need DOM setup, so not plain `bun test`) + bench pytest
bun run test:e2e         # build the fern ui, then Playwright/Chromium (CI's e2e step runs this)
bun run test:all         # test + test:e2e: run before pushing any UI string or layout change
bun test packages/core   # one package (not for packages/ui; use `bun run test`)
bun run --cwd packages/ui dev     # the UI's dev server (there is no root `dev` script)
bun run demo             # open the UI on a throwaway synthetic project
bun build packages/cli/src/index.ts --compile --outfile dist/context-fern   # compile the binary for this OS (there is no root `build` script)
uv run --project bench pytest        # the benchmark's own tests: fast, offline, synthetic fixtures (`bun run test` runs them too)
uv run --project bench bench eval <streams.jsonl>   # score the router on a local spliced file: slow (about 20 min for 37k turns); the data is gitignored, not in the repo
```

There is no `bench smoke` command. The benchmark's commands are `scrub`, `splice`, `label`, `label-export`, `eval`, `sweep` and `eval-stage2` (`bench/README.md`).

## Architecture rules
- Monorepo packages: `core`, `store`, `embed`, `daemon`, `cli`, `plugin-claude-code`, `ui`. See `docs/architecture.md`.
- `core` is pure: no file system, no network, no clock, no randomness. Inject them.
- Only `store` touches disk. Only `daemon` and `embed` touch the network.
- `embed` may use a model cache under the OS user cache dir; it never writes project data.
- `ui` talks to the daemon over its localhost HTTP API only.
- Public types live in `packages/core/src/types.ts`. Changing them needs an entry in `docs/decisions.md`.

## Accountability rules (non-negotiable)
- Any code path that changes what the model sees, or the fern, MUST call `journal.record()` with: action, leaflet, frond, signals, confidence, tokens before and after, cache read and write tokens (when known).
- Every action type registers an inverse so `fern undo` can reverse it. No action ships without its undo test.
- Every LLM call the router makes is recorded in the journal with model and token counts. No hidden calls.

## Cache rules (isolate mode)
- Assembly order is fixed: tools, system, stem, active frond, volatile tail.
- Never put per-frond or per-leaflet content in the system prompt.
- A frond's leaflet list is append-only between turns on that frond. A property test enforces this.

## Privacy rules
- No transcript content in logs, tests, fixtures, snapshots or commit messages. Store content hashes in `exchanges`, not content.
- Fixtures are synthetic or passed through `bench/scrub.py`.
- No telemetry on content. The only optional network ping is the opt-in version check described in `TELEMETRY.md`.

## Conventions
- One module, one branch, one PR. PRs include tests and, if anything non-obvious was decided, one dated line in `docs/decisions.md`.
- Tests first for router and assembler work; behaviour is pinned with golden transcripts in `packages/*/test/fixtures/`.
- Tests assert behaviour, never that a mock was called.
- Checks must assert content on the shipped artifact (the compiled binary, the installed package), never only a status code or an exit code: rc.3 shipped with no UI behind a check that wanted a 200 (`docs/decisions.md`, 2026-12-03).
- Conventional commits.
- New dependency = one-line justification in the PR. Prefer zero-dependency solutions.
- User-facing strings: plain English, say what happened and the one command that fixes it.

## Ask before you
- change the SQLite schema or public types
- add a dependency
- touch `packages/daemon/src/proxy/` (isolate mode) or anything that forwards auth headers
- change `install/` scripts or release workflows
- change router thresholds or benchmark scoring (the maintainer decides these; draft options instead)
