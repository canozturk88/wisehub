# wise-skill-hub — Project Report

**Version:** 0.1.0 · **License:** MIT · **Platforms:** Windows, macOS, Linux · **Runtime:** Node.js ≥ 18, zero npm dependencies

## Executive summary

wise-skill-hub is a CLI tool for managing AI coding environments at team scale. It centralizes skills, agent definitions, MCP server configurations, and recommended "setups" in one Git-based hub repository, then distributes them to the coding harnesses developers actually use — Claude Code, opencode, pi, Codex, Cursor, GitHub Copilot, or custom harnesses.

It is designed for companies and software departments that want a single internal source of truth for their AI tooling: a new developer gets a repository URL, runs one command, and receives the company's recommended environment on their machine. Updates flow through Git (`hub pull`), recommendations are reviewable and versionable, and every installation is previewed, backed up, and reversible.

## Problem

AI coding assistants have fragmented skill and tool ecosystems:

- Each harness stores skills, agents, and MCP configurations in different directories and formats.
- Developers maintain personal copies that drift across machines (e.g., a Mac and a Windows workstation).
- Teams have no shared, reviewable way to distribute recommended skills, agents, and MCP servers.
- Manual setup is error-prone: overwriting existing configs, breaking symlinks, or losing customizations.

wise-skill-hub addresses this with a hub-centric model, adapter-based harness support, and a safety-first command design.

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
npx -y github:canozturk88/wise-skill-hub init <hub-url>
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

Commands: `setup list [--refresh] [--source]`, `setup show`, `setup install [--apply]`, `setup publish`.

- **Preview by default:** `setup install` never writes without `--apply`.
- **Skill installation:** missing items are copied into the hub; identical items are skipped; differing hub items are backed up and overwritten; protected names and local symlinks are never touched.
- **Agent installation:** canonical Markdown definitions are copied to Claude/opencode-style agent directories; Codex agents are converted to TOML.
- **MCP installation:** JSON configurations (`~/.claude.json`, `~/.cursor/mcp.json`) are merged while preserving all other keys; metadata is stripped; `${VAR}` environment placeholders are expanded and missing variables abort that write (`env-missing`). Corrupt harness configs are never overwritten (`mcp-config-invalid`).
- **Sources:** additional Git repositories can be declared in `setupSources`; only `setup list --refresh` accesses the network, everything else works from a local cache offline.
- **Provenance and lockfile:** items copied from a setup are recorded in `.skill-lock.json` with `sourceType: "setup"` so update checks skip them.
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
- Deterministic score `max(0, 100 - 10×errors - 3×warnings - 1×infos)` and grade (A≥90, B≥80, C≥70, D≥60, else F); exit 1 on errors or (`--strict`) warnings; `--json` exposes the stable `{ score, grade, summary, issues }` contract.
- `harnesses --json` exposes the harness compatibility matrix as a JSON array.

### 10. MCP health (`mcp list` / `mcp doctor` / `mcp test`)

- `mcp list [--json]` catalogs hub `mcp/<name>.json` definitions: transport, command or redacted URL, env variable **names** only, description, and referencing setups. JSON contract: `{ servers: [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- `mcp doctor [--json]` is a static, offline audit of hub MCP definitions and enabled harness JSON MCP configs (`claude`, `cursor`, custom) using stable issue codes (`mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url`, `mcp.no-description`, `harness.mcp-config-invalid`, `harness.mcp-server-invalid`); statuses are `failed`/`warning`/`healthy`, exit 1 when any server failed. JSON contract: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues }] }`.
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
- **Scope:** `skills/`, `agents/`, `mcp/`, `setups/`, and `profiles/` recursively plus root `hub.json` and `.skill-lock.json`; hidden (`.`) entries (except the two root files), symlinks/junctions, and `.git` are skipped; binary files are copied byte-for-byte.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256 }] }` with sorted POSIX relative paths and lowercase SHA-256; IDs are validated UTC timestamps (`YYYYMMDD-HHMMSS`, `-2`… on collision), labels are trimmed (max 80 chars, no control characters). Manifest paths are validated against path traversal on load (only the five roots or the two root files; no absolute paths, `..`, `.`, empty segments, `\`, or NUL) → `SNAPSHOT_INVALID`. Snapshot load/verify also reject symlinked snapshot roots, symlinked snapshot directories, and symlinked intermediate content directories.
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
- All `deps` and `version` commands are read-only and offline: nothing is installed or executed, and no files are written.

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

### 16. Registry (`registry`)

- `registry index [--json]` prints a summary or the full machine-readable catalog `{ schemaVersion: 1, generatedAt, generator: { name, version }, counts: { skills, agents, mcp, setups, profiles }, items: { skills, agents, mcp, setups, profiles } }`. MCP entries use the same secret-safe fields as `site` (no env/header values).
- `registry serve [--port <port>]` (default port 4180, `127.0.0.1` only) serves the static catalog portal at `/` plus a read-only JSON API: `GET /api/v1/health`, `GET /api/v1/catalog` (rebuilt per request), and `GET /api/v1/items/<type>/<name>` (types `skills`, `agents`, `mcp`, `setups`, `profiles`; `404 { error: "not-found" }` otherwise). Only `GET`/`HEAD` are allowed (`405` with `Allow: GET, HEAD`), responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, and there is no write/publish API — publishing and approval stay Git/GitHub PR based.

## Supported harnesses

| Harness | Skills | Agents | MCP |
|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown | JSON (`~/.claude.json`) |
| opencode | ✓ | Markdown | — |
| pi | ✓ | — | — |
| Codex | ✓ | TOML | — |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — |

MCP writes are implemented for JSON-config harnesses; others report `harness-mcp-unsupported`. Codex TOML MCP writing is planned for a later milestone.

## Architecture

```text
wise-skill-hub/
├── wise-skill-hub.js        # thin CLI entry (argument parsing, help, routing, re-exports)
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
│   ├── eval.js              # deterministic offline skill quality rubric
│   ├── registry.js          # read-only registry catalog + local portal/API server
│   ├── site.js              # catalog data + static HTML generation
│   └── serve.js             # read-only local HTTP server (127.0.0.1)
├── skill/wise-skill-hub/    # agent skill wrapper (SKILL.md + SKILL.tr.md)
├── test/                    # unit and CLI tests (node:test)
└── docs/                    # design spec, implementation plans, this report
```

- **Zero npm dependencies**, CommonJS, built-in Node modules only.
- All user-facing mutations are planned first (pure plan objects) and applied second, with dependency injection for filesystem, git, network, and prompts — enabling isolated tests without touching the real home directory.

## Distribution and usage

- Distributed directly from GitHub; no npm publication required. Run `npx -y github:canozturk88/wise-skill-hub <command>`.
- Version pinning: `github:canozturk88/wise-skill-hub#v1.0.1`.
- License: MIT. Package metadata (`repository`, `homepage`, `bugs`, `files`, `keywords`) is configured for a future npm release if desired. See `CHANGELOG.md` for release history.

## Quality and current state

- **245 tests passing** (`node --test`), covering config resolution, harness detection, sync planning, setup installation, MCP merging, scanning, static hub doctor checks, MCP doctor/list/test with live stdio and HTTP probes, static security scan (secret-safe findings and CLI contract), local hub snapshots (manifest integrity, path traversal, diff/verify, preview + backup restore, symlink hardening), dependency declarations and version compatibility (`deps list/check/tree`, `minCliVersion`), project profiles (`profile list/show/match/create`), static skill evaluation (`eval`), read-only registry index/API (`registry`), site generation, HTTP serving, and CLI subprocess behavior.
- **CI:** `.github/workflows/ci.yml` runs `npm test` on Ubuntu, Windows, and macOS with Node 18, 20, and 22 (9-cell matrix).
- **Milestones completed:** M1 (config, multi-harness, Git hub, onboarding), M2 (setups, sources, agents/MCP installation, scan), M2.5 (static/local web catalog), and the full quality layer: static `doctor` health check, MCP health (`mcp list|doctor|test`), `harnesses --json`, static security scan (`security scan`), local hub snapshots (`snapshot`), dependency declarations + version check (`deps`, `version`), project profiles (`profile`), static skill evaluation (`eval`), and read-only registry (`registry index|serve`).
- **Release:** `1.0.1` (see `CHANGELOG.md`); M3 registry/portal is delivered as a read-only catalog API/portal with Git/GitHub PR based publishing and approval (no write API or server-side authentication).

## Known limitations

- Legacy command output (`report`, `sync`, `check`, `apply`, `export-hub`, `import-hub`) is Turkish; newer commands and help/usage are bilingual (English/Turkish via `lang`).
- MCP writing supports JSON-config harnesses only (`claude`, `cursor`); no Codex TOML MCP writer yet.
- In company hubs, skill updates are Git-based (`hub pull`); `apply` skips the skills CLI step.
- The catalog is a snapshot: re-run `site` after hub updates.
- Hub snapshots are local-only (`~/.wise-skill-hub/snapshots`); there is no scheduling or cloud storage, and `diff` compares a snapshot only against the current hub (not two snapshots).
- Dependency declarations are opt-in (`skills/<name>/deps.json`): there is no automatic installation or setup dependency resolution, agents cannot declare dependencies (they are only dependency targets), and semver ranges (`^`, `~`, `>=`) are not supported — `minCliVersion` requires exact `X.Y.Z`.
- Project profile tags are restricted to the `scan` tag vocabulary; profile creation derives setups from current scan recommendations and does not auto-create setups.
- Skill evaluation is a heuristic static rubric (no LLM or semantic analysis); scores are guidance, not a guarantee of skill quality.
- The registry is read-only: there is no write/publish API, server-side auth, or roles; publishing and approval happen through Git/GitHub PRs.

## Documentation

- `README.md` (English) and `README.tr.md` (Turkish): installation, commands, configuration, setups, scanning, web catalog, GitHub Actions example, backup/rollback, policies.
- `skill/wise-skill-hub/SKILL.md` and `SKILL.tr.md`: agent-facing usage guide.
- `docs/specs/2026-12-18-company-skill-hub-design.md`: product design specification.
- `docs/specs/2026-12-18-dependency-management-design.md`: dependency declarations and version compatibility design.
- `docs/specs/2026-12-18-profiles-design.md`: project profiles design.
- `docs/specs/2026-12-18-eval-design.md`: skill evaluation rubric design.
- `docs/specs/2026-12-18-registry-design.md`: read-only registry design.
- `docs/plans/`: implementation plans for M1, M2, M2.5, Skill Doctor, MCP Doctor, Security Scanner, Snapshot, and Dependency Management.
