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
| `wise-skill-hub hooks list [--json]` | Lists hub hook definitions (`hooks/*.json`) and validation errors | To inspect managed hooks |
| `wise-skill-hub hooks status [--harness <id>] [--json]` | Shows installed/missing hook entries per harness (read-only) | To check hook drift |
| `wise-skill-hub hooks install [name...] [--harness <id>] [--apply] [--json]` | Default is **preview**; `--apply` writes hook configs with backups + state tracking (Claude/Codex/Cursor) | **`--apply` only with user approval** |
| `wise-skill-hub hooks remove [name...] [--harness <id>] [--apply] [--json]` | Default is **preview**; `--apply` removes exact hub-managed hook entries | **`--apply` only with user approval** |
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
| `wise-skill-hub setup install <name> [--apply] [--locked]` | Default is **preview**; `--apply` writes (skill/agent/MCP; JSON or Codex TOML config, backup, lockfile, then sync); `--locked` requires exact `hub.lock.json` match and refuses writes on mismatch | **`--apply` only with user approval** |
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
| `wise-skill-hub eval [skill...] [--min-score <n>] [--model <name[,name...]>] [--scenarios] [--json]` | Static skill quality rubric (0-100 score, A-F grade; `--min-score` exits 1 when any skill is below); `--model` adds opt-in OpenAI-compatible model review via env endpoint; `--scenarios` runs behavioral scenarios from `scenarios.json`; comma-separated models compare and print `bestModel` | When asked to rate or gate skill quality; **`--model`/`--scenarios` only on user request** |
| `wise-skill-hub registry index [--json]` | Prints the machine-readable registry catalog enriched with optional `catalog.json` metadata and trust badges (doctor/security/eval/deps/lock; read-only) | To export/share catalog data or feed CI |
| `wise-skill-hub registry serve [--port <port>]` | Serves the catalog portal, filterable `/dashboard`, and JSON API (`/api/v1/search`, `/api/v1/audit`) on `127.0.0.1` (default port 4180; token-gated publishing only when `WISE_SKILL_HUB_REGISTRY_TOKEN` is set) | To browse or query the registry locally |
| `wise-skill-hub registry audit [--limit <n>] [--json]` | Prints the local publish audit log (read-only; default 50, max 200 entries) | To review who/what changed via the publish API |
| `wise-skill-hub lock [--apply] [--json]` | Creates/updates `hub.lock.json` with skill versions and content hashes (default **preview**) | Before/after hub changes; **`--apply` only with user approval** |
| `wise-skill-hub outdated [--upstream] [--json]` | Compares hub skills against `hub.lock.json` (exit 1 on drift); `--upstream` adds opt-in network GitHub/npm checks | To detect unrecorded hub changes or upstream updates |
| `wise-skill-hub env snapshot [--json] [--out <file>]` | Captures a secret-free AI harness environment snapshot (names only; optionally writes JSON to a file) | To compare machines or audit active environment |
| `wise-skill-hub env compare <file> [<file2>] [--json]` | Diffs two environment snapshots, or one snapshot against the current environment (read-only) | To see what changed between machines/snapshots |
| `wise-skill-hub project detect [dir] [--json]` | Detects project tags, matching profiles, and local `.wise/profile.json` (read-only) | To inspect project AI environment alignment |
| `wise-skill-hub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]` | Writes `.wise/profile.json` from a hub profile (default **preview**; `--apply` backs up and writes; `--install` also installs profile setups; `--locked` requires exact lock match) | **`--apply` only with user approval** |
| `wise-skill-hub project report [dir] [--json]` | Reports project tags, local profile, hub profile (with missing references), and recommended setups (read-only) | To review a project's profile health |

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
17. `registry index` and `registry serve` bind only to `127.0.0.1` (never expose them publicly). The API is read-only unless `WISE_SKILL_HUB_REGISTRY_TOKEN` is set in the server environment; with a token, `POST /api/v1/publish/setup|profile` requires `Authorization: Bearer <token>`. Never print the token or expose it in the dashboard; publishing lands in the local hub and the approval trail remains Git/GitHub PRs. Optional `<hubRoot>/catalog.json` metadata (`owner`, `team`, `status` = `approved|draft|deprecated|quarantined`, `tags`, `notes`, `changelog`, `replacement`, `reviewedBy`, `updatedAt`) is strictly validated, read only when regular/non-symlink ≤ 256 KB, and rejected when it contains hardcoded-secret patterns; invalid/unsafe metadata is reported with a generic code and defaults are used. Registry output contains no env/header values or issue messages — only counts/scores in badges. Publish attempts with a token configured append safe JSONL audit rows to `~/.wise-skill-hub/registry-audit.jsonl` (no tokens, headers, bodies, IPs, or raw invalid inputs; 512 KB cap); plain read-only GET requests write nothing. `registry audit` is read-only.
18. `lock` is preview-only by default — run `lock --apply` only with user approval; it writes `hub.lock.json` (refuses symlink/non-regular targets). `outdated` is read-only, offline, and exits 1 on drift; `outdated --upstream` uses the network only when explicitly requested (GitHub commits + npm versions, exit 1 on drift, upstream outdated, or upstream errors). `setup install --locked` requires exact `hub.lock.json` compatibility and refuses all writes on `lock-missing`/`lock-invalid`/`lock-mismatch`.
19. `env snapshot`/`env compare` are secret-free: only names are captured; env values, header values, URLs, and credentials are never collected or printed. `--out` writes a snapshot file only when the user asked for it; `env compare` is read-only.
20. `project detect`/`project report` are read-only and offline. `project apply` is preview-only by default - show the preview and run `--apply` only with user approval; `--apply` refuses symlink `.wise`/profile paths and backs up a differing existing file. `--install` plans/applies profile setups through setup-install (preview writes nothing; missing setup fails before writes; `--locked` checks the aggregate lock before writes); JSON `install` actions are sanitized and never contain expanded env/header values.
21. `eval --model <name>` and `--scenarios` use the network: SKILL.md (and optional `scenarios.json` prompts) are sent to the OpenAI-compatible endpoint in `WISE_SKILL_HUB_EVAL_ENDPOINT` (optional `WISE_SKILL_HUB_EVAL_API_KEY`). Run them only when the user asks; never print the API key or endpoint query. Comma-separated models run sequentially for comparison; scenario files are evaluation fixtures (excluded from security scan/unused-file checks). Missing endpoint, any failed model review, or any non-skipped failed/errored scenario exits 1.
22. `harnesses --json` includes an informational `hooks` capability descriptor; it is metadata only, not hook installation. `deps` version ranges (`skillRanges`) and SKILL.md `version: X.Y.Z` are validated statically and read-only.
