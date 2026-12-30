# wisehub

**Your AI coding environment, ready on every computer.**

[![CI](https://github.com/canozturk88/wisehub/actions/workflows/ci.yml/badge.svg)](https://github.com/canozturk88/wisehub/actions/workflows/ci.yml)

<img src="https://raw.githubusercontent.com/canozturk88/wisehub/main/docs/assets/hero.png" alt="wisehub: a computer named Windows 1, a Mac and a Linux PC push to and pull from one Git hub repository that holds their skills, agents, MCP servers and setups, plus a small state file per computer. No secrets travel: tokens stay on each machine." width="800">

wisehub keeps a developer's AI coding tools — **skills, agents, MCP servers, setups and hooks** — the same on every machine they work on, and across a team. It works like *pair devices*: each computer gets a name, all of them share one Git repository you own, and on any other computer a single command shows what to install and what to update — then does it, with backups.

It supports Claude Code, Codex, opencode, Cursor, GitHub Copilot, pi and custom tools on Windows, macOS and Linux. Zero npm dependencies · Node.js ≥ 22 · MIT.

_[English](README.md) · [Türkçe](README.tr.md)_ · _[Full reference](docs/reference.md) · [Changelog](CHANGELOG.md)_

## Why

- **A new PC or Mac starts from zero.** Dozens of skills, agents and MCP servers to re-install from memory — and no way to tell whether the new machine really matches the old one.
- **Machines drift apart.** A skill updated here, a different copy there. Nothing says which version is newer or what is missing.
- **Teams have no shared list.** Which tools do we use, who recommends them, which version is approved, and what should a new developer install?

## The idea: pair your computers

wisehub's source of truth is one folder, the **hub** — `~/.agents` by default — with `skills/`, `agents/`, `mcp/` and `setups/`. `wisehub sync` links the hub into each tool you use, so every tool sees the same files. The hub lives in a Git repository, and each computer saves a small state file into it:

```text
  Windows 1                Mac                  Linux PC
  machine push "Windows 1" machine push "Mac"    machine push "Linux PC"
       |                        |                      |
       +------------------------+----------------------+
                                |
                                v
                   +------------------------------+
                   |      Git hub repository      |
                   |  skills/  agents/  mcp/      |
                   |  setups/  hooks/             |
                   |  machines/<name>.json        |
                   |  (names, versions, hashes)   |
                   +------------------------------+
                                |
          machine pull          -> report: what is different?
          machine pull --apply  -> install, update and link
```

The state files hold names, versions and content hashes — never file contents or secrets. Pull on any other computer and wisehub compares the two, in both directions, with any number of computers.

## Quick start

Install on every computer (Node.js 22 or newer):

```bash
npm i -g wisehub
```

No install? Prefix any command with `npx -y github:canozturk88/wisehub`.

Create a Git repository your computers can reach — for example an empty private `ai-hub` repository on GitHub — and replace `<hub-url>` below with its address.

```bash
# Computer 1, e.g. "Windows 1": publish what you already have
wisehub mcp export --apply
wisehub machine push "Windows 1" --apply --setup --repo <hub-url>

# Computer 2, e.g. "Mac": see the report, get ready, share back
wisehub machine pull --repo <hub-url>           # report only
wisehub machine pull --repo <hub-url> --apply   # apply the report
wisehub setup install <name>     # agents + MCP into your tools
wisehub machine save "Mac"
wisehub machine push "Mac" --apply --repo <hub-url>
```

- `mcp export` writes this computer's MCP servers into the hub, every secret replaced by a `${VAR}` placeholder.
- `machine push` commits the hub content and this computer's state, then pushes. Nothing is written without `--apply`.
- `machine pull` compares with the other computer and prints the report. `--apply` installs and updates with backups, scans the incoming content, then links everything into your tools. It also brings what exists only on the other computer — agents, MCP server definitions, setups and the `catalog.json` entries — so the whole hub arrives, not only the skills. To put the agents and MCP servers into your tools, run `wisehub setup install <name>` afterwards.

To avoid repeating `--repo`, set `"machine": { "repo": "<hub-url>" }` in `~/.wise-skill-hub/config.json`. Every pull and push is an explicit command — nothing syncs in the background. Details: [Machines (pair devices)](docs/reference.md#machines-pair-devices).

### Team / company hub

```bash
# new developer: one command
npx -y github:canozturk88/wisehub init <hub-url>
wisehub hub pull                               # later: pull + sync
```

`init` clones the team hub, writes the config, shows the plan — detected tools, default setups — and acts only after approval. Details: [Company onboarding](docs/reference.md#company-onboarding).

## The report

`wisehub machine pull` on a second computer, before anything is changed. Real output:

<img src="https://raw.githubusercontent.com/canozturk88/wisehub/main/docs/assets/report.png" alt="Terminal output of wisehub machine pull comparing this computer with Windows 1: To install (2) geo-audit and hyperframes, To update (1) pdf-toolkit 1.0.0 to 1.2.0, Only here (1) my-local-tool, an agent and an MCP server only on Windows 1 that --apply brings from the repository, OS notes for Linux against Windows, Missing local env (1) CLOUDFLARE_API_TOKEN, the line that --apply also brings 1 agent and 1 MCP server from the repository, and the line Preview only — nothing was changed." width="742">

_Captured on a Linux computer; on a Mac the header reads `darwin/arm64` and the notes are the same._

| Section | Meaning | What you do |
|---|---|---|
| **To install** | in the shared repository, missing here | `machine pull --apply` installs it |
| **To update** | different content, the other computer has the newer version | `machine pull --apply` updates it; the old copy is backed up |
| **Only here** | this computer has it, the other does not | `machine push --apply` shares it |
| **Newer here** | this computer has the newer version | `machine push --apply`, then `pull` on the other computer |
| **Differs — needs a decision** | different content, no version to tell which is newer | decide which copy to keep; `machine sync <target> --force --apply` takes the other one |
| **Agents · MCP servers · Setups** | definitions only one side has | `machine pull --apply` brings them from the repository; `wisehub setup install <name>` then installs agents and MCP servers into your tools — see [Two hub modes](docs/reference.md#two-hub-modes) |
| **OS notes** | the two computers run different systems | a short checklist of things to verify |
| **Missing local env** | variable names the MCP servers need that are not set here | set them on this machine — names are listed, never values |

Nothing is deleted, and the preview shows exactly what `--apply` would do. Details: [Reading the report](docs/reference.md#reading-the-report).

## What syncs and what never does

| Item | Travels through the hub? |
|---|---|
| Skills | ✓ names, versions and content |
| Agents | ✓ |
| MCP server definitions | ✓ — every secret becomes a `${VAR}` placeholder (`mcp export`) |
| Setups (recommended bundles of skills + agents + MCP) | ✓ |
| Hub-defined hooks | ✓ |
| **Secrets** — tokens, API keys, env values | ✗ never; listed by **name only** — set them on each machine |
| Per-machine settings — tool config, `machine.name`, `machine.exclude` | ✗ stay in `~/.wise-skill-hub/config.json` |

## Safe by default

> - **Preview before every change** — `machine pull`, `machine push`, `mcp export`, `setup install`, `collection update` and `hooks install` print the plan first and write only with `--apply`; `sync` prints its plan first and supports `--dry-run`.
> - **Timestamped backups + undo** — every write is backed up under `~/wise-skill-hub-backup-<date>/`; `wisehub backup undo` restores the latest journaled operation.
> - **Incoming content is scanned** — before `machine sync --apply` / `machine pull --apply` copies a skill, an agent, an MCP server definition or a setup, `security scan` runs on it; a `high` finding blocks it unless you pass `--allow-insecure`. A finding you have reviewed can be accepted once with `wisehub security accept <skill> --apply`; the note lives in the hub's `catalog.json`, so it travels with the hub — and `machine pull --apply` brings that file along.
> - **Secret-free machine states** — `machines/<slug>.json` holds names, counts and content hashes only; MCP definitions carry `${VAR}` placeholders, and the report lists missing variable *names*, never values.
> - **No account, no telemetry** — network access happens only when a command needs it: your Git repository, GitHub and npm for updates and installs, and the optional `eval --model` endpoint you configure.

## Everything wisehub does

| Area | What you get |
|---|---|
| **Pair devices** | `machine save`, `list`, `compare`, `sync`, `push`, `pull` — any number of computers, one repository, one symmetric report |
| **MCP without secrets** | `mcp export`, `mcp list`, `mcp doctor`, `mcp test`, `mcp remove` |
| **Team recommendations** | `setup list`, `show`, `install`, `publish`; `scan` recommends setups for a project's technology |
| **Health and safety** | `doctor` (hub audit with a score), `security scan`, `eval` (skill quality rubric), `deps check`, `context` (context budget per tool) |
| **Updates** | `check` and `outdated` for skills, collections, tools and wisehub itself; `apply`; `collection add` / `update` to import skills from GitHub repositories |
| **Company catalog** | `registry index`, `serve`, `gate`; a filterable `/dashboard` with trust badges and a `/machines` comparison page; `site` / `serve` for a static web catalog |
| **Reversible by design** | preview by default, timestamped backups, `backup undo`, `snapshot` for the whole hub |
| **Fits your setup** | custom tools in the config, skill sets (`sync --set`), project profiles, environment snapshots, a lockfile, `marketplace` export |

### Commands at a glance

| Command | What it does |
|---|---|
| `machine save [name]` | remember this computer under a name |
| `machine list` | every paired computer |
| `machine compare [target]` | symmetric report between two computers |
| `machine pull [--repo <url>] [--apply]` | update the shared repository, show the report, apply it — skills, agents, MCP servers, setups and catalog entries |
| `machine push [name] [--repo <url>] [--apply]` | commit hub content and this computer's state, push |
| `machine sync [target] [--apply]` | install and update skills from the shared repository |
| `mcp export` · `mcp list` · `mcp doctor` · `mcp test` | MCP definitions, health and probes — secret-free |
| `sync [--dry-run] [--set <name>]` | link the hub into your tools |
| `skill install [--apply]` | the agent skill that ships with wisehub — let your coding agent run wisehub for you |
| `harnesses` | which tools are enabled and detected |
| `init [hub-url]` · `hub pull` | team onboarding and updates |
| `setup list` · `show` · `install` · `publish` | recommended bundles of skills, agents and MCP |
| `scan` | recommend setups for a project |
| `doctor` · `security scan` · `eval` · `deps check` | health and safety reports |
| `check` · `outdated` · `apply` | updates for skills, collections and tools |
| `collection add` · `collection update` | import skills from GitHub repositories |
| `backup list` · `backup undo` · `backup prune` | backups and undo |
| `snapshot create` · `diff` · `restore` | whole-hub snapshots |
| `registry index` · `serve` · `gate` | company catalog, dashboard, machines, CI gate |
| `site` · `serve` | static web catalog |
| `report` · `usage` · `context` | inventory, what is actually used, context budget |
| `marketplace` | export every setup as a plugin |
| `profile` · `project` · `env` · `lock` · `version` | project profiles, environment snapshots, lockfile, version check |

Every command, flag and exit code: [Commands](docs/reference.md#commands).

### Supported tools

| Tool | Skills | Agents | MCP servers | Hooks |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | ✓ | ✓ | ✓ |
| Codex (`codex`) | ✓ | ✓ | ✓ | ✓ |
| Cursor (`cursor`) | ✓ | — | ✓ | ✓ |
| opencode | ✓ | ✓ | — | metadata only |
| pi | ✓ | — | — | metadata only |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

Custom tools can be added in `~/.wise-skill-hub/config.json`. Skill links use junctions on Windows (no administrator rights needed) and symlinks on macOS and Linux. Details: [Supported harnesses](docs/reference.md#supported-harnesses).

## Installation

```bash
npm i -g wisehub    # npm package: adds `wisehub` to PATH
npx -y github:canozturk88/wisehub --help   # or run straight from GitHub
```

Pin a version with `wisehub@1.25.0` or `github:canozturk88/wisehub#v1.25.0`. `wsh` is a short alias, and the previous `wise-skill-hub` command keeps working: the state directory (`~/.wise-skill-hub/`), the backup folders and the `WISE_SKILL_HUB_*` variables keep their names, so existing installations continue without migration.

## Let your agent run it

wisehub ships with an agent skill. Once it is in your hub, Claude Code, Codex, Cursor or opencode can run wisehub for you: "are my skills up to date?", "what does my other computer have?", "set up this computer like my Mac".

```bash
wisehub skill install --apply
```

Ask in plain words. The skill shows the report first and changes something only after you approve. Run the same command again after upgrading wisehub; it updates the skill.

## FAQ

**Do I need GitHub?**
No. The hub is any Git repository your computers can reach: GitHub, GitLab, Bitbucket, a self-hosted server or a local bare repository. Private works — nothing is published anywhere you do not push to.

**I already have skills in a tool's own folder.**
Copy them into the hub once — for example `cp -R ~/.claude/skills/* ~/.agents/skills/` — and run `wisehub sync`: an identical copy becomes a link to the hub. A copy that differs from the hub is reported and never overwritten.

**Where do my tokens and API keys go?**
Nowhere. Machine states hold names, counts and hashes; `mcp export` replaces every secret with a `${VAR}` placeholder; the report lists the variable names a definition needs, never their values.

**Does it run in the background or send telemetry?**
No and no. Every pull and push is an explicit command, and there is no telemetry. See "Safe by default" above for the only network access.

**What if two copies of a skill differ?**
The report lists the skill under "Differs — needs a decision" and changes nothing. Decide which copy to keep, or take the other computer's copy with `wisehub machine sync <target> --force --apply`.

**How do I undo something?**
`wisehub backup undo` restores the latest journaled operation, and `wisehub snapshot` saves and restores the whole hub. `machine sync` never deletes anything.

**Which hub should I use — `~/.agents` or a Git-backed one?**
Both share the same repository. With the default `~/.agents` hub you pass `--repo` (or set `machine.repo`) and `machine pull` shows the full report; `--apply` then copies the skills, agents, MCP servers, setups and catalog entries from the repository into your hub. With `wisehub init <hub-url>` the hub *is* the repository clone: content arrives by `git pull`, and `wisehub sync` links it into your tools. Details: [Two hub modes](docs/reference.md#two-hub-modes).

## Documentation

| Where | What you find |
|---|---|
| [Full reference](docs/reference.md) | every command and flag, configuration, setups, registry and dashboard, signing, platform notes |
| [Machines (pair devices)](docs/reference.md#machines-pair-devices) · [MCP export](docs/reference.md#mcp-export-mcp-export) | pairing in depth: the security gate, `machine.exclude`, line endings, hub modes |
| [Configuration](docs/reference.md#configuration) · [Company onboarding](docs/reference.md#company-onboarding) | user config, `hub.json`, `init <hub-url>`, hub layout |
| [Setups](docs/reference.md#setups-recommendations) · [Registry](docs/reference.md#registry-registry) | recommendations, catalog metadata, dashboard, API, publishing, signing |
| [Backup and rollback](docs/reference.md#backup-and-rollback) · [Platform notes](docs/reference.md#platform-notes) | backups, journal, undo; Windows / macOS / Linux specifics |
| [Testing](docs/reference.md#testing) · [Release process](docs/reference.md#release-process-maintainers) | `npm test`, CI matrix, how releases are made |
| [Changelog](CHANGELOG.md) · [Project site](https://canozturk88.github.io/wisehub/) · [Issues](https://github.com/canozturk88/wisehub/issues) | what changed, a web overview, bug reports |

## License

MIT — see [LICENSE](LICENSE).

## Policies

- `apply` and migrations are run manually by the user: report first, approve, then act.
- A skill copy that differs from the hub ("drift") is never overwritten automatically — only reported.
- wisehub only changes what it manages. Skills that maintain their own folder (`aso`, `ego-browser` by default; extend the list with `protected` in the config) and links that point outside the hub — created by other tools or by hand — are left as they are. The one exception is a dead link: `sync` removes it, or repairs it when the hub has the skill.
