# wisehub — Project Report

**Version:** 1.19.2 · **License:** MIT · **Platforms:** Windows, macOS, Linux · **Runtime:** Node.js ≥ 22, zero npm dependencies

## Executive summary

wisehub is a CLI tool for managing AI coding environments at team scale. It centralizes skills, agent definitions, MCP server configurations, and recommended "setups" in one Git-based hub repository, then distributes them to the coding harnesses developers actually use — Claude Code, opencode, pi, Codex, Cursor, GitHub Copilot, or custom harnesses.

It is designed for companies and software departments that want a single internal source of truth for their AI tooling: a new developer gets a repository URL, runs one command, and receives the company's recommended environment on their machine. Updates flow through Git (`hub pull`), recommendations are reviewable and versionable, and every installation is previewed, backed up, and reversible.

## Problem

AI coding assistants have fragmented skill and tool ecosystems:

- Each harness stores skills, agents, and MCP configurations in different directories and formats.
- Developers maintain personal copies that drift across machines (e.g., a Mac and a Windows workstation).
- Teams have no shared, reviewable way to distribute recommended skills, agents, and MCP servers.
- Manual setup is error-prone: overwriting existing configs, breaking symlinks, or losing customizations.

wisehub addresses this with a hub-centric model, adapter-based harness support, and a safety-first command design.

## What it does

### 1. Single hub, many harnesses

- The hub is a directory (personal/legacy `~/.agents/skills` or a cloned company hub at `~/.wise-skill-hub/hub`).
- Skills are linked into every enabled harness using junctions on Windows (no admin rights) and symlinks on macOS/Linux, with a copy fallback.
- Built-in harness adapters: `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`; custom harnesses can be configured with their own directories.
- `sync` enforces visibility: creates missing links, converts identical copies to links, moves orphan copies into the hub, removes dead links, and reports drift without overwriting it.

### 2. Update checks and controlled updates

- `check` reports outdated skills (GitHub commit date/SHA versus the lockfile) and configured versioned tools (via the generic `updates` map and npm), read-only.
- `apply` backs up the hub, runs the skills CLI update on the legacy hub root (skipped for company hubs), runs a configured update command with `--update <id>`, and re-syncs.
- `hub pull` updates a company hub with `git pull --ff-only` and syncs.
- `report` prints an inventory matrix (skill × harness) plus drift, orphan, broken-link, and hub-less findings.

### 3. Configuration layers with safe defaults

- Two layers: user config (`~/.wise-skill-hub/config.json`) and company hub config (`<hubRoot>/hub.json`), with CLI flags taking precedence.
- Scalars override; `protected` unions; `updates` merge per key; `setupSources` deduplicate; `defaultSetups` comes from the hub.
- Legacy mode: if no user config exists, behavior remains compatible (personal hub at `~/.agents`, three legacy agents enabled, Turkish messages).
- Invalid JSON or unsupported `lang` fails with a clear error and exit code 1 — never silently.

### 4. Company onboarding in one command

```bash
npx -y github:canozturk88/wisehub init <hub-url>
```

- Clones the company hub, writes the user config, detects installed harnesses, previews the synchronization plan, and applies it after approval (`--yes` for automation).
- An existing personal hub (`~/.agents`) is never modified; an existing config is never overwritten.
- Hub `defaultSetups` are previewed and installed after approval.
- Supports `--dir`, `--harnesses a,b`, `--lang tr|en`.

### 5. Recommendation layer: setups

A "setup" is a named recommendation bundle of skills, agents, and MCP servers:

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

Commands: `setup list [--refresh] [--source]`, `setup show`, `setup install [--apply] [--locked]`, `setup publish`.

- **Preview by default:** `setup install` never writes without `--apply`.
- **Skill installation:** missing items are copied into the hub; identical items are skipped; differing hub items are backed up and overwritten; protected names and local symlinks are never touched.
- **Agent installation:** canonical Markdown definitions are copied to Claude/opencode-style agent directories; Codex agents are converted to TOML.
- **MCP installation:** JSON configurations (`~/.claude.json`, `~/.cursor/mcp.json`) are merged while preserving all other keys; Codex MCP servers are merged as `[mcp_servers.<name>]` tables in `~/.codex/config.toml` (stdio: `command`/`args`/`env`; HTTP: `url`/`http_headers`) while preserving unrelated tables and comments. Metadata is stripped; `${VAR}` environment placeholders are expanded and missing variables abort that write (`env-missing`). Corrupt harness configs and unsafe inline/dotted Codex definitions are never overwritten (`mcp-config-invalid`).
- **Sources:** additional Git repositories can be declared in `setupSources`; only `setup list --refresh` accesses the network, everything else works from a local cache offline.
- **Provenance and lockfile:** items copied from a setup are recorded in `.skill-lock.json` with `sourceType: "setup"` so update checks skip them.
- **Lock enforcement (`--locked`):** requires a valid `hub.lock.json` and simulates the resulting hub (planned `hub-skill-copy`/`hub-skill-overwrite` source fingerprints and versions included) against locked skills. Failures emit `lock-missing`, `lock-invalid`, or `lock-mismatch` (`unlocked` added / `missing` removed / `changed` version or hash), set `plan.lockedBlocked`, exit 1 in preview and `--apply`, refuse all writes (also in `applyInstallPlan`), and skip sync; a matching source skill may restore drift to locked content. Matching locks allow non-hub-skill setup writes; locked applies re-verify `outdated` afterward.
- **Backups:** all overwrites go under `~/wise-skill-hub-backup-<date>/`.

### 6. Project scanning

- `scan [dir] [--json]` detects a project's technology stack from file names and manifests only (`package.json`, `tsconfig.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, Dockerfiles, Compose files, etc.).
- Never reads `.env*` files; performs no network access.
- Detected tags (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`) are matched against setup tags; matches are ranked by score.
- `--json` returns a stable contract for agents and automation: `{ detectedTags, recommendations }`.

### 7. Web catalog

- `site [--out <dir>]` generates a self-contained static HTML catalog (`index.html`) with embedded JSON, server-rendered cards, text search, tag filters, and one-click copy of install commands. No CDN or external resources.
- `serve [--port]` hosts the same catalog read-only on `127.0.0.1` (GET/HEAD only, default port 4173, clear errors for invalid/occupied ports).
- Output is safe for static hosting (GitHub Pages, intranet); a GitHub Actions workflow example is included.
- All hub-derived text is escaped (XSS-safe), including the embedded JSON payload.

### 8. Cross-machine transfer and backups

- `export-hub` / `import-hub` package a hub and lockfile into a portable archive with a diff preview and backup-on-apply.
- Backup and rollback paths are deterministic: `~/wise-skill-hub-backup-<YYYY-MM-DD>/` with per-type subdirectories.

### 9. Static hub health check (`doctor`)

- `doctor [--strict] [--json]` audits hub skills, agents, MCP definitions, setups, and harness compatibility statically, read-only, and offline (never writes files, never reads `.env*`; symlinked entries are skipped).
- Tolerant SKILL.md frontmatter parsing handles multi-line YAML, quoted values, folded/literal blocks, continuation lines, and CRLF/BOM.
- Detects missing/invalid metadata, broken relative references, duplicate skills, unused files (`info`), invalid agents/MCP/setups, dangling setup references, and unsupported harness capabilities.
- Deterministic score `max(0, 100 - 10×errors - 3×warnings - min(infos, 5))` and grade (A≥90, B≥80, C≥70, D≥60, else F); exit 1 on errors or (`--strict`) warnings; `--json` exposes the stable `{ score, grade, summary, issues }` contract.
- `harnesses --json` exposes the harness compatibility matrix as a JSON array.

### 10. MCP health (`mcp list` / `mcp doctor` / `mcp test`)

- `mcp list [--json]` catalogs hub `mcp/<name>.json` definitions: transport, command or redacted URL, env variable **names** only, description, and referencing setups. JSON contract: `{ servers: [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- `mcp doctor [--json]` is a static, offline audit of hub MCP definitions and enabled harness MCP configs (`claude`/`cursor` JSON, `codex` TOML `~/.codex/config.toml`, custom) using stable issue codes (`mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url`, `mcp.no-description`, `harness.mcp-config-invalid`, `harness.mcp-server-invalid`); statuses are `failed`/`warning`/`healthy`, exit 1 when any server failed. JSON contract: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues }] }`.
- `mcp test <name> [--live] [--timeout <ms>] [--json]` runs the same static rules for one server; `--live` (only when static checks have no errors) expands `${VAR}` placeholders and probes the server with `initialize` + `tools/list` over stdio NDJSON or Streamable HTTP (JSON/SSE, `Mcp-Session-Id`), adding `mcp.live-failed` on failure. `--timeout` must be a positive integer in ms (default 10000). JSON contract: `{ name, source: "hub", transport, status, issues, live: { ok, tools } | null }`.
- **Secret-safe:** env/header values and server stderr are never printed; env appears by name only, URLs are redacted (no userinfo/query/fragment), and known sensitive values (length ≥ 3) in probe errors are masked as `***`. Static commands never open sockets or spawn processes; only `mcp test --live` executes the configured server or makes HTTP requests.

### 11. Security scan (`security scan`)

- `security scan [--strict] [--json]` statically scans hub content (`skills/` and `agents/` recursively plus `mcp/*.json`) for risky patterns: destructive commands, remote code execution, credential access, data exfiltration, prompt injection (skills/agents only), hardcoded secrets, suspicious URLs, secret env reads, and plain HTTP URLs.
- Read-only, offline, and heuristic: never writes files, never reads `.env*`, and skips hidden entries, symlinks, binary files, and files over 512 KB; prints a disclaimer in human output and as the JSON `disclaimer` field because findings are not a security guarantee.
- Finding shape `{ severity, code, file, line, message }`, sorted high→medium→low, file, line, code; `--json` contract `{ summary: { high, medium, low, filesScanned }, findings, disclaimer }`.
- Exit code 1 on any high finding; with `--strict`, also on any medium finding; low never fails.
- Secret-safe: messages never include matched tokens, secret values, or URLs; MCP literal secrets show only the field name, and `${VAR}` placeholders are not treated as secrets.

### 12. Hub snapshots (`snapshot`)

- `snapshot create [label] [--json]`, `snapshot list [--json]`, `snapshot show <id> [--json]`, `snapshot diff [<id>] [--json]`, `snapshot verify <id> [--json]`, and `snapshot restore <id> [--apply] [--json]` work on local snapshots under `~/.wise-skill-hub/snapshots/<id>/` (`manifest.json` + `content/`), outside the hub Git repository. No network access and no processes are started.
- **Scope:** `skills/`, `agents/`, `mcp/`, `setups/`, and `profiles/` recursively plus root `hub.json`, `.skill-lock.json`, and `hub.lock.json`; hidden (`.`) entries (except those root files), symlinks/junctions, and `.git` are skipped; binary files are copied byte-for-byte.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256 }] }` with sorted POSIX relative paths and lowercase SHA-256; IDs are validated UTC timestamps (`YYYYMMDD-HHMMSS`, `-2`… on collision), labels are trimmed (max 80 chars, no control characters). Manifest paths are validated against path traversal on load (only the five roots or the root files; no absolute paths, `..`, `.`, empty segments, `\`, or NUL) → `SNAPSHOT_INVALID`. Snapshot load/verify also reject symlinked snapshot roots, symlinked snapshot directories, and symlinked intermediate content directories.
- **`diff`:** compares a snapshot (latest by default) with the current hub; JSON contract `{ snapshot, summary: { added, removed, changed, unchanged }, changes: [{ path, status }] }`.
- **`verify`:** checks presence, size, and SHA-256 of every manifest entry in `content/`; JSON contract `{ snapshot, ok, checked, problems: [{ path, reason }] }`; exit 1 on any problem.
- **`restore`:** preview by default (writes nothing). `--apply` copies missing files and backs up differing files under `~/wise-skill-hub-backup-<date>/hub/<relative path>` before overwriting; extra hub files are never deleted; protected names (`skip-protected`), symlink/junction targets (`skip-symlink`), and non-regular-file targets (`skip-other`) are skipped; corrupt snapshots are rejected before any write. JSON contract `{ snapshot, applied, backupDir, summary: { restore, overwrite, skipProtected, skipSymlink, skipOther, unchanged, failed }, changes: [{ path, action }], failures }`.
- **Exit codes:** `0` on success; `1` on errors (`SNAPSHOT_NOT_FOUND`, `SNAPSHOT_INVALID`, `SNAPSHOT_CORRUPT`, invalid id/label), verify problems, restore write failures, unknown subcommands or missing `<id>`, and `diff` with no snapshots.

### 13. Dependency declarations and version (`deps` / `version`)

- Optional `skills/<name>/deps.json` declares external dependencies with `version: 1` and arrays `skills`, `agents`, `mcp`, `commands`, and `env` (missing fields default to `[]`; arrays are deduplicated and sorted). Unknown fields, non-array values, invalid names, and non-`1` versions are rejected. Hub names use `[a-z0-9][a-z0-9._-]*` (`..`, `/`, absolute paths rejected), commands `[A-Za-z0-9][A-Za-z0-9._+-]*`, and env names `[A-Za-z_][A-Za-z0-9_]*`.
- `deps list [--json]` scans non-hidden, non-symlink skill directories for `deps.json`; symlinked/junction or non-regular `deps.json` files are skipped and never opened or read; JSON contract `{ declarations: [{ skill, file, valid, deps, error }] }` with POSIX relative `file`.
- `deps check [--strict] [--json]` validates schema and hub references (skills, `agents/*.md`, `mcp/*.json`), skill→skill cycles (canonical, deduplicated, sorted), PATH command presence, and env variable presence. Issue shape `{ severity, code, skill, target, message }` with codes `deps.invalid`, `deps.missing-skill`, `deps.missing-agent`, `deps.missing-mcp`, `deps.cycle` (`error`) and `deps.command-not-found`, `deps.env-missing` (`warn`). JSON contract `{ summary: { skillsChecked, declarations, errors, warnings }, issues, ok }` with `ok = errors === 0`; exit 1 on errors, or with `--strict` on warnings.
- `deps tree <skill> [--json]` resolves transitive dependencies: unique post-order `skills` (root excluded), unioned/sorted `agents`/`mcp`/`commands`/`env`, sorted `missing: [{ from, type, name }]`, canonical `cycles: [[...]]`, and `invalid: [{ skill, error }]`. `ok` is true only when all three are empty; exit `ok ? 0 : 1`. Invalid or unknown skill names (including `../evil`) fail with `DEPS_NOT_FOUND` (exit 1) before path resolution.
- **Env privacy:** env variables are checked and reported by name only; env values are never printed in human output or JSON.
- `version [--json]` compares the `package.json` CLI version with `hub.json` `minCliVersion` using strict `X.Y.Z` semver (no ranges); JSON contract `{ name, version, node, hub: { minCliVersion, compatible } }`. Missing/null `minCliVersion` is compatible; malformed or newer requirements set `compatible: false` and exit 1; string `minCliVersion` values are preserved as-is and non-string raw values are JSON-stringified.
- **Skill versions + ranges:** optional `version: X.Y.Z` in SKILL.md frontmatter; `deps.json` `skillRanges` maps skills (also listed in `skills`) to semver ranges (`^`, `~`, `>=`, `<=`, `>`, `<`, exact, `*`, space-separated AND). `deps check` adds `deps.version-unsatisfied` (`error`) and `deps.missing-version` (`warn`); `deps tree` includes merged `skillRanges` when present.
- **`lock [--apply] [--json]`** builds `{ version: 1, generatedAt, skills: { <name>: { version, sha256 } } }` (fingerprint over regular non-hidden skill files); preview by default, `--apply` writes `<hubRoot>/hub.lock.json` (refuses symlink/non-regular targets). **`outdated [--json]`** compares the current hub with `hub.lock.json` and reports `added`, `removed`, `changed` (versions/hashes), exiting 1 on drift or missing lock. **`outdated --upstream`** adds opt-in network checks: `.skill-lock.json` entries for locked hub skills (excluding `sourceType: "setup"`) are queried through GitHub (`checkUpstream`), configured `updates` tools through `checkUpdate` (npm), and `catalog.json` GitHub collection sources through `checkCatalogUpstream` (latest release/tag vs detected local version); result gains `upstream: { skills, tools, collections, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors }, outdated }` and exits 1 on local drift, upstream outdated, or upstream errors. Default `outdated` stays offline and never calls `fetch`/`npm`. `check [--json]` reports the same sources without requiring `hub.lock.json` (JSON: `{ lock, tools, collections, collectionSummary, noSource, summary }`); `check` remains read-only and exits 0 with advisory findings.
- All `deps` and `version` commands are read-only and offline: nothing is installed or executed, and no files are written (`lock --apply` is the only write and is explicit).

### 14. Project profiles (`profile`)

- `profiles/<name>.json` defines a project archetype: `version: 1`, `name` (matching the file name), non-empty `description`, non-empty `tags` from the `scan` tag vocabulary, optional `setups`/`skills`/`agents`/`mcp` name arrays (deduplicated and sorted), and optional `notes`; unknown fields are rejected. Hidden, symlinked/junction, or non-regular profile files are skipped and never read.
- `profile list [--json]` returns `{ profiles: [{ name, file, valid, profile, error }] }`.
- `profile show <name> [--json]` returns `{ profile, missing }` where `missing` lists unresolved `setups`, `skills`, `agents`, and `mcp` references; unknown/invalid names and invalid profiles exit 1.
- `profile match [dir] [--json]` detects project tags with the same detector as `scan` and ranks profiles sharing at least one tag (`score`, `exact`, `matchedTags`, `missingTags`, profile fields) sorted by score desc, exact first, then name; read-only and offline.
- `profile create <name> [dir] [--apply] [--json]` captures detected tags plus recommended setup names. Preview by default; `--apply` writes `profiles/<name>.json`, backs up a differing existing file under `~/wise-skill-hub-backup-<date>/hub/profiles/<name>.json`, refuses symlink targets, and exits 1 when no tags are detected or the name is invalid. JSON result `{ name, file, applied, backup, profile }`.

### 15. Skill evaluation (`eval`)

- `eval [skill...] [--min-score <n>] [--json]` scores hub skills with a deterministic, offline rubric (no LLM, read-only): metadata 25, structure 25, documentation 20, safety 20 (derived from `security scan` findings per skill: high −12, medium −6, low −2), clarity 10; total 0–100 with grades A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, else F.
- Per-skill result `{ name, score, grade, dimensions: { metadata, structure, documentation, safety, clarity }, checks: [{ id, passed, points }], error }`; missing/symlinked/unreadable `SKILL.md` scores 0 with `error: "missing-skill-md"`; files larger than 1 MB are skipped.
- JSON contract `{ skills, summary: { count, average, grades: { A, B, C, D, F } }, minScore }`; positional skill names filter results and unknown/invalid names exit 1; `--min-score` accepts integers 0–100 and exits 1 when any selected skill is below it.
- **Optional model review:** `--model <name>` sends SKILL.md text to the OpenAI-compatible endpoint in `WISE_SKILL_HUB_EVAL_ENDPOINT` (optional `WISE_SKILL_HUB_EVAL_API_KEY` as Bearer, never printed), attaches `modelReview: { model, ok, score, summary }` (`{ model, ok: false, error }` on failure with codes like `http-401`, `invalid-response`, `network-error`, `timeout`), and exits 1 on missing endpoint or any failed review. No network is used without `--model`.
- **Behavioral scenarios:** `--model <name> --scenarios` reads optional `skills/<name>/scenarios.json` (`version: 1`, `scenarios: [{ name, prompt, expect?, forbid?, caseSensitive? }]`; unique name ≤ 80, prompt ≤ 4000, at least one expect/forbid string; regular non-symlink file ≤ 256 KB). Each scenario sends SKILL.md as agent context plus the prompt; `expect` substrings must all appear and `forbid` substrings must not (case-insensitive by default). Single-model result `modelScenarios: { model, ok, skipped, error, detail?, total, passed, failed, errors, averageScore, scenarios: [{ name, ok, passed, missingExpect, foundForbid, response?, error? }] }`; missing file is skipped/ok, invalid file is `invalid-scenarios`, any non-skipped failure/error exits 1; `--scenarios` requires `--model`. Responses are truncated to 2000 chars; no API key/endpoint query is printed. Scenario files are excluded from `security scan` and from `doctor`'s unused-file check.
- **Multi-model comparison:** `--model m1,m2` runs review and scenarios sequentially for each model; single-model keeps `modelReview`, multi-model uses `modelReviews` and `modelScenarios` arrays per skill. Top-level `modelComparison: { models: [{ model, review: { checked, ok, failed, averageScore }, scenarios: { enabled, total, passed, failed, errors, skippedSkills, averageScore }, combinedScore }], bestModel }`; human output adds model comparison lines and `Best model`.

### 16. Registry (`registry`)

- `registry index [--json]` prints a summary or the full machine-readable catalog. Base document: `{ schemaVersion: 1, generatedAt, generator: { name, version }, counts: { skills, agents, mcp, setups, profiles }, items: { skills, agents, mcp, setups, profiles }, catalog }`. `items` keeps its original secret-safe shapes (MCP entries never include env/header values). `catalog` is additive within schema v1: `{ metadata: { file: "catalog.json", status: "ok|missing|invalid|unsafe", error, count, applied, orphans }, statusCounts: { approved, draft, deprecated, quarantined }, health: { doctor: { score, grade, errors, warnings, infos }, security: { high, medium, low, filesScanned }, eval: { average, count, grades }, deps: { ok, errors, warnings, declarations, skillsChecked }, lock: { present, valid, error, outdated, added, removed, changed } }, items: { "<type>/<name>": { metadata, badges } } }`. Human output adds metadata status and health summary lines.
- **Catalog metadata (`<hubRoot>/catalog.json`):** optional `{ version: 1, items: { "<type>/<name>": { owner?, team?, collection?, source?, sourceVersion?, status?, tags?, notes?, changelog?, replacement?, reviewedBy?, updatedAt? } } }`; keys use registry types `skills`, `agents`, `mcp`, `setups`, `profiles` and valid hub names; statuses are `approved` (default), `draft`, `deprecated`, `quarantined`. Strict validation rejects unknown top-level/entry fields, invalid keys, overlong/control-character strings (>60 chars for `sourceVersion`), >20 tags, invalid dates/statuses, and hardcoded-secret patterns (`invalid-schema`, `invalid-version`, `invalid-items`, `invalid-key`, `invalid-entry`, `unknown-field`, `invalid-field`, `secret-detected`). The file is read only when regular, non-symlink, and ≤ 256 KB (`unsafe-file`, `too-large`, `invalid-json`); invalid/unsafe metadata is ignored with generic status/error codes and default statuses, never raw content. Entries for missing hub items are reported as `orphans`. `catalog.json` is included in snapshot root files.
- **Collection upstream checks (`check`, `outdated --upstream`, `/api/v1/updates`):** metadata `source` values that resolve to GitHub repositories are grouped per repo (collection name label, item count); local version comes from `sourceVersion` first, otherwise from regular skill-root metadata files under `skills/<name>/` (`bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`, `SKILL.md` frontmatter; symlinks skipped, ≤256 KB each). Public GitHub Atom feeds are read first (`releases.atom`, then `tags.atom`; tag names come from `/releases/tag/<tag>` links with a title fallback) so no GitHub API token or 60/hour API limit is needed; empty releases/tags become `no-release`. Status is `outdated` only when both versions compare (semver or equal string) and local < latest, `current` when equal/newer, `unknown` when local version is missing or comparison is unavailable, `error` with safe codes (`HTTP <status>`, `GitHub rate limit (<status>)`, `network-error`, `invalid-response`). No catalog GitHub sources means no network calls. `/dashboard` loads offline and its browser JS auto-calls `/api/v1/updates` on load and on **Recheck**, updating the `Collection updates` health badge and each collection group header (`Check updates` button plus status badge, e.g. `update available: 7.2.1 -> v7.3.0`); values are inserted with `textContent`.
- **Safe collection apply (`collection update <name> [--apply] [--json]`):** resolves a collection by name or `owner/repo`, reads its latest Atom tag, downloads the GitHub tag archive (25 MB compressed / 120 MB uncompressed / 10 MB per-file limits), indexes `**/skills/<name>/SKILL.md` paths (prefers exact `skills/<name>`), and compares local regular files (symlinks skipped) with archive files. Preview is default (writes nothing); `--apply` backs up changed skill dirs under `~/wise-skill-hub-backup-<date>/collections/<owner-repo>/<skill>/`, writes added/changed files after symlink-target checks, keeps local-only files (no deletions), skips protected skills, and updates `catalog.json` `sourceVersion` only for changed skills. Not-found skills are left untouched and reported; no changed files yields `no-file-changes` and leaves `sourceVersion` unchanged (e.g. CLI stub `Agent Browser` needs its own CLI update). JSON result: `{ ok, collection, tag, archive, skills: [{ name, path, status, added, changed, unchanged, localExtra, reason, error }], summary, applied, backupDir, catalog, warnings }`; errors include `collection-not-found`, `no-release`, `local-newer`, `archive-too-large`, `archive-not-found`, `unsafe-target`.
- **Trust badges (computed read-only):** per existing item, `doctor` issue counts (`status` error/warn/ok), `security scan` high/medium/low counts (skills/agents/mcp), static `eval` score/grade/status (skills), `deps check` errors/warnings/status (skills), and lock state `locked|changed|unlocked|missing|invalid` (skills). Badges expose counts/scores/status only; additive per-item `details` (doctor/security/deps issues, eval dimensions/failed checks, lock state) feeds the clickable dashboard detail dialog and `GET /api/v1/issues` with sanitized/redacted messages and no env/header or secret values.
- `registry serve [--port <port>]` (default port 4180, `127.0.0.1` only) serves the static catalog portal at `/`, an enhanced `/dashboard`, and a JSON API. Dashboard: stat cards, health badge row, metadata/status/owner/team/tags/notes/replacement/changelog display, trust badges, type/status/tag/owner/team filters + search, secret-free "This machine" harness section, write status (never the token), and API quick links; all metadata is HTML-escaped and client JS uses `textContent`/`dataset` only. API read routes (`GET`/`HEAD` only; `405` + `Allow: GET, HEAD` otherwise; `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`): `GET /api/v1/health`, `GET /api/v1/catalog` (rebuilt per request), `GET /api/v1/search?q=&type=&tag=&owner=&team=&status=` (`type` singular/plural, case-insensitive exact owner/team, tag matches item + metadata tags, whitespace `q` terms ANDed across names/descriptions/tags/metadata; invalid filter → `400 { error: "invalid-query", detail }`; result `{ query, filters, total, items: [{ type, name, item, metadata, badges }] }`), `GET /api/v1/items/<type>/<name>` (`{ type, name, item, metadata, badges }` or `404 { error: "not-found" }`), `GET /api/v1/updates` (network check: `{ generatedAt, sources, summary: { sourcesChecked, sourcesOutdated, sourceErrors, localVersionUnknown, noRelease }, outdated }`; dashboard HTML loads offline and browser JS calls it on load for the `Collection updates` badge and collection group-header statuses), and `GET /api/v1/audit?limit=<n>` (`limit` 1-200, default 50; `{ entries, total, limit }`; invalid limit `400`).
- **Token-gated publishing (optional):** when `WISE_SKILL_HUB_REGISTRY_TOKEN` is set, `POST /api/v1/publish/setup` and `POST /api/v1/publish/profile` require `Authorization: Bearer <token>` (`401` mismatch, `403` write-disabled without a token) and accept JSON bodies (max 64 KB: `413` too large, `400` invalid JSON, `422` invalid setup/profile or `422 { error: "security-blocked", findings: [{ severity, code, field }] }` when the static security scan finds high/medium patterns; low findings are allowed and matched values are never returned, `409` unsafe symlink/non-regular target). `201` creates (backing up a differing existing file under `~/wise-skill-hub-backup-<date>/hub/<type>/`), `200` reports unchanged. Without the token the registry is fully read-only; publishing lands in the local hub and approval remains Git/GitHub PR based.
- **Local audit log:** publish attempts with a token configured and applied queue actions append JSONL rows to `~/.wise-skill-hub/registry-audit.jsonl` (`ts`, `event`, `type`, valid `name`/`file`, `status`, `outcome`, `id` for `event: "queue"`, optional `backup`). Publish outcomes: `created|unchanged|unauthorized|invalid-json|payload-too-large|invalid|security-blocked|unsafe-target|write-failed|read-error`; queue outcomes: `submitted|approved|rejected`. Tokens, Authorization headers, bodies, notes/reasons, IPs, and raw invalid inputs are never written; entries are field-sanitized, capped at 512 KB / 8 KB per line, written mode `0600` where supported, and skipped for symlink/non-regular targets or directories. Plain read-only GETs/previews never write. `registry audit [--limit <n>] [--json]` prints recent entries (read-only; invalid limits exit 1).
- **Git PR + CI gate (`registry gate`):** primary contribution flow is a Git branch/PR with `registry gate [--min-score <n>] [--strict] [--json]` in CI (read-only/offline; exit 1 on failures): validates `catalog.json` (`invalid|unsafe` fail; `orphans` fail under `--strict`), `doctor` errors (`warnings` strict), `security scan` high (`medium` strict), `eval` min-score threshold, `deps` errors (`warnings` strict), and `hub.lock.json` presence/validity/currentness (`lock-missing|invalid|outdated` always fail). JSON: `{ ok, strict, minScore, checks: { catalog, doctor, security, eval: { ok, minScore, average, count, below: [{ name, score, grade }] }, deps, lock }, failures }`; failure codes `catalog-invalid|unsafe|orphans`, `doctor-errors|warnings`, `security-high|medium`, `eval-below-min-score`, `deps-errors|warnings`, `lock-missing|invalid|outdated`. Templates: `docs/templates/hub-pr-ci.yml` and `docs/templates/CODEOWNERS.example`; branch protection + CODEOWNERS review provides the audit trail.
- **Optional local approval queue (`registry submit`, `registry queue list|show|approve|reject`):** JSON queue at `~/.wise-skill-hub/registry-queue.json` (`version: 1`, submissions with id `sub-YYYYMMDD-HHMMSS-<8 hex>`, `pending|approved|rejected`, type `setup|profile`, normalized payload, note/submittedBy, decision fields; ≤ 500 entries, ≤ 1 MB, file read only when regular/non-symlink). `registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]` reads regular non-symlink JSON ≤ 64 KB, infers type from `version` or accepts `--type`, validates schema, runs static security scan (text patterns over payload strings; findings `{ severity, code, field }`; high/medium block, low allowed; values never printed), and with `--apply` appends a pending record (preview writes nothing; queue file backed up to `~/wise-skill-hub-backup-<date>/registry/registry-queue.json` on change; audit event `queue/submitted`). `registry queue list` (status/limit 1-500 default 100, summaries only, newest first), `registry queue show <id>` (payload included). `registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]` revalidates + rescans, checks target symlink/non-regular safety, previews `fileAction` (`created|updated|unchanged`), and with `--apply` writes normalized JSON through the shared safe writer (hub backup on differing target), updates record `approved` (`reviewedAt`, `reviewedBy`, optional `reason`, `appliedAt`, `applyAction`), backs up queue, and audits `queue/approved`. `registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]` requires a non-empty single-line reason (max 500, no secret patterns) and with `--apply` only updates the queue to `rejected` + audits `queue/rejected` (no hub write). Identity is self-declared `--by` until phase 4.3 roles/SSO; the queue does not replace PR review separation.
- **Version history (`registry history <item> [--limit <n>] [--json]`):** read-only/offline item history for `skills|agents|mcp|setups|profiles` (`<type>/<name>` with singular aliases, or unambiguous bare name; limit 1-100 default 20): local Git log (`commit`, `shortCommit`, `date`, `author` name only, `subject`, `refs`, `changes` incl. rename old paths; breaking reasons `commit-marker`/`item-deleted`; failures `git: { available: false, error: "git-failed" }` without stderr), matching snapshots newest-first max 50 (`id`, `createdAt`, `label`, `sha256`, safe skill `version`), `hub.lock.json` entry/state, current hash/version/metadata, version timeline, and warnings (`major-version-change`, `item-deprecated`, `item-quarantined`). JSON: `{ ok, type, name, item, limit, current, lock, snapshots, git, versions, warnings }`.
- **Ed25519 signing (`registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature`):** zero-dependency Node `crypto`. `keygen` writes `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mode 0600, never printed) + `.pub`, refuses overwrite, and adds the public key to `~/.wise-skill-hub/trusted-keys.json` (`id: ed25519:<16 hex SPKI-DER sha256>`). Deterministic catalog summary `{ version: 1, metadata: { present, sha256 }, items: { skills, agents, mcp, setups, profiles } }` with sorted `{ name, sha256 }` items (skills same fingerprint as lock; other items file-hash; symlinks skipped) and `hub.lock.json` are signed over `wisehub-signature-v1\n<name>\n<sha256>\n` into `<hubRoot>/hub.signatures.json` (`version`, `algorithm`, `keyId`, `publicKey`, `signatures: { "catalog-summary", "hub.lock.json" }` with `sha256`/`signature`, `signedAt`). `sign` previews by default; `--apply` backs up an existing differing signature file under `~/wise-skill-hub-backup-<date>/hub/` and writes; `hub.signatures.json` is in snapshot scope. Verification trusts only local trusted keys or explicit `--key <public-key-file>` (embedded public key alone is not trusted), checks envelope schema, key match, summary/lock digests, and signatures, returning `{ ok, algorithm, keyId, trusted, checks: { catalogSummary, lock }, errors }` with safe codes; symlink/non-regular key/trust/lock/signature files are refused. `trust-key` previews by default and `--apply` backs up the trust store (`.../registry/trusted-keys.json`). `hub pull --verify-signature [--key <file>]` refuses sync (exit 1) on failure; success logs verified `keyId` and continues sync unless `--no-sync`.
- **Opt-in local stats (`registry stats [--json]`):** disabled by default; enabled only by local user config `"stats": true` (hub.json ignored) or `WISE_SKILL_HUB_STATS=1`. Append-only `~/.wise-skill-hub/stats.jsonl` (mode 0600, 512 KB cap, symlink/non-regular safe, no network) records fixed rows only: CLI use/error (`{ ts, event: "use", command, status }`, command name only) and installations from `setup install --apply` / `project apply --install --apply` (`{ ts, event: "install", kind, installed, failed }`); no argv/paths/names/usernames/IPs. `registry stats --json` returns `{ file, status, version: 1, enabled, events, uses, errors, installs, installFailures, installEvents, lastUsedAt, lastInstallAt, lastErrorAt, byCommand }`; human output prints totals/last timestamps or the opt-in hint.
- **Trusted-proxy SSO, roles, JWKS, rate limiting (`registry serve --trusted-proxy`, phase 4.3):** reverse proxy performs login/TLS; the registry binds `127.0.0.1:4180` by default (`--bind <addr>` explicit; non-loopback without `--trusted-proxy` logs a warning). Identity headers `X-Forwarded-User`/`X-Auth-Request-User` and groups `X-Forwarded-Groups`/`X-Auth-Request-Groups` are accepted only from peer addresses matching `--trusted-proxies` CIDRs (defaults `127.0.0.0/8,::1/128`; IPv4/IPv6/mapped supported); other sources are unauthenticated. All routes except `GET /api/v1/health` require authentication in proxy mode; shared token publishing is disabled. `--roles-file <file>` (template `docs/templates/registry-roles.json`, strict JSON `{ version: 1, defaultRole, users, groups }`, regular non-symlink ≤ 64 KB, ≤ 500 entries/map) maps user/group to hierarchical roles `reader < publisher < reviewer < admin` with capabilities `read`, `publish`, `queue:submit`, `queue:read`, `queue:decide`, `audit:read` (highest matching role wins). Authorized HTTP queue API in proxy mode: `POST /api/v1/queue/submit` (publisher+; `{ type?, note?, payload }`, `submittedBy` from identity, shared validation/scan/queue/audit) → `201`; `GET /api/v1/queue?status=&limit=` and `GET /api/v1/queue/<id>` (reviewer+); `POST /api/v1/queue/approve/<id>` and `/reject/<id>` (reviewer+; `{ apply?, reason? }`, preview unless `apply: true`, `reviewedBy` from identity, shared decision/audit); `GET /api/v1/audit` reviewer+; direct publish endpoints require `publish`; outside proxy mode queue HTTP routes return `403 { error: "auth-disabled" }`. Safe JSON errors `400`, `401` auth codes, `403 { error: "forbidden", role }`, `404`, `409 already-decided|unsafe-target|queue-full`, `422 invalid|invalid-reason|security-blocked` (findings severity/code/field only), `500 queue-*|save-failed|write-failed`.
- **Optional local JWKS/JWT (`--jwks-file <file> [--jwt-issuer] [--jwt-audience]`):** when configured, identity is only from `Authorization: Bearer <JWT>` on trusted-proxy requests (headers no longer authenticate). Local JWKS `{ keys: [...] }` (regular non-symlink ≤ 64 KB, 1-50 public RSA/EC/OKP keys; any private JWK field rejects the file); algorithms `RS256/384/512`, `ES256/384/512`, `EdDSA` only (`none`/HMAC rejected); requires numeric future `exp`, checks `nbf`, optional issuer/audience; user from `email`/`preferred_username`/`sub`, groups from `groups`; safe `401` codes (`unauthenticated`, `invalid-jwt`, `jwt-expired`, `jwt-not-yet-valid`, `jwt-issuer`, `jwt-audience`, `jwt-key-missing`). Auth options require `--trusted-proxy`; JWT options require `--jwks-file`.
- **Rate limiting (`--rate-limit <n>`):** optional 0-100000 requests/minute per authenticated user (proxy mode) or remote IP (non-proxy), fixed 60-second window using the injected clock; `429 { error: "rate-limited" }` + `Retry-After`; `GET /api/v1/health` exempt; in-memory per process with pruning; no persistence.

### 17. Environment snapshots (`env`)

- `env snapshot [--json] [--out <file>]` captures a secret-free snapshot `{ version: 1, createdAt, cli: { version }, hub: { skills, agents, mcp, setups, profiles }, harnesses: [{ id, enabled, detected, skills, agents, mcp, mcpConfig }] }`; only names are collected (MCP server names only; env/header values, URLs, and credentials never appear).
- `env compare <file> [<file2>] [--json]` diffs two snapshot files or one snapshot against the current environment: `{ from, to, harnesses: [{ id, status, enabled: { from, to }, detected: { from, to }, skills/agents/mcp: { added, removed } }], hub: { ...: { added, removed } }, summary: { changedHarnesses, hubChanged } }`. Read-only; exit 1 only for missing/invalid snapshot files.

### 18. Project-scoped profiles (`project`)

- `project detect [dir] [--json]` returns detected tags, profile matches, and local `.wise/profile.json` state (read-only).
- `project apply <profile> [dir] [--apply] [--install] [--locked] [--json]` writes `<dir>/.wise/profile.json` (`{ version: 1, profile, tags, setups, skills, agents, mcp }`) from a hub profile; preview by default, `--apply` backs up a differing existing file under `~/wise-skill-hub-backup-<date>/projects/<hash>/profile.json`, refuses symlink `.wise`/profile targets, and returns `{ project, profile, file, applied, backup, data }`. With `--install`, profile setups are planned with the shared setup-install engine (preview writes nothing; `--apply` writes profile then applies setup plans with normal backups/lockfile entries and one final sync; unchanged profiles still install setups). Actions in JSON are sanitized (`kind`, `harness`, `name`, `type`, `vars`, `reason`, `error`, `message`, `file` only — never expanded MCP env/header values or config bodies); `install` is `{ applied, locked, setups: [{ name, source, actions, result }], missing, failed?, syncCode? }`. Missing profile setups fail before any write; `--locked` runs one aggregate lock verification across all profile setup actions before profile/setup writes and verifies `outdated` after apply. Missing non-setup profile references are reported in `install.missing` and human warning lines.
- `project report [dir] [--json]` returns tags, local profile state, `profileStatus` (`none|invalid|not-found|ok`), hub profile with missing references, matches, and recommended setups. Symlinked/non-regular local profile files are treated as invalid and never read.

### 19. Managed hooks (`hooks`)

- Hub hook definitions live in `<hubRoot>/hooks/<name>.json`: `{ name, description?, event, matcher?, command, timeout?, harnesses? }`; `name` must match the file name, `event` is a canonical event, `timeout` is a positive integer in seconds (max 3600), and unknown fields are rejected. `hooks list --json` outputs `{ hooks: [{ name, file, valid, error, description, event, matcher, command, timeout, harnesses }] }`.
- `hooks status [--harness <id>] [--json]` is read-only and reports per-harness `supported`, `status` (`ok|partial|missing|invalid|unsupported`), `configPath`, `installed`, `missing`, and `error`.
- `hooks install [name...] [--harness <id>] [--apply] [--json]` and `hooks remove [...]` plan first (preview writes nothing); `--apply` writes JSON configs and backs up an existing config on the first modification under `~/wise-skill-hub-backup-<date>/hooks/<harness>/<file>`. Adapters: `claude` → `~/.claude/settings.json` (nested `hooks.<Event>` matcher groups), `codex` → `~/.codex/hooks.json` (same nested shape; Codex requires reviewing/trusting new hooks via `/hooks` before they run), `cursor` → `~/.cursor/hooks.json` (`version: 1`, flat entries, camelCase events). Other harnesses/events report `hooks-unsupported`; symlinked configs are skipped; corrupt config/state files fail with `hooks-config-invalid`/state error without writes.
- Hub-managed entries are tracked with their exact generated entry in `~/.wise-skill-hub/hooks-state.json`; updates replace the prior exact entry, removal only removes exact hub-owned entries from state (or entries matching the current definition when state is absent), and user-modified entries are never touched. The state file is removed when no managed entries remain.
- `doctor` validates `hooks/*.json` (`hook.invalid` error issues) and `security scan` scans hook string values for risky command/URL patterns; snapshots include the `hooks/` root; `harnesses --json` reports `codex` hooks capability as `hooks`.

## Supported harnesses

| Harness | Skills | Agents | MCP | Hooks |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown | JSON (`~/.claude.json`) | `hooks` (`~/.claude/settings.json`) |
| opencode | ✓ | Markdown | — | `plugins` (metadata only) |
| pi | ✓ | — | — | `extensions` (metadata only) |
| Codex | ✓ | TOML | TOML (`~/.codex/config.toml`) | `hooks` (`~/.codex/hooks.json`) |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) | `hooks` (`~/.cursor/hooks.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

MCP writes are implemented for JSON-config harnesses (`claude`, `cursor`) and Codex TOML (`mcp_servers` tables); other harnesses report `harness-mcp-unsupported`. Managed hook writes are implemented for `claude`, `codex`, and `cursor`; other harnesses report `hooks-unsupported`.

## Architecture

```text
wisehub/
├── wisehub.js        # thin CLI entry (argument parsing, help, routing, re-exports)
├── src/
│   ├── config.js            # layered config, legacy mode, path resolution
│   ├── harnesses.js         # built-in + custom harness adapters, detection
│   ├── sync.js              # scan, hash, links, sync planning/execution, report
│   ├── updates.js           # check/apply, update definitions
│   ├── transfer.js          # export-hub / import-hub (tar with platform fallback)
│   ├── git.js               # clone/pull, hub pull
│   ├── init.js              # init, harnesses, config commands
│   ├── messages.js          # tr/en message table for newer commands
│   ├── setups.js            # setup schema, sources cache, catalog, list/publish
│   ├── agents.js            # agent Markdown parsing, Codex TOML rendering
│   ├── mcp.js               # MCP definitions, ${VAR} expansion, JSON merge
│   ├── toml.js              # Codex MCP TOML table reader/writer (zero-dependency)
│   ├── hooks.js             # hub hook definitions + managed hook writers (Claude/Codex/Cursor)
│   ├── setup-install.js     # install plan/apply, backups, lockfile, show/install
│   ├── scan.js              # deterministic project detectors + recommendations
│   ├── doctor.js            # static hub health engine, tolerant frontmatter, scoring
│   ├── mcp-doctor.js        # static MCP health engine, mcp list/doctor/test commands
│   ├── mcp-probe.js         # live MCP probe (stdio NDJSON + HTTP/SSE), secret redaction
│   ├── security.js          # static security scan engine, secret-safe findings, cmdSecurityScan
│   ├── snapshot.js          # local hub snapshots: manifest, diff, verify, safe restore
│   ├── deps.js              # deps.json schema/check engine (refs, cycles, PATH/env names) + deps commands
│   ├── version.js           # CLI version + hub.json minCliVersion compatibility
│   ├── profiles.js          # project profiles: schema, collect, tag matching, capture
│   ├── eval.js              # deterministic offline skill quality rubric + optional model review
│   ├── catalog-meta.js      # catalog.json metadata loader/validator (strict, symlink/secret-safe)
│   ├── catalog.js           # catalog enrichment: trust badges + search/filter engine
│   ├── audit.js             # local registry publish/queue audit log (JSONL, field-sanitized, capped)
│   ├── submissions.js       # setup/profile submission validation, static security scan, safe hub writer
│   ├── registry-queue.js    # optional local JSON approval queue (preview/apply, backups, decisions)
│   ├── registry-gate.js     # CI gate: catalog + doctor + security + eval + deps + lock
│   ├── history.js           # item version history: local Git log + snapshots + lock + metadata warnings
│   ├── signing.js           # Ed25519 keygen/sign/trust/verify for lock + catalog summary
│   ├── stats.js             # opt-in local stats.jsonl use/error/install counters
│   ├── registry-auth.js     # trusted-proxy IP/CIDR auth, roles, JWKS/JWT verification, rate helpers
│   ├── registry.js          # registry catalog + portal/API/dashboard + auth/queue HTTP + token-gated publish
│   ├── versioning.js        # semver ranges, skill versions, hub lock + outdated
│   ├── env.js               # secret-free environment snapshot + diff
│   ├── project.js           # project-scoped .wise/profile.json commands
│   ├── site.js              # catalog data + static HTML generation
│   └── serve.js             # read-only local HTTP server (127.0.0.1)
├── skill/wisehub/    # agent skill wrapper (SKILL.md + SKILL.tr.md)
├── test/                    # unit and CLI tests (node:test)
└── docs/                    # design spec, implementation plans, this report
```

- **Zero npm dependencies**, CommonJS, built-in Node modules only.
- All user-facing mutations are planned first (pure plan objects) and applied second, with dependency injection for filesystem, git, network, and prompts — enabling isolated tests without touching the real home directory.

## Distribution and usage

- Distributed directly from GitHub; no npm publication required. Run `npx -y github:canozturk88/wisehub <command>`. The primary command is `wisehub`; `wsh` is a short alias and `wise-skill-hub` remains a legacy alias.
- Version pinning: `github:canozturk88/wisehub#v1.19.2`.
- Project site: <https://canozturk88.github.io/wisehub/> (static source in `site/`, deployed by `.github/workflows/pages.yml`; bilingual EN/TR, no external assets).
- License: MIT. Package metadata (`repository`, `homepage`, `bugs`, `files`, `keywords`) is configured for a future npm release if desired. See `CHANGELOG.md` for release history.

## Quality and current state

- **344 tests passing** (`node --test`, including the FS-guard safety suite), covering config resolution, harness detection (including `hooks` capability metadata), sync planning, setup installation (JSON + Codex TOML MCP merge, `--locked` simulation/blocking/restore), MCP merging, managed hooks (schema validation, preview/apply, backups, exact-entry updates/removals, state tracking, symlink/corrupt-config refusal), scanning, static hub doctor checks, MCP doctor/list/test with live stdio and HTTP probes, static security scan (secret-safe findings, false-positive filters, and CLI contract), local hub snapshots (manifest integrity, path traversal, diff/verify, preview + backup restore, symlink hardening, `catalog.json`/`hub.signatures.json` scope), dependency declarations, semver `skillRanges` constraints, version compatibility (`deps list/check/tree`, `minCliVersion`), `lock`/`outdated`/`outdated --upstream` GitHub+npm+collection checks, catalog GitHub release/tag vs local version detection (`check --json`, `/api/v1/updates`), project profiles (`profile list/show/match/create`) and project-scoped `.wise/profile.json` (`project detect/apply/report`, `apply --install/--locked`), static skill evaluation (`eval` + opt-in model review/scenarios/multi-model comparison), environment snapshots (`env snapshot/compare`), registry index/API/dashboard + token-gated publish (`registry`), catalog metadata validation/trust badges/search filters/grouping/detail modal/dashboard escaping/publish audit log (`catalog.json`, `/api/v1/search`, `/api/v1/issues`, `/api/v1/updates`, `/api/v1/audit`, `registry audit`), submission validation/security scan/safe writer + local approval queue preview/apply/backups/audit (`registry submit`, `registry queue`), CI gate (`registry gate`), item history (`registry history`), Ed25519 keygen/sign/trust/verify + `hub pull --verify-signature` (`hub.signatures.json`), opt-in local stats (`registry stats`), trusted-proxy SSO/roles/JWKS/rate-limit + authorized queue HTTP API (`registry serve`), CLI alias/package metadata, site generation, HTTP serving, and CLI subprocess behavior.
- **CI:** `.github/workflows/ci.yml` runs `npm test` on every push/PR across Ubuntu and Windows with Node 22, 24, and 26 (6-cell matrix; per-run concurrency cancels superseded runs on the same ref, 15-minute timeout). A macOS Intel (`macos-15-intel`, Node 22) job is available via `workflow_dispatch` so GitHub-hosted macOS capacity constraints cannot block normal CI. `engines.node` requires `>=22` (Node 18 and 20 are end-of-life).
- **Milestones completed:** M1 (config, multi-harness, Git hub, onboarding), M2 (setups, sources, agents/MCP installation, scan), M2.5 (static/local web catalog), and the full quality layer: static `doctor` health check, MCP health (`mcp list|doctor|test`), `harnesses --json` (with `hooks` capability metadata), static security scan (`security scan`), local hub snapshots (`snapshot`), dependency declarations + version check (`deps`, `version`), project profiles (`profile`), static skill evaluation (`eval`), and registry (`registry index|serve`) with dashboard and optional token-gated publishing.
- **Advanced extensions:** skill frontmatter versions + semver `skillRanges`, deterministic `hub.lock.json` + `outdated`, secret-free environment snapshots (`env snapshot|compare`), project-scoped `.wise/profile.json` (`project detect|apply|report`), and opt-in OpenAI-compatible model review (`eval --model`).
- **Corporate catalog (phase 4.1):** optional `catalog.json` metadata, per-item trust badges (doctor/security/eval/deps/lock), `/api/v1/search` filters, filterable dashboard, local publish audit log + `registry audit`; `catalog.json` included in snapshot scope.
- **Contribution workflow (phase 4.2):** Git PR + `registry gate` CI checks (`docs/templates/hub-pr-ci.yml`, `CODEOWNERS.example`), optional local JSON approval queue (`registry submit`, `registry queue list|show|approve|reject`) with preview-by-default, revalidation, static security scan blocking, backups, and queue audit events; token publish API also enforces the security scan.
- **History, signing & stats (phase 4.4):** `registry history` (local Git/snapshots/lock/metadata + breaking warnings), Ed25519 `registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature`, and opt-in local `stats.jsonl` counters (`registry stats`).
- **Intranet SSO/roles (phase 4.3):** `registry serve --trusted-proxy` (trusted-proxy CIDR boundary, forwarded user/groups headers, `--roles-file` hierarchy, local `--jwks-file`/JWT verification, in-memory `--rate-limit`, authorized queue/publish/audit HTTP routes, configurable `--bind`). Item 4 complete (phases 4.1-4.4).
- **CLI rename (1.12.0):** package and primary command renamed to `wisehub`, with `wsh` short alias and legacy `wise-skill-hub` alias; state/backup directories and `WISE_SKILL_HUB_*` environment variables keep legacy names for compatibility.
- **Catalog grouping (1.13.0):** generic `collection` + `source` catalog metadata groups items in the dashboard with clickable GitHub/source links, collection/source filters, and `/api/v1/search` filters; non-URL sources render as escaped text only.
- **Dashboard panel layout (1.14.0):** full-viewport dashboard with sticky navigation sidebar, sticky search top bar, full-width stats/filter/group/card grids, active-section highlighting, and responsive mobile navigation.
- **Explainable badge details (1.15.0):** per-item secret-safe `details` (doctor/security/deps issues, eval dimensions + failed checks, lock state), new `GET /api/v1/issues`, and a dashboard detail dialog with plain-language EN/TR explanations, severity-grouped issue lists, and collapsible doctor infos.
- **False-positive reduction (1.16.0):** security scanner skips comments/tests/fixtures/licenses, ignores loopback/namespace/example URLs, requires credential-access context, tightens prompt-injection roleplay matching, and limits secret-env reads to docs; doctor skips fenced/illustrative/table references and caps info penalties at 5 points; dashboard health shows security severity breakdown with low-only advisory tone.
- **Collection upstream updates (1.17.0):** `catalog.json` adds optional `sourceVersion`; `check [--json]`, `outdated --upstream`, and `GET /api/v1/updates` compare GitHub collection releases/tags with local versions detected from metadata or skill files.
- **Visible collection update badges (1.17.1):** `/dashboard` auto-calls `/api/v1/updates` on load (HTML itself stays offline), shows `Collection updates: N available` in the health row, and places `Check updates`/`Recheck` plus status badges directly on collection group headers (e.g. BMAD Method `update available: 7.2.1 -> v7.3.0`).
- **Portal navigation (1.17.2):** `GET /` portal header includes a `← Dashboard` link when served by `registry serve`; generated static sites remain unchanged.
- **Multiline skill descriptions (1.17.3):** `parseSkillDescription` handles YAML block scalars (`>`, `>-`, `|`, `|-`) so cards/search show the real description instead of `>-`.
- **Dashboard badge guide (1.17.4):** open-by-default English `Info — what do the badges mean?` panel on `/dashboard` with sidebar `Info` link.
- **Grouped card cleanup (1.17.5):** source link chip is omitted from cards inside collection groups (group header carries it); flat cards keep it.
- **Atom feed updates (1.18.0):** catalog upstream checks use public GitHub `releases.atom`/`tags.atom` feeds instead of the rate-limited REST API, supporting large catalog source sets safely.
- **CI runner fix (1.18.1):** `macos-latest` → `macos-15-intel`, same-ref concurrency cancellation, 15-minute job timeout.
- **Safe collection updates (1.19.0):** new `wisehub collection update <name> [--apply] [--json]` preview/apply flow from GitHub tag archives with backups, symlink/protected guards, local-only file preservation, and catalog `sourceVersion` updates.
- **CI reliability (1.19.1):** push/PR CI uses Ubuntu + Windows 6-cell matrix; macOS Intel test moved to manual `workflow_dispatch`.
- **Info copy fix (1.19.2):** badge guide example uses `Collection updates: N available`.
- **Release:** `1.19.2` (see `CHANGELOG.md`).

## Known limitations

- Legacy command output (`report`, `sync`, `check`, `apply`, `export-hub`, `import-hub`) is Turkish; newer commands and help/usage are bilingual (English/Turkish via `lang`).
- MCP writing supports JSON-config harnesses (`claude`, `cursor`) and Codex TOML (`~/.codex/config.toml`); other harnesses report `harness-mcp-unsupported`. Codex TOML writes map stdio (`command`, `args`, `env`) and HTTP (`url`, `http_headers`) fields, preserve unrelated config/comments, refuse inline/dotted `mcp_servers` definitions and malformed TOML, and reject HTTP `env` or stdio `headers` combinations.
- In company hubs, skill updates are Git-based (`hub pull`); `apply` skips the skills CLI step.
- The catalog is a snapshot: re-run `site` after hub updates.
- Hub snapshots are local-only (`~/.wise-skill-hub/snapshots`); there is no scheduling or cloud storage, and `diff` compares a snapshot only against the current hub (not two snapshots).
- Dependency declarations are opt-in (`skills/<name>/deps.json`): there is no automatic installation or setup dependency resolution, agents cannot declare dependencies (they are only dependency targets), and semver ranges (`^`, `~`, `>=`) are not supported — `minCliVersion` requires exact `X.Y.Z`.
- Project profile tags are restricted to the `scan` tag vocabulary; profile creation derives setups from current scan recommendations and does not auto-create setups.
- Skill evaluation is a heuristic static rubric (no LLM or semantic analysis); scores are guidance, not a guarantee of skill quality.
- Local/token registry publishing remains optional and protected by a single shared bearer token (`WISE_SKILL_HUB_REGISTRY_TOKEN`); there are no app-native user accounts, passwords, sessions, or database. Trusted-proxy SSO (phase 4.3) delegates authentication to a reverse proxy/IdP: it trusts `X-Forwarded-User`/`X-Forwarded-Groups` (or `X-Auth-Request-*`) headers only from configured proxy CIDRs, or verifies bearer JWTs against a local JWKS file — remote JWKS fetching/key rotation, SAML/OAuth flows inside the app, token revocation/expiry management, and fine-grained admin operations are not implemented. Roles come from a manually managed local roles file; rate limiting is in-memory per process (single-instance only); queue `submittedBy`/`reviewedBy` store the authenticated identity string (often an email) in the local queue JSON, while audit logs still omit identity and record only actions/outcomes. The optional local approval queue (phase 4.2) is single-host/non-transactional (hub write followed by queue record) and does not replace Git PR + CODEOWNERS + `registry gate` review separation. Catalog metadata statuses (`approved|draft|deprecated|quarantined`) and trust badges are informational: `sync`/`setup install` do not yet refuse quarantined/deprecated items; audit logs record publish attempts and applied queue actions (no read/view analytics).
- Model review (`eval --model`) and behavioral scenarios (`--scenarios`) are opt-in network access to an OpenAI-compatible chat completions endpoint; they are advisory and do not replace the deterministic static rubric. Scenario checks are substring-based (no semantic judge), responses are truncated to 2000 chars, and calls run sequentially.
- Environment snapshots are file-based JSON documents compared on demand; there is no remote sync or automatic scheduling, and MCP configs contribute server names only.
- `hub.lock.json` covers hub skills (versions + content hashes) only; it is not a package-manager lockfile for external tools. `outdated --upstream` only checks `.skill-lock.json` skills that also appear in `hub.lock.json` (GitHub API, no auth token), configured `updates` tools via npm, and `catalog.json` GitHub collection sources; skills without source metadata are skipped. Collection upstream checks (`check`/`outdated --upstream`/`/api/v1/updates`) report availability only and use public GitHub Atom feeds (no API token/rate limit); local version detection is heuristic (`sourceVersion` wins; otherwise regular `bmod.toml`/JSON/`SKILL.md` frontmatter markers). Repos without releases/tags stay `no-release`, and missing local versions show latest info without claiming outdated. `collection update --apply` explicitly downloads the tag archive and overwrites changed/added skill files after backup (local-only files kept; no deletions; protected symlink targets skipped; archives over 25 MB rejected; skills not found in the archive left untouched).
- Managed hook writes support `claude` (`~/.claude/settings.json`), `codex` (`~/.codex/hooks.json`), and `cursor` (`~/.cursor/hooks.json`); `opencode` plugins, `pi` extensions, and `copilot` are capability metadata only and report `hooks-unsupported`. Codex requires `/hooks` review/trust before new hooks run; hub ownership state lives in `~/.wise-skill-hub/hooks-state.json` and removal matches exact generated entries only.
- `project apply` without `--install` only writes `.wise/profile.json` and does not install setups/skills/agents/MCP. With `--install` it installs profile `setups` through the setup-install engine; profile `skills`/`agents`/`mcp` entries remain reference metadata and are not installed directly (only reported when missing).
- Signing uses a single local Ed25519 key/trust store with manual rotation/revocation (no expiry, revocation list, Sigstore/cosign integration, or per-file signatures); `hub.signatures.json` covers `hub.lock.json` and a deterministic catalog summary (including `catalog.json` metadata hash), not every hub file individually. `hub pull --verify-signature` verifies after `git pull --ff-only`; on failure it skips sync but does not roll back the pull. Version history is local-only (no remote Git fetch): breaking-change flags are heuristic and snapshot scanning is capped at the 50 newest snapshots.
- Opt-in local stats (`stats.jsonl`) are append-only/capped at 512 KB (no rollover or reset command), single-host, and record only fixed event rows (command name/status, install counts); no network upload or view analytics.

## Documentation

- `README.md` (English) and `README.tr.md` (Turkish): installation, commands, configuration, setups, scanning, web catalog, GitHub Actions example, backup/rollback, policies.
- `skill/wisehub/SKILL.md` and `SKILL.tr.md`: agent-facing usage guide.
- `docs/specs/2026-12-18-company-skill-hub-design.md`: product design specification.
- `docs/specs/2026-12-18-dependency-management-design.md`: dependency declarations and version compatibility design.
- `docs/specs/2026-12-18-profiles-design.md`: project profiles design.
- `docs/specs/2026-12-18-eval-design.md`: skill evaluation rubric design.
- `docs/specs/2026-12-18-registry-design.md`: read-only registry design.
- `docs/specs/2026-12-18-advanced-extensions-design.md`: versioning/lock, environment snapshots, project-scoped profiles, model review, registry publishing/dashboard, and hooks metadata design.
- `docs/specs/2026-12-21-hooks-design.md`: managed hooks schema, adapters, state tracking, and safety rules.
- `docs/specs/2026-12-21-lock-enforcement-design.md`: `setup install --locked` simulation rules and `outdated --upstream` network checks.
- `docs/specs/2026-12-21-project-install-design.md`: `project apply --install` profile setup installation flow and safety rules.
- `docs/specs/2026-12-21-eval-scenarios-design.md`: behavioral scenarios schema, model calls, and multi-model comparison contract.
- `docs/specs/2026-12-22-registry-catalog-design.md`: phase 4.1 catalog metadata, trust badges, search API, dashboard, and audit log design.
- `docs/specs/2026-12-22-registry-contribution-design.md`: phase 4.2 Git PR/CI gate, submission scan/writer, and local approval queue design.
- `docs/specs/2026-12-22-registry-history-signing-design.md`: phase 4.4 version history, Ed25519 signing/verification, and opt-in local stats design.
- `docs/specs/2026-12-22-registry-sso-roles-design.md`: phase 4.3 trusted-proxy SSO, role mapping, local JWKS/JWT verification, rate limiting, and authorized queue HTTP API design.
- `docs/templates/hub-pr-ci.yml`, `docs/templates/CODEOWNERS.example`, and `docs/templates/registry-roles.json`: hub repository CI gate, reviewer ownership, and registry role mapping templates.
- `docs/plans/`: implementation plans for M1, M2, M2.5, Skill Doctor, MCP Doctor, Security Scanner, Snapshot, and Dependency Management.
