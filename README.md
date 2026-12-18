# wise-skill-hub

Hub-based skill sync + update checking + setup (skill/agent/MCP) catalog + project scanning for coding agent harnesses (Claude Code / opencode / pi + 6 built-in harnesses).
Cross-platform: Windows + macOS + Linux. Zero dependencies, Node ≥ 18.

_[English](README.md) · [Türkçe](README.tr.md)_

- **Hub:** personal/legacy default `~/.agents/skills` + `~/.agents/.skill-lock.json`; company hub `~/.wise-skill-hub/hub`
- **Agents:** `~/.claude/skills` · `~/.config/opencode/skills` · `~/.pi/agent/skills` (+ codex, cursor, copilot)
- **Link type:** Windows → junction (no admin required), macOS/Linux → symlink

## Installation

No npm publish needed — distribution is via GitHub (the repo must be public):

```bash
# 1) Persistent install (recommended): clone + npm link (no npm install needed — zero dependencies)
git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub    # On Windows: C:\Projects\wise-skill-hub
cd ~/wise-skill-hub
npm link
wise-skill-hub --help

# 2) One-off without installing (npx straight from GitHub; does not use the npm registry)
npx -y github:canozturk88/wise-skill-hub --help
npx -y github:canozturk88/wise-skill-hub init <hub-url>
```

> `npx github:...` works when the repo is public and fetches from GitHub on each run; pin a version with `github:canozturk88/wise-skill-hub#v0.1.0` (tag/commit). If the repo is private, git authentication is required, or use clone + `npm link`.

## Commands

| Command | What it does |
|---|---|
| `wise-skill-hub init [hub-url] [--dir dir] [--harnesses a,b] [--lang tr\|en] [--yes]` | Setup/onboarding: clones the company hub or adopts the personal hub; writes config, syncs after approval |
| `wise-skill-hub report [--md file]` | Inventory matrix + drift/orphan/broken findings |
| `wise-skill-hub check` | Read-only update report (GitHub API date/SHA + bmad npm version) |
| `wise-skill-hub sync [--dry-run]` | Hub→enabled harness sync (missing links, copy→link, moves, dead link cleanup) |
| `wise-skill-hub apply [name...]` | Applies updates: hub backup + `npx skills update -g -y` + automatic sync (skills CLI skipped on company root) |
| `wise-skill-hub apply --bmad` | bmad reinstall (`npx bmad-method@latest install` — moved to 7.x, 2026-12-11) |
| `wise-skill-hub export-hub [file]` | Exports hub + lock as tar.gz (default: `~/wise-skill-hub-export-<date>.tar.gz`) |
| `wise-skill-hub import-hub <file> [--apply]` | Compares archive against hub — default read-only report; `--apply` backs up different items and overwrites |
| `wise-skill-hub harnesses` | Harness table: 6 built-ins + custom, enabled/detected state and capabilities |
| `wise-skill-hub config` | Prints the effective (merged) config as JSON |
| `wise-skill-hub hub pull [--no-sync]` | `git pull --ff-only` in the company hub directory + sync (`--no-sync` pulls only) |
| `wise-skill-hub setup list [--refresh] [--source <name>]` | Lists setups in hub + `setupSources` sources (`--refresh` clones/pulls sources via git) |
| `wise-skill-hub setup show <name>` | Setup content + install plan preview (what will be written to which harness; offline) |
| `wise-skill-hub setup install <name> [--apply]` | Default is **preview**; `--apply` installs skill/agent/MCP (backup + lockfile + automatic sync) |
| `wise-skill-hub setup publish <file>` | Validates the setup file, copies it to hub as `setups/<name>.json` (existing file backed up on conflict) |
| `wise-skill-hub scan [dir] [--json]` | Scans the project directory (default `.`), recommends setups by technology (read-only, offline) |
| `wise-skill-hub site [--out <dir>]` | Generates a single-file static HTML web catalog from hub content (default: `./wise-skill-hub-site`) |
| `wise-skill-hub serve [--port <port>]` | Serves the catalog locally on `127.0.0.1` only (read-only; default port 4173) |

> Note: `check` and `apply --bmad` share the same target: npm **latest** (7.x — transition 2026-12-11). In v7 the local version marker is `~/.agents/skills/bmod-core-tools/bmod.toml` (`[bmod] version`); the old `~/_bmad/_config/manifest.yaml` is read only as a v6 backup.
>
> Note (uv/Python): the v7 installer runs `uv run setup.py`. If the uv-managed Python crashes on TLS (`OPENSSL_Uplink … no OPENSSL_Applink`), select a working system Python via `UV_PYTHON` — on this machine the permanent fix is the user environment variable `UV_PYTHON=3.14`.

## Config layers

Two file layers are merged; CLI flags always win:

1. **User config:** `~/.wise-skill-hub/config.json` (`hub.root`, `hub.remote`/`branch`, `harnesses`, `protected`, `updates`, `lang`).
2. **Company hub config:** `<hubRoot>/hub.json` (`defaultSetups`, `protected`, `updates`, `lang`, `setupSources`).

Precedence: CLI flag > user config > `<hubRoot>/hub.json` > built-in defaults. `protected` is a union; `updates` and `harnesses` merge per key (user wins). `wise-skill-hub config` prints the effective result as JSON; broken JSON or invalid `lang` is never silently ignored — clear error + exit code 1.

**Language:** with a user config the default is English (`lang: "en"`); set `"lang": "tr"` for Turkish. Messages for the newer commands (`init`, `harnesses`, `config`, `hub pull`, `setup`, `scan`, `site`, `serve`) are fully localized; legacy command output (report/sync/check/apply/import/export) is still Turkish.

**Legacy compatibility:** when `~/.wise-skill-hub/config.json` does not exist, behavior stays as before (legacy mode): hub root `~/.agents`, only `claude`/`opencode`/`pi` enabled, `protected = {aso, ego-browser}`, `lang = tr`, updates via `updates.bmad` / skills CLI.

## Multi-harness

6 built-in harnesses: `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`. In legacy mode only the first three are enabled; with a config, detected harnesses are enabled automatically (can be forced with `--harnesses claude,cursor`). In `~/.wise-skill-hub/config.json`, `harnesses.<id>` can disable a harness (`enabled: false`) or define a custom harness with an unknown id + `skillsDir`/`agentsDir` (`~` is expanded). `wise-skill-hub harnesses` lists the whole table. `sync` only touches skills; agent/MCP writes happen only via `setup install --apply` with user approval.

## Company onboarding

```bash
# Without installing (from GitHub, no npm publish needed):
npx -y github:canozturk88/wise-skill-hub init <hub-url>   # clones hub to ~/.wise-skill-hub/hub, writes config, syncs after approval
# (with clone + npm link install, simply: wise-skill-hub init <hub-url>)
wise-skill-hub hub pull                      # pull updates + sync
```

`init` does not touch an existing personal hub (`~/.agents`); personal skills stay in place. It never overwrites an existing config. No mutation without approval: the plan is previewed and confirmed (`--yes` for automatic). If the company hub has a `hub.json`, `defaultSetups` are added to the preview and installed after approval (skill links + agent + MCP; a missing setup name is skipped with a warning line and does not change the exit code).

## Setups (recommendations)

A setup is a recommendation package: it installs skill + agent + MCP items from the hub (or from a `setupSources` source) under one name. Schema (`setups/<name>.json`):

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

- Name rule: `[a-z0-9][a-z0-9._-]*`; `..`, `/`, absolute paths are rejected. `name` must match the file name.
- `skills`/`agents`/`mcp` lists point to `skills/<name>/`, `agents/<name>.md`, `mcp/<name>.json` items in the hub; if the same name exists in a `setupSources` source, the source content is preferred and copied into the hub during install (the hub remains the single source of truth).
- `tags` are normalized to lowercase; `scan` recommendations match on these tags.

Commands:

```bash
wise-skill-hub setup list                      # hub + cached sources (cache only; no network)
wise-skill-hub setup list --refresh            # clone/pull sources via git (the only networked setup command)
wise-skill-hub setup list --source <name>      # filter to one source
wise-skill-hub setup show postgres             # content + install preview
wise-skill-hub setup install postgres          # preview only — nothing is written
wise-skill-hub setup install postgres --apply  # apply: write skill/agent/MCP, take backup, sync
wise-skill-hub setup publish ./postgres.json   # copy setup file to hub as setups/postgres.json
```

Install semantics:

- **Preview by default:** `setup install <name>` only prints the plan (`•` / `✗` lines) and exits 0. Writing happens only with `--apply`.
- **`--apply`:** installs missing items, skips identical items, backs up different hub items under `~/wise-skill-hub-backup-<date>/` and overwrites them; never touches PROTECTED names or local symlinks. Automatic `sync` runs at the end.
- **Errors:** an MCP definition with a missing `${VAR}` environment variable is never written to harness config (`env-missing`, exit 1); a corrupt existing harness config JSON is never overwritten (`mcp-config-invalid`, exit 1); missing/invalid source items (`item-missing`/`item-invalid`) are reported.
- **Lockfile:** skills copied into / overwritten in the hub from a setup are recorded in `.skill-lock.json` with `source: "setup:<name>"`, `sourceType: "setup"`; `check` skips these entries for upstream checks.

### Sources (`setupSources`)

The hub is always the first source. Additional git sources are defined via `setupSources` in `~/.wise-skill-hub/config.json` or `<hubRoot>/hub.json`:

```json
{
  "setupSources": [
    { "name": "public", "url": "https://github.com/some/agent-setups.git", "branch": "main" }
  ]
}
```

Sources are cached under `~/.wise-skill-hub/sources/<name>/` and use the same layout (`setups/`, `skills/`, `agents/`, `mcp/`). Only `setup list --refresh` clones/pulls; `list`/`show`/`install`/`publish`/`scan` read the cache and print a warning line (without crashing) for an uncached source. If the same setup name exists in multiple sources, the hub (or the earlier source) wins. Qualified names (`source:setup`) are supported; after `publish`, commit/PR is up to the user (a `git -C <hubRoot> add setups/<file>` hint is printed).

### pgbot example

Example of vendoring pgbot — an MCP server + skill for Postgres intelligence — into the hub:

`mcp/pgbot.json`:

```json
{
  "command": "npx",
  "args": ["-y", "@pgbot/cli", "mcp"],
  "env": { "DATABASE_URL": "${DATABASE_URL}" },
  "sourceUrl": "https://github.com/pgrundev/pgbot"
}
```

`skills/pgbot/SKILL.md`: pgbot's skill content is copied into the hub via PR.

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

If `DATABASE_URL` is not in the environment, `setup install postgres --apply` does not write the MCP config and fails with `env-missing`; `scan` recommends this setup for a project that uses Postgres.

## Project scanning (`scan`)

```bash
wise-skill-hub scan                 # current directory
wise-skill-hub scan ./app           # specify a directory
wise-skill-hub scan --json          # machine-readable output
```

`scan` only looks at file-name/manifest signals (`package.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `docker-compose.yml`, etc.); it **never reads `.env*` files** and never touches the network. Detected tags (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`) are intersected with the `tags` of hub + source setups; matching setups are sorted by score.

Sample output:

```text
Detected: postgres, sql
Recommended setups:
  postgres [hub] — matched: postgres, sql (score: 2) — by: ali
    install: wise-skill-hub setup install postgres
```

`--json` contract: `{ "detectedTags": [...], "recommendations": [{ "name", "source", "recommendedBy", "matchedTags", "score", "skills", "agents", "mcp", "description" }] }`.

## Web catalog (`site` / `serve`)

```bash
wise-skill-hub site                      # generates ./wise-skill-hub-site/index.html
wise-skill-hub site --out _site          # specify output directory
wise-skill-hub serve                     # http://127.0.0.1:4173/ (default port)
wise-skill-hub serve --port 8080         # change the port
```

`site` generates a single-file static catalog (`index.html`) from `setups/`, `skills/`, `agents/` and `mcp/` in the hub root; it writes only to the `--out` directory (default `./wise-skill-hub-site`). The output loads no external CDN/resources; it can be copied to any static host or intranet, or published with GitHub Pages. Example GitHub Actions workflow:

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
      - run: npx -y github:canozturk88/wise-skill-hub site --out _site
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

> Note: `site` reads `setups/`, `skills/`, `agents/` and `mcp/` under `hub.root`. On a clean GitHub Actions runner, without a user config `resolveConfig()` falls back to legacy mode and reads `~/.agents`; that is why the workflow first writes a bootstrap config pointing `hub.root` at the checkout directory (`$GITHUB_WORKSPACE`). Otherwise an empty catalog is published. `npx -y github:...` needs no npm publish while the repo is public; if the `wise-skill-hub` repo is private, check it out separately and run `node <tool-dir>/wise-skill-hub.js site --out _site`.

`serve` serves the same catalog over `node:http`, **on `127.0.0.1` only**, read-only (only `GET`/`HEAD`; never writes files). An invalid port (`abc`, negative, `>65535`) or an occupied port returns a clear error + exit code 1; if `--port` is omitted, 4173 is used.

In the browser, the search box and tag buttons provide text search + tag filtering; the `wise-skill-hub setup install <name>` command on each setup card can be copied with one click. The UI language (`html lang` and labels) follows the config `lang` (`tr`/`en`) value.

Security: all text coming from hub content is escaped when written to HTML (`escapeHtml`), the embedded JSON is made safe with `<` → `\u003c`, client JS uses data via `textContent`/`dataset`; no external network requests are made. The catalog is a snapshot — re-run `site` after the hub is updated.

## Known limits (M2.5)

- M2 done: setup schema/sources/`setup list/show/install/publish`, agent (Markdown + codex TOML) and MCP (JSON merge) installation, `scan`, `init` `defaultSetups` installation.
- M2.5 done: `site`/`serve` web catalog (`src/site.js` + `src/serve.js`, CLI `site`/`serve`). Next is M3: central registry/portal (auth/roles, publishing from the web).
- MCP writes happen only on harnesses with JSON support (`claude`, `cursor`); for codex/opencode/copilot/pi MCP a `harness-mcp-unsupported` line is reported. No Codex TOML MCP writer in M2.
- Newer commands (`init`, `harnesses`, `config`, `hub pull`, `setup`, `scan`, `site`, `serve`) use the tr/en message table; legacy command output remains Turkish (docs: [README.tr.md](README.tr.md)).
- In a company hub, skill updates are via `hub pull`; `apply` skips the skills CLI step.

## Skill wrapper

```bash
cp -R skill/wise-skill-hub ~/.agents/skills/    # copy into hub
wise-skill-hub sync                              # link into all agents
```

`skill/wise-skill-hub/` contains `SKILL.md` (English) and `SKILL.tr.md` (Turkish).

## Backup / rollback

- `sync` and `apply` copy move/convert/fix-broken sources under `~/wise-skill-hub-backup-<YYYY-MM-DD>/` before changing anything.
- `setup install --apply` and `setup publish` back up different targets into the same backup directory:
  hub skill `hub/<name>/`, hub agent `hub/agents/<name>.md`, hub MCP `hub/mcp/<name>.json`,
  setup file `hub/setups/<name>.json`, harness agent `agents/<harness>/<file>`,
  harness MCP config `mcp/<harness>/<file>`.
- `apply` with no names (full update) backs up the whole hub + prints a warning.

## Tests

```bash
npm test   # node --test (root wise-skill-hub.test.js + test/*.test.js)
```

## macOS install

1. `git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub && cd ~/wise-skill-hub`
2. `npm link`
3. `wise-skill-hub check && wise-skill-hub report` — paths are `os.homedir()`-based; the same directories are used on macOS
4. Link type is automatic: regular symlink on macOS (junction is used only on Windows)
5. `wise-skill-hub sync --dry-run` → approve → `wise-skill-hub sync`
6. Skill wrapper: `cp -R skill/wise-skill-hub ~/.agents/skills/` then `wise-skill-hub sync`

## Cross-machine transfer (Windows ↔ macOS)

Machines have independent hubs; skills are installed per machine. Transfer in one command:

1. `wise-skill-hub export-hub` — creates `~/wise-skill-hub-export-<date>.tar.gz` (hub + lockfile).
2. Move the file to the other machine (scp / usb / airdrop — whatever you have).
3. `wise-skill-hub import-hub <file>` — **preview**: identical/missing/different report (writes nothing).
4. `wise-skill-hub import-hub <file> --apply` — missing → copy, different → back up under `~/wise-skill-hub-backup-<date>/hub/` and overwrite; merges lockfile; automatic sync at the end (links new hub skills into agents).

> Note: import updates **GREEDILY** (overwrites different after backup); it does not touch PROTECTED names (`aso`, `ego-browser`) or local symlinks.

## License

MIT — see [LICENSE](LICENSE).

## Rules

- `apply`/migration is run manually by the user only (report + approve policy).
- DRIFT copies (copy ≠ hub) are never overwritten — only reported.
- Protected names: `aso`, `ego-browser` (links to plugin/system directories — untouched).
