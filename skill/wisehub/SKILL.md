---
name: wisehub
description: Runs the wisehub CLI for the user. Keeps a developer's AI coding tools (skills, agents, MCP servers, setups, hooks) the same on every computer and across a team - syncs the skill hub, pairs computers (machine save/compare/push/pull), checks for updates, lists and installs setups, recommends setups for a project, and installs the wisehub agent skill. Use when the user asks about skill updates or sync, "are my skills up to date", "sync my skills", "set up this computer like my other one", "share this computer", "install setup", "what does this project need", "undo the last change" (Turkish "skill'lerim güncel mi", "skill'leri eşitle", "bu bilgisayarı diğerine benzet", "setup kur", "bu projeye ne lazım").
---

# wisehub

`wisehub` is a CLI that keeps a developer's AI coding tools — skills, agents, MCP servers, setups and hooks — the same on every computer and across a team. The hub (one folder, or a Git repository) is the source of truth; each tool's skill folder links into it.

- **Hub:** `~/.agents` (personal, the default) or the company hub at `~/.wise-skill-hub/hub`. State and backups live under `~/.wise-skill-hub/`. Run `wisehub config` to see the effective paths.
- **Running it:** `wsh` is a short alias, `wise-skill-hub` a legacy alias. Not on PATH? `npm i -g wisehub`, or run `npx -y github:canozturk88/wisehub <command>`.
- **Language:** output follows config `lang` (`en` with a config; without one the system locale decides; `"lang": "tr"` for Turkish). `wisehub <command> --help` prints one command's usage without running it.
- **This skill:** the full command table and every rule are in [reference.md](reference.md) — read it when the user needs a command that is not listed here. Turkish version: [SKILL.tr.md](SKILL.tr.md) and [reference.tr.md](reference.tr.md).

## Example usage

The user says "sync my skills to my Mac":

```bash
wisehub machine compare          # what the other computer has that this one does not
wisehub machine pull             # preview: what would change here
wisehub machine pull --apply     # only after the user approves
```

## What the user says → what to run

| The user says… | Run first (read-only or preview) | After approval |
|---|---|---|
| "Are my skills / tools up to date?" | `wisehub check` | `wisehub apply` |
| "Sync / fix my skills" | `wisehub sync --dry-run` | `wisehub sync` |
| "What do I have? What do I actually use?" | `wisehub report`, `wisehub usage`, `wisehub context` | — |
| "Is my hub healthy / safe?" | `wisehub doctor`, `wisehub security scan` | `wisehub security accept <skill>` — only a finding the user has reviewed and accepted |
| "What does my other computer have?" | `wisehub machine list`, `wisehub machine compare` | — |
| "Set up this computer like my other one" | `wisehub machine pull` | `wisehub machine pull --apply`, then `wisehub setup install <name>` (agents + MCP into the tools) |
| "Share / back up this computer" | `wisehub machine push "Name"` | `wisehub machine push "Name" --apply` |
| "What does this project need?" / "Install a setup" | `wisehub scan`, `wisehub setup list`, `wisehub setup show <name>` | `wisehub setup install <name> --apply` |
| "Share my MCP servers" | `wisehub mcp export` | `wisehub mcp export --apply` |
| "Undo the last change" | `wisehub backup list`, `wisehub backup undo --id <id>` | `wisehub backup undo --id <id> --apply` |
| "Update / install the wisehub skill" | `wisehub skill install` | `wisehub skill install --apply` |
| "Join the company hub" | `wisehub init --dry-run` | `wisehub init <hub-url>` |

## Commands you will need most

| Command | What it does |
|---|---|
| `wisehub report` / `wisehub usage` / `wisehub context` | inventory, what is really used, context budget (read-only) |
| `wisehub doctor` / `wisehub security scan` / `wisehub eval` | health score, risk findings, skill quality (read-only) |
| `wisehub sync [--dry-run]` | links hub skills into every enabled tool; a differing copy is reported, never overwritten |
| `wisehub check` / `wisehub apply` | update report for skills, collections, tools and wisehub itself; apply |
| `wisehub machine save [name]` | remembers this computer under a name |
| `wisehub machine list` / `wisehub machine compare [target]` | the paired computers; a symmetric to install / to update / only here / differs report |
| `wisehub machine pull [--apply]` | updates the shared repository, prints the report, applies it: skills, agents, MCP servers, setups and catalog entries |
| `wisehub machine push [name] [--apply]` | commits the hub content and this computer's state, then pushes |
| `wisehub mcp export [--apply]` | this computer's MCP servers → secret-free `mcp/<name>.json` files (`${VAR}` placeholders) |
| `wisehub setup list` / `wisehub setup show <name>` / `wisehub setup install <name> [--apply]` | recommended bundles of skills + agents + MCP |
| `wisehub scan [dir]` | recommends setups for a project's technology (read-only) |
| `wisehub skill install [--apply]` | installs this skill into the hub, then syncs |
| `wisehub backup list` / `wisehub backup undo [--apply]` | every write is backed up and journaled; undo restores it |
| `wisehub init [<hub-url>]` / `wisehub hub pull` / `wisehub harnesses` / `wisehub config` | setup for a company hub, hub updates, the tools, the effective config |

## Rules

1. **Preview first, then act.** Show the report or preview (`check`, `report`, `sync --dry-run`, `machine pull`, `setup show`, `skill install`), then run the `--apply` form only after the user approves. Never run `apply`, `setup install --apply`, `machine push --apply` or `backup undo --apply` on your own initiative.
2. **Never overwrite a differing copy.** A DRIFT warning (copy ≠ hub) is reported to the user, not fixed. Protected names (`aso`, `ego-browser` by default) and links that point outside the hub are left alone.
3. **Secrets stay secret.** Machine states and `mcp export` output hold names only: env values become `${VAR}` placeholders and "Missing local env" lists variable names. Never print env values, tokens or API keys.
4. **Network and git only when the user asks.** `check`, `apply`, `collection add` / `collection update`, `setup list --refresh`, `init`, `hub pull`, `machine pull`, `machine push --apply`, `eval --model`, `mcp test --live` and the registry server touch the network or git; a `--upstream`, `--check-upstream` or `--live` flag opts in as well. Everything else is offline. `scan`, `doctor`, `security scan` and `deps` never read `.env*` files.
5. **Security gate.** A skill with a high-severity finding is blocked by `machine sync --apply` / `machine pull --apply`; pass `--allow-insecure` only when the user explicitly accepts the findings; a reviewed finding can be recorded once with `wisehub security accept <skill> --apply` (writes `catalog.json`).
6. **Shared repositories.** Never enable `core.autocrlf` in a hub repository shared between machines: wisehub clones with `core.autocrlf=false` and writes `.gitattributes` (`* -text`) so content hashes match across Windows and macOS.
7. **Servers stay local.** `registry serve` and `serve` bind to `127.0.0.1` only; never expose them publicly and never print the registry token.
8. **Exit codes.** 0 = ok (previews included); 1 = the command ran and found problems (show the ✗ lines); 2 = usage error — nothing ran; run `wisehub <command> --help` and fix the call.

The remaining rules (registry, hooks, snapshots, profiles, signing, the approval queue) are in [reference.md](reference.md).
