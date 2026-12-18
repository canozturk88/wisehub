---
name: wise-skill-hub
description: Syncs the skill hub for coding agent harnesses (Claude Code, opencode, pi, Codex, Cursor, Copilot), checks for updates, lists/installs setups (skill + agent + MCP) and recommends setups for a project. Use when the user asks about skill updates or sync, "are my skills up to date", "sync my skills", "install setup", "what does this project need" (Turkish: "skill'lerim güncel mi", "skill'leri eşitle", "setup kur", "bu projeye ne lazım").
---

# wise-skill-hub

The `wise-skill-hub` CLI runs through Bash. Hub = `~/.agents/skills` (personal/legacy) or a company hub (`~/.wise-skill-hub/hub`, per config).

If `wise-skill-hub` is not available on PATH, invoke the same commands as `npx -y github:canozturk88/wise-skill-hub <command>` (requires the repository to be public; no npm publication is required).

> Turkish version: [SKILL.tr.md](SKILL.tr.md). User-facing language follows config `lang` (`en` default with a config, `tr` in legacy no-config mode; set `"lang": "tr"` for Turkish).

## Commands

| Command | What it does | When |
|---|---|---|
| `wise-skill-hub report` | Inventory matrix + drift/orphan/broken findings | To see current state |
| `wise-skill-hub doctor [--strict] [--json]` | Static, read-only hub health report (skills, agents, MCP, setups; score/grade + issues) | When asked "is my hub healthy?" or before/after hub edits |
| `wise-skill-hub mcp list [--json]` | Lists hub MCP definitions (transport, command/redacted URL, env variable names only — values never shown) | To discover configured MCP servers |
| `wise-skill-hub mcp doctor [--json]` | Static MCP health report (hub definitions + enabled harness configs; offline, no processes) | To validate MCP setup before/after hub edits |
| `wise-skill-hub mcp test <name> [--live] [--timeout <ms>] [--json]` | Tests one hub MCP server: static check by default; `--live` runs `initialize` + `tools/list` (secret-safe) | To verify one MCP server; **`--live` only on user request/approval** |
| `wise-skill-hub security scan [--strict] [--json]` | Static risk-pattern scan of hub content (skills, agents, MCP definitions; secret-safe, read-only, offline; findings are heuristics, not a guarantee) | When asked "is my hub safe?" or before sharing hub content |
| `wise-skill-hub snapshot create [label] [--json]` | Local snapshot of hub content (manifest + content under `~/.wise-skill-hub/snapshots/<id>/`; no network, no processes) | Before risky hub edits |
| `wise-skill-hub snapshot list [--json]` | Lists local snapshots (newest first) | To pick a snapshot |
| `wise-skill-hub snapshot show <id> [--json]` | Shows a snapshot manifest and summary | To inspect a snapshot |
| `wise-skill-hub snapshot diff [<id>] [--json]` | Diffs a snapshot (default: latest) against the current hub | To see what changed since the snapshot |
| `wise-skill-hub snapshot verify <id> [--json]` | Verifies snapshot content against its manifest (exit 1 on problems) | Before trusting or restoring a snapshot |
| `wise-skill-hub snapshot restore <id> [--apply] [--json]` | Default is **preview**; `--apply` backs up differing files and writes (never deletes extra hub files) | **`--apply` only with user approval** |
| `wise-skill-hub check` | Read-only update report (GitHub API + npm) | When asked "is it up to date?" |
| `wise-skill-hub sync` | Hub→agent sync (missing links, copy→link) | When sync is out of date |
| `wise-skill-hub apply [--update <id>] [name...]` | APPLIES updates (skills update, and the configured updater with `--update <id>`) | **Only with user approval** |
| `wise-skill-hub setup list [--refresh] [--source <name>]` | Lists setups in hub + sources (`--refresh` pulls sources via git) | Setup discovery |
| `wise-skill-hub setup show <name>` | Setup content + install preview (read-only) | When the user wants to inspect a setup |
| `wise-skill-hub setup install <name> [--apply]` | Default is **preview**; `--apply` writes (skill/agent/MCP, backup, lockfile, then sync) | **`--apply` only with user approval** |
| `wise-skill-hub setup publish <file>` | Validates the setup file and copies it to hub `setups/<name>.json` | When the user wants to publish a setup |
| `wise-skill-hub scan [dir] [--json]` | Scans the project, reports technology tags + recommended setups (read-only, offline) | When asked "what does this project need?" |
| `wise-skill-hub site [--out <dir>]` | Generates a single-file static HTML web catalog from hub content (default: `./wise-skill-hub-site`) | To share the catalog (GitHub Pages/intranet) |
| `wise-skill-hub serve [--port <port>]` | Serves the catalog locally on `127.0.0.1` only (read-only, default port 4173) | To browse the catalog in a browser |
| `wise-skill-hub version [--json]` | Prints CLI version and checks `hub.json` `minCliVersion` compatibility (strict `X.Y.Z`; incompatible/invalid exits 1) | Before reporting version or when the hub requires a minimum CLI |
| `wise-skill-hub deps list [--json]` | Lists optional `skills/<name>/deps.json` declarations | To see declared skill dependencies |
| `wise-skill-hub deps check [--strict] [--json]` | Read-only check of hub refs, cycles, PATH commands, and env variable names (`--strict` fails on warnings; env values never printed) | Before/after hub edits or when debugging missing deps |
| `wise-skill-hub deps tree <skill> [--json]` | Shows transitive dependencies for a skill (missing, cycles, or invalid files exit 1) | To inspect what one skill needs |
| `wise-skill-hub profile list [--json]` | Lists project profiles (`profiles/*.json`; valid and invalid) | To discover project archetypes in the hub |
| `wise-skill-hub profile show <name> [--json]` | Shows a profile and any missing hub references | To inspect a profile before recommending it |
| `wise-skill-hub profile match [dir] [--json]` | Matches a project's detected tags against hub profiles (read-only, offline) | When asked "which profile fits this project?" |
| `wise-skill-hub profile create <name> [dir] [--apply] [--json]` | Captures a profile from a project (default **preview**; `--apply` writes with backup) | **`--apply` only with user approval** |
| `wise-skill-hub eval [skill...] [--min-score <n>] [--json]` | Static skill quality rubric (0–100 score, A–F grade; `--min-score` exits 1 when any skill is below) | When asked to rate or gate skill quality |
| `wise-skill-hub registry index [--json]` | Prints the machine-readable registry catalog (read-only) | To export/share catalog data or feed CI |
| `wise-skill-hub registry serve [--port <port>]` | Serves the catalog portal + read-only registry API on `127.0.0.1` (default port 4180) | To browse or query the registry locally |

## Rules

1. Never run `apply`, migrations (`move` actions of `sync`) or `setup install --apply` without user approval.
2. First report state with `check`/`report`/`sync --dry-run`/`setup show`/`setup install` (preview); after the user approves, apply.
3. For project recommendations, run `wise-skill-hub scan --json`; summarize the detected tags + recommended setups and matched tags, ask for approval, then run `setup install <name> --apply`.
4. Except for `setup list --refresh`, setup commands (`list`/`show`/`install`/`publish`) and `scan` never touch the network; a source that is not cached prints a warning line (not a crash). `scan` never reads `.env*` files.
5. If a DRIFT warning (copy ≠ hub) appears, do not overwrite — report it to the user.
6. Protected names (`aso`, `ego-browser` etc. `protected`) and foreign/local symlinks are never touched, even by `setup install --apply`; they appear as skip lines in the report.
7. Exit code 0 = ok; 1 = at least one failed action (show the ✗ lines from the output). Preview commands return 0.
8. `site` writes static output only to the `--out` directory; use it to share the catalog (GitHub Pages/intranet). `serve` is read-only and listens only on `127.0.0.1`; it never writes files.
9. In the browser, the catalog supports text search + tag filter; the `wise-skill-hub setup install <name>` command on each setup card can be copied.
10. `doctor` is read-only and offline (never writes files, never reads `.env*`); run `wise-skill-hub doctor --json` (and `harnesses --json`) for a machine-readable summary (score, grade, issues; exit 1 on errors or, with `--strict`, warnings).
11. `mcp list`, `mcp doctor`, and `mcp test` (without `--live`) are static and offline (no processes, no network). `mcp test --live` spawns the configured MCP command or connects over HTTP — run it only when the user asks/approves. Never print env/header values or server stderr (env appears by name only); probe errors mask secrets as `***` and URLs are redacted. `--timeout <ms>` must be a positive integer (default 10000).
12. `security scan` is read-only, static, and offline (never writes files, never reads `.env*`; hidden/symlink/binary/large files are skipped). Findings are heuristic indicators, not a security guarantee. Summarize findings to the user (severity, code, file:line) and do not apply automatic fixes. Secrets never appear in output (only field names/codes).
13. Snapshots are local-only under `~/.wise-skill-hub/snapshots/` (no network, no processes); hidden files (except root `hub.json`/`.skill-lock.json`), symlinks/junctions, and `.git` are skipped. `snapshot restore <id>` is preview-only by default — show the preview to the user and run `snapshot restore <id> --apply` only with user approval. `--apply` never deletes extra hub files and skips protected names, symlinks, and non-regular-file targets; a corrupt snapshot is rejected before any write.
14. `deps check` and `deps tree` are read-only, static, and never install or execute anything (and never read `.env*` files). Environment variables are checked by name only — env values are never printed in human output or JSON. `version` exits 1 when `hub.json` `minCliVersion` is malformed or newer than the CLI (strict `X.Y.Z` only; no semver ranges). Dependencies are opt-in via `skills/<name>/deps.json`; there is no automatic installation. Symlinked/junction or non-regular `deps.json` files are skipped and never read.
15. `profile list`, `profile show`, and `profile match` are read-only and offline. `profile create` is preview-only by default — show the preview and run `profile create <name> [dir] --apply` only with user approval. `--apply` refuses symlink targets and backs up an existing differing file under `~/wise-skill-hub-backup-<date>/hub/profiles/`. Symlinked/junction or non-regular profile files are ignored.
16. `eval` is read-only, static, and offline (deterministic rubric; no LLM, no network). Use `--min-score <n>` as an optional quality gate; unknown skill names or invalid thresholds exit 1.
17. `registry index` and `registry serve` are read-only: there is no write/publish API, and `registry serve` binds only to `127.0.0.1` (never expose it publicly). Publishing and approval stay Git/GitHub PR based; registry output contains no env/header values.
