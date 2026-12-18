# Changelog

All notable changes to `wise-skill-hub` are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-18

Quality-layer release: static health, security, snapshot, and dependency tooling on top of the multi-harness hub CLI.

### Added

- **Skill Doctor:** `doctor [--strict] [--json]` statically audits hub skills, agents, MCP definitions, setups, and harness compatibility (score/grade, tolerant frontmatter parser).
- **MCP health:** `mcp list`, `mcp doctor`, and `mcp test <name> [--live]` inspect hub MCP definitions and harness configs; `--live` probes stdio (NDJSON JSON-RPC) and HTTP Streamable servers without printing secrets.
- **Security scan:** `security scan [--strict] [--json]` flags risky patterns in hub content (destructive commands, remote code execution, credential access, data exfiltration, prompt injection, hardcoded secrets, suspicious URLs, secret env reads, plain HTTP) with a non-guarantee disclaimer, secret-safe findings, and `.env*` never read.
- **Snapshots:** `snapshot create|list|show|diff|verify|restore` stores local manifests + content under `~/.wise-skill-hub/snapshots/`; restore is preview-by-default with backups, symlink/protected guards, and no deletion of extra files.
- **Dependency management + version:** optional `skills/<name>/deps.json` declarations (`version: 1`; skills, agents, mcp, commands, env), `deps list|check|tree`, and `version` checking `hub.json` `minCliVersion` compatibility (strict `X.Y.Z`).
- **`harnesses --json`** machine-readable harness table.
- **CI:** GitHub Actions test matrix for Ubuntu, Windows, and macOS on Node 18, 20, and 22.

### Security

- Secret values, env/header values, and probe stderr are never printed; only env variable names are shown or checked.
- Hub readers skip hidden entries, symlinks/junctions, binary/oversized files where applicable; snapshot and dependency readers reject unsafe paths and symlinked content.
- Snapshot verify/load reject symlinked snapshot directories and intermediate content directories; snapshot IDs sort collision suffixes numerically.

## [0.1.0] - 2026-12-11

Initial release.

- Multi-harness hub sync (`sync`, `report`, `check`, `apply`), hub transfer (`export-hub`, `import-hub`), layered configuration (`init`, `config`, `harnesses`, `hub pull`), setups (`setup list|show|install|publish`), project scanning (`scan`), static web catalog (`site`, `serve`), and generic `updates` configuration.
- GitHub-only distribution (`npx -y github:canozturk88/wise-skill-hub`), MIT license, English-first docs with Turkish translations.
