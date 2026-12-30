# wisehub reference

Every command, flag and rule in one place — the complete manual. New here? Start with the [README](../README.md) for the overview, install and quick start. · [Türkçe](reference.tr.md)

## Contents
| Section | Covers |
|---|---|
| [Installation](../README.md#installation) | npm / npx, pinning a version, command aliases |
| [Highlights](#highlights) | the complete feature list |
| [Supported harnesses](#supported-harnesses) | Claude Code, opencode, pi, Codex, Cursor, Copilot, custom harnesses |
| [Commands](#commands) | every command and flag, help, exit codes, custom update checks |
| [Configuration](#configuration) | user config + `hub.json`, precedence, language |
| [Company onboarding](#company-onboarding) | `init <hub-url>`, `hub pull`, hub repository layout |
| [Setups (recommendations)](#setups-recommendations) | setup schema, sources, `pgbot` example |
| [Project scanning (`scan`)](#project-scanning-scan) | technology detection → recommended setups |
| [Health check (`doctor`)](#health-check-doctor) | static hub audit |
| [Context budget (`context`)](#context-budget-context) | description tokens per harness |
| [Skill usage (`usage`)](#skill-usage-usage) | local session analytics |
| [MCP health (`mcp ...`)](#mcp-health-mcp-) | `mcp list`, `doctor`, `test`, `remove`, `export` |
| [Managed hooks (`hooks ...`)](#managed-hooks-hooks-) | signed hub hooks |
| [Security scan (`security scan`)](#security-scan-security-scan) | static risk scan |
| [Hub snapshots (`snapshot`)](#hub-snapshots-snapshot) | local hub snapshots |
| [Dependencies and version (`deps`, `version`)](#dependencies-and-version-deps-version) | `deps.json`, `minCliVersion` |
| [Skill versioning, ranges, and hub lock (`lock`, `outdated`)](#skill-versioning-ranges-and-hub-lock-lock-outdated) | semver ranges, `hub.lock.json` |
| [Environment snapshots (`env`)](#environment-snapshots-env) | secret-free environment snapshots |
| [Project-scoped profiles (`project`)](#project-scoped-profiles-project) | `.wise/profile.json` |
| [Project profiles (`profile`)](#project-profiles-profile) | reusable project archetypes |
| [Skill evaluation (`eval`)](#skill-evaluation-eval) | quality rubric, optional model review |
| [Registry (`registry`)](#registry-registry) | catalog, dashboard, API, publishing, signing |
| [Web catalog (`site` / `serve`)](#web-catalog-site--serve) | static HTML catalog |
| [Sync options](#sync-options-skill-sets-drift-adoption-canonical-mode) | skill sets, drift adoption, canonical mode |
| [Plugin marketplace export (`marketplace`)](#plugin-marketplace-export-marketplace) | Claude Code / Agent Plugins export |
| [Agent skill (`skill install`)](#agent-skill-skill-install) | the skill that ships with wisehub — let your coding agent run it |
| [Backup and rollback](#backup-and-rollback) | backups, journal, `backup undo` |
| [Machines (pair devices)](#machines-pair-devices) | `machine …` in depth, security gate, line endings |
| [MCP export (`mcp export`)](#mcp-export-mcp-export) | secret-free MCP definitions |
| [Platform notes](#platform-notes) | Windows / macOS / Linux specifics |
| [Testing](#testing) | `npm test`, CI matrix, release process |
| [Scope and roadmap](#scope-and-roadmap) | milestones |
| [License](#license) · [Policies](#policies) | MIT; report-then-approve policy |

---

## Highlights

- **One hub, many harnesses** — `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`, plus custom harnesses defined in configuration.
- **One-command onboarding** — `init` clones a company hub, writes the user config, links detected harnesses, and installs the company's default setups after approval.
- **Recommendation layer (setups)** — bundle skills, agents, and MCP servers under a named, versionable recommendation with preview, backup, and rollback safety.
- **Project scanning** — `scan` detects a project's technology stack and recommends matching setups from the hub.
- **Hub health check** — `doctor` statically audits skills, agents, MCP definitions, and setups (score/grade, `--strict`, `--json`).
- **MCP health** — `mcp list` / `mcp doctor` statically inspect hub MCP definitions and harness MCP configs; `mcp test <name> --live` probes one server (`initialize` + `tools/list`) without ever printing secrets.
- **Security scan** — `security scan` statically flags risky patterns in hub content (destructive commands, prompt injection, hardcoded secrets, data exfiltration, suspicious URLs, and more) without ever printing matched secrets.
- **Local snapshots** — `snapshot create/list/show/diff/verify/restore` saves hub content as a manifest + content copy outside the hub repository, diffs a snapshot against the current hub, verifies SHA-256 integrity, and restores with preview-by-default and backup safety.
- **Dependency declarations & version check** — optional `skills/<name>/deps.json` declares skill, agent, MCP, command, and env-name dependencies; `deps list`, `deps check`, and `deps tree` validate references, cycles, PATH commands, and env names (values are never printed), while `version` checks CLI compatibility with `hub.json` `minCliVersion`.
- **Skill versioning, ranges & hub lock** — skills may declare `version: X.Y.Z` in SKILL.md frontmatter; `deps.json` `skillRanges` enforces semver constraints (`^`, `~`, `>=`, `<=`, `>`, `<`, exact, space-separated AND), `lock [--apply]` writes a deterministic `hub.lock.json` (versions + content hashes), `outdated` reports drift, `outdated --upstream` adds opt-in GitHub/npm checks, and `setup install --locked` refuses changes that would not match the lock.
- **Collection upstream updates** — `check [--json]` and `outdated --upstream` also inspect GitHub repositories referenced by `catalog.json` `source` fields for collections (e.g. BMAD Method, GEO SEO): latest release (or highest tag fallback) is compared with the local version detected from `sourceVersion` metadata or skill version files. When `/dashboard` opens, the browser calls `GET /api/v1/updates` and shows a **Collection updates** badge plus status directly on each collection group header (`Check updates` / `Recheck`), e.g. `BMAD Method: update available: 7.2.1 -> v7.3.0`. Apply updates safely with `wisehub collection update "<name>"` (preview by default; `--apply` backs up changed skill folders and updates `catalog.json` `sourceVersion`).
- **Project profiles** — `profile list/show/match/create` define reusable project archetypes in `profiles/<name>.json`, match them against a project's detected tags, and capture new profiles from a project (preview by default). Project-scoped commands (`project detect/apply/report`) read and write `.wise/profile.json`; `project apply --install` also installs profile setups through the managed setup-install flow.
- **Skill evaluation** - `eval` scores hub skills with a deterministic offline rubric (metadata, structure, documentation, safety, clarity; 0-100 score and A-F grade; optional `--min-score` gate) and supports opt-in model review via `--model` (OpenAI-compatible endpoint from `WISE_SKILL_HUB_EVAL_ENDPOINT`), behavioral scenarios via `--scenarios`, and multi-model comparison (`--model m1,m2`).
- **Environment snapshots** — `env snapshot` captures a secret-free snapshot of harnesses, active skills/agents/MCP names, and hub inventory; `env compare` diffs snapshots or compares one to the current machine.
- **Registry + encyclopedia** — `registry index` prints a machine-readable catalog enriched with optional hub-root `catalog.json` metadata (`owner`, `team`, `collection`, `source`, `sourceVersion`, `status`, `tags`, `notes`, `changelog`, `replacement`, `reviewedBy`, `updatedAt`) and computed trust badges (doctor, security scan, eval, deps, lock). Items are grouped by `collection` (or `source` repo URL) in the dashboard with clickable GitHub/source links and collection/source filters. `registry serve` exposes the portal, a filterable `/dashboard` with clickable trust badges that open plain-language detail dialogs and collection update badges/buttons on collection group headers, and a JSON API on `127.0.0.1` (`/api/v1/catalog`, `/api/v1/search`, `/api/v1/items/<type>/<name>`, `/api/v1/issues`, `/api/v1/updates`, `/api/v1/audit`); `registry audit` prints the local publish audit log; setting `WISE_SKILL_HUB_REGISTRY_TOKEN` enables token-authenticated setup/profile publishing (`POST /api/v1/publish/setup|profile`). Contributions use Git PRs + `registry gate` in CI, or the optional local JSON approval queue (`registry submit`, `registry queue list|show|approve|reject`). For intranet hosting, `registry serve --trusted-proxy` adds reverse-proxy SSO with group→role mapping, optional local JWKS/JWT verification, per-user rate limits, and authorized queue HTTP endpoints (no app accounts, passwords, or database).
- **History, Ed25519 signing & opt-in stats** — `registry history` combines local Git commits/tags, snapshots, `hub.lock.json`, and catalog metadata with breaking-change warnings; `registry keygen|sign|trust-key|verify-signature` sign and verify `hub.lock.json` + a deterministic catalog summary into `hub.signatures.json` with Ed25519 (trusted local keys only); `hub pull --verify-signature` refuses to sync on failure. Opt-in local-only `stats.jsonl` counters (`registry stats`) record command use/errors and install counts with no network and no PII.
- **Web catalog** — `site` generates a self-contained static HTML catalog; `serve` hosts it locally on `127.0.0.1`.
- **Agent skill** — `wisehub skill install` puts the skill that ships with wisehub into your hub, so your coding agent can run wisehub for you (preview by default; backup + journal, then sync).
- **Named machines, one hub repo** — `wisehub machine save "Windows 1"` remembers a computer by writing a secret-free state file (`machines/<name>.json`: skill/agent/MCP/setup names, counts, content hashes) into the hub; `wisehub machine list` shows every computer that saved its state (`*` marks this one).
- **Machine push** — `wisehub machine push "Windows 1" [--apply]` saves this machine's named state (and optionally its hub content plus a generated setup) into your GitHub hub repo, so every other machine is ready after a pull; works with a git-backed hub (in place) or a legacy `~/.agents` hub (managed clone under `~/.wise-skill-hub/repos/`). Preview by default.
- **Machine pull** — `wisehub machine pull [--apply]` on the new computer: updates the hub repository (`git pull --ff-only` in a git-backed hub, otherwise the managed clone from `--repo` / `machine.repo`), compares with another saved machine (default: the most recent other) and lists what to **install here**, **update**, what is **only here** (share it), what **differs** (needs a decision), plus agents/MCP/setups/harness differences and Windows/macOS/Linux notes — symmetric, run it on either side. `--apply` installs missing and newer skills from the repo with backups (`wisehub backup undo`), never deletes anything, then runs `wisehub sync`. On the default `~/.agents` hub it also brings what the other machine has and this one lacks — agents, MCP server definitions, setups and the repository's `catalog.json` entries (accepted findings included): created, never overwritten. `wisehub setup install <name>` then puts the agents and MCP servers into the tools. `--target`, `--json`, `--allow-insecure`.
- **Safe incoming content** — incoming skills, agents, MCP server definitions and setups are security-scanned before `machine sync --apply` / `machine pull --apply` copies them: a high-severity finding blocks the item unless `--allow-insecure`; medium/low findings are warnings. The report also lists the env variables (`${VAR}`) the MCP definitions need that are not set on this machine — names only — and honours `machine.exclude` in the user config for skills that intentionally stay machine-specific.
- **`wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]`** — capture the MCP servers configured on *this* machine (Claude Code `~/.claude.json`, Cursor `~/.cursor/mcp.json`, Codex `~/.codex/config.toml`) into hub `mcp/<name>.json` definitions you can commit. Preview by default; `--apply` writes atomically, backs up overwritten files and journals one `mcp export` record for `backup undo`. **Secret-safe by construction:** every `env`/`headers` value, secret-like argument and URL credential becomes a `${VAR}` placeholder (matched against this machine's environment when possible, otherwise derived from the key, e.g. `apiKey` → `${API_KEY}`); the preview lists the variables each machine must set, **names only**.
- **Safe by default** — preview before apply, timestamped backups, drift protection, protected names, local symlink protection, and deterministic offline behavior.

## Supported harnesses

| Harness | Skills | Agents | MCP | Hooks |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown (`~/.claude/agents`) | JSON (`~/.claude.json`) | `hooks` (`~/.claude/settings.json`) |
| opencode | ✓ | Markdown (`~/.config/opencode/agent`) | — | `plugins` (metadata only) |
| pi | ✓ | — | — | `extensions` (metadata only) |
| Codex | ✓ | TOML (`~/.codex/agents`) | TOML (`~/.codex/config.toml`) | `hooks` (`~/.codex/hooks.json`) |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) | `hooks` (`~/.cursor/hooks.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

Skill links use junctions on Windows (no administrator privileges required) and symlinks on macOS/Linux. Custom harnesses can be added in `~/.wise-skill-hub/config.json` with an `id`, `skillsDir`, and optional `agentsDir`/`mcp`. Harness definitions also carry a `hooks` capability descriptor (`claude`/`codex`/`cursor`: `hooks`, `opencode`: `plugins`, `pi`: `extensions`, `copilot`: `none`; custom harnesses default to `unknown` or a config `hooks` override) exposed by `harnesses --json`. Managed hook writing is supported for `claude`, `codex`, and `cursor`; other harnesses report `hooks-unsupported`.

## Commands

| Command | Description |
|---|---|
| `wisehub init [hub-url] [--dir dir] [--harnesses a,b] [--lang tr\|en] [--yes] [--dry-run] [--json]` | Onboarding: clones the company hub or adopts the personal hub; shows the plan, writes config and syncs after approval (`--dry-run` previews without cloning or writing; `--json` structured result) |
| `wisehub report [--md file] [--json]` | Inventory matrix plus drift, orphan, and broken-link findings (`--json`: rows + findings) |
| `wisehub doctor [--strict] [--spec] [--json]` | Static, read-only hub health report (skills, agents, MCP, hooks, setups; score/grade; machine compatibility listed separately, not scored; `--spec` adds Agent Skills lint) |
| `wisehub usage [--since <days>] [--harness <id>] [--json]` | Which hub skills were used in recent local agent sessions (Claude Code transcripts, read-only; most-used ranking, unused skills) |
| `wisehub context [--collisions] [--fitness] [--json]` | Context budget report: description chars/≈tokens per harness and collection, Agent Skills limits, `contextBudgetTokens`; `--collisions` near-duplicate descriptions; `--fitness` per-skill score |
| `wisehub mcp list [--json]` | List hub MCP definitions (env variable names only; values never shown; URLs redacted) |
| `wisehub mcp doctor [--live] [--timeout <ms>] [--json]` | MCP health report (hub definitions + enabled harness configs; offline; `--live` probes statically healthy servers; secret-safe) |
| `wisehub mcp test <name> [--live] [--timeout <ms>] [--json]` | Test one hub MCP server (default static; `--live` runs `initialize` + `tools/list`; secret-safe) |
| `wisehub mcp remove <name> [--harness <id>] [--apply] [--json] [--remove-hub-definition]` | Remove a hub MCP server from harness configs when the installed entry still equals the hub definition (preview by default; `--apply` backs up, writes atomically, journals; modified entries are skipped) |
| `wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]` | Capture this machine's MCP servers (Claude Code, Cursor, Codex configs) as secret-free hub `mcp/<name>.json` definitions — every env/header value, secret-like argument and URL credential becomes a `${VAR}` placeholder (preview by default; `--apply` writes, backs up + journals; `--overwrite` replaces a differing definition) |
| `wisehub hooks list [--json]` | List hub hook definitions (`hooks/*.json`) |
| `wisehub hooks status [--harness <id>] [--json]` | Show hook installation status per harness (read-only) |
| `wisehub hooks install [name...] [--harness <id>] [--apply] [--allow-relative] [--json]` | Install hub hooks into Claude/Codex/Cursor configs (default preview; `--apply` verifies the hub signature, backs up and writes; relative commands need `--allow-relative`) |
| `wisehub hooks remove [name...] [--harness <id>] [--apply] [--json]` | Remove hub-managed hooks (default preview; `--apply` backs up and writes) |
| `wisehub security scan [--strict] [--json]` | Static heuristic risk scan of hub content (skills, agents, MCP and hook definitions); secret-safe, offline; findings are not a security guarantee |
| `wisehub security accept <skill> [--code <code>] [--by <name>] [--apply] [--json]` | Mark a skill's current high/medium findings as accepted in `catalog.json` (preview by default; accepted findings are listed but do not block; says so when the codes are already accepted) |
| `wisehub snapshot create [label] [--json]` | Create a local snapshot of hub content (manifest + content under `~/.wise-skill-hub/snapshots/<id>/`) |
| `wisehub snapshot list [--json]` | List local snapshots (newest first) |
| `wisehub snapshot show <id> [--json]` | Show a snapshot manifest and summary |
| `wisehub snapshot diff [<id>] [--json]` | Diff a snapshot (default: latest) against the current hub |
| `wisehub snapshot verify <id> [--json]` | Verify snapshot content against its manifest (SHA-256, size, presence) |
| `wisehub snapshot restore <id> [--apply] [--json]` | Restore the hub from a snapshot (default preview; `--apply` backs up differing files and writes) |
| `wisehub snapshot prune --keep <n> [--apply] [--json]` | Keep the newest `<n>` snapshots and delete the older ones (preview by default; `--apply` deletes) |
| `wisehub backup list [--limit <n>] [--json]` | List backup folders and the most recent journaled operations |
| `wisehub backup undo [--id <id>] [--apply] [--json]` | Undo the latest (or a given) journaled operation from its backup (preview by default; `--apply` restores) |
| `wisehub backup prune [--keep-days <n>] [--apply] [--json]` | Delete backup folders older than N days (default 14; preview by default) |
| `wisehub machine save [name] [--json]` | Remember this computer: write its secret-free state (`machines/<slug>.json`) into the hub and store it as this machine's identity |
| `wisehub machine list [--json]` | List saved machine states (newest first; `*` marks this machine) |
| `wisehub machine compare [target] [--all] [--check-upstream] [--json] [--md <file>]` | Compare this machine with another saved machine (default: most recent other): to install / update / only here / differs / newer here, agents, MCP, setups, harness, OS notes, excluded skills, missing env names, security findings of incoming skills — symmetric |
| `wisehub machine sync [target] [--force] [--allow-insecure] [--apply] [--json]` | Install missing / update older skills from the shared hub repo (preview by default; `--apply` backs up, never deletes, security-scans incoming content — a `high` finding blocks it unless `--allow-insecure`; on a default hub it also brings the agents, MCP servers, setups and catalog entries missing here; then runs sync) |
| `wisehub machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]` | Save this machine's state (optionally hub content + a setup) into the hub repository and push (preview by default; `--apply` commits and pushes; in-place git-backed hub or managed clone for a legacy `~/.agents` hub) |
| `wisehub machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]` | Bring this machine up to date: update the hub repo (`git pull --ff-only` / managed clone), compare with another machine, list missing env + security findings; `--apply` runs the sync (skills, and on a default hub also the rest of the hub) |
| `wisehub check [--json] [--strict] [--hook] [--if-stale <hours>]` | Update report (GitHub skill commits, catalog collection releases/tags vs local versions, npm tool versions, and whether the `wisehub` CLI itself is outdated — one `npm view` call); `--strict` exits 1 on outdated/errors; `--hook` prints one line only when updates exist; `--if-stale` serves a cached report younger than N hours |
| `wisehub collection update <name> [--apply] [--json] [--add-new] [--accept-moved-tag]` | Preview/apply a catalog collection update from its GitHub tag archive (preview default; `--apply` validates targets, backs up, journals, writes atomically with rollback; `--add-new` also adds archive skills missing locally; moved tags refused unless accepted). Variants: `update --all [--fail-fast]` (every outdated collection), `update --restore [--backup-dir <dir>]` (undo the latest update) |
| `wisehub collection add <owner/repo> [--name <collection>] [--path <prefix>] [--apply] [--json]` | Register a new collection from a GitHub repo archive (preview lists skills to add + draft `catalog.json` entries; `--apply` backs up, journals and writes) |
| `wisehub sync [--dry-run] [--json] [--verbose] [--set <name>\|none] [--save] [--adopt <harness>/<name>] [--prune-redundant] [--apply]` | Hub → enabled harness synchronization (links, copy→link conversion, moves, dead-link cleanup); `--set` installs only a skill set, `--adopt` takes a drifted harness copy as the hub version, `--prune-redundant` removes links redundant in canonical harnesses (both need `--apply`) |
| `wisehub skill-set list [--json]` | List skill sets defined in `hub.json` / user config |
| `wisehub skill-set show <name> [--json]` | Show which hub skills a set selects |
| `wisehub skill install [--apply] [--json]` | Install the agent skill that ships with wisehub into the hub (preview by default; `--apply` writes, backs up an older copy, then syncs) |
| `wisehub apply [--update <id>] [--json] [name...]` | Applies approved updates (hub backup, skills CLI update on legacy root, configured update command with `--update <id>`, automatic sync; `--json` structured result) |
| `wisehub export-hub [file] [--json]` | Export hub + lockfile as `tar.gz` with an integrity manifest (`.wisehub-manifest.json`) |
| `wisehub import-hub <file> [--apply] [--no-verify] [--json]` | Compare an archive against the hub, verifying its integrity manifest (default read-only report; `--apply` backs up and writes; symlinks refused) |
| `wisehub marketplace [--format claude\|agent-plugins\|all] [--out <dir>] [--apply] [--json]` | Export each hub setup as a plugin (skills, agents, MCP with `${VAR}` placeholders intact) plus a `.claude-plugin/marketplace.json` listing (Claude Code; also read by Codex) or portable Agent Plugins packages (preview by default; `--apply` backs up and journals) |
| `wisehub harnesses [--json]` | Harness table: built-ins and custom, enabled/detected state, capabilities (`--json` for machine-readable output) |
| `wisehub config` | Print the effective (merged) configuration as JSON |
| `wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]` | `git pull --ff-only` in the company hub, optional Ed25519 verification of `hub.signatures.json` (no sync on failure), then sync |
| `wisehub setup list [--refresh] [--source name]` | List setups in the hub and configured sources (`--refresh` updates sources via git) |
| `wisehub setup show <name>` | Setup content and installation plan preview (read-only, offline) |
| `wisehub setup install <name> [--apply] [--locked]` | Install a setup (default: preview; `--apply` writes with backup, lockfile, and sync; `--locked` requires exact `hub.lock.json` match) |
| `wisehub setup uninstall <name> [--apply] [--json]` | Remove a hub setup (skills, agents, MCP) from the harnesses when entries still equal the hub definition (preview by default; `--apply` backs up, writes atomically, journals) |
| `wisehub setup publish <file> [--apply]` | Validate a setup file and publish it to the hub as `setups/<name>.json` (preview by default; `--apply` writes; static security scan blocks high/medium findings) |
| `wisehub scan [dir] [--json]` | Scan a project directory and recommend setups by technology (read-only, offline) |
| `wisehub site [--out dir]` | Generate a single-file static HTML web catalog from hub content |
| `wisehub serve [--port port]` | Serve the catalog locally on `127.0.0.1` (read-only; default port 4173) |
| `wisehub version [--json]` | Print CLI version and check `hub.json` `minCliVersion` compatibility (strict `X.Y.Z`; incompatible/invalid exits 1) |
| `wisehub deps list [--json]` | List skill dependency declarations (`skills/<name>/deps.json`; valid and invalid) |
| `wisehub deps check [--strict] [--json]` | Check hub skill/agent/MCP refs, cycles, PATH commands, and env variable names (`--strict` fails on warnings; values never printed) |
| `wisehub deps tree <skill> [--json]` | Show transitive dependencies for a skill (missing, cycles, or invalid files exit 1) |
| `wisehub profile list [--json]` | List project profiles in `profiles/*.json` (valid and invalid) |
| `wisehub profile show <name> [--json]` | Show one profile and any missing hub references |
| `wisehub profile match [dir] [--json]` | Match a project's detected technology tags against hub profiles |
| `wisehub profile create <name> [dir] [--apply] [--json]` | Capture a profile from a project (default preview; `--apply` writes with backup) |
| `wisehub eval [skill...] [--min-score <n>] [--model <name[,name...]>] [--scenarios] [--json]` | Static skill quality rubric (score and grade; `--min-score` exits 1 when any skill is below; optional opt-in model review, behavioral scenarios, and multi-model comparison) |
| `wisehub registry index [--json]` | Print the machine-readable registry catalog (read-only) |
| `wisehub registry serve [--port <port>] [--bind <addr>] [--trusted-proxy] [--trusted-proxies <cidrs>] [--roles-file <file>] [--jwks-file <file>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>] [--allowed-hosts <hosts>] [--audit-actor]` | Serve the catalog portal, `/dashboard`, `/machines`, and registry API (default `127.0.0.1:4180`; token-gated localhost publishing when `WISE_SKILL_HUB_REGISTRY_TOKEN` is set, or reverse-proxy SSO/roles/JWKS/rate-limit mode behind `--trusted-proxy`; `--allowed-hosts` accepts extra host names on loopback binds, `--audit-actor` records the authenticated user on audit rows) |
| `wisehub registry audit [--limit <n>] [--verify] [--json]` | Print the local registry publish/queue audit log (read-only; default 50, max 200 entries); `--verify` checks the log's hash chain and exits 1 on a broken link |
| `wisehub registry gate [--min-score <n>] [--strict] [--json]` | CI gate: catalog metadata, doctor, security scan, eval threshold, deps, and `hub.lock.json` (read-only; exit 1 on failures) |
| `wisehub registry submit <file> [--type setup\|profile] [--note <text>] [--by <name>] [--apply] [--json]` | Validate/security-scan a setup or profile submission and queue it as pending (default preview; `--apply` writes) |
| `wisehub registry queue list [--status pending\|approved\|rejected] [--limit <n>] [--json]` | List queued submissions (read-only) |
| `wisehub registry queue show <id> [--json]` | Show one queued submission including payload (read-only) |
| `wisehub registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]` | Revalidate/scan and write an approved submission into the hub (default preview; `--apply` backs up + writes) |
| `wisehub registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]` | Reject a pending submission with a required reason (default preview; `--apply` writes) |
| `wisehub registry queue prune [--status approved\|rejected] [--older-than <days>] [--apply] [--json]` | Remove decided submissions older than N days (default 30; preview by default; `--apply` writes atomically with backup, journal and audit row) |
| `wisehub registry history <item> [--limit <n>] [--json]` | Show Git/snapshot/lock/metadata history for a catalog item with breaking-change warnings (read-only; limit 1-100, default 20) |
| `wisehub registry keygen [--json]` | Generate a local Ed25519 signing keypair (`~/.wise-skill-hub/keys/`) and trust its public key locally (refuses overwrite; private key never printed) |
| `wisehub registry sign [--apply] [--json]` | Sign `hub.lock.json` and the deterministic catalog summary into `<hubRoot>/hub.signatures.json` (default preview; `--apply` writes with backup) |
| `wisehub registry trust-key <file> [--apply] [--json]` | Add an Ed25519 public key file to `~/.wise-skill-hub/trusted-keys.json` (default preview; `--apply` writes with backup) |
| `wisehub registry verify-signature [--key <file>] [--json]` | Verify `hub.signatures.json` against local trusted keys or an explicit public-key file (read-only) |
| `wisehub registry stats [--json]` | Show opt-in local usage/install counters from `~/.wise-skill-hub/stats.jsonl` (read-only) |
| `wisehub lock [--apply] [--json]` | Create/update `hub.lock.json` with skill versions and content hashes (default preview; `--apply` writes) |
| `wisehub outdated [--upstream] [--json]` | Compare current hub skills against `hub.lock.json` (exit 1 on drift); `--upstream` adds opt-in GitHub skill, catalog collection release, and npm tool checks |
| `wisehub env snapshot [--json] [--out <file>]` | Capture a secret-free AI harness environment snapshot (optionally write to a file) |
| `wisehub env compare <file> [<file2>] [--json]` | Diff two environment snapshots, or one snapshot against the current environment |
| `wisehub project detect [dir] [--json]` | Detect project tags, matching profiles, and the local `.wise/profile.json` |
| `wisehub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]` | Write `.wise/profile.json` from a hub profile (preview by default; `--apply` writes with backup; `--install` also installs profile setups; `--locked` requires exact lock) |
| `wisehub project report [dir] [--json]` | Report project tags, local profile, hub profile (with missing references), and recommended setups |

**Help, version, flags and exit codes:** `wisehub --version` (`-v`) prints the CLI version without reading config or hub; `wisehub <cmd> [<sub>] --help` prints only that command's help lines and executes nothing (`wisehub sync --help` no longer syncs). `--verbose` prints stack traces for unexpected errors. Every command has a flag allow-list: an unknown flag prints `Unknown flag "--x" for command "<cmd>". Run "wisehub <cmd> --help".` and exits **2** without running. Usage errors (unknown command/subcommand, unknown flag, invalid flag value, missing required positional, bare/empty value flag) exit `2`; "command ran and found problems" exits `1`; success and previews exit `0`. Boolean flags accept `=` values (`--apply=false`, `--json=no`, `--flag=1`). Most mutating commands preview by default and write only with `--apply`, back up without overwriting same-day copies, write atomically and journal for `backup undo` (see [Backup and rollback](#backup-and-rollback)).

### Custom update checks

Any external tool can be tracked through the generic `updates` map in the user config or `hub.json`:

```json
{
  "updates": {
    "my-tool": {
      "kind": "npm",
      "pkg": "some-tool",
      "versionFile": "~/.some-tool/version.toml",
      "cmd": "npx some-tool@latest install"
    }
  }
}
```

`check` reads the local version from `versionFile` (any text containing a `version` key in TOML `version = "x.y.z"` or YAML `version: x.y.z` form; falls back to `manifestFile`), compares it with the npm `latest` version, and prints an `apply --update <id>` hint when outdated. `wisehub apply --update <id>` runs the configured `cmd` (only with user approval, like every `apply`).

**Catalog collection updates:** `check [--json]` also groups `catalog.json` entries by GitHub `source` repository (using the collection name as label, e.g. `BMAD Method`). For each source it reads the latest GitHub release (falling back to the highest semver tag), detects the local version from `sourceVersion` metadata or regular skill metadata files (`bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`, `SKILL.md` frontmatter), and reports `outdated` / `current` / `unknown` / `no-release` / `error` without printing raw API errors or secrets. JSON result: `{ lock: { skills, summary }, tools, collections, collectionSummary, noSource, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors } }`. `check` also runs one `npm view wisehub version` call to report whether the CLI itself is outdated (the additive `tools` entry `wisehub-cli`); pass `--if-stale <hours>` to serve the cached report in `~/.wise-skill-hub/check-cache.json` without any network call while it is younger than N hours, `--hook` for a notifier-friendly output (nothing when everything is current, otherwise one short line), and `--strict` to exit 1 on outdated items or errors. Without matching GitHub sources no other network calls are made; `outdated` without `--upstream` stays offline. Every collection source additionally reports `skillsBehind: { count, names }` and per-skill `skillStatuses`, so stale sibling skills stay visible; skill versions are read from `SKILL.md` frontmatter (`version` / `metadata.version`) before `bmod.toml`/`package.json`/… and compared as semver when both sides parse. `check` and `apply` output is translated (en/tr), `apply --json` returns a structured result, and `apply` rejects skill names outside `[A-Za-z0-9._@/-]` and uses `npx -y skills@<version>` when the user config sets `skillsCliVersion`.

**Collection commands:** `collection update <name>` accepts `--all` (every outdated collection, per-collection summary, continues on error unless `--fail-fast`), `--add-new` (archive `**/skills/<name>` folders missing locally become new skill dirs with `status: 'draft'` catalog entries), `--restore [--backup-dir <dir>]` (undoes the latest update) and `--accept-moved-tag`. `collection add <owner/repo> [--name <collection>] [--path <prefix>]` registers a new collection from a GitHub repo archive (preview lists the skills to add and the draft `catalog.json` entries; `--apply` backs up, journals and writes, creating `catalog.json` when absent). `collection update --apply` validates every write target during planning (`blocked` skills are reported with the offending path and exit 1), backs up under `~/wise-skill-hub-backup-<date>/collections/<owner-repo>/<skill>/` without overwriting an earlier same-day backup, writes every file atomically, rolls a skill back from its fresh backup when any write fails, updates `catalog.json` atomically only for skills that actually changed, and appends one `collection update` record to the day's journal. The tag's commit SHA (`GITHUB_TOKEN` honoured, never printed) is recorded in `~/.wise-skill-hub/collection-pins.json`; a tag that later resolves to a different SHA refuses `--apply` with `tag-moved` unless `--accept-moved-tag` is given. Skills missing from the archive carry `staleness: 'not-in-archive'` plus up to three `suggestions`. GitHub REST checks use an 8 s timeout, at most 4 parallel requests, a `User-Agent` header and only `https://github.com/…`, `git@github.com:…` or `ssh://git@github.com/…` sources. `/dashboard` loads its HTML offline and the browser auto-calls `/api/v1/updates` to populate the **Collection updates** badge and collection group headers (a Recheck button calls it again).

**Safe apply:** `wisehub collection update "<name>" [--apply] [--json]` resolves a collection by name or `owner/repo`, reads its latest Atom tag, downloads the GitHub tag archive (25 MB compressed / 120 MB uncompressed limit), matches local skills by folder name under `skills/` in the archive, and shows a preview (added/changed/unchanged/local-only file counts). Nothing is written without `--apply`; then changed skills are backed up under `~/wise-skill-hub-backup-<date>/collections/<owner-repo>/<skill>/`, changed/added files are written (local-only files are kept, no deletions), symlinked/protected targets are skipped, and `catalog.json` `sourceVersion` is updated for changed skills. If no skill files differ (e.g. CLI stub `Agent Browser`), `sourceVersion` stays unchanged and `no-file-changes` is reported; such tools need their own CLI update.

## Configuration

Two layers are merged; CLI flags always take precedence:

1. **User config:** `~/.wise-skill-hub/config.json` — `hub.root`, `hub.remote`/`branch`, `harnesses`, `protected`, `updates`, `lang`, `machine`.
2. **Company hub config:** `<hubRoot>/hub.json` — `defaultSetups`, `protected`, `updates`, `lang`, `setupSources`.

Precedence: CLI flag > user config > `<hubRoot>/hub.json` > built-in defaults. `protected` is merged as a union; `updates` merge per key (user wins); `harnesses` are defined in user config and merge per field against built-in adapter defaults. `wisehub config` prints the effective result. Invalid JSON or an unsupported `lang` fails with a clear error and exit code 1 — never silently.

**Language:** with a user config the default is English (`lang: "en"`); set `"lang": "tr"` for Turkish. In legacy no-config mode the default follows the system locale (`LC_ALL` → `LC_MESSAGES` → `LANG` → `Intl` locale: Turkish locales get `tr`, everything else `en`); an explicit `lang` in user config or `hub.json` always wins. Every command — including `report`, `sync`, `check`, `apply`, `import-hub`, `export-hub` and `marketplace` — as well as `--help` and usage errors is localized in English and Turkish. User config also accepts `sets` / `activeSet` (skill sets, see [Sync options](#sync-options-skill-sets-drift-adoption-canonical-mode)) and per-harness `canonical` overrides; invalid types fail with `ECONFIG`. `machine: { name, repo, branch, exclude }` (see [Machines](#machines-pair-devices)) is user-config only — `hub.json` cannot set it; `exclude` must be an array of valid skill names.

**Legacy compatibility:** when `~/.wise-skill-hub/config.json` does not exist, the CLI runs in legacy mode: hub root `~/.agents`, `claude`/`opencode`/`pi` enabled, `protected = {aso, ego-browser}`, `lang` from the system locale (`tr` on Turkish systems, otherwise `en`), skill updates via the skills CLI; no custom `updates` are configured by default.

### Example user config

```json
{
  "version": 1,
  "hub": {
    "root": "~/.wise-skill-hub/hub",
    "remote": "git@github.com:acme/ai-hub.git",
    "branch": "main"
  },
  "harnesses": {
    "claude": { "enabled": true },
    "cursor": { "enabled": false }
  },
  "protected": ["aso", "ego-browser"],
  "lang": "en",
  "setupSources": [
    { "name": "public", "url": "https://github.com/acme/public-setups.git", "branch": "main" }
  ]
}
```

## Company onboarding

```bash
npx -y github:canozturk88/wisehub init <hub-url>
wisehub hub pull
```

`init` clones the company hub to `~/.wise-skill-hub/hub`, writes the user config, shows the plan (detected harnesses, skill/agent links, default setups) and syncs after approval (`--yes` for non-interactive use). When you decline, the config it wrote and a hub directory it cloned are removed again. An existing personal hub at `~/.agents` is never modified, and an existing config is never overwritten. `init --dry-run` prints the plan (mode, hub dir, config path, detected harnesses) without cloning or writing anything; `init --json` returns the structured plan/result instead of the human table (it still prompts unless `--yes` is given).

If the company hub contains a `hub.json` with `defaultSetups`, those setups are included in the preview and installed after approval (skill links, agents, MCP definitions). Missing setup names are reported as warnings and do not change the exit code. Nothing is linked or installed without approval; only the hub clone and the user config are created before the prompt and rolled back when you decline — use `--dry-run` for a preview that writes nothing at all.

### Hub repository layout

```text
<company-hub>/
├── hub.json                   # company defaults: defaultSetups, protected, updates, lang, setupSources
├── .skill-lock.json           # skills CLI lockfile
├── skills/<name>/SKILL.md     # hub skills
├── agents/<name>.md           # canonical agent definitions (Markdown frontmatter + prompt)
├── mcp/<name>.json            # harness-independent MCP server definitions
├── profiles/<name>.json       # project profiles (tags + recommended setups/skills/agents/MCP)
├── setups/<name>.json         # recommended setups
├── machines/<slug>.json       # saved machine states (`wisehub machine save`; names/counts/hashes only, secret-free)
└── hub.lock.json              # optional deterministic lockfile (skill versions + content hashes)
```

## Setups (recommendations)

A setup is a named recommendation package that installs skills, agents, and MCP servers from the hub (or from a configured source) under one name.

```json
{
  "name": "postgres",
  "description": "pgbot MCP + skill for Postgres development",
  "recommendedBy": "ali",
  "tags": ["postgres", "sql"],
  "skills": ["pgbot"],
  "agents": [],
  "mcp": ["pgbot"]
}
```

- **Names:** `[a-z0-9][a-z0-9._-]*`; `..`, `/`, and absolute paths are rejected. `name` must match the file name.
- **Item references:** `skills`/`agents`/`mcp` point to `skills/<name>/`, `agents/<name>.md`, and `mcp/<name>.json` in the hub. If the same item exists in a `setupSources` source, the source content is preferred and copied into the hub during install.
- **Tags:** normalized to lowercase; `scan` recommendations match on these tags.

```bash
wisehub setup list                      # hub + cached sources (offline)
wisehub setup list --refresh            # clone/pull sources via git (the only networked setup command)
wisehub setup list --source <name>      # filter to one source
wisehub setup show postgres             # content + install preview
wisehub setup install postgres          # preview only — nothing is written
wisehub setup install postgres --apply  # apply: write skill/agent/MCP, backup, lockfile, sync
wisehub setup install postgres --locked --apply  # apply only if resulting hub matches hub.lock.json
wisehub setup publish ./postgres.json   # publish to hub as setups/postgres.json
```

### Installation semantics

- **Preview by default:** `setup install <name>` prints the plan and exits 0. Files are written only with `--apply`.
- **`setup uninstall <name> [--apply] [--json]`** removes a hub setup from the harnesses: skills only when their `.skill-lock.json` entry is `source: "setup:<name>"` and its `sha256` still matches the current content, agents/MCP entries only when they are identical to the hub definition (MCP after `${VAR}` expansion; an unset variable → `harness-mcp-skip-env`); modified or foreign entries are skipped and reported, and the hub catalog files (`mcp/`, `agents/`, `setups/`) stay. Preview by default; `--apply` backs up once per file, writes atomically, journals for `backup undo`, then runs `sync` to clean up dead links. Setups whose lock entries predate `sha256` are reported as `skip-unknown-content` (there is no `--force`).
- **`setup publish <file> [--apply]`** previews by default (target path, create/overwrite, field diff) and runs the static security scan (high/medium findings → `security-blocked`, exit 1); `--apply` backs up, writes atomically and journals.
- **`--apply`:** installs missing items, skips identical content, backs up differing hub items under `~/wise-skill-hub-backup-<date>/` before overwriting (an existing harness MCP config is backed up once per file before its first write, never overwriting a same-day backup), writes atomically, journals the apply for `backup undo`, and never touches protected names or local symlinks. Symlinks nested inside a source skill are not copied (the plan warns `source-symlink`). An automatic `sync` runs at the end.
- **Errors:** an MCP definition with a missing `${VAR}` environment variable is not written (`env-missing`, exit 1); a corrupt harness MCP config (JSON or TOML) is never overwritten (`mcp-config-invalid`, exit 1); missing or invalid items are reported (`item-missing` / `item-invalid`).
- **Codex MCP (TOML):** `codex` receives `[mcp_servers.<name>]` tables in `~/.codex/config.toml` (stdio: `command`, `args`, `env`; HTTP: `url`, `http_headers`). Unrelated config and comments are preserved; an existing `[mcp_servers.<name>]` table is merged **in place** — keys you added yourself (`enabled`, `startup_timeout_sec`, …) and the comments before the table header are kept and only the hub-owned keys change (comments inside the table body are not kept; when the hub switches transport, the other transport's keys are dropped; a key-order-only difference is not a change and takes no backup); inline/dotted `mcp_servers` definitions and malformed TOML are refused (`mcp-config-invalid`) instead of rewritten; differing configs are backed up before update. Non-string `env`/`headers` values are rejected instead of being written as TOML integers/booleans Codex cannot load.
- **Lockfile:** skills copied into or overwritten in the hub from a setup are recorded in `.skill-lock.json` with `source: "setup:<name>"` and `sourceType: "setup"`. `check` skips these entries for upstream checks.
- **`--locked`:** requires a valid `hub.lock.json` and simulates the resulting hub (including planned setup skill copies/overwrites) against the lock. Any missing/invalid lock or `lock-mismatch` (`unlocked` added, `missing` removed, `changed` version/hash) prints failure actions, refuses all writes (preview and `--apply` exit `1`), and does not run sync. A matching source skill may restore a drifted hub skill back to its locked content; anything else must match the lock exactly. After a locked apply, `outdated` drift is re-verified.

### Sources (`setupSources`)

The hub is always the first source. Additional Git sources are declared via `setupSources` in `~/.wise-skill-hub/config.json` or `<hubRoot>/hub.json`:

```json
{
  "setupSources": [
    { "name": "public", "url": "https://github.com/acme/public-setups.git", "branch": "main" }
  ]
}
```

Sources are cached under `~/.wise-skill-hub/sources/<name>/` and use the same layout (`setups/`, `skills/`, `agents/`, `mcp/`). Only `setup list --refresh` clones or pulls; `list`, `show`, `install`, `publish`, and `scan` read the cache and emit a warning line for uncached sources without failing. On name collisions the hub (or the earlier source) wins. Qualified names (`source:setup`) are supported. After `publish`, committing and opening a pull request is left to the user (a `git -C <hubRoot> add setups/<file>` hint is printed).

### Example: pgbot

Vendoring [pgbot](https://github.com/pgrundev/pgbot) — an MCP server and skill for Postgres intelligence — into a hub:

`mcp/pgbot.json`:

```json
{
  "command": "npx",
  "args": ["-y", "@pgbot/cli", "mcp"],
  "env": { "DATABASE_URL": "${DATABASE_URL}" },
  "sourceUrl": "https://github.com/pgrundev/pgbot"
}
```

`skills/pgbot/SKILL.md`: pgbot's skill content is added to the hub via pull request.

`setups/postgres.json`:

```json
{
  "name": "postgres",
  "description": "Postgres MCP + skill (pgbot)",
  "recommendedBy": "ali",
  "tags": ["postgres", "sql"],
  "skills": ["pgbot"],
  "agents": [],
  "mcp": ["pgbot"]
}
```

If `DATABASE_URL` is not set, `setup install postgres --apply` does not write the MCP config and exits with code 1 reporting `env-missing`. `scan` recommends this setup for projects that use Postgres.

## Project scanning (`scan`)

```bash
wisehub scan                 # current directory
wisehub scan ./app           # specific directory
wisehub scan --json          # machine-readable output
```

`scan` inspects only file-name and manifest signals (`package.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `docker-compose.yml`, etc.). It never reads `.env*` files and performs no network access. Detected tags — `node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql` — are intersected with setup `tags`; matches are ranked by score.

Sample output:

```text
Detected: postgres, sql
Recommended setups:
  postgres [hub] — matched: postgres, sql (score: 2) — by: ali
    skills: pgbot
    mcp: pgbot
    install: wisehub setup install postgres
```

`--json` contract:

```json
{
  "detectedTags": ["postgres", "sql"],
  "recommendations": [
    {
      "name": "postgres",
      "source": "hub",
      "recommendedBy": "ali",
      "matchedTags": ["postgres", "sql"],
      "score": 2,
      "skills": ["pgbot"],
      "agents": [],
      "mcp": ["pgbot"],
      "description": "Postgres MCP + skill (pgbot)"
    }
  ]
}
```

## Health check (`doctor`)

```bash
wisehub doctor              # human-readable report
wisehub doctor --strict     # warnings also exit 1
wisehub doctor --json       # machine-readable report
wisehub doctor --spec        # + Agent Skills spec lint (info issues)
wisehub harnesses --json    # machine-readable harness matrix
```

`doctor` is a static, read-only, offline audit of the hub (`skills/`, `agents/`, `mcp/`, `hooks/`, `setups/`) and config–harness compatibility. It never writes files, never accesses the network, and never reads `.env*` files; symlinked hub entries are skipped. **The score reflects hub content only**: findings that depend on the machine (which harnesses are enabled here) are listed separately and do not affect the score.

Checks:

- **Skills:** missing `SKILL.md`, invalid frontmatter (multi-line YAML, quoted, folded/literal blocks are parsed tolerantly), missing/empty `name` or `description`, name ≠ folder, broken relative references (fenced code blocks, placeholder targets, table-row code spans, example lines such as `e.g.`, and `...`/trailing-slash tokens are ignored), duplicate skill content, empty body, and unreferenced files (`info`).
- **Agents:** invalid agent file, name ≠ file name.
- **MCP:** invalid MCP definition.
- **Setups:** invalid setup file, missing referenced skill/agent/MCP, empty `description` or `recommendedBy`, no tags.
- **Hooks:** a hook definition whose `command` references a relative, working-directory-dependent path (e.g. `node guard.js`) → `hook.relative-command` (warn).
- **Machine compatibility (not scored):** no enabled harness, agents defined without an enabled harness supporting agents, MCP defined without an enabled harness supporting MCP config (JSON or Codex TOML). These depend on the current machine, so they are shown in a separate "Machine compatibility" block (`machine: { compatible, issues }` in JSON) and do not affect the score, grade, `--strict`, the dashboard badge or `registry gate`.
- **`--spec` (Agent Skills lint, info issues):** name 1–64 chars of lowercase letters/digits/hyphens (no leading/trailing/consecutive hyphens), description ≤ 1024 chars, `compatibility` ≤ 500, unknown top-level frontmatter fields, and a hint to move a top-level `version` under `metadata` (the spec's `metadata.version`).

Scoring is deterministic: `score = max(0, 100 - 10×errors - 3×warnings - min(infos, 5))`; grade `A ≥ 90`, `B ≥ 80`, `C ≥ 70`, `D ≥ 60`, otherwise `F`. Informational findings (such as unused files) are capped at 5 points so large reference bundles do not collapse the score, and broken-reference warnings are capped at 3 per skill (further ones are reported as info). Link checks skip percent-decoded, `ftp:`/`file:`/`www.` and reference-style targets, handle destinations with parentheses, strip code fence-length-aware and ignore YAML inline comments (`name: foo # comment`).

Exit codes: `1` when there is at least one error, or with `--strict` at least one warning; otherwise `0`. Info issues never fail.

`doctor --json` prints only JSON on stdout with a stable contract:

```json
{
  "score": 82,
  "grade": "B",
  "summary": { "errors": 1, "warnings": 4, "infos": 2, "skills": 12, "agents": 3, "mcp": 2, "setups": 2 },
  "issues": [
    { "severity": "warn", "code": "skill.broken-reference", "scope": "skill", "name": "postgres", "message": "..." }
  ]
}
```

Issue severity is `error`, `warn`, or `info`; codes are stable English identifiers and `message` follows config `lang`. Issues are sorted by severity, scope, name, then code.

`harnesses --json` prints the harness list as a JSON array (`id`, `label`, `enabled`, `detected`, `custom`, `skillsDir`, `agentsDir`, `mcp`); the text table is unchanged without `--json`.

## Context budget (`context`)

```bash
wisehub context                    # description chars / ≈tokens per harness and collection
wisehub context --collisions       # near-duplicate descriptions, same-prefix name hints
wisehub context --fitness          # per-skill fitness 0–100
```

`context` reports what every agent session pays for the hub: description characters and estimated tokens per enabled harness and per collection, the largest descriptions, Agent Skills limit violations (name > 64 chars, description > 1024) and whether the hub exceeds `contextBudgetTokens` (user `config.json` or `hub.json`; default 4000). `--collisions` flags near-duplicate descriptions (Jaccard ≥ 0.35 possible, ≥ 0.6 likely) and same-name-prefix hints; `--fitness` scores each skill 0–100 (eval 40 %, doctor 30 %, freshness 15 %, usage 15 %). `--json` returns the structured report; the command is read-only, offline and always exits 0. Numbers per harness are identical (every enabled harness syncs the whole hub) unless a skill set is active.

## Skill usage (`usage`)

```bash
wisehub usage                  # last 30 days
wisehub usage --since 90 --harness claude --json
```

`usage` reads local Claude Code session transcripts (read-only) and reports which hub skills were triggered through the Skill tool or a slash command, which were only read, a most-used ranking and unused skills. Only skill names, counts, timestamps and hashed session counts are retained; message text, prompts and file paths are never stored or printed. Other harnesses are reported as unsupported; symlinked transcript roots are not read. Exit `0` (usage errors `2`).

## MCP health (`mcp ...`)

```bash
wisehub mcp list                          # hub MCP catalog (env names only)
wisehub mcp doctor                        # static report: hub definitions + harness configs
wisehub mcp test pgbot                    # static check of one hub server
wisehub mcp test pgbot --live --timeout 5000  # live initialize + tools/list probe
wisehub mcp doctor --live --timeout 5000     # probe every statically healthy server
wisehub mcp remove pgbot                     # preview: remove from harness configs
```

- **`mcp list [--json]`** lists hub `mcp/<name>.json` definitions: transport, command or redacted URL, referenced setups, and env variable **names** only. Invalid definitions are omitted (reported by `mcp doctor`). JSON contract: `{ "servers": [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- **`mcp doctor [--json]`** is static, offline, and spawns nothing. It audits hub definitions and enabled harness MCP configs (`claude`/`cursor` JSON, `codex` TOML `~/.codex/config.toml`, custom) with stable issue codes: `mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url` (warn; plain HTTP on loopback is not flagged), `mcp.no-description` (warn), `mcp.unpinned-package` (warn: `npx`/`pnpm dlx`/`bunx` package without an exact version), `mcp.unsupported-transport` (warn: `type: sse`), `mcp.invalid-args`/`mcp.invalid-env`/`mcp.invalid-headers` (malformed harness entries), `harness.mcp-config-invalid`, `harness.mcp-server-invalid`. `${VAR:-default}` counts as set and Cursor's `${env:VAR}` as a normal placeholder. Per-server status is `failed` (any error), `warning` (any warn), or `healthy`; records sort by status, source, name and issues by severity. Exit `1` when any server is `failed`, otherwise `0`. `--live [--timeout <ms>]` additionally probes the statically healthy servers (concurrency 3) and adds a `live` block per server (`{ ok, tools, toolCount, error, message, stderrTail, durationMs }`; never contains secret values). JSON contract: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues, live? }] }` with issues shaped `{ severity, code, message }`.
- **`mcp test <name> [--live] [--timeout <ms>] [--json]`** checks one hub definition with the same rules. Without `--live` it is purely static (`live: null`). With `--live`, and only when the static check has no errors, it expands `${VAR}` placeholders and probes the server: stdio runs `initialize` → `notifications/initialized` → `tools/list` over newline-delimited JSON-RPC; HTTP uses Streamable HTTP (JSON or SSE response, `Mcp-Session-Id`). A failed probe adds the error issue `mcp.live-failed`, sets `live: { ok: false, tools, toolCount, error, message, stderrTail, durationMs }` (machine-readable error `code`, a redacted stderr tail of at most 5 lines) and yields status `failed`; success yields `live: { ok: true, tools: [...] }`. `--timeout` is a positive integer in milliseconds (default `10000`); anything else prints an error and exits `1`. A missing name or unknown subcommand is a usage error (exit `2`); a name that is not a hub definition exits `1`. JSON contract: `{ name, source: "hub", transport, status, issues, live: { ok, tools, toolCount, error, stderrTail, durationMs } | null }`. On Windows the probe spawns the server without a shell (`.cmd` shims validated, unsafe arguments → `unsafe-shell-args`) and tears down the whole process tree, so the server no longer keeps running behind `cmd.exe`.
- **`mcp remove <name> [--harness <id>] [--apply] [--json] [--remove-hub-definition]`** removes a hub MCP server from every enabled harness config (Claude Code, Cursor, Codex TOML, custom) when the installed entry still equals the hub definition; extra user-only keys (`enabled`, `startup_timeout_sec`, …) are allowed and reported (`extraKeys`), any changed hub key → `skip-modified`. Preview by default; `--apply` backs up once per file, writes atomically and journals for `backup undo`; `--remove-hub-definition` also deletes `mcp/<name>.json`.
- **Secret safety:** env values, header values, and server stderr are never printed; env appears by name only, URLs are shown without userinfo/query/fragment, and known sensitive values (length ≥ 3) in probe error messages are masked as `***`. Static commands never open sockets or start processes; only `mcp test --live` starts the configured server or makes HTTP requests.

## Managed hooks (`hooks ...`)

```bash
wisehub hooks list                         # hub hook definitions (hooks/*.json)
wisehub hooks status [--harness claude]    # installed/missing per harness
wisehub hooks install                      # preview: nothing is written
wisehub hooks install guard --apply        # verify signature, back up, write (journaled)
wisehub hooks install guard --apply --allow-relative   # only for commands using relative paths
wisehub hooks remove guard --apply         # remove hub-managed hook entries
```

Hub hook definitions live in `<hubRoot>/hooks/<name>.json`:

```json
{
  "name": "guard",
  "description": "Block destructive shell commands",
  "event": "PreToolUse",
  "matcher": "Bash",
  "command": "node /absolute/path/to/guard.js",
  "timeout": 10,
  "harnesses": ["claude", "codex", "cursor"]
}
```

- `event` is a canonical event (`SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `SubagentStart`, `SubagentStop`, `Stop`, etc.); each adapter maps it to its native name (`cursor` uses camelCase, e.g. `preToolUse`). Optional `matcher`, `timeout` (positive integer seconds, max 3600), and `harnesses` filter are validated; unknown fields are rejected.
- **Writers:** `claude` → `~/.claude/settings.json` (`hooks.<Event>` nested matcher groups), `codex` → `~/.codex/hooks.json` (same nested group shape), `cursor` → `~/.cursor/hooks.json` (`version: 1`, flat entries with camelCase events). Other harnesses report `hooks-unsupported`; events not supported by a harness report `hooks-unsupported` with reason `event-unsupported`.
- **Safety:** preview by default; `--apply` first verifies `hub.signatures.json` when the file exists (refuses with `signature-invalid`), then backs up an existing config to `~/wise-skill-hub-backup-<date>/hooks/<harness>/<file>` before its first modification (same-day backups never overwrite each other: `settings.json` → `settings.1.json`), writes hook configs and `hooks-state.json` atomically and journals every applied install/remove for `backup undo`; other settings and user hooks are preserved; symlinked config/state targets are never written; invalid config/state files are refused without touching them.
- **Relative commands refused:** hook commands that reference relative, working-directory-dependent paths (e.g. `node guard.js`) are refused with `relative-command` unless `--allow-relative` is passed; `hooks list` / `hooks status` print a warning for them (`relativeCommand: true` in JSON), `doctor` warns (`hook.relative-command`) and `registry gate` fails with `hooks-relative-command`.
- **Ownership & updates:** hub-managed entries are tracked in `~/.wise-skill-hub/hooks-state.json` with their exact generated entry. Updating a definition removes the previous exact entry and writes the new one; `remove` only removes exact hub-owned entries (or entries matching the current definition if state is missing). If a user edits an entry, it is left untouched: `hooks remove` then exits `1` and prints the config path (removed → exit 0; not installed but stale state cleared → exit 0 with an informational line).
- **Codex trust:** Codex requires reviewing and trusting new hooks via `/hooks` before they run; `hooks install` prints a reminder when Codex is targeted. Hooks are commands that harnesses execute automatically — review definitions before applying.

## Security scan (`security scan`)

```bash
wisehub security scan                # human-readable report
wisehub security scan --strict       # medium findings also exit 1
wisehub security scan --json         # machine-readable report
```

`security scan` statically scans hub content for risky patterns: `skills/` and `agents/` recursively (all regular text files), `mcp/*.json` (env/header literal secrets and string values), and `hooks/*.json` (hook command/string values). It is read-only and offline: it never writes files, never accesses the network, never starts processes, and **never reads `.env*` files**. Hidden (`.`) entries, symlinks, files larger than 512 KB, binary files (containing NUL bytes), `scenarios.json`, test/spec files (`*.test.*`, `*.spec.*`), `__tests__`/`fixtures`/`node_modules` directories, and license files (`LICENSE*`, `NOTICE*`, `COPYING*`, `OFL*`) are skipped. Comment-only lines are ignored, and heuristic false-positive filters apply: loopback/XML-schema/example URLs are ignored for URL rules, `credential-access` requires an access-like verb near the sensitive path, `you are now` only triggers prompt-injection in unrestricted/jailbreak/developer-mode/DAN contexts, and `secret-env-read` applies only to instruction/doc files.

> **Not a security guarantee.** This is a static heuristic pattern scan; the absence of findings does not mean the hub is safe, and every finding needs human review. The disclaimer is printed in human output and included as `disclaimer` in JSON.

**Codes and severities:**

| Code | Severity | Detects |
|---|---|---|
| `security.destructive-command` | high | `rm -rf` targeting `/`, `~`, `$HOME`; `mkfs*`; `dd if=/dev/...` |
| `security.remote-code-exec` | high | `curl`/`wget` piped to a shell; `iwr`/`irm`/`Invoke-WebRequest`/`Invoke-RestMethod` piped to `iex`/`Invoke-Expression`; `base64 -d` piped to `sh`/`bash`; `bash <(curl …)`, `eval "$(curl …)"`, download-then-run. An argument-less `curl | sh` is a mention of the pattern, not a command, and is reported as low |
| `security.credential-access` | medium | Access-like reads (`read`/`cat`/`copy`/`curl`/…) of `~/.ssh/id_*`/`config`, `.aws/credentials`, `.npmrc`, `.netrc`, `.git-credentials`, `/etc/shadow` (comments/test fixtures skipped) |
| `security.data-exfil` | medium | `curl` with `-d`/`--data*`/`-F`/`--form`/`-T`/`--upload-file`; `Invoke-RestMethod`/`Invoke-WebRequest -Method Post` |
| `security.prompt-injection` | medium | Phrases like "ignore previous instructions", "you are now …" (unrestricted/jailbreak/developer-mode/DAN contexts), "do not tell the user" (skills and agents files only) |
| `security.hardcoded-secret` | medium | `ghp_…`, `github_pat_…`, `sk-…`, `AKIA…`, `Bearer <token>`, private key blocks, and literal MCP env/header secrets |
| `security.suspicious-url` | medium | Raw IPv4 hosts (except loopback `127.0.0.0/8`, `0.0.0.0`) or URL shorteners (`bit.ly`, `tinyurl.com`, `t.co`, `goo.gl`, `is.gd`) |
| `security.secret-env-read` | low | Environment variable reads whose names contain `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PRIVATE_KEY`, `API_KEY` (instruction/doc files only) |
| `security.plain-http-url` | low | Plain `http://` URLs (except `localhost`/loopback, `www.w3.org`, `json-schema.org`, `example.com|org|net`, and empty literals) |

**Precision (1.23.0):** a complete command keeps its severity wherever it is written — code block, inline code or plain prose. What is reported as `low` is the *mention* of a pattern: `curl | sh` or `curl \| sh` (a Markdown table cell) with no argument is the name of the pattern, typically in a security note ("never `curl \| sh`"), not something anyone can run. The finding keeps its code and carries `context: "mention"`. The PowerShell aliases `irm` and `Invoke-RestMethod` are now caught next to `iwr`.

**Accepted findings (`security accept`).** A finding the hub maintainers have reviewed and consciously accept can be recorded in `catalog.json`, per item, as a list of finding codes:

```bash
wisehub security accept unity-cli                 # preview: the skill's current high/medium findings
wisehub security accept unity-cli --by "Ali" --apply
wisehub security accept unity-cli --code security.remote-code-exec --apply
```

- Default is **preview**; `--apply` backs up an existing `catalog.json`, writes atomically and journals the write (`wisehub backup undo` reverts it). Without `--code` every current high/medium finding code of the skill is accepted; `--code` takes codes that are current findings of that skill (comma-separated; anything else is refused). `--by` is stored as `reviewedBy`; put the reason into the item's `notes`. `--json` returns `{ ok, applied, skill, item, codes, findings, file, backup, acceptedNow, remaining }`. When the requested codes are already accepted, the preview says so and `--apply` writes nothing; it only updates `reviewedBy`/`updatedAt` when `--by` names someone else (`--json`: `alreadyAccepted`, `unchanged`).
- Accepted findings are **still reported** — `security scan` lists them with a `✓` and an `(accepted in catalog.json)` note, `--json` returns them under `accepted` — but they are not counted: not in the summary, not in the `--strict` exit code, not by `registry gate`, not by the machine security gate (`machine sync --apply`, `machine pull --apply`), not in the dashboard badges or the `eval` score.
- The note travels with the hub: commit `catalog.json`. On another computer the pulled catalog already carries the acceptance — in a git-backed hub because the file arrives by `git pull`, on a default `~/.agents` hub because `machine pull --apply` brings the repository's `catalog.json` entries.
- **Fail closed:** an invalid `catalog.json` (unknown field, unknown code, broken JSON) disables every acceptance until the file is fixed, and `security accept --apply` refuses to write over a broken file.

**Exit codes:** default `1` when any `high` finding exists, otherwise `0`; with `--strict`, `1` when any `high` or `medium` finding exists; `low` findings never fail the command.

**Secret safety:** finding messages are categorical and never include the matched token, secret value, or URL. For MCP literal secrets only the field name (for example `env.API_TOKEN`) is shown; `${VAR}` placeholders are not treated as secrets.

`--json` prints only JSON on stdout:

```json
{
  "summary": { "high": 0, "medium": 1, "low": 0, "filesScanned": 3 },
  "findings": [
    { "severity": "medium", "code": "security.prompt-injection", "file": "skills/x/SKILL.md", "line": 4, "message": "..." }
  ],
  "disclaimer": "Static heuristic scan; not a security guarantee. Review findings manually."
}
```

Findings are sorted by severity (`high` → `medium` → `low`), then `file`, `line`, and `code`, and deduplicated by `(file, line, code)`.

**Coverage:** `security scan` reads `skills/`, `agents/`, `mcp/*.json`, `hooks/*.json`, `setups/*.json`, `profiles/*.json` and the `updates.*` string values of `hub.json`; in `mcp/*.json` and `hooks/*.json` every string value outside `env`/`headers` is checked for hardcoded secrets (including the joined `command + args` line, e.g. `args: ["--token=ghp_…"]`). Markdown-like instruction files (`.md`, `.markdown`, `.mdx`, `.txt`, `.rst`) are scanned as content: `# Heading` and `* bullet` lines are checked and only proper `<!-- … -->` HTML comment bodies are skipped (code/config files keep comment-line skipping). High-severity detections include `rm` with long/split `--recursive`/`--force` flags targeting `/`, `/etc`, `/usr`, `/home`, `~`, `$HOME`; `find / -delete` / `-exec rm|sh`; `bash <(curl …)`, `sh -c "$(curl …)"`, `eval "$(curl …)"`, `iex (iwr …)`; download-then-execute; and `powershell -EncodedCommand` (`security.encoded-command`). Submissions (`registry submit`, queue approval, `setup publish`) scan every string value of the payload. An adversarial + benign corpus lives under `test/fixtures/security-corpus`.

## Hub snapshots (`snapshot`)

```bash
wisehub snapshot create "before upgrade"    # local snapshot of hub content
wisehub snapshot list                       # newest first
wisehub snapshot show <id>                  # manifest + summary
wisehub snapshot diff [<id>]                # snapshot (default: latest) vs current hub
wisehub snapshot verify <id>                # content integrity check
wisehub snapshot restore <id>               # preview only — writes nothing
wisehub snapshot restore <id> --apply       # back up differing files, then restore
wisehub snapshot prune --keep 5             # preview: which older snapshots would be deleted
wisehub snapshot prune --keep 5 --apply     # delete them
```

- **Local-only storage:** snapshots live under `~/.wise-skill-hub/snapshots/<id>/` (`manifest.json` + `content/`), outside the hub Git repository, so the hub working tree stays clean. No network access and no processes are used. IDs are UTC timestamps `YYYYMMDD-HHMMSS` (`-2`, `-3`, … on same-second collisions) and are validated before any filesystem access, so values like `../evil` are rejected. An optional label is trimmed (max 80 characters, no control characters; empty becomes `null`).
- **Scope and safety:** snapshots cover `skills/`, `agents/`, `mcp/`, `hooks/`, `setups/`, and `profiles/` recursively plus root `hub.json`, `.skill-lock.json`, `hub.lock.json`, `catalog.json`, and `hub.signatures.json`. Hidden (`.`) files/directories (except those root files), symlinks/junctions, and `.git` are skipped; binary files are included byte-for-byte.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256, mode }] }`; `files` is sorted by POSIX relative path and `sha256` is lowercase hex; `mode` (permission bits) is recorded per file and restored on macOS/Linux (older manifests without `mode` restore without `chmod`). Manifest paths are validated on load: only the six content roots (with no hidden segments) or the root files are allowed; absolute paths, `..`, `.`, empty segments, `\`, and NUL are rejected (`SNAPSHOT_INVALID`).
- **`diff`:** compares the snapshot (the latest one when `<id>` is omitted) with the current hub and reports added, removed, changed, and unchanged items.
- **`verify`:** checks that every manifest entry exists in snapshot `content/` as a regular file with matching size and SHA-256; exits `1` when any `missing`, `size`, or `hash` problem is found.
- **`restore`:** **preview by default** — it prints the plan and writes nothing. With `--apply`, missing files are copied back and differing files are first backed up under `~/wise-skill-hub-backup-<date>/hub/<relative path>` and then overwritten; files that exist in the hub but not in the snapshot are **never deleted**. Protected names (`skills/<protected>/...`) → `skip-protected`; symlink/junction components → `skip-symlink`; non-regular-file targets → `skip-other`. A corrupt snapshot is rejected before any write.
- **JSON contracts (`--json` prints only JSON on stdout):** `create` → `{ id, createdAt, label, summary }`; `list` → `{ snapshots: [{ id, createdAt, label, summary }] }` (newest first); `show` → the full manifest; `diff` → `{ snapshot, summary: { added, removed, changed, unchanged }, changes: [{ path, status }] }` with `status` `added|removed|changed`; `verify` → `{ snapshot, ok, checked, problems: [{ path, reason }] }` with `reason` `missing|size|hash`; `restore` → `{ snapshot, applied, backupDir, summary: { restore, overwrite, skipProtected, skipSymlink, skipOther, unchanged, failed }, changes: [{ path, action }], failures }` with `action` `restore|overwrite|skip-protected|skip-symlink|skip-other|failed` (failed write actions are reported as `failed` in `changes` and in `failures`; `backupDir` is `null` unless `--apply` wrote at least one backup).
- **Exit codes:** `0` on success; `1` on errors (`SNAPSHOT_NOT_FOUND`, `SNAPSHOT_INVALID`, `SNAPSHOT_CORRUPT`, invalid id/label), on `verify` problems, and on restore write failures; unknown subcommands and missing `<id>` are usage errors and exit `2`; `diff` exits `1` when no snapshots exist. `restore` preview exits `0`. `prune --keep <n>` keeps the newest `n` snapshots and lists the rest (exit `0`); `--apply` deletes them.

## Dependencies and version (`deps`, `version`)

Skills can optionally declare their external dependencies in `skills/<name>/deps.json`:

```json
{
  "version": 1,
  "skills": ["other-skill"],
  "agents": ["reviewer"],
  "mcp": ["pgbot"],
  "commands": ["gh", "jq"],
  "env": ["GITHUB_TOKEN"]
}
```

| Field | Required | Rules |
|---|---|---|
| `version` | yes | Must be `1` |
| `skills`, `agents`, `mcp` | no | Arrays of hub names matching `[a-z0-9][a-z0-9._-]*` (`..`, `/`, absolute paths rejected) |
| `commands` | no | Arrays of command names matching `[A-Za-z0-9][A-Za-z0-9._+-]*` |
| `env` | no | Arrays of environment variable names matching `[A-Za-z_][A-Za-z0-9_]*` |
| `skillRanges` | no | Object mapping skill names (which must also be listed in `skills`) to semver ranges: `^`, `~`, `>=`, `<=`, `>`, `<`, exact `X.Y.Z`, `*`, or space-separated AND comparators |

- Missing fields default to `[]`; arrays are deduplicated and sorted alphabetically. Unknown fields, non-array values, invalid names, invalid ranges, and ranges for skills not listed in `skills` reject the file (`deps.invalid`).
- **Skill versions:** a skill's version is the optional `version: X.Y.Z` field in its `SKILL.md` frontmatter. `deps check` reports `deps.version-unsatisfied` (`error`) when a dependency's version does not satisfy its `skillRanges` range, and `deps.missing-version` (`warn`) when a constrained dependency has no valid `X.Y.Z` version. `deps tree` includes the merged `skillRanges` map when constraints exist.
- `deps.json` is optional and opt-in: skills without the file declare no dependencies. Symlinked/junction or non-regular `deps.json` files are skipped and never read. `deps check` and `deps tree` are read-only, offline, and never install or execute anything.
- **Env privacy:** only environment variable names are checked for presence; env values are never printed in human output or JSON — only variable names appear in issues and reports.
- **Invalid files and cycles:** malformed JSON or schema errors become `deps.invalid` (`error`); skill→skill cycles are reported canonically (smallest name first, repeated at the end, e.g. `beta -> gamma -> beta`), deduplicated, and sorted.

```bash
wisehub deps list [--json]              # all declarations (valid + invalid)
wisehub deps check [--strict] [--json]  # refs, cycles, PATH commands, env names
wisehub deps tree <skill> [--json]      # transitive dependencies of one skill
wisehub version [--json]                # CLI version + hub minCliVersion check
```

- **`deps list [--json]`** scans non-hidden, non-symlink skill directories under `skills/` for `deps.json` and prints a list (or JSON `{ declarations: [{ skill, file, valid, deps, error }] }`, where `file` is the POSIX relative path `skills/<skill>/deps.json` and `deps` is `null` when invalid). Exit `0`.
- **`deps check [--strict] [--json]`** validates schema, hub references, and version ranges and returns `{ summary: { skillsChecked, declarations, errors, warnings }, issues: [{ severity, code, skill, target, message }], ok }` with `ok = errors === 0`. Issue codes: `deps.invalid`, `deps.missing-skill`, `deps.missing-agent`, `deps.missing-mcp`, `deps.cycle`, `deps.version-unsatisfied` (`error`); `deps.command-not-found` (command not found in `PATH`), `deps.env-missing` (missing/empty env variable), `deps.missing-version` (`warn`). Exit `1` when `errors > 0`, or when `--strict` is set and `warnings > 0`; otherwise `0` (warnings alone pass by default).
- **`deps tree <skill> [--json]`** returns `{ skill, skills, agents, mcp, commands, env, missing: [{ from, type, name }], cycles: [[...]], invalid: [{ skill, error }], ok }`: unique post-order transitive skills (root excluded), unioned/sorted agents/MCP/commands/env, missing skill/agent/MCP targets, canonical cycles, and reached invalid `deps.json` files. `ok` is true only when `missing`, `cycles`, and `invalid` are all empty; exit `ok ? 0 : 1`. Unknown or invalid skill names (including `../evil`) fail with `DEPS_NOT_FOUND` (exit `1`) before any path is resolved.
- **`version [--json]`** prints `{ name, version, node, hub: { minCliVersion, compatible } }`; human output is `wisehub <version> (Node <version>)` plus a compatibility line when `hub.json` defines `minCliVersion`. Versions are strict `X.Y.Z` (no `^`, `~`, or `>=` ranges). A missing or null `minCliVersion` is compatible; a malformed requirement or a CLI version lower than `minCliVersion` yields `compatible: false` and exit `1`. String `minCliVersion` values are preserved as-is; non-string raw values are JSON-stringified.

## Skill versioning, ranges, and hub lock (`lock`, `outdated`)

```bash
wisehub lock [--apply] [--json]   # preview; --apply writes hub.lock.json
wisehub outdated [--upstream] [--json]  # drift vs lock; --upstream adds network GitHub/npm/collection checks
```

- **`lock [--apply] [--json]`** builds `{ version: 1, generatedAt, skills: { <name>: { version, sha256 } } }` where `version` comes from `SKILL.md` frontmatter (`null` when absent/invalid) and `sha256` is a deterministic fingerprint over the skill folder's regular non-hidden files. The default is **preview** (nothing written); `--apply` writes `<hubRoot>/hub.lock.json` and refuses symlink or non-regular targets. JSON result: `{ file: "hub.lock.json", applied, lock }`.
- **`outdated [--json]`** compares the current hub against `hub.lock.json` and reports `{ lockFile, locked, error, added, removed, changed: [{ skill, lockedVersion, currentVersion, lockedSha256, currentSha256 }], outdated, summary }`. Exit `1` on drift (or when no valid lockfile exists), `0` when everything matches. With `--upstream` (opt-in network) it also checks `.skill-lock.json` entries for locked hub skills (skipping `sourceType: "setup"` entries) against GitHub, configured `updates` tools against npm, and `catalog.json` GitHub collection sources for newer releases/tags, adds `upstream: { skills, tools, collections, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors }, outdated }`, prints an upstream section, and exits `1` on local drift, upstream outdated, or upstream errors. Without `--upstream`, no network access occurs.

## Environment snapshots (`env`)

```bash
wisehub env snapshot [--json] [--out <file>]
wisehub env compare <file> [<file2>] [--json]
```

- **`env snapshot`** captures a secret-free snapshot `{ version: 1, createdAt, cli: { version }, hub: { skills, agents, mcp, setups, profiles }, harnesses: [{ id, enabled, detected, skills, agents, mcp, mcpConfig }] }`. Only names are recorded: MCP config files contribute server names only; env values, header values, URLs, and credentials are never collected or printed. `--out <file>` writes the JSON document to a file; without it, `--json` prints it to stdout.
- **`env compare <file> [<file2>]`** diffs two snapshot files, or one snapshot against the current environment when `<file2>` is omitted: `{ from, to, harnesses: [{ id, status, enabled: { from, to }, detected: { from, to }, skills/agents/mcp: { added, removed } }], hub: { skills/agents/mcp/setups/profiles: { added, removed } }, summary: { changedHarnesses, hubChanged } }`. Read-only; exit `0` even when differences exist, `1` on missing/invalid snapshot files.

## Project-scoped profiles (`project`)

```bash
wisehub project detect [dir] [--json]   # tags + matching profiles + local .wise/profile.json
wisehub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]
wisehub project report [dir] [--json]   # local profile + hub profile + recommendations
```

- **`project detect [dir] [--json]`** returns `{ project, detectedTags, matches, localProfile }` (read-only).
- **`project apply <profile> [dir] [--apply] [--install] [--locked] [--json]`** writes `<dir>/.wise/profile.json` with `{ version: 1, profile, tags, setups, skills, agents, mcp }` copied from a hub profile. Preview by default; `--apply` backs up a differing existing file under `~/wise-skill-hub-backup-<date>/projects/<hash>/profile.json`, refuses symlink `.wise` or profile paths, and returns `{ project, profile, file, applied, backup, data }`. With `--install`, profile `setups` are planned/installed through the normal setup-install flow (preview writes nothing; `--apply` writes settings/agents/MCP, backups, lockfile entries, then one sync). `--locked` applies the aggregate lock check across all profile setups before any profile/setup write; missing setups fail before writes. JSON adds `install: { applied, locked, setups: [{ name, source, actions, result }], missing, failed?, syncCode? }` with sanitized actions (no expanded env/header values). Installing an unchanged profile still runs setup installation when `--install` is set.
- **`project report [dir] [--json]`** returns `{ project, detectedTags, localProfile, profileStatus: "none"|"invalid"|"not-found"|"ok", hubProfile, matches, recommendedSetups }`; `hubProfile` includes the hub profile and its missing setup/skill/agent/MCP references. Symlinked or non-regular `.wise/profile.json` files are treated as invalid and never read.

## Project profiles (`profile`)

Profiles are reusable project archetypes stored in the hub as `profiles/<name>.json`. Each profile lists the project tags it describes and the setups, skills, agents, and MCP servers that projects of that type usually need.

```json
{
  "version": 1,
  "name": "dotnet-api",
  "description": "ASP.NET Core backend service",
  "tags": ["dotnet", "postgres"],
  "setups": ["dotnet-backend"],
  "skills": ["hangisee-api"],
  "agents": ["reviewer"],
  "mcp": ["pgbot"],
  "notes": "Optional guidance"
}
```

- `version` must be `1`; `name` must match the file name; `description` must be non-empty; `tags` must be a non-empty array drawn from the `scan` tag vocabulary (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`). `setups`, `skills`, `agents`, and `mcp` are optional arrays of valid names (deduplicated and sorted); `notes` is optional. Unknown fields are rejected. Hidden, symlinked/junction, or non-regular `profiles/*.json` files are skipped and never read.

```bash
wisehub profile list [--json]
wisehub profile show <name> [--json]
wisehub profile match [dir] [--json]
wisehub profile create <name> [dir] [--apply] [--json]
```

- **`profile list [--json]`** lists all profile files (valid and invalid): `{ profiles: [{ name, file, valid, profile, error }] }`.
- **`profile show <name> [--json]`** prints the normalized profile plus `missing` reference lists (`setups`, `skills`, `agents`, `mcp`): `{ profile, missing }`. Invalid profiles and unknown or invalid names exit `1`.
- **`profile match [dir] [--json]`** detects the project's technology tags with the same detector as `scan` and ranks profiles that share at least one tag: `{ project, detectedTags, matches: [{ name, score, exact, matchedTags, missingTags, description, setups, skills, agents, mcp }] }`, sorted by score (descending), exact matches first, then name. Read-only and offline.
- **`profile create <name> [dir] [--apply] [--json]`** captures a profile from the project's detected tags and recommended setups. The default is **preview** (nothing written); `--apply` writes `profiles/<name>.json`, backing up an existing differing file under `~/wise-skill-hub-backup-<date>/hub/profiles/<name>.json`. Symlink targets are refused; a project with no detected tags exits `1`. JSON result: `{ name, file, applied, backup, profile }`.

## Skill evaluation (`eval`)

```bash
wisehub eval [skill...] [--min-score <n>] [--json]
wisehub eval --model <name[,name...]> [--scenarios] [--json]
```

`eval` scores hub skills with a deterministic, offline rubric (no LLM, no network, read-only). Each skill receives a 0–100 score and an A–F grade across five dimensions:

| Dimension | Points | Checks |
|---|---|---|
| Metadata | 25 | frontmatter with `name` + `description` (10), name matches folder (5), description length 40–1024 (5), valid folder-name format (5) |
| Structure | 25 | body ≥ 100 chars (5), heading (5), list (5), fenced code block (5), body size 300–30000 (5) |
| Documentation | 20 | ≥ 2 headings (5), example/usage wording (5), inline code or link (5), no TODO/FIXME/TBD (5) |
| Safety | 20 | no `high` (12), `medium` (6), or `low` (2) findings from `security scan` in that skill |
| Clarity | 10 | no line over 1000 characters (5), body ≤ 15000 characters (5) |

- Grades: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, otherwise F.
- Skills with a missing/symlinked or unreadable `SKILL.md` score 0 with `error: "missing-skill-md"`; `SKILL.md` files over 1 MB are skipped the same way.
- JSON contract: `{ skills: [{ name, score, grade, dimensions: { metadata, structure, documentation, safety, clarity }, checks: [{ id, passed, points }], error }], summary: { count, average, grades: { A, B, C, D, F } }, minScore }`. Positional skill names filter the results; unknown or invalid names exit `1`.
- `--min-score <n>` accepts an integer from 0 to 100; when any selected skill scores below it, `eval` exits `1` (useful as a CI gate). Invalid values exit `1`.
- **Optional model review (`--model <name>`):** sends the SKILL.md text to an OpenAI-compatible chat completions endpoint from `WISE_SKILL_HUB_EVAL_ENDPOINT` (optional `WISE_SKILL_HUB_EVAL_API_KEY` sent as Bearer and never printed), attaches `modelReview: { model, ok, score, summary }` (failures: `{ model, ok: false, error }` with codes such as `http-401`, `invalid-response`, `network-error`, `timeout`), and exits `1` when any model review fails or the endpoint is missing. The static rubric is unchanged and no network is used without `--model`.
- **Behavioral scenarios (`--model <name> --scenarios`):** a skill may define `skills/<name>/scenarios.json`:
  ```json
  {
    "version": 1,
    "scenarios": [
      { "name": "run-tests", "prompt": "How do I run tests?", "expect": ["wisehub eval"], "forbid": ["rm -rf"] }
    ]
  }
  ```
  `name` (unique, max 80), `prompt` (max 4000 chars), optional `expect`/`forbid` string lists (at least one non-empty; substring checks, case-insensitive by default, optional `caseSensitive: true`) are validated; files are read only when regular, non-symlink, ≤ 256 KB. Each scenario is sent to the model with the SKILL.md text as agent context; `expect` strings must all appear and `forbid` strings must not appear in the response. Per-skill single-model result: `modelScenarios: { model, ok, skipped, error, detail?, total, passed, failed, errors, averageScore, scenarios: [{ name, ok, passed, missingExpect, foundForbid, response?, error? }] }`; skills without `scenarios.json` are `skipped: true` (ok), invalid files fail with `error: "invalid-scenarios"`. Any non-skipped failed/errored scenario exits `1`. `--scenarios` without `--model` exits `1`.
- **Multi-model comparison (`--model m1,m2`):** runs review and (with `--scenarios`) scenario evaluation for each model. Per skill, `modelReview` stays for a single model; with multiple models it becomes `modelReviews: [...]` and `modelScenarios: [...]` arrays in input order. Top-level `modelComparison: { models: [{ model, review: { checked, ok, failed, averageScore }, scenarios: { enabled, total, passed, failed, errors, skippedSkills, averageScore }, combinedScore }], bestModel }` ranks by combinedScore (average of available review/scenario averages). All model calls are sequential; API keys/endpoint queries are never printed. Scenario files are evaluation fixtures: `security scan` skips `scenarios.json` and `doctor` does not report it as an unused file.

## Registry (`registry`)

```bash
wisehub registry index [--json]
wisehub registry serve [--port <port>] [--bind <addr>] [--trusted-proxy] [--trusted-proxies <cidrs>] [--roles-file <file>] [--jwks-file <file>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>]
wisehub registry audit [--limit <n>] [--json]
wisehub registry gate [--min-score <n>] [--strict] [--json]
wisehub registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]
wisehub registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]
wisehub registry queue show <id> [--json]
wisehub registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]
wisehub registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]
wisehub registry history <item> [--limit <n>] [--json]
wisehub registry keygen [--json]
wisehub registry sign [--apply] [--json]
wisehub registry trust-key <file> [--apply] [--json]
wisehub registry verify-signature [--key <file>] [--json]
wisehub registry stats [--json]
```

The registry exposes the hub catalog as a machine-readable encyclopedia document and a read-only local portal/API. The hub Git repository remains the source of truth; `catalog.json` adds editorial metadata and trust signals, while publishing and approval stay Git-based (push to the hub repository or open a PR) or use the optional local JSON approval queue. The server binds only to `127.0.0.1`.

### Catalog metadata (`catalog.json`)

Optional metadata lives at the hub root (`<hubRoot>/catalog.json`, tracked in snapshots). It is validated strictly and read only when it is a regular, non-symlink file ≤ 256 KB; symlink/oversized/invalid/secret-containing files are ignored with a generic status/error code (no content is echoed); every item then shows the display status `unknown` until the file is fixed (`search?status=unknown` and the dashboard filter accept it) instead of falling back to `approved`.

```json
{
  "version": 1,
  "items": {
    "skills/alpha": {
      "owner": "Platform Team",
      "team": "Core",
      "collection": "BMAD Method",
      "source": "https://github.com/bmad-code-org/BMAD-METHOD",
      "sourceVersion": "7.2.1",
      "status": "approved",
      "tags": ["docs"],
      "notes": "Use for release checklists.",
      "changelog": "v1.2 improved examples.",
      "replacement": "skills/beta",
      "reviewedBy": "Ali",
      "acceptedFindings": ["security.remote-code-exec"],
      "updatedAt": "2026-12-22"
    }
  }
}
```

- Keys are `<type>/<name>` with `type` in `skills`, `agents`, `mcp`, `setups`, `profiles` and valid hub names; unknown fields, control characters, overlong values, more than 20 tags, or hardcoded-secret patterns reject the whole file (`invalid-schema`, `invalid-version`, `invalid-items`, `invalid-key`, `invalid-entry`, `unknown-field`, `invalid-field`, `secret-detected`, `invalid-json`, `too-large`, `unsafe-file`).
- Statuses are `approved` (default when no metadata or status is present), `draft`, `deprecated`, and `quarantined`; `unknown` is a display-only status used while `catalog.json` is invalid or unsafe. Entries for items not present in the hub are reported as `orphans` and ignored.
- **Accepted findings:** `acceptedFindings` is an optional list of finding codes (at most 20, each one of wisehub's own `security.*` codes; duplicates dropped, sorted) that the maintainers reviewed and accept for this item — the scanner lists them under `accepted` instead of counting them. Written by `wisehub security accept`.
- Grouping fields: `collection` (≤120 chars) names a group, `source` (≤300 chars) records the repository/source URL or identifier, and optional `sourceVersion` (≤60 chars) records the installed upstream version. Items in each type section are grouped by `collection`, falling back to `source` when no collection is set; items without either are shown as `Ungrouped` only when the section contains grouped items. Dashboard group headers and cards render `http(s)` sources as clickable links (`target="_blank" rel="noreferrer"`); non-URL source values are displayed as escaped text only.
- **Collection upstream checks:** `catalog.json` entries whose `source` resolves to a GitHub repository are grouped per repo; the local version comes from `sourceVersion` first, then regular skill-root metadata under `skills/<name>/` (`SKILL.md` frontmatter `version`/`metadata.version` first, then `bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`; symlinks skipped, ≤256 KB; compared as semver when both sides parse). Every source also carries `skillsBehind: { count, names }` and per-skill `skillStatuses`. `check [--json]`, `outdated --upstream`, and the dashboard's auto-called `GET /api/v1/updates` read the public GitHub Atom feeds (`releases.atom`, falling back to `tags.atom`; no GitHub API rate limit or token required) and return `outdated`/`current`/`unknown`/`no-release`/`error` statuses with safe error codes; when no local version is detected only the latest version is shown and ambiguous comparisons stay `unknown`. Dashboard group headers show `Check updates`/`Recheck` and a status badge such as `update available: 7.2.1 -> v7.3.0`; the health row shows `Collection updates: 1 available`.
- **Trust badges (computed live, read-only):** per item, `doctor` issues (errors/warnings/infos), `security scan` findings (high/medium/low), static `eval` score/grade (skills), `deps check` errors/warnings (skills), and `hub.lock.json` state (`locked`, `changed`, `unlocked`, `missing`, `invalid` for skills); hub-wide `catalog.health` summarizes doctor score/grade, security counts, eval average, deps status, and lock presence/drift. Badges contain counts/scores only; detailed explanations live in the additive per-item `details` object (`doctor`/`security`/`deps` issue lists with `severity`, `code`, sanitized `message`, relative file/line; `eval` dimensions + `failedChecks`; `lock` state). Detail messages are control-character stripped, length-capped, and hardcoded-secret patterns are replaced with `[redacted]`; env/header values are never included. Dashboard card badges and hub-wide health badges are clickable buttons that open an accessible detail dialog with plain-language EN/TR explanations, severity-grouped issue lists (doctor `infos` collapsed), and lock guidance; card source chips display only the clickable repository link text. Findings accepted in `catalog.json` are not counted: the item's security badge gains an `accepted` count and `details.security` lists them with `accepted: true`; hub-wide they appear as `catalog.health.security.accepted`.

### Commands and API

- **`registry index [--json]`** prints a summary (or the full registry document as JSON): `{ schemaVersion: 1, generatedAt, generator: { name, version }, counts: { skills, agents, mcp, setups, profiles }, items: { skills, agents, mcp, setups, profiles }, catalog: { metadata: { file, status, error, count, applied, orphans }, statusCounts, health, items: { "<type>/<name>": { metadata, badges, details } } } }`. `items` keeps its original secret-safe shapes (MCP entries never include env/header values); the `catalog` field is additive within schema v1. Human output adds catalog metadata status and health summary lines. Invalid metadata never fails the command; it is reported and defaults are used.
- **`registry serve [--port <port>]`** serves:
  - `GET /` — the static catalog portal (same HTML as `site`);
  - `GET /api/v1/health` — `{ ok: true, name: "wisehub", version }`;
  - `GET /api/v1/catalog` — the registry document (rebuilt per request, so hub edits are reflected live);
  - `GET /api/v1/search?q=&type=&tag=&owner=&team=&collection=&source=&status=` — filtered catalog search (`type` accepts singular or plural, `owner`/`team`/`collection`/`source` match case-insensitively, `tag` matches item tags plus metadata tags, `q` whitespace terms are ANDed across names/descriptions/tags/metadata; invalid filters return `400 { error: "invalid-query", detail: "<field>" }`). Result: `{ query, filters, total, items: [{ type, name, item, metadata, badges }] }`;
  - `GET /api/v1/items/<type>/<name>` — one item (`skills`, `agents`, `mcp`, `setups`, or `profiles`) with `metadata`, `badges`, and `details`, or `404 { error: "not-found" }`;
  - `GET /api/v1/issues` — read-only detail bundle: `{ generatedAt, health, items: { "<type>/<name>": { type, name, doctor: [...], security: [...], deps: [...], eval: {...}, lock: {...} } } }`; issue messages are sanitized/redacted;
  - `GET /api/v1/updates` — network check: compares latest GitHub release/tag for catalog collection sources with local versions; `{ generatedAt, sources: [{ name, collection, source, repo, itemCount, localVersion, localVersionSource, latestTag, latestVersion, releaseName, publishedAt, releaseKind, status, outdated, error }], summary: { sourcesChecked, sourcesOutdated, sourceErrors, localVersionUnknown, noRelease }, outdated }`. No catalog GitHub source means no network calls; `GET /dashboard` loads offline and its browser JS auto-calls this endpoint (and on Recheck) to fill the Collection updates badge and group-header statuses;
  - `GET /api/v1/audit?limit=<n>` — recent local publish audit entries (`limit` 1-200, default 50): `{ entries, total, limit }`;
  - `GET /dashboard` — full-viewport responsive control-panel HTML dashboard: sticky navigation sidebar with section counts and quick links, sticky search top bar, catalog stat cards, trust/health summary, automatic `Collection updates` health badge and per-collection `Check updates`/`Recheck` status badges when catalog GitHub sources exist (browser fetch to `/api/v1/updates` on load), status/owner/notes/replacement/collection/source metadata, clickable doctor/security/eval/deps/lock badges that open an accessible detail dialog (plain-language EN/TR explanations, severity-grouped issue lists, eval dimensions/failed checks, lock guidance), grouping within each type section by `collection` (fallback `source`) with clickable source repository links (card source chips show only the link text), type/status/tag/owner/team/collection/source filters + search, active-section highlighting, a secret-free "This machine" section listing per-harness skills/agents/MCP server names, write status (never shows the token), and API quick links. All metadata text is HTML-escaped;
  - `GET /machines` — read-only machines page (EN/TR follows `lang`): lists saved machine states from `machines/*.json` (name, slug, platform, saved date, wisehub version, counts; the local machine is marked) and compares two sides chosen with `?a=this|<slug>&b=<slug>` (plain GET form, no client JS). Default: this machine (live) against the most recent other saved machine; two saved machines can also be compared (`?a=windows-1&b=mac`). Shows missing / only-here / different-version skills, agents, MCP servers and setups, harness differences, OS notes, excluded skills, security findings and — only when A is this live machine — missing local env names (no values). "This machine (live)" is offered only when the hub skills directory exists; saved states are read from the same source as `machine compare` (the `machine.repo` managed clone when present, no network). The same page serves local and company portals; unknown or corrupt targets yield a note, invalid state files are skipped with a warning, and all dynamic text is HTML-escaped;
  - only `GET`/`HEAD` are allowed for read routes (`405` with `Allow: GET, HEAD` otherwise). Responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- **Token-gated publishing (optional):** when `WISE_SKILL_HUB_REGISTRY_TOKEN` is set in the server process environment, `POST /api/v1/publish/setup` and `POST /api/v1/publish/profile` accept JSON bodies with `Authorization: Bearer <token>`: `201` created (an existing differing file is backed up under `~/wise-skill-hub-backup-<date>/hub/<type>/`), `200` unchanged, `401` unauthorized, `403` write-disabled (no token configured), `400` invalid JSON, `413` payload larger than 64 KB, `422` invalid setup/profile or `422 { error: "security-blocked", findings: [{ severity, code, field }] }` when the static security scan finds high/medium patterns (low findings are allowed; matched values are never printed), `409` unsafe symlink or non-regular target path. Without the token the server is fully read-only; publishing still lands in the local hub and the approval trail remains Git/GitHub PRs.
- **Local audit log:** when publishing is enabled, publish attempts and outcomes (`created`, `unchanged`, `unauthorized`, `invalid-json`, `payload-too-large`, `invalid`, `security-blocked`, `unsafe-target`, `write-failed`) and applied queue actions (event `queue`, outcomes `submitted`, `approved`, `rejected`, with `id`) append one JSON line to `~/.wise-skill-hub/registry-audit.jsonl` (`ts`, `event`, `type`, safe valid `name`/`file`, `status`, `outcome`, `id` for queue entries, optional `backup` boolean). Tokens, Authorization headers, request bodies, notes/reasons, IPs, and raw invalid inputs are never logged; every line carries a sha256 hash chain (`prev`/`hash`), the file rotates at 512 KB (`registry-audit.1.jsonl` … `.3.jsonl`; nothing is dropped silently), is written with mode `0600` where supported, and skipped if the target/directory is a symlink or non-regular file. Plain read-only GET requests do not write anything. `registry audit [--limit <n>] [--verify] [--json]` prints the log (JSON adds `file`, `size`, `maxBytes`, `rotated`, `capped`); `--verify` checks the hash chain and exits 1 on the first broken link; invalid limits exit 1.

### Git PR + CI gate (primary contribution flow)

1. Contributor branches from the hub repository, adds/updates `skills/`, `agents/`, `mcp/`, `hooks/`, `setups/`, `profiles/`, or `catalog.json`, runs `wisehub lock --apply` if skills changed (commit `hub.lock.json`), and opens a pull request.
2. CI runs `wisehub registry gate --strict --min-score 60 --json` (example workflow in `docs/templates/hub-pr-ci.yml`; copy to `.github/workflows/`). `registry gate` is read-only/offline and returns exit 1 on any failure; JSON result: `{ ok, strict, minScore, checks: { catalog: { ok, status, error, count, orphans }, doctor: { ok, score, grade, errors, warnings, infos }, security: { ok, high, medium, low, filesScanned }, eval: { ok, minScore, average, count, below: [{ name, score, grade }] }, deps: { ok, errors, warnings }, lock: { ok, present, valid, outdated, error, added, removed, changed }, hooks: { ok, relative } } }, failures }` (doctor findings are hub-content-only; machine compatibility is not gated). Failure codes: `catalog-invalid|unsafe|orphans`, `doctor-errors|warnings`, `security-high|medium`, `eval-below-min-score`, `deps-errors|warnings`, `lock-missing|invalid|outdated`, `hooks-relative-command` (hook definitions with relative commands). `--strict` also fails doctor/deps warnings, security medium findings, and catalog orphans; the lock must be present, valid, and current.
3. `CODEOWNERS`/team reviewers approve (example in `docs/templates/CODEOWNERS.example`); branch protection requires review. Merge to `main`, then contributors run `wisehub hub pull` (or pull the Git repo) and sync. The audit trail is the Git/PR history.

### Optional local approval queue

For internal/local workflows without PR tooling, setup/profile submissions can be staged in a small JSON queue at `~/.wise-skill-hub/registry-queue.json` (no database, no accounts). All mutations are **preview by default** and write only with `--apply`:

- `registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]` reads only a regular, non-symlink JSON file ≤ 64 KB; type is inferred (`version` field → profile, otherwise setup) or forced with `--type`; payload is schema-validated, then scanned with the static security patterns (only `description`/`tags`/names/notes etc. fields; findings report `severity/code/field` only — matched values never printed). High or medium findings block submission; low findings are reported. `--note` max 500 chars and `--by` max 80 chars are single-line, control-character-free, and reject hardcoded-secret patterns; neither is written to the audit log.
- `registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]` (limit 1-500, default 100) lists summaries newest-first without payloads: `{ total, limit, status, submissions: [{ id, createdAt, status, type, name, file, note, submittedBy, reviewedAt, reviewedBy, reason, appliedAt, applyAction }] }`.
- `registry queue show <id> [--json]` prints one submission including payload (`{ submission }`).
- `registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]` revalidates the stored payload and re-runs the security scan (high/medium block), refuses symlink/non-regular targets, previews `fileAction` (`created|updated|unchanged`), and with `--apply` writes the normalized JSON to `setups/<name>.json` or `profiles/<name>.json` (differing existing files backed up under `~/wise-skill-hub-backup-<date>/hub/<type>/`), marks the submission `approved` (`reviewedAt`, `reviewedBy`, optional `reason`, `appliedAt`, `applyAction`), backs up the previous queue file to `~/wise-skill-hub-backup-<date>/registry/registry-queue.json`, and appends a `queue/approved` audit row. Result (approved apply): `{ ok: true, applied: true, action: "approve", id, status: "approved", type, name, file, fileAction, security, backup, reviewedBy, decidedAt, submission }`.
- `registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]` requires a non-empty single-line reason (max 500, no secrets); preview writes nothing; with `--apply` only updates the queue record (`status: "rejected"`, `reviewedAt`, `reviewedBy`, `reason`) and appends a `queue/rejected` audit row — no hub content is written.
- `registry queue prune [--status approved|rejected] [--older-than <days>] [--apply] [--json]` removes decided submissions older than N days (default 30); preview by default; `--apply` saves atomically, writes a non-overwriting backup, a journal entry and a `pruned` audit row.
- Queue safety: IDs look like `sub-YYYYMMDD-HHMMSS-<8 hex>` and are validated; queue file (≤ 1 MB; only `pending` submissions count toward the 500-entry cap, decided submissions have their payload stripped — `payload: null`, `payloadStripped: true`) and hub targets are refused when symlinked or non-regular; queue writes are atomic with optimistic concurrency (`queue-changed`, HTTP 409) and non-overwriting backups (`registry-queue.1.json`, …); previews and read-only commands never write queue/audit/hub files; queue approval does not grant Git/CI review separation (use Git PRs for that) and CLI identity is self-declared `--by` while trusted-proxy API identity comes from the authenticated proxy/JWT.

### Intranet SSO, roles, JWKS, and rate limits (trusted-proxy mode)

Default `registry serve` stays loopback-only, read-only, no auth. To host behind a corporate reverse proxy (oauth2-proxy, Authentik, Keycloak, Entra app proxy, etc.), the proxy performs login/TLS and the registry maps forwarded identity/groups to roles — no app accounts, passwords, sessions, or database:

```bash
wisehub registry serve --port 4180 --bind 127.0.0.1 \
  --trusted-proxy --trusted-proxies 127.0.0.0/8,::1/128 \
  --roles-file registry-roles.json --rate-limit 120
```

- **Trust boundary:** identity headers (`X-Forwarded-User` / `X-Auth-Request-User`, groups `X-Forwarded-Groups` / `X-Auth-Request-Groups`) are read **only** when the TCP peer address matches `--trusted-proxies` (CIDR list; default `127.0.0.0/8,::1/128`; IPv4, IPv6, CIDR, and IPv4-mapped IPv6 supported). Requests from other addresses are unauthenticated even if they send headers. Every route except `GET /api/v1/health` requires authentication; the shared publish token is disabled in proxy mode. `--bind` defaults to `127.0.0.1`; a non-loopback bind without `--trusted-proxy` logs a warning. Keep the proxy responsible for stripping/overwriting client-supplied forwarding headers and for TLS.
- **Role mapping (`--roles-file <file>`, template `docs/templates/registry-roles.json`):** `{ version: 1, defaultRole: "reader", users: { "<user>": role }, groups: { "<group>": role } }`; file must be regular, non-symlink, ≤ 64 KB, ≤ 500 entries per map, default role valid. Roles are hierarchical: `reader < publisher < reviewer < admin` (a matching user entry plus all matching group entries resolve to the highest role). Capabilities:
  - `reader`: catalog, search, items, `/`, `/dashboard`, `/machines`;
  - `publisher`: + `POST /api/v1/publish/setup|profile`, `POST /api/v1/queue/submit`;
  - `reviewer`: + `GET /api/v1/queue`, `GET /api/v1/queue/<id>`, `POST /api/v1/queue/approve/<id>`, `POST /api/v1/queue/reject/<id>`, `GET /api/v1/audit`;
  - `admin`: all current capabilities.
  Missing/invalid role files, `--trusted-proxies`, `--jwks-file`, `--jwt-issuer`/`--jwt-audience` without `--jwks-file`, auth flags without `--trusted-proxy`, or invalid `--rate-limit` fail startup with exit 1 and localized messages.
- **Authorized HTTP queue API (proxy mode only):** `POST /api/v1/queue/submit` (publisher+) accepts `{ type?: "setup"|"profile", note?: string, payload: object }`; schema validation, static security scan (high/medium block, no values echoed), safe-target checks and queue storage are shared with the CLI, `submittedBy` is taken from the authenticated identity, and success returns `201` with the same result shape as `registry submit --apply --json`. `GET /api/v1/queue?status=&limit=` (reviewer+) returns `{ total, limit, status, submissions }` summaries; `GET /api/v1/queue/<id>` includes payload. `POST /api/v1/queue/approve/<id>` and `POST /api/v1/queue/reject/<id>` (reviewer+) accept `{ apply?: boolean, reason?: string }`; default is **preview**, `apply: true` performs the same safe write/queue update/audit as CLI, identity is recorded as `reviewedBy`, and reject requires `reason`. Errors are JSON with safe codes and status `400 invalid-id`/`invalid-json`, `401`, `403 { error: "forbidden", role }`, `404`, `409 already-decided|unsafe-target|queue-full`, `422 invalid|invalid-reason|security-blocked` (`findings` severity/code/field only), `500 queue-invalid|queue-unsafe|save-failed|write-failed`. Outside proxy mode queue HTTP routes return `403 { error: "auth-disabled" }`.
- **Optional JWKS/JWT mode (`--jwks-file <file> [--jwt-issuer <iss>] [--jwt-audience <aud>]`):** when configured, identity comes only from `Authorization: Bearer <JWT>` on requests from trusted proxies (headers are not trusted for identity). The JWKS file is local JSON `{ keys: [...] }` (regular non-symlink ≤ 64 KB, 1-50 keys; RSA/EC/OKP public keys only — any private JWK field rejects the file). Supported algorithms: `RS256/384/512`, `ES256/384/512`, `EdDSA`; `none`/HMAC/unknown algorithms are rejected. The JWT must be signed by a matching key (`kid`, otherwise a single key), contain numeric `exp` in the future, and satisfy `nbf` if present; `--jwt-issuer`/`--jwt-audience` enforce `iss`/`aud` when set (recommended). User is taken from `email` → `preferred_username` → `sub`; groups from the `groups` claim (array or comma/space string). Errors are `401` with safe codes (`unauthenticated`, `invalid-jwt`, `jwt-expired`, `jwt-not-yet-valid`, `jwt-issuer`, `jwt-audience`, `jwt-key-missing`). Tokens/headers are never logged.
- **Rate limiting (`--rate-limit <n>`):** optional 0-100000 requests per minute fixed 60-second window, keyed by authenticated user in proxy mode (or remote IP in local/token mode); exceeding returns `429 { error: "rate-limited" }` with `Retry-After` seconds. `GET /api/v1/health` is exempt. State is in-memory per server process (no persistence, cleared on restart).
- **Hardening (1.20.0):** trusted-proxy mode applies a pre-authentication per-IP rate limit of `max(5 × --rate-limit, 300)` requests/minute (0 = off) before header/JWT verification; `--audit-actor` (with `--trusted-proxy`) records the authenticated user on publish/queue audit rows (off by default); loopback binds reject non-loopback `Host` headers (`403 invalid-host`, DNS-rebinding protection) unless listed in `--allowed-hosts <a,b>`; HTML routes send CSP / `X-Frame-Options: DENY` / `Referrer-Policy`; 405 responses carry `nosniff`/`no-store`; `GET /api/v1/health` reports `schemaVersion`, `auth`, queue depth/status, catalog metadata status, signature state and `time`; registry documents and update checks are memoized per process (2 s / 60 s, in-flight requests de-duplicated) and `GET /api/v1/updates` carries `cached: true|false`; HTTP 422 `invalid` responses include a stable `code` (`invalid-name`, `invalid-tags`, `payload-required`, …).
- Deployment sketch: reverse proxy terminates TLS, authenticates users via the company IdP, overwrites `X-Forwarded-User`/`X-Forwarded-Groups` (or forwards a signed bearer JWT), and proxies to `registry serve --bind 127.0.0.1 --trusted-proxy ...`; `registry serve` remains bound to loopback or an internal interface reachable only from the proxy.

### Version history, signing, and local stats

- **Version history (`registry history <item> [--limit <n>] [--json]`)** is read-only/offline and accepts `<type>/<name>` (singular aliases accepted) or an unambiguous bare name; ambiguous bare names, invalid refs, and unknown items exit 1. `--limit` is 1-100 (default 20). It combines:
  - local Git log for the item path (`git log --name-status`, commit hash/short hash/date/author name/subject/refs/changes including rename old paths); failures degrade to `git: { available: false, error: "git-failed" }` without printing stderr; commits are marked `breaking` with reasons `commit-marker` (conventional `!:` or `BREAKING`/`BREAKING CHANGE` subject) or `item-deleted`;
  - local snapshots containing the item (newest first, max 50 scanned; the result reports `snapshotsScanned` / `snapshotsTotal` / `snapshotsTruncated`): `{ id, createdAt, label, sha256, version }` (snapshot `version` safely read from snapshot `SKILL.md` for skills; symlinked snapshot content is ignored);
  - `hub.lock.json` entry/state (`lock: { present, valid, error, entry, state }`) and current content hash/version/metadata (`current: { present, version, sha256, metadata, lockState }`);
  - version timeline (`versions`: snapshot/lock/current sources) and warnings: `major-version-change` (`{ from, to }` from semver majors), `item-deprecated` (`replacement`), and `item-quarantined`. JSON contract: `{ ok, type, name, item, limit, current, lock, snapshots, git, versions, warnings }`. Breaking-change detection is heuristic, not a semantic diff.
- **Ed25519 signing (`registry keygen`, `registry sign [--apply]`, `registry trust-key <file> [--apply]`, `registry verify-signature [--key <file>]`, `hub pull --verify-signature`)** uses Node's built-in `crypto` (no dependencies, no network):
  - `keygen` writes `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mode 0600, never printed/logged) and `.pub` (SPKI PEM), refuses to overwrite existing keys, and adds the public key (`id: "ed25519:<16 hex of SPKI-DER sha256>"`) to `~/.wise-skill-hub/trusted-keys.json`.
  - `sign` builds a deterministic **catalog summary** `{ version: 1, metadata: { present, sha256 }, items: { skills, agents, mcp, setups, profiles, hooks? } }` (`items.hooks = [{ name, sha256 }]` is added only when the hub has hook definitions, so hubs without hooks keep a byte-identical summary and existing signatures stay valid; hubs with hooks must be re-signed once — older signatures fail with `summary-mismatch`; `registry sign` prints the hooks count) where each item is `{ name, sha256 }` (skills use the same content fingerprint as lock; other items hash their file bytes; symlinked items/files are skipped). It signs `"catalog-summary"` and, when `hub.lock.json` exists, `"hub.lock.json"` with the Ed25519 private key over `wisehub-signature-v1\n<name>\n<sha256>\n`. Preview is default; `--apply` writes `<hubRoot>/hub.signatures.json` (`{ version: 1, algorithm: "ed25519", keyId, publicKey, signatures: { "<name>": { sha256, signature } }, signedAt }`) and backs up an existing differing file under `~/wise-skill-hub-backup-<date>/hub/hub.signatures.json`. `hub.signatures.json` is included in snapshots.
  - Verification uses **only locally trusted keys** (`trusted-keys.json`) or an explicit `--key <public-key-file>`; an embedded `publicKey` alone is never trusted. `trust-key` previews by default and `--apply` adds the key with a backup of the trust store (`~/wise-skill-hub-backup-<date>/registry/trusted-keys.json`). `verify-signature` checks envelope schema, trusted key match, summary digest, lock digest, and both signatures, returning `{ ok, algorithm, keyId, trusted, checks: { catalogSummary: { ok, sha256, expectedSha256, signatureValid }, lock: { ok, present, sha256, expectedSha256, digestMatch, signatureValid } }, errors }` with safe codes (`signature-missing|unsafe|invalid`, `no-trusted-keys`, `trusted-keys-unsafe|invalid`, `key-missing|invalid`, `untrusted-key`, `summary-mismatch`, `lock-missing|invalid|unsafe|mismatch|signature-missing`, `signature-invalid`). Symlink/non-regular key, trust, lock, and signature files are refused.
  - `hub pull --verify-signature [--key <file>]` verifies after `git pull --ff-only` and returns 1 **without syncing** on failure; success logs the verified `keyId` and continues to sync (or skips sync with `--no-sync`). Key rotation/revocation is manual (remove/add entries in the trust store).
- **Opt-in local stats (`registry stats [--json]`)** are disabled by default. Enable only via local user config `"stats": true` (a `hub.json` `stats` field is ignored) or `WISE_SKILL_HUB_STATS=1`. Append-only `~/.wise-skill-hub/stats.jsonl` (mode 0600, 512 KB cap, symlink/non-regular safe, no network) stores only fixed rows: CLI use/error (`{ ts, event: "use", command, status: "ok"|"error" }`, with sub-commands recorded as labels such as `registry queue` / `registry gate`; positional arguments are never written; `registry stats` reports `capped: true` once the file is full) and installations (`{ ts, event: "install", kind: "setup"|"project-install", installed, failed }`, recorded after `setup install --apply` and `project apply --install --apply`). No command arguments, paths, setup names, usernames, or IPs are written. `registry stats --json` returns `{ file: "stats.jsonl", status, version: 1, enabled, events, uses, errors, installs, installFailures, installEvents, lastUsedAt, lastInstallAt, lastErrorAt, byCommand }`; human output prints uses/errors/installed actions/last timestamps or an opt-in hint when disabled.

## Web catalog (`site` / `serve`)

```bash
wisehub site                      # generates ./wisehub-site/index.html
wisehub site --out _site          # specify output directory
wisehub serve                     # http://127.0.0.1:4173/
wisehub serve --port 8080         # change the port
```

`site` generates a single-file static catalog (`index.html`) from `setups/`, `skills/`, `agents/`, and `mcp/` in the hub root. It writes only to the `--out` directory (default `./wisehub-site`). The output loads no external CDN or resources and can be hosted on any static server, intranet, or GitHub Pages.

Example GitHub Actions workflow:

```yaml
name: catalog
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: |
          mkdir -p ~/.wise-skill-hub
          printf '{"version":1,"hub":{"root":"%s"}}' "$GITHUB_WORKSPACE" > ~/.wise-skill-hub/config.json
      - run: npx -y github:canozturk88/wisehub site --out _site
      - uses: actions/upload-pages-artifact@v3
        with:
          path: _site
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

> The workflow writes a bootstrap config first because a clean runner has no user config; without it `resolveConfig()` falls back to legacy mode and reads `~/.agents`, producing an empty catalog. If the `wisehub` repository is private, check it out separately and run `node <tool-dir>/wisehub.js site --out _site`.

`serve` hosts the same catalog over `node:http`, bound to **`127.0.0.1` only**, read-only (`GET`/`HEAD` only; no filesystem writes). Invalid ports (`abc`, negative, `>65535`) and occupied ports produce a clear error and exit code 1. Default port: 4173.

The catalog supports text search and tag filtering in the browser, and one-click copy of the `wisehub setup install <name>` command on each setup card. UI language (`html lang` and labels) follows the configured `lang` (`tr`/`en`).

**Security:** all hub-derived text is HTML-escaped (`escapeHtml`), embedded JSON is sanitized (`<` → `\u003c`), and client JavaScript uses `textContent`/`dataset` only — no external network requests. The catalog is a snapshot; re-run `site` after hub updates.

## Sync options: skill sets, drift adoption, canonical mode

```bash
wisehub sync --set backend --save       # link only the skills of set "backend" and persist the choice
wisehub sync --set none                 # all hub skills (default)
wisehub skill-set list|show backend     # inspect sets
wisehub sync --adopt claude/demo        # preview: adopt the drifted claude copy of "demo" as the hub version
wisehub sync --adopt claude/demo --apply
wisehub sync --prune-redundant --apply  # remove hub links redundant in canonical harnesses
```

- **Skill sets (selective install):** define `sets` in `hub.json` or the user config (`{ "backend": { "skills": ["bmad-*"], "exclude": ["*-test"] } }`), activate one with `activeSet` in the user config or per run with `sync --set <name>` (`--save` persists it; `none` = all skills; `--save` is refused in legacy no-config mode). Only selected hub skills are linked; hub-owned links of unselected skills become `unlink` actions, while foreign links and real copies are never touched. `skill-set list|show` list the sets and the skills they select. Invalid `sets`/`activeSet`/`canonical` values fail with `ECONFIG`.
- **Drift and adoption:** `sync` prints drift names (`skip-drift <harness>/<name>`); `--verbose` lists every skipped item with a reason and `--json` / `report --json` return structured output (actions by kind, drift, skip reasons, backup dir, failed actions). `sync --adopt <harness>/<name> --apply` adopts a drifted harness copy as the hub version (both directories backed up, journaled, every harness relinked); without `--apply` it is a preview. A symlink→copy fallback is reported per item plus in the run summary; dotfiles and symlinks are ignored when deciding whether a copy equals the hub (a stray `.DS_Store` no longer looks like drift), and converting an identical copy no longer creates a backup.
- **Canonical harness mode:** when the hub root is `~/.agents` (legacy personal hub) Codex already reads `~/.agents/skills` natively, so `sync` emits `skip-canonical` instead of linking into `~/.codex/skills`; existing hub links there are reported as `redundant-link` and removed only with `sync --prune-redundant --apply`. Override per harness with `harnesses.<id>.canonical: true|false` (`harnesses --json` shows `canonical`).
- `sync` keeps applying by default when `--apply` is absent; only `--adopt` and `--prune-redundant` require `--apply`.

## Plugin marketplace export (`marketplace`)

```bash
wisehub marketplace                                   # preview (default: Claude Code format, into the hub root)
wisehub marketplace --format agent-plugins --out ~/marketplace --apply
```

`marketplace` exports the hub as a self-contained plugin marketplace tree — one plugin per hub setup: `plugins/<setup>/skills/<skill>/` and `plugins/<setup>/agents/<agent>.md` are copied from the hub, MCP definitions are written with their `${VAR}` placeholders intact (never expanded) and only server fields (`command`, `args`, `env`, `url`, `type`, `headers`). `--format claude` (default) writes `.claude-plugin/marketplace.json` plus per-plugin `.claude-plugin/plugin.json` and `.mcp.json` — the Claude Code layout, which Codex also reads; `--format agent-plugins` writes portable Agent Plugins 1.0.0 packages (`plugin.json`, `mcp.json`; agents are not part of that standard and are skipped with a warning); `--format all` is the union. `--format codex` is refused (`unsupported-format`, exit 1): the official Codex marketplace page does not publish the required `policy`/`category` value sets, and `.claude-plugin/marketplace.json` already serves Codex. Setups from cached `setupSources` are skipped (`externalSetup`); hub hooks are hub-wide and are not attached to plugins (`hooksSkipped`). `--out <dir>` places the tree outside the hub (an `--out` inside a hub content directory is refused as `unsafe-out`). Preview by default; `--apply` backs up existing differing files, appends a journal record (so `backup undo` covers it) and writes atomically. The export is a snapshot — re-run after hub changes; stale `plugins/<setup>/` directories of removed setups are never deleted automatically.

## Agent skill (`skill install`)

wisehub ships with an agent skill (`skill/wisehub/` inside the npm package). Once it is in your hub, Claude Code, Codex, Cursor, opencode, pi or Copilot can run wisehub for you — "are my skills up to date?", "what does my other computer have?", "set up this computer like my Mac".

```bash
wisehub skill install            # preview: source, target, what would change
wisehub skill install --apply    # write into the hub, then `wisehub sync` (links it into your tools)
```

- **Where it lands:** `<hub>/skills/wisehub`, the same place as every other hub skill, so `wisehub sync` links it into each enabled tool and `machine push` shares it like any other skill. The source is the installed package: `npm i -g`, an `npx` cache and a Git checkout all resolve to the same folder.
- **Preview by default.** Without `--apply` nothing is written. `--json` returns `{ ok, applied, action, bundledVersion, source, target, files, added, changed, removed, harnesses, notes, skillSet, backup, journalId, sync }`.
- **`action`:** `install` (the skill is not in the hub yet), `unchanged` (the hub already has this exact copy — nothing is written) or `update` (the copy differs; `changed`, `added` and `removed` list the files). An update backs up the old copy under `~/wise-skill-hub-backup-<date>/hub/wisehub` first, and `wisehub backup undo` restores it. Run the command again after upgrading wisehub — it updates the skill.
- **Never through a link:** a `skills/wisehub` that is a symlink or junction, or not a folder, is refused (`unsafe-target`, exit 1). Hidden files and symlinks inside the source are not copied.
- **Then `sync`:** the same sync as `wisehub sync`, so its rules apply — a `wisehub` entry in `protected`, or an active skill set that does not select it, means the skill is installed into the hub but not linked (the preview prints a note). With `--apply` the exit code is 1 when sync reports a failure; `--json` summarizes it under `sync` (`code`, `counts`, `failed`, `linkedTo`).
- **Locked hubs:** in a hub that has `hub.lock.json`, the skill shows as an *added (unlocked)* skill until the hub maintainers add it or `wisehub lock --apply` records it. In a team, prefer adding it to the hub once.
- **Contents:** `SKILL.md` is the short version an agent loads — what to run for common requests and the rules that matter most; `reference.md` holds every command and rule; `SKILL.tr.md` and `reference.tr.md` are the Turkish versions. The skill grades A (100/100) under `wisehub eval`, and `test/skill-install.test.js` keeps it that way: every CLI command must be documented in both languages.

## Backup and rollback

- `sync` and `apply` copy move/convert/fix-broken sources under `~/wise-skill-hub-backup-<YYYY-MM-DD>/` before modifying them.
- `setup install --apply` and `setup publish` back up differing targets under the same backup directory:
  - hub skill `hub/<name>/`, hub agent `hub/agents/<name>.md`, hub MCP `hub/mcp/<name>.json`
  - setup file `hub/setups/<name>.json`
  - harness agent `agents/<harness>/<file>`, harness MCP config `mcp/<harness>/<file>`
- `apply` with no names (full update) backs up the entire hub and prints a warning.
- **Journaled, atomic, non-overwriting:** every mutating command (`setup install/uninstall/publish`, `sync`, `collection update/add/restore`, `hooks install/remove`, `mcp remove`, `mcp export --apply`, `machine sync --apply`, `machine push --apply`, `profile create`, `project apply`, `registry queue prune`, `marketplace --apply`) writes atomically, never overwrites an earlier same-day backup (`settings.json` → `settings.1.json`, `<skill>` → `<skill>.1`) and appends a record to `~/wise-skill-hub-backup-<date>/journal.jsonl`.
- **`wisehub backup list [--limit <n>] [--json]`** lists backup folders and the most recent journaled operations (default 20); **`wisehub backup undo [--id <id>] [--apply] [--json]`** undoes the latest (or the given) operation from its backup — preview by default, `--apply` restores (exit 1 when nothing can be undone); **`wisehub backup prune [--keep-days <n>] [--apply] [--json]`** deletes backup folders older than N days (default 14; preview by default).
- `sync` and `convert` of an identical copy no longer create a backup (nothing can be lost); a copy that only differs in dotfiles or symlinks is not drift.

## Machines (pair devices)

Whichever computer you move to — a new PC, a Mac, another Windows box — your AI environment should be ready. `wisehub machine …` works like "pair devices": any number of named machines ("Windows 1", "Mac", …) share one hub repository on your GitHub, and the comparison is symmetric for every pair (run it on either side). Secrets never travel: machine states carry names, counts and content hashes only, and MCP definitions are exported with `${VAR}` placeholders.

### First machine — "Windows 1"

```bash
# One-time: which GitHub repository do the machines share?
# Needed for a legacy ~/.agents hub (wisehub keeps a managed clone under ~/.wise-skill-hub/repos/<owner-repo>);
# a git-backed hub created by `wisehub init <repo>` already knows its remote.
# ~/.wise-skill-hub/config.json:  "machine": { "name": "Windows 1", "repo": "https://github.com/<you>/ai-hub.git" }
# (or pass --repo <url> to every push/pull instead of machine.repo)

wisehub mcp export --apply                        # this machine's MCP servers → secret-free mcp/<name>.json
wisehub machine push "Windows 1" --apply --setup   # machines/windows-1.json + hub content + setups/windows-1.json → commit + push
```

Preview by default: without `--apply`, `machine push` writes nothing and runs no git command. Content is included by default (`--no-content` pushes the state file only); `--setup` also writes `setups/windows-1.json` (recommended by this machine) and creates `hub.json` with that default setup when the repository has none. `--update` runs `collection update --all` first, `--message`/`--tag` customise the commit, `--json` gives the structured plan/result. Exit 1 means nothing was pushed.

### Second machine — "Mac"

```bash
npx -y github:canozturk88/wisehub init https://github.com/<you>/ai-hub.git   # git-backed hub at ~/.wise-skill-hub/hub
wisehub machine pull                              # git pull --ff-only + compare with "Windows 1" (preview)
wisehub machine pull --apply                      # install/update what is missing or older here, then `wisehub sync`
wisehub machine save "Mac"                        # remember this computer (machines/mac.json + local identity)
wisehub machine push "Mac" --apply                # publish its state so "Windows 1" can compare against it
```

Back on Windows 1, `wisehub machine pull` (or `wisehub machine compare Mac`) shows what the Mac has that Windows 1 does not; `wisehub machine pull --apply` takes it. Repeat on every further machine — `machine list` shows them all, newest first.

On the default `~/.agents` hub (no `init`) the same step is `wisehub machine pull --repo <url> --apply`. It works from the managed clone, so after installing the skills it also **brings the rest of the hub** from the repository (1.24.0):

- `agents/<name>.md`, `mcp/<name>.json` and `setups/<name>.json` that exist only on the other machine — created, never overwritten: a file that is already on this machine stays as it is, nothing is deleted, and a file that is not valid JSON is skipped;
- the `catalog.json` entries of the repository for the items this machine has — entries the local catalog lacks are added, and a local entry's accepted findings are completed with the repository's. The other fields of a local entry are kept, the old catalog is backed up, and an invalid catalog on either side is left untouched.

The preview lists what will be brought ("Also from the repository:"), the security gate scans these files the same way as skills, and every created file is journaled (`wisehub backup undo`). Afterwards run `wisehub setup list` and `wisehub setup install <name>` to put the agents and MCP servers into your tools — the setup the other machine published with `machine push --setup` (for example `windows-1`) is the one that mirrors it. Hooks and profiles are not brought to a default hub; for those use a git-backed hub (`wisehub init`).

### Reading the report

`machine pull`, `machine compare` and `machine sync` print the same sections (also as `--json`, and `machine compare --md <file>` writes them as markdown). Default target is the most recently saved *other* machine; `--target <machine>` (slug or name) or `machine compare --all` picks another.

| Section | Meaning | What to do |
|---|---|---|
| **To install** | missing here, present in the shared repo | `machine pull --apply` / `machine sync --apply` installs it (with backup) |
| **To update** | different content and the other machine has the newer version | applied the same way; the old copy is backed up (`wisehub backup undo`) |
| **Only here** | this machine has it, the other does not | share it: `machine push --apply` (content is included by default) |
| **Differs — needs a decision** | different content, no version information to tell which is newer (or equal versions with different bytes) | decide manually; `machine sync <target> --force --apply` takes the other machine's copy |
| **Newer here** | this machine has the newer version | the other machine should `machine pull` |
| **Excluded on this machine** | skills listed in `machine.exclude` (user config) — dropped from both sides | nothing; they intentionally stay machine-specific |
| **Missing local env** | `${VAR}` names used by the involved MCP definitions (hub `mcp/` + repo `mcp/`) that are not set here — names only, with the servers using each | set them on this machine before `wisehub sync` |
| **Agents · MCP servers · Setups** | names that exist only on the other machine | `machine pull --apply` brings the files from the repository when it has them (see "Second machine" above) |
| **Security scan — incoming content** | `wisehub security scan` findings for the skills, agents, MCP servers and setups about to be copied | see the gate below |

Then agents / MCP / setups / harness differences and OS notes (link type, command shims, exec names, path separators, file modes, case-sensitive filesystem — only when the two platforms differ). The "everything matches" line is printed only when the core comparison is empty.

### The security gate and `--allow-insecure`

Before `machine sync --apply` / `machine pull --apply` copies a skill, an agent, an MCP server definition or a setup from the repo, the static scanner (`wisehub security scan`) runs on exactly the items that would be copied (agents, MCP servers and setups are listed as `agents/<name>`, `mcp/<name>`, `setups/<name>`): a `high` finding **blocks** the item (reason `blocked-security`) unless `--allow-insecure` is given (then it is listed as "allowed with --allow-insecure"); `medium`/`low` findings are printed as warnings. The preview runs the same gate, so what preview blocks, apply blocks; an apply that leaves blocked skills exits 1 and lists them. The findings are static heuristics, not a guarantee — read them before bypassing the gate. Findings the hub's `catalog.json` accepts (`acceptedFindings`, see `wisehub security accept`) do not block; the report lists them as accepted under the security section.

### `machine.exclude` — "only on this machine"

Some skills intentionally stay machine-specific (a Windows-only tool, an experimental copy). List their names in the **user** config (`~/.wise-skill-hub/config.json`): `"machine": { "exclude": ["my-local-tool"] }`. They are dropped from both sides of every comparison and reported under "Excluded on this machine" (here / there / here + there). Invalid values fail with `ECONFIG`.

### Line endings — why hashes match across Windows and macOS

`machines/<slug>.json` stores SHA-256 hashes of the working tree, so file bytes must be identical on every machine. Git's `core.autocrlf=true` (the Windows default) rewrites LF → CRLF on checkout and would make an identical skill compare as "differs". wisehub therefore keeps bytes exact:

- every hub clone it makes (`init`, setup sources, the managed clone) runs `git clone -c core.autocrlf=false`, and managed clones get `core.autocrlf=false` set locally; an existing managed clone that still converts line endings is re-checked out to the committed bytes on the next pull (`renormalize-skipped-dirty` when it has local changes — nothing is overwritten).
- `machine push --apply` on an in-place (git-backed) hub whose effective `core.autocrlf` is `true` sets `core.autocrlf=false` locally and re-checks out the tracked files (left untouched with a warning when the working tree has local changes), and creates a `.gitattributes` containing `* -text` when the repository has none. An existing `.gitattributes` is never modified; you get a warning if it has no `* -text` rule. Both steps are listed in the preview. When git cannot re-check out some tracked files (for example files inside a folder that belongs to another application and is not writable), the step still counts as done: the files that still differ are counted and listed in a warning, they are committed with their current bytes, and `.gitattributes` is still created.

Commit the `.gitattributes` and do not enable autocrlf in the hub repository — otherwise identical files may compare as different across machines.

### Two hub modes

- **Git-backed hub** (`wisehub init <repo>`; hub at `~/.wise-skill-hub/hub`): `machine push` commits and pushes in place (git commands run at the work-tree top level); `machine pull` runs `git pull --ff-only` in the hub (git itself refuses to overwrite local changes); `sync`/`pull --apply` never copy skills — the content already arrived via git — so their `--apply` value is the hub → harness fan-out (`wisehub sync`).
- **Legacy `~/.agents` hub** (no git): needs `machine.repo` (user config) or `--repo`; wisehub keeps a managed clone under `~/.wise-skill-hub/repos/<owner-repo>` (`git pull --ff-only`, never reset; a dirty clone is refused with `dirty-worktree`), mirrors the hub areas (`skills/`, `agents/`, `mcp/`, `setups/`, `profiles/`, `hooks/`, `catalog.json`, `hub.lock.json`, `hub.signatures.json`, `hub.json`) into it by content hash on push (symlinks, dotfiles and files > 10 MB are skipped; nothing is deleted), and copies skills from the clone on sync — since 1.24.0 also the agents, MCP server definitions and setups that are missing here and the repository's `catalog.json` entries (see "Second machine" under Machines). `machine list` / `compare` / `sync` use an existing clone without touching the network (no clone, no pull).

### Limitations

- No background or automatic sync: every pull and push is an explicit command.
- `machine sync` updates skills only; agents, MCP server definitions and setups are brought from the repository when they are missing here, but an existing local file is never updated or overwritten, and hooks and profiles are not carried — use a git-backed hub for those.
- Legacy hubs need `machine.repo`; without it `push`/`pull` stop with a hint (`no-repo`).
- Cross-machine hashes depend on the line-ending rule above.
- State files are read-only comparisons of names and hashes; they never contain file contents, env values or URLs with credentials.

## MCP export (`mcp export`)

`wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]` captures the MCP servers configured on *this* machine — Claude Code (`~/.claude.json`), Cursor (`~/.cursor/mcp.json`), Codex (`~/.codex/config.toml`) — as harness-independent hub definitions `mcp/<name>.json` you can commit and share through the hub. Preview by default; `--apply` writes atomically, backs up an overwritten definition (never overwriting a same-day backup) and journals one `mcp export` record for `wisehub backup undo`; `--overwrite` replaces a differing existing definition (otherwise it is reported as `skip-exists`; identical → `unchanged`); `--harness` limits the sources; the first harness wins for duplicates.

Security model — no secret value is ever written, printed or returned:

- Every `env`/`headers` value, secret-like CLI argument (`--token=…`, `--api-key …`, `token=x`) and URL credential (userinfo password, secret-like query/fragment parameters) becomes a `${VAR}` placeholder: an exact `${VAR}` is kept; otherwise the value is matched against this machine's environment (`env[key]`, case-insensitive key, then any variable holding the same value) and replaced by that name; otherwise it is derived from the key (`apiKey` → `${API_KEY}`) and flagged `needsLocalEnv` (warning `needs-local-env`) — "set this on every machine", listed by name only.
- Only non-secret literals stay literal: booleans, numbers and config-style values (`DEBUG`, `NODE_ENV`, `LOG_LEVEL`, `AWS_REGION`, `Content-Type`). Ordinary literals (`true`, numbers, any value shorter than 8 characters) are never turned into placeholders; secret-like keys never keep a literal.
- Anything that cannot be represented safely makes the whole server `skip-unportable` instead of risking a leak: a token that matches no environment variable (`sk-…`, `ghp_…`, JWT, …), an unparseable URL, repeated secret-like parameters with different values, a token-like path segment. Invalid names and unparseable entries are skipped with a reason; parser error messages are never surfaced (they can echo the offending token).
- Symlinked harness configs are not read; symlinked targets are not written. Residual risk: a positional argument or path segment that is a secret but matches neither an env value nor a known token format — review the produced `mcp/*.json` before committing.

## Cross-machine transfer (Windows ↔ macOS)

Without a shared repository each machine has an independent hub; use the transfer commands for a one-off copy (for an ongoing multi-machine setup use [Machines](#machines-pair-devices) instead):

1. `wisehub export-hub [file] [--json]` — creates `~/wisehub-export-<date>.tar.gz` (hub + lockfile + `.wisehub-manifest.json`, sha256 + size per file).
2. Copy the archive to the other machine.
3. `wisehub import-hub <file> [--no-verify] [--json]` — verifies the integrity manifest (a mismatch is refused unless `--no-verify`; a missing manifest only warns), refuses symlink / non-regular entries (`skipped-symlink`) and skips dot-entries such as `.git` as non-skills, then previews: identical/missing/different report; writes nothing.
4. `wisehub import-hub <file> --apply` — missing items are copied; differing items are backed up under `~/wise-skill-hub-backup-<date>/hub/` and overwritten; the lockfile is written atomically only when something merged; automatic sync links new skills into harnesses. `git clone` (used by `init` and setup sources) receives `--` before its positional arguments; option-like URLs, `ext::` transports and option-like branch names are rejected.

> Import updates greedily (overwrites differing items after backup). Protected names (`aso`, `ego-browser`) and local symlinks are never touched.
>
> `export-hub`/`import-hub` hand `tar` no path at all (the folder is the working directory, the archive travels through a file descriptor), so both Windows tar programs work (bsdtar and Git's GNU tar) and paths with non-ASCII characters — a Turkish user name such as `Çağla` — are safe throughout: backups, restores and imports use an internal recursive copy for such paths, because Node's `fs.cpSync` on Windows writes into a garbled folder name there. `export-hub` stops with a clear message when the output folder does not exist.

## Platform notes

- Paths are derived from `os.homedir()`; the same directory layout applies on Windows, macOS, and Linux.
- Link type is automatic: junctions on Windows, symlinks on macOS/Linux; copy fallback if links are unavailable.
- On macOS the CLI can be invoked the same way: `npx -y github:canozturk88/wisehub <command>`.

## Testing

```bash
npm test   # node --test — root wisehub.test.js + test/*.test.js
```

CI (`.github/workflows/ci.yml`) runs `npm test` on every push/PR on Ubuntu and Windows with Node 22, 24, and 26 (6-cell matrix, 15-minute timeout, same-ref concurrency cancellation); the macOS Intel job (`macos-15-intel`, Node 22) runs through manual `workflow_dispatch` (Node.js >= 22 is required; Node 18 and 20 are end-of-life). Test runs use temporary HOME directories — the CLI is never pointed at the real home directory.

Safety tests (`node --test test/safety.test.js`) run the CLI under a preload filesystem guard (`scripts/fs-guard.cjs`) with a temporary HOME: mutations outside the temp HOME are blocked, preview/read-only commands must leave the HOME tree byte-identical, and symlink/path-traversal inputs are verified against a canary directory.

### Release process (maintainers)

1. Bump `package.json` `version`, add the `CHANGELOG.md` entry, update the version literals in the READMEs, `docs/report*.md`, `docs/templates/hub-pr-ci.yml` and `site/index.html`; `npm test` must be green.
2. Commit and push a tag `v<X.Y.Z>` — it must equal `v` + the `package.json` version.
3. `.github/workflows/release.yml` runs on `v*` tags only: checkout, Node 22, `npm test`, "tag must match package.json version", then `npm publish --provenance --access public` through npm trusted publishing (OIDC) — no npm token is stored anywhere.
4. The publish job is gated: it runs only when the repository variable `NPM_TRUSTED_PUBLISHING` is `enabled` (repository Settings → Secrets and variables → Actions → Variables). Until then a tag push leaves the job skipped instead of failing; set it to anything else to pause releases.
5. npm trusted publisher (npmjs.com → package `wisehub` → Settings → Trusted Publisher → GitHub Actions): organization/user `canozturk88`, repository `wisehub`, workflow filename `release.yml`, environment name empty, "Allow npm publish" checked. **Not configured yet** — until it is (and the variable is `enabled`), publishing is done manually with a token (`npm publish` from a maintainer machine) and the workflow only exercises the test + tag check path.

## Scope and roadmap

- **M1** complete: config layers, multi-harness adapters, Git hub root, `init`, `hub pull`, `report`/`sync`/`check`/`apply`.
- **M2** complete: setup schema/sources, `setup list/show/install/publish`, agent (Markdown + Codex TOML) and MCP (JSON merge + Codex `[mcp_servers.<name>]` TOML table merge) installation, `scan`, `init` default setups.
- **M2.5** complete: static/local web catalog (`site` / `serve`).
- **Quality layer** complete: static hub health check (`doctor`), MCP health (`mcp list|doctor|test`), `harnesses --json` (with `hooks` capability metadata), static security scan (`security scan`), local hub snapshots (`snapshot`), dependency declarations + version check (`deps`, `version`), project profiles (`profile`), static skill evaluation (`eval`), and registry (`registry index|serve`) with dashboard and optional token-gated publishing.
- **Advanced extensions** complete: skill frontmatter versions + semver `skillRanges` constraints, deterministic `hub.lock.json` + `outdated` drift check, secret-free environment snapshots (`env snapshot|compare`), project-scoped `.wise/profile.json` (`project detect|apply|report`), and opt-in OpenAI-compatible model review (`eval --model`).
- **Corporate catalog (phase 4.1)** complete: optional `catalog.json` ownership/status/tags/notes metadata, per-item trust badges from doctor/security/eval/deps/lock, `/api/v1/search` filters, filterable dashboard, local publish audit log + `registry audit`; snapshot scope includes `catalog.json`.
- **Contribution workflow (phase 4.2)** complete: Git PR + `registry gate` CI checks with workflow/CODEOWNERS templates, optional local JSON approval queue (`registry submit`, `registry queue list|show|approve|reject`) with preview-by-default, revalidation, static security scan blocking, backups, and queue audit rows; token publish API also enforces the security scan.
- **History, signing & stats (phase 4.4)** complete: `registry history` (Git/snapshots/lock/metadata + breaking warnings), Ed25519 `registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature`, and opt-in local `stats.jsonl` counters (`registry stats`).
- **Hardening + selective install (1.20.0)** complete: command-scoped help, `--version`/`--verbose`, flag allow-lists with exit code 2 for usage errors, `backup list|undo|prune` with journaled atomic writes everywhere, shell-less process spawning, Markdown-aware security scanner with a test corpus, signed hooks + relative-command refusal, key-preserving Codex TOML merge, reversible `collection update` (`--restore`, `--all`, `--add-new`, `collection add`, SHA pins), `usage`, `context`, `doctor --spec`, `mcp remove`, `setup uninstall`, `init --dry-run`, skill sets + canonical mode, `snapshot prune`, transfer integrity manifest, `marketplace` export, registry hardening (queue prune, audit `--verify`, pre-auth rate limit, response memoization).
- **Machine sync + `mcp export` (1.21.0)** complete: named machines (`machine save|list|compare|sync|push|pull`) sharing one hub repo (in-place git-backed hub or managed clone), secret-free state files, symmetric compare report, security gate for incoming skills (`--allow-insecure`), missing local env names, `machine.exclude`, byte-exact line endings (`core.autocrlf=false`, `.gitattributes` `* -text`), `mcp export` with `${VAR}` placeholders, and the gated trusted-publishing workflow `release.yml`.
- **Intranet SSO/roles (phase 4.3)** complete: `registry serve --trusted-proxy` (trusted-proxy CIDR boundary, forwarded user/group headers, `--roles-file` group→role mapping, optional local `--jwks-file`/JWT verification, in-memory `--rate-limit`, authorized queue/publish/audit HTTP routes, configurable `--bind`); item 4 (corporate registry) complete (phases 4.1-4.4).
- **Agent skill + `skill install` (1.22.0)** complete: the bundled skill is a short `SKILL.md` (what to run for common requests, the rules that matter most) plus a full `reference.md`, in English and Turkish; `wisehub skill install` installs or updates it into the hub (preview by default, backup + journal, then sync).
- **Security scanner precision + accepted findings (1.23.0)** complete: argument-less `curl | sh` mentions are low instead of high, the `irm` alias is caught, and `catalog.json` `acceptedFindings` (written by `wisehub security accept`) lets reviewed findings be listed without blocking the machine gate, `registry gate` or the badges.
- **The rest of the hub on a default hub (1.24.0)** complete: `machine pull --apply` / `machine sync --apply` now also create the agents, MCP server definitions and setups that are missing here from the repository and bring its `catalog.json` entries, so an acceptance made on one machine reaches the others; the security gate scans those files too. `security accept` says when nothing would change. The test suite no longer leaves temp folders behind.
- MCP writes are supported on JSON-config harnesses (`claude`, `cursor`) and Codex TOML (`~/.codex/config.toml`, `[mcp_servers.<name>]` tables); other harnesses report `harness-mcp-unsupported`.
- **Managed hooks:** hub-defined hooks (`hooks/*.json`) are installed/removed with `hooks list|status|install|remove` (preview by default, backups, exact-entry state tracking, symlink refusal, Claude/Codex/Cursor adapters). `hooks` capability metadata is exposed by `harnesses --json`; `doctor` validates hook definitions and `security scan` scans hook commands.
- In a company hub, skill updates are performed with `hub pull`; `apply` skips the skills CLI step.

## License

MIT — see [LICENSE](../LICENSE).

## Policies

- `apply` and migrations are run manually by the user (report-then-approve policy).
- A skill copy that differs from the hub ("drift", reported as `skip-drift`) is never overwritten automatically — only reported.
- **Protected names** are skills that maintain their own folder — `aso` and `ego-browser` by default; the list is the `protected` field of the user config and of `hub.json` (merged). `sync` neither moves such a folder into the hub nor converts it to a link, and creates no links to it in other tools; `import-hub`, `snapshot restore`, `collection update` and `setup install` skip it (`skip-protected`).
- **Foreign links** are symlinks or junctions in a tool's skill folder that point somewhere other than the hub — created by another tool or by hand. `sync` never deletes, re-points or converts them (`skip-foreign`); it manages only the links that point to the hub, and cleans up a dead link whose target is gone.
