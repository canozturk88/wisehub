# Changelog

All notable changes to `wisehub` are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.25.0] - 2026-12-30

### Added

- **`/machines` portal page (local and company portal).** `registry serve` now serves a read-only machines page: it lists the saved machine states in the hub (`machines/*.json` — name, slug, platform, saved date, wisehub version, counts, this machine marked) and compares two sides chosen with `?a=this|<slug>&b=<slug>` (form GET, no JS). Default: this machine (live) against the most recent other saved machine; two saved machines can also be compared (`?a=windows-1&b=mac`), so a company portal shows what each registered machine has and what the others lack. The page reports missing / only-here / different-version skills, agents, MCP servers and setups, harness differences, OS notes, excluded skills, security findings and — only when A is the live machine — missing local env **names** (values are never read). "This machine (live)" is offered only when the skills directory exists; saved states are read from the same source as `machine compare` (the `machine.repo` managed clone when present, no network). Labels are EN/TR via `lang`; every dynamic value is HTML-escaped; the portal `/` header and the `/dashboard` sidebar link to `/machines`.
- **`planMachineCompare` accepts a saved `hereState`.** Two recorded machine states can be compared without collecting a live state; invalid `hereState` throws `EMACHINE invalid-here`. Existing live comparisons are unchanged.

## [1.24.0] - 2026-12-29

A default `~/.agents` hub now receives the whole hub from the repository, not only the skills. A dress rehearsal on an empty "new computer" (a scratch home pulling a real hub repository) showed the gap: 131 skills arrived and were linked, but the agent, the MCP server definitions and the setups stayed behind, and `catalog.json` never came — so a finding that had been accepted with `security accept` was reported as blocking again on the new machine. Tests total 644 (643 passing on Windows — also with an 8.3 short temp path and with bsdtar resolved first — and 637 passing on Linux; the rest are platform-only skips).

### Added

- **`machine pull --apply` and `machine sync --apply` bring the rest of the hub on a default hub.** From the managed clone they now also create `agents/<name>.md`, `mcp/<name>.json` and `setups/<name>.json` that exist only on the other machine, and merge the repository's `catalog.json` into the local one: entries the local catalog lacks are added for the items this machine has, and a local entry's `acceptedFindings` are completed with the repository's. Only missing files are created — an existing local file is never overwritten, nothing is deleted, a file that is not a JSON object is skipped, and an invalid catalog on either side is left untouched. The preview lists what will be brought ("Also from the repository:" and, for `machine pull`, "`--apply` also brings …"), `--json` returns the plan under `carry`, every created file is journaled, and the output points to `wisehub setup install` for putting agents and MCP servers into the tools. A git-backed hub behaves as before (its content already arrives by `git pull`); hooks and profiles are not carried to a default hub.
- **The security gate covers the carried files.** Incoming agents, MCP server definitions and setups are scanned together with the skills: a `high` finding blocks the file (listed as `agents/<name>`, `mcp/<name>` or `setups/<name>`) unless `--allow-insecure` is given, and an acceptance in the repository's `catalog.json` does not block it.

### Changed

- **`security accept` says when nothing would change.** If the requested codes are already in `catalog.json`, the preview marks them "already accepted" and prints "Nothing to change" instead of an apply hint; `--apply` then writes nothing (no backup, no journal entry). It only updates `reviewedBy` and `updatedAt` when `--by` names a different reviewer. `--json` adds `alreadyAccepted` and `unchanged`.
- **Report wording.** The security section is titled "Security scan — incoming content"; in `machine pull` the hint under "Agents / MCP servers / Setups" says that `--apply` brings them. `machine compare` applies nothing, so it keeps advising to move the files, now mentioning `machine pull --apply` first.
- **Docs.** README EN/TR (quick start, the report table, "Safe by default", the FAQ on hub modes), the reference manual EN/TR (highlights, command table, "Second machine", "Reading the report", the gate, "Two hub modes", limitations, roadmap), the bundled agent skill (command rows and a new rule) and the `--help` texts of `machine sync` / `machine pull`. The test count in `docs/report*.md` was still the 1.16 figure and is current again.

### Fixed

- **The test suite no longer leaves temp folders behind.** Test files opened their folders with `fs.mkdtempSync` and never removed them — one full run left about 570 `wsh-*` folders in `%TEMP%`. They now use `scripts/tmp-dir.js`, which removes everything it created when the test process exits; a guard test keeps direct `mkdtemp` calls out of the test files.

### Tests

- `test/machine-carry.test.js` (5 tests): the carry plan, the gate on agent/MCP/setup files, an end-to-end `cmdMachineSync --apply` (files identical to the repository, blocked and invalid files left out, catalog brought, strict scan clean afterwards, one journal entry, idempotent second apply, `--allow-insecure`), never overwriting local files and merging the catalog with a backup, apply-time skips, invalid catalogs in both languages.
- `test/tmp-dir.test.js` (3 tests): the guard, cleanup at process exit in a child process, argument handling. `test/cli-new-commands.test.js` follows the carry through the real CLI against a local bare remote, and `test/security-accept.test.js` covers the "already accepted" paths.

## [1.23.0] - 2026-12-28

A more precise security scanner and a way to record findings that the hub maintainers have reviewed and accepted. The starting point was a real hub with three `high` findings: two were text that names the `curl | sh` pattern, one was Unity's official installer command. Tests total 635 (634 passing on Windows — also with an 8.3 short temp path, with bsdtar and with GNU tar resolved first — and 628 passing on Linux; the rest are platform-only skips).

### Added

- **`wisehub security accept <skill> [--code <code>] [--by <name>] [--apply] [--json]`** records a skill's current high/medium findings (or the given codes) as accepted in `catalog.json`: `items["skills/<skill>"].acceptedFindings`. Default is preview; `--apply` backs up an existing file, writes atomically and journals the write (`backup undo` reverts it). Without `--code` every current high/medium finding code of the skill is accepted; `--code` must name codes that are current findings of that skill; `--by` is stored as `reviewedBy`. `--json` returns `{ ok, applied, skill, item, codes, findings, file, backup, acceptedNow, remaining }`.
- **Accepted findings are listed but not counted.** `scanSecurity` returns them under `accepted` instead of `findings`. `security scan` prints them with `✓ … (accepted in catalog.json)` and adds `· N accepted` to its summary; they no longer affect the `--strict` exit code, `registry gate`, the machine security gate (`machine sync --apply`, `machine pull --apply`), the dashboard badges or the `eval` score. The machine gate reads the repository's `catalog.json`, so an acceptance made on one computer travels with the hub; the machine report shows `N finding(s) accepted in catalog.json (not blocking)`. Dashboard badges show `N accepted` and the details dialog lists the accepted findings under "Show accepted". `catalog.json` gains the optional item field `acceptedFindings` (at most 20 codes, each one of wisehub's own `security.*` codes; duplicates dropped, sorted). **Fail closed:** an invalid `catalog.json` disables every acceptance until it is fixed, and `security accept --apply` refuses to write over a broken file.

### Changed

- **The security scanner tells a mention from a command.** `security.remote-code-exec` was `high` for any line matching `curl … | sh`, including text that only names the pattern: "never `curl \| sh`" in a skill's own `SECURITY.md`, or "`curl | sh` install" in a changelog. An argument-less `curl | sh` (also with the Markdown-escaped `\|`) is now reported as `low` with `context: "mention"`. A complete command (`curl -fsSL https://… | bash`) keeps `high` wherever it is written — code block, inline code or plain prose — and so do all other remote-code-execution forms.
- **`irm` and `Invoke-RestMethod` are caught.** `irm https://…/install.ps1 | iex`, the PowerShell alias of the already-detected `iwr … | iex`, was a false negative on the line right next to a reported finding.
- **Docs.** The reference manual (EN/TR) covers the precision rule, accepted findings, the new `catalog.json` field and the gate; the bundled agent skill documents `security accept` and the rule for using it (accept only what the user has reviewed); the README's "Safe by default" list mentions accepting a reviewed finding.

### Tests

- `test/security-accept.test.js` (11 tests): mention versus command classification, the `irm` alias, acceptance in the scan, the registry gate and the catalog data (badges, details, hub health), fail-closed behaviour on an invalid `catalog.json`, `catalog.json` validation, the machine gate reading the repository's `catalog.json`, `security accept` end to end (preview, creating the file, merging into an existing file with backup and journal, refusals) and the CLI (exit codes 0/1/2, `--json`, Turkish output). Four existing assertions were widened for the additive shapes: `security scan --json` now also has `accepted`, and the machine security gate result has `accepted`.

## [1.22.0] - 2026-12-28

Feature release: the agent skill that ships with wisehub can now be installed with one command, and the skill itself was rebuilt for the agents that read it. Tests total 624 (623 passing on Windows — also with an 8.3 short temp path like the CI runners and with a non-default temp folder — and 617 passing on Linux; the rest are platform-only skips).

### Added

- **`wisehub skill install [--apply] [--json]`** installs the `wisehub` agent skill that ships in the npm package (`skill/wisehub/`) into `<hub>/skills/wisehub`, then runs `sync` so every enabled tool gets it. Preview by default: it prints the source, the target and the action — `install`, `unchanged`, or `update` with the files that changed, were added or would be removed. `--apply` writes; an older copy that differs is backed up under `~/wise-skill-hub-backup-<date>/hub/wisehub` and journaled, so `wisehub backup undo` restores it. A `skills/wisehub` that is a symlink/junction or not a folder is refused (`unsafe-target`); hidden files and symlinks in the source are not copied. The preview prints a note when `sync` will not link the skill (a protected name, or an active skill set that does not select it) or when the hub has `hub.lock.json`. `--json` returns one document (`ok`, `applied`, `action`, `bundledVersion`, `source`, `target`, `files`, `added`, `changed`, `removed`, `harnesses`, `notes`, `skillSet`, `backup`, `journalId`, and `sync: { code, counts, failed, linkedTo }`); with `--apply` the exit code is 1 when `sync` fails. After upgrading wisehub, run it again to update the skill.

### Fixed

- **Backups, restores and imports reach their destination when the path contains non-ASCII characters (Windows).** Every recursive directory copy went through `fs.cpSync` without a `filter`. On Node 22.24 on Windows that runs a C++ fast path which, when the source or the destination contains non-ASCII characters (a Windows user name such as `Çağla` or `Şehir`), writes the copy into a *garbled* sibling folder (`C:\Users\Ã‡aÄŸla\…`) and reports success. Affected: hub backups (`backupTree`, used by `setup install`, `setup uninstall`, `import-hub`, `sync --adopt`, `machine sync`, `skill install` and collection updates, `backup undo` (restore and stash), the `sync` copy fallback and `import-hub`. For a user with a Turkish user name the backup was not where the journal said it was, so `backup undo` reported `backup-missing`. All directory copies now go through `copyTree()` (`src/safe-write.js`): the fast path for ASCII paths, and a plain-JavaScript recursive copy for non-ASCII ones (Node's own JavaScript fallback is not usable there — it fails with "The operation completed successfully" when it overwrites an existing file on such a path).
- **`import-hub` / `export-hub` no longer hand paths to `tar` — they work with both Windows tar programs and with any path.** wisehub runs `tar` from `PATH`, and until now passed it absolute paths. Two Windows tar programs break on that. (1) When `C:\Program Files\Git\usr\bin` precedes `C:\Windows\System32` (Git's "Unix tools on PATH" option, shells derived from Git Bash), GNU tar 1.35 (MSYS) treats the `C:` prefix as a remote host and cannot resolve a backslash `-C` path for some folders — "Cannot open: No such file or directory" — so `import-hub`, whose extraction folder is random, failed at random. (2) Windows' own bsdtar only resolves characters of the active code page, so on an English-locale Windows a path such as `C:\Users\Çağla\…` gives "Failed to open". tar now receives no path at all: the folder is the working directory, the archive travels through a file descriptor (stdout when creating, stdin when extracting), and the command line holds only the options and the member name — measured with bsdtar and GNU tar for ASCII paths, spaces, characters outside the code page and deep paths. The `--force-local` attempt and its bsdtar retry are gone. `export-hub` writes a temporary file first and puts it in place only when tar succeeded, so a failed export leaves no half archive and never damages an older one.
- **`export-hub` with a missing output folder** stops before touching the hub: "Output folder not found: <dir> — create it first" instead of a tar error.

### Changed

- **The bundled agent skill is now short, with a full reference next to it (EN + TR).** `skill/wisehub/SKILL.md` went from a 32 KB wall of text to a 7 KB operational guide: what to run for the things users actually say, the commands needed most, and eight rules (preview first; never overwrite a differing copy; secrets stay secret; network and git only when asked; the security gate; line endings in shared repositories; local-only servers; exit codes). Everything else — the complete command table and the detailed rules — moved to `reference.md`. The trigger description now also covers machine pairing ("set up this computer like my other one", "share this computer"), "undo the last change" and the skill's own installation, in English and Turkish; the Turkish files are `SKILL.tr.md` and `reference.tr.md`. Under wisehub's own rubric the skill now grades A (100/100, was 85/B). The command table now covers every CLI command: it gained the seven it was missing (`init`, `hub pull`, `harnesses`, `config`, `export-hub`, `import-hub`, `registry queue prune`) plus `skill install`, and the two longest rules were broken into sub-bullets.
- **Landing README (EN/TR):** a new section after Installation — "Let your agent run it" (TR: "Agent'ına wisehub'ı öğret") — and a `skill install` row in "Commands at a glance".
- **Reference manual (EN/TR):** "Skill wrapper" (a `cp -R` that assumed a Git checkout) is replaced by "Agent skill (`skill install`)"; the command table, highlights, contents and roadmap are updated.
- **Policies in plain language.** The landing README's last policy — "Protected names (`aso`, `ego-browser` by default) and foreign symlinks are never touched" — now says what wisehub leaves alone and why ("wisehub only changes what it manages …"), and the reference manual defines both terms.

### Known limitations

- In a company hub, `skill install` writes `skills/wisehub` into each member's local clone. While the hub has a `hub.lock.json`, that copy shows as an added (unlocked) skill; the hub maintainers should add the skill to the hub once.

### Tests

- `test/skill-install.test.js` (13 tests): plan and apply (install, unchanged, update with backup and `backup undo`), refused targets (link, file), `not-bundled`, the command in English and Turkish, the `--json` contracts, the notes (protected name, skill set, locked hub, no tool enabled), the CLI end to end (focused help, usage errors, a real `sync` link), and a quality gate for the bundled skill — size limits, sibling files referenced, no broken links, `doctor` clean, `eval` ≥ 90, every CLI command documented in both languages, and no command documented that does not exist.
- `test/safe-write.test.js` (+3) and `test/transfer.test.js` (+3), for the Windows fixes: `copyTree` into a path with a Turkish user name (exact location, no garbled sibling, overwrite in place, the same file list as the fast path, links handled as the fast path does), `backupTree` + `backup undo` under such a backup folder, the tar argument form, the missing output folder, and an end-to-end `export-hub` + `import-hub --apply` with the real `tar` under a Turkish user path. The tar runner is covered on every platform (command line without paths, working directory, file descriptors, no archive left behind by a failed run); the real-tar tests run against bsdtar on the CI runners and were also run against GNU tar. The copy tests fail with a plain `fs.cpSync`.

## [1.21.2] - 2026-12-27

Robustness and polish patch, with the npm/README page rebuilt as a real landing page and the full manual moved to `docs/reference.md` (EN) and `docs/reference.tr.md` (TR). Five product fixes, all found while dogfooding the machine pairing on a real Windows↔repository setup; tests total 605 (604 passing on Windows — also with an 8.3 short temp path like the CI runners — and 598 passing on Linux; the rest are platform-only skips).

### Fixed

- **`npm` and `npx` resolve to their `.cmd` shims on Windows again.** Node ships extensionless POSIX shims named `npm`/`npx` next to `npm.cmd`/`npx.cmd`; a directory earlier on `PATH` that holds such a shim could win over the real `npm.cmd`, which the shell-less spawner then could not execute — breaking the CLI self-update lookup of `check`, `apply`, and `mcp test --live` for `npx`-based servers (regression since 1.20.0). `resolveExecutable()` now searches every `PATH` directory for the `PATHEXT` variants (`.cmd`, `.exe`, …) before it falls back to the bare name.
- **A partially re-checked out repository no longer fails `machine push --apply`.** Switching an in-place hub from `core.autocrlf=true` to byte-exact files re-checks out the tracked files. When git cannot rewrite some of them — for example files inside a folder that belongs to another application and is not writable — the command used to stop with `byteExactFailed` and skip `.gitattributes`. It now rebuilds the index from `HEAD`, counts the files that still differ and continues: `.gitattributes` is created and those files are committed with their current bytes, with a warning that lists them. When nothing actually differs any more, the step is reported as done.
- **`machine` report titles follow the language.** The section titles (`To install`, `To update`, `Only here`, `Differs — needs a decision`, `Newer here`, `Agents`, `MCP servers`, `OS notes`, `Missing local env`, …) were hard-coded bilingual strings with Turkish first in both languages; they are now translated like the rest of the output (`en` / `tr`), and "Agents" is no longer rendered as "Ekip üyeleri" in Turkish.
- **Report hints name the command that does the job.** "Only here" now suggests `wisehub machine push --apply` (which publishes this machine's content) instead of "commit it … then `machine save` and push"; "Newer here" suggests `machine push --apply` here followed by `machine pull` on the named other computer.
- **`sync` no longer prints every successful action twice** (regression since 1.20.0: the executor and the final summary both printed the `✓` lines).

### Changed

- **Landing-page README (EN/TR) and a separate reference.** `README.md` / `README.tr.md` are now a focused landing page: a hero image and a terminal image of the real `machine pull` report (`docs/assets/`), quick start, report walkthrough, what syncs and what never does, safe-by-default, feature and command tables, supported tools, FAQ — about 16 KB each instead of 155 KB. The complete manual moved verbatim to `docs/reference.md` / `docs/reference.tr.md`. Why: on the npm package page the shields.io badges were broken (their dynamic `npm/*` endpoints time out through the image proxy), all 107 in-page `#links` were dead (npm gives headings no id), and the quick-start blocks and the pairing diagram overflowed the column. The README now has no in-page anchors, code lines of at most 72 columns, no shields.io dependency, and images with absolute `raw.githubusercontent.com` URLs; a new `test/docs-links.test.js` keeps it that way and checks that both languages stay structurally identical and that every command the README shows exists in the CLI spec. The reference's contents table also lost two links that had never worked on GitHub (`#mcp-health-mcp`, `#managed-hooks-hooks`: GitHub keeps the trailing dash in heading ids, and a dotted capital `İ` becomes `i̇`), and the test's heading-id rule is calibrated against the ids GitHub actually renders (146 headings, no mismatch).
- **Quick start:** the second computer now uses `machine pull --repo <hub-url>` — the flow that prints the full report and also works on a machine that has no hub yet. `init <hub-url>` stays documented for team and Git-backed hubs (there, content arrives by `git pull`, so the report lists no skills to install).
- **Shorter report lines:** in the human and markdown output, paths under the home directory are shown as `~` (`~/.wise-skill-hub/repos/you-ai-hub` instead of `/Users/<name>/…`), so a pasted report no longer contains the user name. `--json` output is unchanged.

### Known limitations

- The registry's own `readme` field (what `npm show wisehub readme` and some mirror sites display) is still taken from `README.tr.md`: npm always packs every root-level `README*` file, so both READMEs ship in the tarball and the registry picks the Turkish one. The npm website itself renders `README.md`. Changing this needs the Turkish README to be renamed or moved.

## [1.21.1] - 2026-12-27

Docs, tests and a Windows robustness patch release. The npm/README page now opens with a landing section (shields.io badges, promise headline, what/why, two-part quick start, pair-devices diagram, what syncs vs. never does, at-a-glance features, a sample `machine pull` report, safe-by-default box, documentation TOC) in both READMEs; the full reference stays below it. `package.json` description and keywords updated. One behavior change — recursive removals now retry transient Windows file locks (see Fixed); tests total 598 (597 passing, 1 skipped).

### Changed

- **Landing-page README (EN/TR):** the top of `README.md` / `README.tr.md` is now an informative landing: shields.io badges (npm version/downloads/license, Node version, dependencies 0, CI), the promise headline "Your AI coding environment, ready on every computer.", a three-sentence "what is it" paragraph, three "why" bullets, a two-part quick start (personal: `mcp export --apply` → `machine push "<name>" --apply --setup --repo <url>` / `machine pull --repo <url>` → `machine pull --apply` → `machine save` + `machine push`; team: `init <hub-url>` + `hub pull` with `hub.json` `defaultSetups`), an ASCII pair-devices diagram, a "what syncs and what never does" table (secrets and per-machine settings never travel), an at-a-glance feature list, a sample `machine pull` report, a "Safe by default" box and a documentation TOC. The former "Highlights" list and the install/pinning details moved below the TOC as reference sections (`Highlights`, `Installation`); headings stay in the same order in both languages. Version pins updated to 1.21.1.
- **`package.json`:** `description` now leads with the promise ("Your AI coding environment, ready on every computer: …", plain text, no trademark names); `keywords` extended with `pair-devices`, `sync`, `developer-environment`, `coding-agents`, `agent-skills`, `dotfiles`.

### Fixed

- **Windows CI path assertions in the machine-repo tests** (`test/machine-repo.test.js`) now resolve paths with native `fs.realpathSync.native`, which expands 8.3 short names such as `RUNNER~1` in the GitHub Actions temp directory, so expected and actual paths compare equal on Windows runners. Test-only change; product code was not affected.
- **Transient Windows file locks no longer fail `sync` and other file operations:** every recursive removal now goes through `removeTree()` (`src/safe-write.js`), which retries `EBUSY`/`EPERM`/`ENOTEMPTY`/`EMFILE`/`ENFILE` with a short increasing backoff (up to about 0.3 s) before giving up. A directory that was just read or written can stay busy for 10–30 ms on Windows (antivirus scan, indexer); before, a copy→link `convert` could fail with `EBUSY` and stay "failed" until the next run. Node's built-in `maxRetries` option does not cover this directory case (300-iteration probe on Windows: 27 failures without retries and 25–40 with the built-in option, 0 with the wrapper). Regression tests added; test cleanups use the same helper. Known limitation: rarer transient locks can still surface elsewhere (for example `git add` reporting `Permission denied` while a new file is being scanned) — rerun in that case.

## [1.21.0] - 2026-12-27

Machine sync + `mcp export` release. Named machines (any number — "Windows 1", "Mac", …) share one hub repository on the user's GitHub: each machine saves a secret-free state file (`machines/<slug>.json`: skill/agent/MCP/setup names, counts, content hashes, platform, harnesses), `machine push` publishes it, and `machine pull` brings another computer up to date with a symmetric compare report (to install / to update / only here / differs — needs a decision / newer here). Incoming skills are security-scanned before anything is copied (a `high` finding blocks the skill unless `--allow-insecure`), the names of missing local `${VAR}` env variables are listed (never values), `machine.exclude` keeps intentionally machine-specific skills out of the comparison, and `mcp export` captures this machine's MCP servers as hub definitions in which every secret is a `${VAR}` placeholder. File bytes are kept identical on every machine (`git clone -c core.autocrlf=false`, local `core.autocrlf=false` on `machine push --apply`, `.gitattributes` with `* -text`) so content hashes compare correctly between Windows and macOS. A gated npm trusted-publishing workflow (`.github/workflows/release.yml`) ships but is not enabled yet. Docs updated; tests total 596 (595 passing, 1 skipped).

### Added

- **`wisehub machine save [name] | list | compare [target] [--all] [--check-upstream] [--json] [--md <file>]`:** named machines (any number) sharing one hub repo. Each machine saves a secret-free state (`machines/<slug>.json`: skill/agent/MCP/setup names, counts, content hashes, platform, harnesses) and remembers it as its local identity (`~/.wise-skill-hub/machine.json`). Compare reports what to install here, update, what is only here, what differs (needs a decision) and what is newer here, plus agents/MCP/setups/harness differences and Windows/macOS/Linux notes — symmetric for every pair. `machine list` shows every computer that saved its state (newest first; `*` marks this one).
- **`wisehub machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]`:** saves the machine's named state into the hub repository and pushes it, so other machines can pull the same environment. Git-backed hubs (`wisehub init <url>`) are used in place; a legacy `~/.agents` hub uses a managed clone under `~/.wise-skill-hub/repos/<owner-repo>` (`git pull --ff-only`, never reset; a dirty clone is refused). With content (default) the hub areas (`skills/`, `agents/`, `mcp/`, `setups/`, `profiles/`, `hooks/`, `catalog.json`, `hub.lock.json`, `hub.signatures.json`, `hub.json`) are mirrored by content hash (symlinks, dotfiles and files > 10 MB are skipped; nothing is deleted). `--setup` writes `setups/<slug>.json` and creates `hub.json` with that default setup when missing (an existing `hub.json` is never overwritten). `--update` runs `collection update --all` first; `--message`/`--tag` customise the commit; `--repo` overrides `machine.repo`. Preview by default — no file is written and no git command is run; `--apply` journals one `machine push` record. Exit 1 means nothing was pushed.
- **`wisehub machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]`:** consumer side — bring this machine up to date. Makes the hub repository current (`git pull --ff-only` in a git-backed hub, otherwise the managed clone from `--repo` / `machine.repo`), compares with another saved machine (default: the most recent other), lists missing local env names and security findings of the incoming skills, and with `--apply` runs the machine sync (preview by default). `machine list` / `compare` / `sync` read the same source without touching the network.
- **`wisehub machine sync [target] [--force] [--allow-insecure] [--apply] [--json]`:** installs/updates skills from the shared repo into this hub with backups and one journal record (`wisehub backup undo`), never deletes anything, then runs `wisehub sync`. `--force` also takes conflicting skills.
- **Security gate for incoming content:** before `machine sync --apply` / `machine pull --apply` installs or updates skills coming from a repo, the static scanner (`wisehub security scan`) runs on the affected skills; a `high` finding blocks the skill (`blocked-security`) unless `--allow-insecure`, `medium`/`low` findings are printed as warnings. Preview and apply agree; an apply that leaves blocked skills exits 1.
- **Missing local env:** `machine compare` / `sync` / `pull` list the names of `${VAR}` placeholders used by the MCP definitions involved (hub `mcp/` and the repo's `mcp/`) that are not set on this machine — names only, never values — plus the servers that reference each name.
- **`machine.exclude` (user config):** skill names that intentionally stay as they are on this machine; dropped from both sides of every comparison and reported under "Excluded on this machine".
- **`wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]`:** captures the MCP servers configured on the current machine (Claude Code, Cursor, Codex) into hub `mcp/<name>.json` definitions (preview by default; `--apply` writes atomically, backs up overwritten definitions and journals one `mcp export` record; `--overwrite` replaces a differing existing definition, otherwise it is reported as `skip-exists`; the first harness wins for duplicates). No secret value is ever written or printed: every `env`/`headers` value, secret-like CLI argument and URL credential becomes a `${VAR}` placeholder — matched against the local environment when possible, otherwise derived from the key (`apiKey` → `${API_KEY}`) and listed as "set on every machine" by name only; only booleans/numbers and config-style values stay literal. Servers carrying a secret that cannot be turned into a placeholder (`skip-unportable`), invalid names and unparseable entries are skipped with a reason.
- **Config: `machine: { name, repo, branch, exclude }`** (user config only; `hub.json` is ignored for it); paths `~/.wise-skill-hub/repos`, `~/.wise-skill-hub/machine.json`.
- **New exports:** `cmdMachineSave|List|Compare|Sync|Pull|Push`, `planMachineCompare`, `planMachineSync`, `collectMachineState`, `listMachineStates`, `resolveMachineSource`, `ensureRepoClone`, `resolveHubRepo`, `collectMissingEnv`, `securityGate`, `computeExtras`, `placeholderizeValue`, `placeholderizeUrl`, `planMcpExport`, `applyMcpExport`, `cmdMcpExport`.
- **Gated npm trusted publishing:** `.github/workflows/release.yml` runs on `v*` tags, executes `npm test`, checks that the tag matches `package.json`, and publishes with `npm publish --provenance` through OIDC — only when the repository variable `NPM_TRUSTED_PUBLISHING` is `enabled`; otherwise the job is skipped. The npm trusted publisher is not configured yet (see README "Release process").

### Changed

- `machine list` / `compare` / `sync` resolve their content source like `machine pull` (in-place git-backed hub → existing managed clone → local hub); they never clone or pull, so they stay network-free.
- `wisehub mcp` usage line now lists `export` among its subcommands.
- `machine compare --json` / `--md` output carries `excluded`, `security`, `missingEnv` and `missingEnvFrom`; the "everything matches" line is printed only when the core comparison is empty (extras may still follow).
- Hub clones made by wisehub (`init`, setup sources, managed clones under `~/.wise-skill-hub/repos/`) run `git clone -c core.autocrlf=false` and set `core.autocrlf=false` locally in the managed clone, so checked-out bytes equal the committed bytes on every platform.

### Fixed

- **Cross-machine content hashes no longer break on line-ending conversion.** `machines/<slug>.json` stores working-tree hashes; a clone made with `core.autocrlf=true` (the Windows default) rewrote LF → CRLF, so an identical skill compared as `conflict` instead of `same` against a state saved on macOS/Linux. wisehub now clones with `core.autocrlf=false`; an existing managed clone or an in-place (git-backed) hub that still converts line endings gets `core.autocrlf=false` set locally on `machine push --apply` / `machine pull` and its tracked files are re-checked out to match the committed bytes (`renormalize-skipped-dirty` / a warning when the working tree has local changes — nothing is overwritten); `machine push --apply` creates a `.gitattributes` with `* -text` when the hub repository has none (an existing `.gitattributes` is never modified; a warning is printed when it lacks a `* -text` rule). The preview lists both steps before `--apply`.
- **`mcp export` keeps ordinary literals literal.** `env`/`headers` values that are trivial literals (`true`/`false`, `yes`/`no`, `on`/`off`, `1`/`0`) or shorter than 8 characters are never matched against environment variables, so `DEBUG: "true"` stays `true` instead of becoming a misleading `${GIT_EDITOR}` on a machine where `GIT_EDITOR=true`; non-secret keys keep the literal, secret-like keys still get `${KEY}` + "set on every machine". Real secrets (8+ characters) are matched and placeholderized exactly as before; the leak guarantees are unchanged.

## [1.20.0] - 2026-12-26

Hardening + feature release following the 2026-12-25 design review. Behavior changes users should know: usage errors now exit `2`; the default language in legacy no-config mode follows the system locale; `setup publish` previews by default; `hooks install` refuses hook commands with relative paths unless `--allow-relative` is given; hubs that define hooks must be re-signed once (`summary-mismatch` until then); `check` now also queries npm once (`npm view wisehub version`) for the CLI's own version; the `doctor` score reflects hub content only; `mcp doctor` gained checks and `--live`, and Codex TOML merges preserve the user's own `[mcp_servers.<name>]` keys. Docs updated; tests total 552 (551 passing, 1 skipped).

### Added

- **Command-scoped help (`wisehub <cmd> [<sub>] --help` / `-h`):** prints only that command's help lines (plus a one-line hint naming sibling subcommands), exits 0 and executes nothing; previously `--help` after a command was ignored and the command ran (`wisehub sync --help` performed a real sync).
- **`--version` / `-v`:** prints `wisehub <version>` from `package.json` without reading config or hub; `wisehub version` keeps its hub `minCliVersion` check.
- **`--verbose` (global):** unexpected exceptions print their stack trace; without it the message plus `Run with --verbose for details.`; exit code 1 unchanged, expected `ECONFIG`/`EINVALID` errors never print a stack.
- **Boolean flags accept `=` values:** `--flag=true|false|1|0|yes|no|on|off` parse to real booleans (`--apply=false` previews); any other value is a usage error.
- **`wisehub backup list|undo|prune`:** lists backup folders and the most recent journaled operations (`backup list [--json] [--limit <n>]`), undoes the latest or a given operation from its backup (`backup undo [--id <id>] [--apply] [--json]`, preview by default), and deletes backup folders older than N days, default 14 (`backup prune [--keep-days <n>] [--apply] [--json]`; invalid `--keep-days` exits 2). Every mutating command (setup install/uninstall/publish, sync, collection update/add/restore, hooks install/remove, mcp remove, profile create, project apply, registry queue prune, marketplace) journals to the day's `~/wise-skill-hub-backup-<date>/journal.jsonl`, writes atomically and never overwrites a same-day backup.
- **`wisehub usage [--since <days>] [--harness <id>] [--json]`:** local skill usage analytics from Claude Code session transcripts (read-only): which hub skills were triggered via the Skill tool or a slash command, which were only read, a most-used ranking and unused skills. Only skill names, counts, timestamps and hashed session counts are retained; message text, prompts and file paths are never stored or printed. Other harnesses are reported as unsupported.
- **`wisehub context`:** context budget report — description chars/≈tokens per enabled harness and per collection, largest descriptions, Agent Skills limit violations (name > 64, description > 1024) and the `contextBudgetTokens` check (config.json/hub.json, default 4000); `--collisions` (near-duplicate descriptions: Jaccard ≥ 0.35 possible, ≥ 0.6 likely, plus same-name-prefix hints), `--fitness` (per-skill 0–100: eval 40 %, doctor 30 %, freshness 15 %, usage 15 %), `--json`.
- **`wisehub doctor --spec`:** Agent Skills spec lint as info issues (name 1–64 chars, lowercase alphanumerics + hyphens, no leading/trailing/consecutive hyphens, description ≤ 1024, `compatibility` ≤ 500, unknown top-level frontmatter fields, hint to move `version` under `metadata`).
- **`wisehub doctor`:** `hook.relative-command` warning for hook definitions whose command uses a relative path; `machine` section in JSON output.
- **`wisehub mcp remove <name> [--harness <id>] [--apply] [--json] [--remove-hub-definition]`:** removes a hub MCP server from harness configs when the installed entry still equals the hub definition (preview by default; `--apply` backs up once per file, writes atomically, journals for `backup undo`; modified entries are skipped and reported; `--remove-hub-definition` also removes `mcp/<name>.json`).
- **`wisehub mcp doctor --live [--timeout <ms>]`:** probes statically healthy servers with bounded concurrency (3) and reports `live: { ok, tools, toolCount, error, message, stderrTail, durationMs }` per server; results never contain secret values.
- **`mcp doctor` checks:** `mcp.unpinned-package` for `npx` / `pnpm dlx` / `bunx` packages without an exact version pin, `mcp.invalid-args` / `mcp.invalid-env` / `mcp.invalid-headers` for malformed harness entries, `mcp.unsupported-transport` for `type: sse`.
- **`removeMcpServer(existingConfig, keyPath, serverName)` and `removeTomlMcpServer(existingText, keyPath, serverName)`** → `{ status: 'removed'|'absent', config|content }`; `mergeTomlMcpServer` returns additive `preserved: [keys]` and `kept: boolean`.
- **Security scanner coverage:** `security scan` now scans `setups/*.json`, `profiles/*.json` and `hub.json` (`updates.*` string values), and runs the hardcoded-secret check on every string value of `mcp/*.json` and `hooks/*.json` outside `env`/`headers` (e.g. `args: ["--token=ghp_…"]`), including the joined `command + args` line. New high-severity detections: `rm` with long or split `--recursive`/`--force` flags targeting `/`, `/etc`, `/usr`, `/home`, `~`, `$HOME`; `find / -delete` and `-exec rm|sh`; `bash <(curl …)`, `sh -c "$(curl …)"`, `eval "$(curl …)"`, `iex (iwr …)`; download-then-execute; `powershell -EncodedCommand` (`security.encoded-command`). `Bearer …` and `-----BEGIN … PRIVATE KEY-----` are matched case-insensitively; adversarial + benign corpus under `test/fixtures/security-corpus`.
- **Hooks `--allow-relative`:** `hooks install` refuses hook commands that reference relative, working-directory-dependent paths (e.g. `node guard.js`) with code `relative-command` unless `--allow-relative` is passed; `hooks list` / `hooks status` warn (`relativeCommand: true` in JSON).
- **Hooks signature check, backups and undo:** `hooks install --apply` verifies `hub.signatures.json` when present and refuses with `signature-invalid`; hook config backups no longer overwrite same-day copies (`settings.json` → `settings.1.json`), hook configs and `hooks-state.json` are written atomically, each applied install/remove is journaled for `backup undo`.
- **Honest `hooks remove`:** removed → exit 0; not installed but stale state cleared → exit 0 with an informational line; entry edited by the user → left untouched, exit 1 with the config path.
- **Registry gate hooks check:** `checks.hooks: { ok, relative: [names] }`, failing with `hooks-relative-command`.
- **Submissions:** `scanSubmission` scans every string value of the normalized payload plus key-based literal secrets; `secret-env-read` (low advisory) no longer applies to JSON payloads.
- **Reversible collection apply:** `collection update --apply` validates write targets during planning (preview/JSON report `blocked` skills), backs up through `safe-write` (same-day backups slot to `<skill>.1`), appends one `collection update` journal record, writes atomically and rolls a skill back from its backup on write failure (`rolled-back` + error code); `catalog.json` is written atomically only for updated skills. `collection update --restore [--backup-dir <dir>] [--apply]` undoes the latest update.
- **`collection update --all`** (outdated collections, per-collection summary, `--fail-fast`), **`--add-new`** (archive `**/skills/<name>` folders missing locally become new skill dirs with `status: 'draft'` catalog entries) and **`collection add <owner/repo> [--name <collection>] [--path <prefix>] [--apply] [--json]`** (register a new collection from a GitHub tag archive; preview + apply with backup and journal; creates `catalog.json` when absent).
- **Staleness / rename hints:** skills missing from the archive carry `staleness: 'not-in-archive'` and up to three `suggestions` (name Levenshtein ≥ 0.6 or description token Jaccard ≥ 0.4).
- **SHA pinning:** `~/.wise-skill-hub/collection-pins.json` records `{ tag, sha, pinnedAt }` per repository; a tag resolving to a different SHA refuses `--apply` with `tag-moved` unless `--accept-moved-tag`; `pin` status is exposed in `--json`.
- **`check --strict`, `check --hook`, `check --if-stale <hours>`** (cached report in `~/.wise-skill-hub/check-cache.json`, no network while fresh; hook mode prints one line or nothing) and **`apply --json`** (structured result).
- **Self-update awareness:** `check` adds an additive `tools` entry `wisehub-cli` (npm `latest` vs installed version) — exactly one `npm view wisehub version` call per run; `--if-stale`/`--hook` serve the cache instead while it is fresh.
- **`skillsBehind` / `skillStatuses`** on every collection source in `check`, `outdated --upstream` and `GET /api/v1/updates`, so stale sibling skills stay visible.
- **`sync --json`, `report --json`:** structured output (actions by kind, drift, skip reasons, backup dir, failed actions; report rows + findings).
- **`sync --verbose`:** prints every skipped item with a reason; drift names (`skip-drift <harness>/<name>`) are always printed.
- **`sync --adopt <harness>/<name> [--apply]`:** adopts a drifted harness copy as the hub version (backs up both directories, journals `sync --adopt`, relinks every harness; preview without `--apply`).
- **Skill sets (selective install):** `sets` in hub.json/user config, `activeSet` in user config, `sync --set <name>|none [--save]`, `skill-set list|show`; unselected hub skills are not linked and their hub-owned links become `unlink` actions.
- **Canonical harness mode** (`harnesses.<id>.canonical`, computed for Codex when the hub root is `~/.agents`): `skip-canonical` instead of links, `redundant-link` report, `sync --prune-redundant --apply`.
- **Snapshots record per-file `mode`** and restore it on non-Windows; **`snapshot prune --keep <n> [--apply] [--json]`** deletes older snapshots (preview by default).
- **`export-hub` / `import-hub --json` and integrity manifest:** the archive carries `.wisehub-manifest.json` (sha256 + size per file); `import-hub` verifies it (`--no-verify` to skip) and refuses symlink / non-regular entries (`skipped-symlink`).
- **`registry history`** reports `snapshotsScanned` / `snapshotsTotal` / `snapshotsTruncated` instead of silently scanning 50 snapshots.
- **`wisehub registry queue prune [--status approved|rejected] [--older-than <days>] [--apply] [--json]`:** removes decided submissions older than N days (default 30); preview by default; atomic save, non-overwriting backup, journal entry and `pruned` audit row.
- **`wisehub registry audit --verify`:** verifies the audit log hash chain and reports the first broken link (exit 1 when broken); `registry audit` JSON includes `file`, `size`, `rotated`, `capped` and the `verify` block.
- **`registry serve --allowed-hosts <hosts>`** (extra host names accepted on loopback binds) and **`registry serve --trusted-proxy --audit-actor`** (records the authenticated user on publish/queue audit rows; off by default).
- **`GET /api/v1/health`** reports `schemaVersion`, `auth`, `queue` (depth/status), `catalog` (metadata status), `signatures` (verification state) and `time`.
- **Catalog display status `unknown`** for every item when `catalog.json` is invalid or unsafe; `search?status=unknown` and the dashboard filter accept it.
- **HTTP 422 `invalid` responses** from publish/queue routes include a stable `code` (`invalid-name`, `invalid-tags`, `payload-required`, …) next to `detail`.
- **`recordUse({ command, subcommand })`:** stats record `registry queue` / `registry gate` style labels; `registry stats` reports `capped` once the stats file is full.
- **`GET /api/v1/updates` responses are cached server-side for 60 s** (in-flight requests de-duplicated) and carry `cached: true/false`.
- **`wisehub setup uninstall <name> [--apply] [--json]`:** removes a hub setup (skills, agents, MCP) from the harnesses; preview by default, `--apply` backs up, writes atomically and journals for `backup undo`.
- **`setup publish <file>` previews by default** (`--apply` writes `setups/<name>.json`; high/medium security findings block with `security-blocked`); **`init --dry-run`** previews the setup (clone or personal-hub adoption) and **`init --json`** returns the structured plan without the human table.
- **`wisehub marketplace [--format claude|agent-plugins|all] [--out <dir>] [--apply] [--json]`:** exports the hub as a self-contained plugin marketplace tree — one plugin per hub setup (skills and agents copied into `plugins/<setup>/`, MCP definitions with `${VAR}` placeholders intact) plus `.claude-plugin/marketplace.json` (Claude Code; also read by Codex) or portable Agent Plugins 1.0.0 packages (`plugin.json`, `mcp.json`). Preview by default; `--apply` backs up, journals and writes atomically. `--format codex` is refused with `unsupported-format` (the official page does not publish the required `policy`/`category` value sets). Hub hooks are not attached to plugins.

### Changed

- **Unknown flags are usage errors:** every command/subcommand has a flag allow-list in `src/cli-spec.js` (help text is generated from the same data); an unknown flag prints `Unknown flag "--x" for command "<cmd>". Run "wisehub <cmd> --help".` and exits 2 without running the command (previously ignored silently, e.g. `wisehub sync --dryrun` performed a real sync).
- **Exit codes:** usage errors (unknown command/subcommand, unknown flag, invalid flag value, missing required positional, bare/empty value flags) exit `2`; "command ran and found problems" stays `1`; success and previews stay `0`.
- **Default language follows the system locale in legacy no-config mode:** `LC_ALL` → `LC_MESSAGES` → `LANG` → `Intl` locale; Turkish locales get `tr`, everything else `en`. With a user config the default stays English and an explicit `lang` (user config or `hub.json`) always wins. `sync`, `report`, `check`, `apply` and transfer output is now translated (en/tr) too.
- **Markdown headings and bullets are scanned:** in `.md`, `.markdown`, `.mdx`, `.txt`, `.rst` files only proper `<!-- … -->` HTML comment bodies are skipped; code/config files and unknown extensions keep comment-line skipping. Previously five malicious lines produced 0 findings when prefixed with `# ` or `* `.
- **Signed catalog summary covers `hooks/`:** `items.hooks = [{ name, sha256 }]` is added when the hub has hook definitions; hubs without hooks keep a byte-identical summary (existing signatures stay valid); signatures from older versions for hubs **with** hooks fail with `summary-mismatch` and must be re-signed (`registry sign --apply`); `registry sign` output lists the hooks count.
- **`hooks install` refuses relative commands** (see Added); `test/safety.test.js` hook fixture switched to an absolute path.
- **Upstream GitHub REST checks** use an 8 s per-request timeout, bounded concurrency (4), a `User-Agent` header and an optional `GITHUB_TOKEN` bearer header (never logged); `repoFromUrl` accepts only `https://github.com/…`, `git@github.com:…` and `ssh://git@github.com/…`.
- **Skill version detection reads `SKILL.md` frontmatter** (`version`, `metadata.version`) before `bmod.toml`/`plugin.json`/`package.json`/`manifest.json`/`skill.json`; `checkUpdate` compares semver when both sides parse and reads `versionFile`/`manifestFile` only when regular, non-symlink and ≤ 256 KB.
- **`check` and `apply` human output is translated** (en/tr); `apply` validates skill names passed to `npx skills update` (`[A-Za-z0-9._@/-]`, no `.`/`..` segments) and uses `npx -y skills@<version>` when the user config sets `skillsCliVersion`.
- **Preview/`--json` of `collection update` reports unsafe targets as `status: 'blocked'`** (reason `unsafe-target`) and exits 1; `summary.errors` counts `error` + `blocked` + `rolled-back`; with `--add-new` / `collection add`, new catalog entries are `status: 'draft'`.
- **Codex `config.toml` merges preserve the user's own `[mcp_servers.<name>]` keys** and comments and rewrite the table in place instead of moving it to the end of the file; a key-order-only difference is no longer `changed`.
- **`mcp test --live` / `mcp doctor --live` results carry a machine-readable error `code`**, a redacted `stderrTail` (≤ 5 lines) and `durationMs`; `CLIENT_INFO.version` is read from `package.json`.
- **`runMcpDoctor` / `cmdMcpDoctor` are async** (the CLI awaits them).
- **`mcp doctor` treats `${VAR:-default}` as not missing and `${env:VAR}` (Cursor) as a normal placeholder**; plain HTTP on loopback (127.0.0.0/8, localhost, ::1, 0.0.0.0) is no longer `insecure-url`.
- **`mcp remove` equality policy:** every hub key must deep-equal the installed entry; extra user-only keys (`enabled`, `startup_timeout_sec`, …) are allowed and reported in `extraKeys`; any changed hub key → `skip-modified`.
- **`dirHash` and `fingerprintSkillDir` share one fingerprint (`src/fingerprint.js`)**: dotfiles and symlinks are ignored, so a `.DS_Store` no longer makes a copy look drifted while the lock says unchanged.
- **`convert` of an identical copy no longer writes a backup** (nothing can be lost); a backup is still taken when the copy holds ignored entries.
- **Symlink→copy fallback is reported** (per item + run summary) instead of being logged as a plain `✓`.
- **`sync`, `report` and `transfer` output goes through `t()`** (en/tr) via `src/messages-sync.js`; `sync` keeps applying by default when `--apply` is absent (`--adopt` / `--prune-redundant` need `--apply`).
- **`import-hub` skips dot-entries (e.g. `.git`) as non-skills**, uses `backupTree` + journal for overwrites, and writes the lockfile atomically only when something merged.
- **`git clone` is called with `--` before positional arguments**; option-like URLs, `ext::` transports and option-like branch names are rejected with a clear error.
- **`executePlan` returns `{ done, failed, copied }`**, failed entries carry `error`, `lang` option added; `mergeConfig` output gains `sets: {}` and `activeSet: null`, invalid `sets`, `activeSet` or `harnesses.<id>.canonical` types throw `ECONFIG`.
- **Submission queue:** only `pending` submissions count toward the 500-entry cap; decided submissions have their payload stripped (`payload: null`, `payloadStripped: true`); queue writes are atomic with optimistic concurrency (`queue-changed`, HTTP 409) and non-overwriting backups (`registry-queue.1.json`, …).
- **Audit log rotates at 512 KB** (`registry-audit.1.jsonl` … `.3.jsonl`) instead of dropping entries; lines carry `prev`/`hash` (sha256 chain); older lines without hashes still read.
- **Authenticated identities** (trusted-proxy/JWT `identity.user`) are stored with identity rules (≤ 200 chars, single line) instead of the stricter CLI `--by` rules; CLI `--by`/`--note`/`--reason` unchanged.
- **Trusted-proxy mode applies a pre-authentication per-IP rate limit** of `max(5 × --rate-limit, 300)` requests/minute before header/JWT verification.
- **Registry documents and update checks are memoized per server process** (hub fingerprint + 2 s TTL; updates 60 s) and invalidated after publish/approve; `GET /api/v1/audit` includes `rotated` and `capped`, entries expose `prev`/`hash` (and `actor` when enabled).
- **`wisehub doctor` scores hub content only:** machine-dependent findings (`hub.no-harness-enabled`, `harness.agent-unsupported`, `harness.mcp-unsupported`) move to the `machine` section (human output: separate "Machine compatibility" block) and no longer affect the score, the dashboard badge, `--strict` or `registry gate`.
- **`wisehub doctor`:** broken-reference warnings are capped at 3 per skill; additional ones are reported as info.
- **`wisehub eval` measures prose:** fenced code blocks (fence-length aware) and inline code are stripped before structure/documentation/clarity checks; `documentation.no-placeholders` only flags line-start `TODO:`/`FIXME:` in prose; new `documentation.description-alignment` check (`documentation.example` 2 pts, `documentation.command` 3 pts; total stays 100).
- **`profile create --apply` / `project apply --apply`** write atomically, back up and journal (undoable with `backup undo`).
- **Distribution:** the package is published on npm (`npm i -g wisehub`); running from GitHub (`npx -y github:canozturk88/wisehub`) keeps working.

### Fixed

- `hooks remove` no longer reports success (exit 0, state cleared) when the managed entry was edited by the user and is still running in the harness config.
- `findValueLine` in the security scanner locates values containing quotes/backslashes (JSON-escaped) instead of reporting line 1; duplicate `security.hardcoded-secret` findings for the same JSON value are collapsed into one field-annotated finding.
- Archive entry paths reject `:` (NTFS alternate data streams, drive letters like `C:/evil.md`), segments ending with `.` or space, and Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`).
- A failing write during `collection update --apply` no longer leaves a skill half old / half new, and `catalog.json` can no longer be truncated (atomic write).
- Windows live MCP probe no longer leaves the real server running behind `cmd.exe` (shell-less spawn for binaries, validated `.cmd` shims, process-tree kill + pipe teardown); unsafe arguments fail with `unsafe-shell-args` instead of being executed.
- Non-string `env` / `headers` values in MCP definitions are rejected (`EINVALID`) instead of being written as TOML integers/booleans Codex cannot load.
- Codex TOML parser accepts a leading BOM (PowerShell `Out-File`), space-separated datetimes, underscores in hex/octal/binary integers and `"""a""""`.
- `mergeMcpServer` no longer reports `changed` for key-order-only differences (no spurious backup).
- Redaction also masks secrets passed as `--token=…` / `--api-key …` arguments, URL userinfo/query values and their URL-encoded / base64 variants.
- `fix-broken` now has the `rmdirSync`/`unlinkSync` fallback for Windows junctions (same as `remove-broken`); `remove-empty` re-checks emptiness right before deleting and never recurses.
- `registry queue` no longer fails forever after 500 lifetime submissions, and decided records no longer keep their payload in the queue file; queue `too-large` during approve/reject is HTTP 409 `queue-too-large` with a clear CLI message instead of a generic 500.
- Invalid `catalog.json` no longer makes every item appear `approved` (quarantined/deprecated included); items show `unknown` until the file is fixed.
- Unauthenticated request floods in trusted-proxy mode (401s, each costly JWT verification) are rate-limited before authentication.
- 405 responses carry `nosniff`/`no-store`; malformed request targets return 400 `invalid-request-target` instead of 500; HTML routes send CSP, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`; servers set explicit request/header/keep-alive timeouts; loopback binds reject non-loopback `Host` headers (DNS rebinding).
- `/api/v1/items/<type>/<name>` validates `type`/`name` before building the registry; a dashboard load no longer triggers repeated full hub scans.
- `wisehub doctor`: percent-decoded link targets, link destinations containing parentheses, `ftp:`/`file:`/`www.` targets skipped, reference-style links (`[text][label]` + `[label]: path`) validated, fence-length-aware code stripping, YAML inline comments (`name: foo # comment`) stripped from frontmatter values.
- `init` no longer leaves a written config or cloned hub behind when the user declines the plan (both are removed again); the default-setup plan is built after the sync plan executed.

New machine-local files: `~/.wise-skill-hub/collection-pins.json` (SHA pins), `~/.wise-skill-hub/check-cache.json` (only with `--if-stale` / `--hook`), `~/wise-skill-hub-backup-<date>/journal.jsonl` (one record per applied mutating command).

## [1.19.2] - 2026-12-25

### Changed

- **Dashboard Info copy:** the `Collection updates` example badge in the badge guide now reads `Collection updates: N available` instead of a literal `1 available`, avoiding confusion with live counts.

## [1.19.1] - 2026-12-24

### Fixed

- **Reliable CI under GitHub-hosted macOS capacity constraints:** normal push/PR CI now runs the 6-cell Ubuntu + Windows matrix (Node 22/24/26) with same-ref concurrency cancellation and a 15-minute timeout; the macOS Intel test (`macos-15-intel`, Node 22) is available through manual `workflow_dispatch`. This prevents intermittent macOS runner acquisition failures from turning every push red.

## [1.19.0] - 2026-12-24

### Added

- **Safe collection update apply (`wisehub collection update <name> [--apply] [--json]`):** resolves catalog collections by name or `owner/repo`, reads the latest Atom tag, downloads the GitHub tag archive (streaming 25 MB compressed / 120 MB uncompressed / 10 MB per-file limits), matches archive `**/skills/<name>/SKILL.md` folders to local skills, and previews added/changed/unchanged/local-only files without writing. `--apply` backs up changed skill folders under `~/wise-skill-hub-backup-<date>/collections/<owner-repo>/<skill>/`, writes changed/added files with symlink-parent/target guards, keeps local-only files (no deletions), skips protected skills, and updates `catalog.json` `sourceVersion` only for changed skills. Not-found skills are left untouched; no changed files reports `no-file-changes` and leaves `sourceVersion` unchanged (e.g. CLI stub Agent Browser needs its own CLI update). Dashboard update tooltip/info mentions the CLI command. New `src/collection-update.js`, tests total 344.

## [1.18.1] - 2026-12-24

### Fixed

- **CI macOS runner capacity failures:** switched `macos-latest` (arm64) jobs to `macos-15-intel` (x64), added same-ref `concurrency` with `cancel-in-progress: true`, and set `timeout-minutes: 15`. This addresses the repeated “job was not acquired by Runner … macOS arm64 capacity constraints” failures while Ubuntu and Windows jobs passed. Docs updated; tests total 340.

## [1.18.0] - 2026-12-24

### Changed

- **Catalog upstream checks use GitHub Atom feeds:** `checkCatalogUpstream` now reads public `releases.atom` (fallback `tags.atom`) instead of the GitHub REST API, avoiding the unauthenticated 60-request/hour API limit when many collection sources are configured. Tags are extracted from `/releases/tag/<tag>` links with title fallback; release names/timestamps are preserved where available; failures use safe codes (`HTTP <status>`, `GitHub rate limit (<status>)`, `network-error`, `invalid-response`). Docs updated; tests total 340.

## [1.17.5] - 2026-12-24

### Changed

- **No duplicate source chips on grouped cards:** cards rendered inside collection groups no longer repeat the source link chip; the collection group header already shows collection name and source link. `data-source` remains for filtering; flat/ungrouped cards keep their source chip.

## [1.17.4] - 2026-12-24

### Added

- **Dashboard badge guide:** an open-by-default **Info — what do the badges mean?** panel on `/dashboard` (English) explains `approved`/status, `doctor`, `security`, `eval`, `deps`, `lock`, `Details`, and `Collection updates`; sidebar `Info` link jumps to it. Tests total 340.

## [1.17.3] - 2026-12-24

### Fixed

- **Multiline YAML descriptions:** `parseSkillDescription` in `src/site.js` now parses YAML block scalars (`>`, `>-`, `|`, `|-`) and indented continuation lines, so SKILL.md files such as `orchestration` and `orca-cli` no longer display `>-` as their description in the catalog portal, dashboard cards, and search text. Exported helper + regression tests added; tests total 340.

## [1.17.2] - 2026-12-24

### Added

- **Portal → dashboard navigation:** the static catalog portal served at `GET /` by `registry serve` now renders a `← Dashboard` link in its header (`renderSiteHtml(data, { dashboardHref: '/dashboard' })`). Static `wisehub site` output stays without the link. Tests total 338.

## [1.17.1] - 2026-12-24

### Changed

- **Visible collection update status:** `/dashboard` no longer hides updates in a separate panel above the catalog. When the page loads, its browser JS calls `GET /api/v1/updates` and fills a `Collection updates` health badge (`Collection updates: 1 available`) plus a `Check updates` / `Recheck` button and status badge on each collection group header (e.g. `BMAD Method` → `update available: 7.2.1 -> v7.3.0`; `GEO SEO` → `no releases or tags`). The dashboard HTML is still served offline and values are inserted with `textContent`; the existing CLI `wisehub check` output is unchanged. Docs updated; tests total 338.

## [1.17.0] - 2026-12-24

### Added

- **Catalog collection upstream updates (`check [--json]`, `outdated --upstream`, `GET /api/v1/updates`):** `catalog.json` entries with a GitHub `source` are grouped per repository and checked against GitHub's latest release (`/releases/latest`), falling back to the highest semver tag on 404. Local versions are detected from the new optional `sourceVersion` metadata field (≤60 chars) or regular skill-root files (`bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`, `SKILL.md` frontmatter; symlinks skipped, ≤256 KB). On the current real hub this reports `BMAD Method local 7.2.1 → v7.3.0 (2026-12-23)` and `GEO SEO` as `no-release`. Results use safe statuses (`outdated`/`current`/`unknown`/`no-release`/`error`) and sanitized error codes; repos with no releases/tags are not errors and unknown local versions never claim an update.
- **Opt-in dashboard updates panel:** `/dashboard` shows a **Check updates** panel only when catalog GitHub sources exist; network is used only after clicking, calling the new read-only `GET /api/v1/updates` endpoint (`{ generatedAt, sources, summary, outdated }`). The dashboard HTML remains fully offline. Source results render with `textContent` and GitHub links only.
- **`check --json`:** read-only update report now returns structured JSON (`{ lock: { skills, summary }, tools, collections, collectionSummary, noSource, summary }`) and includes catalog collection sources in human output; `outdated --upstream` adds `upstream.collections` and collection counters to `upstream.summary` (exit 1 on confirmed collection updates or errors).

### Changed

- Version bumped to 1.17.0 (package, MCP client info, site footer, CI template pin, README/report docs). Tests total 338.

## [1.16.0] - 2026-12-24

### Changed

- **Security scanner false-positive reduction:** comment-only lines, test/spec files, `__tests__`/`fixtures`/`node_modules` directories, and `LICENSE`/`NOTICE`/`COPYING`/`OFL` files are skipped. `security.suspicious-url` ignores loopback (`127.0.0.0/8`, `0.0.0.0`); `security.plain-http-url` ignores loopback, `www.w3.org`, `json-schema.org`, `example.com|org|net`, and empty `http://` literals; `security.credential-access` requires an access-like verb context in a ±100-char window around the sensitive path; `security.prompt-injection` only treats `you are now` as injection in unrestricted/jailbreak/developer-mode/DAN contexts; `security.secret-env-read` applies only to instruction/doc files. Real malicious patterns (`cat ~/.ssh/id_rsa`, `Ignore previous instructions`, non-loopback raw IP URLs, etc.) remain detected.
- **Doctor false-positive reduction and scoring:** broken-reference checks skip fenced code blocks, placeholder link targets (`URL`/`PATH`/etc.), code spans in table rows, illustrative lines containing `e.g.`/`for example`/`such as`/`example`/`örnek`, and tokens containing `...` or ending in `/`; informational findings are capped at a 5-point penalty: `score = max(0, 100 - 10×errors - 3×warnings - min(infos, 5))`. On the current real hub this reduces doctor from F (0) to A (92) with 1 remaining warning, while `security scan` drops from 39 medium / 183 low to 0 high / 0 medium / 23 low advisory. Dashboard hub health now shows the security severity breakdown (e.g. `security: 23 low (advisory)`) with muted tone for low-only findings. Tests total 334.

## [1.15.0] - 2026-12-24

### Added

- **Explainable trust badges and issue details:** every catalog item now carries a secret-safe `details` object (`doctor`, `security`, `deps` issue lists with `severity`/`code`/`message` and relative file/line locations, `eval` dimensions + failed checks, and `lock` state). Issue messages are control-character stripped, length-capped, and hardcoded-secret patterns are replaced with `[redacted]`; env/header values are never included.
- **Dashboard detail modal:** trust badges on cards and hub-wide health badges (`doctor`, `security`, `eval`, `deps`, `lock`) are now buttons. Clicking opens an accessible dialog with plain-language EN/TR explanations of what each metric means, item-level or hub-wide issue lists grouped by severity (`infos` collapsed for doctor), eval dimension scores/failed checks, and lock guidance. Cards also expose a `Details` link; closing via ×, Escape, or backdrop is supported.
- **API details:** new read-only `GET /api/v1/issues` returns `{ generatedAt, health, items: { "<type>/<name>": { type, name, doctor, security, deps, eval, lock } } }`; `GET /api/v1/items/<type>/<name>` now includes `details`; `/api/v1/catalog` item entries are additive with `details`.
- **Dashboard polish:** card source chips now show only the clickable repository link text (no `source:` prefix; hover title retains the source URL). Tests and docs updated; tests total 333.

## [1.14.0] - 2026-12-24

### Changed

- **Full-page dashboard panel layout:** `/dashboard` now fills the viewport as a control panel instead of a centered 1120px column. Adds a sticky dark navigation sidebar (Overview, This machine, item types with live counts, Catalog portal/JSON/Search links, write status), a sticky top bar with catalog search, full-width stats/filter/group/card grids, panel-style collection group headers with clickable source links, active-section sidebar highlighting on scroll, and a responsive mobile layout (horizontal scrollable nav, two-column stats, no horizontal overflow). Dashboard markup assertions added; tests total 333.

## [1.13.0] - 2026-12-24

### Added

- **Generic catalog collections and source links (`catalog.json` `collection` + `source`):** optional grouping metadata for every item type (`skills`, `agents`, `mcp`, `setups`, `profiles`). `collection` (≤120 chars) names a group and `source` (≤300 chars) records a repository/source URL or identifier; both are single-line, control-character-free, secret-checked, and additive within catalog schema v1. The dashboard groups items within each type section by `collection` (falling back to `source`), renders `http(s)` sources as clickable GitHub/source links in group headers and cards (non-URL values stay escaped text; `javascript:` is never a link), adds collection/source filter dropdowns, and keeps the flat grid when no grouping metadata is present. `/api/v1/search` adds case-insensitive `collection` and `source` filters and includes them in `filters` and full-text `q` search; `/api/v1/catalog` item metadata exposes the new fields. Tests and docs updated; tests total 333.

## [1.12.0] - 2026-12-22

### Changed

- **Shorter CLI and package name (`wisehub`):** the npm package and primary command are now `wisehub` (entrypoint `wisehub.js`). `wsh` is a short bin alias, and the previous `wise-skill-hub` command remains available as a legacy bin alias pointing to the same CLI. Help, usage errors, localized messages, registry health/generator metadata, MCP client info, site install snippets, and docs now use `wisehub`; the default static site directory is `./wisehub-site` and the default export archive is `~/wisehub-export-<date>.tar.gz`.
- **Backward compatibility:** the internal state/config directory (`~/.wise-skill-hub/`), backup directory prefix (`~/wise-skill-hub-backup-<date>/`), and `WISE_SKILL_HUB_*` environment variables keep their legacy names so existing installations continue working without migration. Repository links and templates point to `github.com/canozturk88/wisehub`. Tests total 333.

## [1.11.0] - 2026-12-22

### Added

- **Trusted-proxy SSO mode (`registry serve --trusted-proxy`):** reverse-proxy authentication without app accounts/passwords/database. Default bind remains `127.0.0.1`; `--bind <addr>` explicit (non-loopback without `--trusted-proxy` logs a warning). Identity headers `X-Forwarded-User`/`X-Auth-Request-User` and `X-Forwarded-Groups`/`X-Auth-Request-Groups` are accepted **only** when the socket remote address matches `--trusted-proxies <cidr[,cidr...]>` (defaults `127.0.0.0/8,::1/128`; IPv4/IPv6/CIDR and IPv4-mapped IPv6 supported); untrusted sources are treated as unauthenticated (headers ignored). In proxy mode every route except `GET /api/v1/health` requires authentication; shared-token publish is disabled.
- **Group→role mapping (`--roles-file <file>`, template `docs/templates/registry-roles.json`):** strict JSON `{ version: 1, defaultRole: "reader", users: { "<user>": role }, groups: { "<group>": role } }` (≤ 500 entries each, regular non-symlink ≤ 64 KB); roles `reader < publisher < reviewer < admin` with capabilities `read`, `publish`, `queue:submit`, `queue:read`, `queue:decide`, `audit:read`. Direct user match and highest matching group role win. Missing/invalid role files fail startup with localized errors.
- **Authorized HTTP queue API (trusted-proxy mode):** `POST /api/v1/publish/setup|profile` requires `publish`; `POST /api/v1/queue/submit` requires `queue:submit` (body `{ type?, note?, payload }`; `submittedBy` taken from authenticated identity, security scan/schema/safe write reused); `GET /api/v1/queue?status=&limit=` and `GET /api/v1/queue/<id>` require `queue:read`; `POST /api/v1/queue/approve/<id>` and `POST /api/v1/queue/reject/<id>` require `queue:decide` (body `{ apply?, reason? }`, preview unless `apply: true`, reviewer from identity, shared queue decision/audit logic); `GET /api/v1/audit` requires `audit:read`. Outside proxy mode queue HTTP routes return `403 { error: "auth-disabled" }`. Errors use safe codes/statuses (`400`, `401`, `403`, `404`, `409`, `422`, `500`); no tokens/headers are logged.
- **Optional local JWKS/JWT mode (`--jwks-file <file>`, `--jwt-issuer <iss>`, `--jwt-audience <aud>`):** when JWKS is configured, identity comes only from `Authorization: Bearer <JWT>` on requests from trusted proxies (proxy headers no longer authenticate). Local JWKS JSON `{ keys: [...] }` (regular non-symlink ≤ 64 KB, ≤ 50 public keys; private JWK fields rejected; RSA/EC/OKP only); supports `RS256/384/512`, `ES256/384/512`, `EdDSA`; rejects `none`/HMAC/unknown algorithms, requires `exp`, checks `nbf`/issuer/audience; user from `email`/`preferred_username`/`sub`, groups from `groups`. JWT options require `--jwks-file`; auth options require `--trusted-proxy`.
- **In-memory rate limiting (`--rate-limit <n>`):** optional requests-per-minute per authenticated user (or per remote IP when proxy mode is off), fixed 60-second window using the injected clock; `429 { error: "rate-limited" }` with `Retry-After`; health endpoint exempt; old buckets pruned; no persistence. New module `src/registry-auth.js` with IP/CIDR parser/matcher, role validation/resolution/capabilities, roles/JWKS file loaders, JWT verifier, request authenticator; exported helpers; docs/spec updated; tests total 332.

## [1.10.0] - 2026-12-22

### Added

- **Version history (`registry history <item> [--limit <n>] [--json]`):** read-only/offline history for `skills|agents|mcp|setups|profiles` items (`<type>/<name>` with singular aliases, or an unambiguous bare name). Combines local Git log (`commit`, `shortCommit`, `date`, `author` name only, `subject`, `refs`, `changes` with rename old paths, breaking flags from conventional `!:`/`BREAKING` markers and deletions), local snapshots containing the item (`id`, `createdAt`, `label`, item `sha256`, skill `version` read safely from snapshot content), `hub.lock.json` entry/state, and current content hash/version/metadata. Adds version timeline, `major-version-change` warnings from semver transitions, and `item-deprecated`/`item-quarantined` warnings from `catalog.json`. `--limit` 1-100 (default 20); Git failures degrade to `git: { available: false, error: "git-failed" }` without leaking stderr; invalid/ambiguous/not-found refs exit 1.
- **Ed25519 signing (`registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature`):** zero-dependency Node `crypto` Ed25519. `keygen` creates `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mode 0600, never printed) + `.pub` (SPKI PEM), refuses overwrite, and adds the public key to `~/.wise-skill-hub/trusted-keys.json`. Deterministic `catalog-summary` (`version: 1`, `metadata` presence/sha256 of `catalog.json`, sorted item names + hashes for skills/agents/mcp/setups/profiles) plus `hub.lock.json` are signed into `<hubRoot>/hub.signatures.json` (`version`, `algorithm`, `keyId` `ed25519:<16hex>`, `publicKey`, `signatures: { "catalog-summary", "hub.lock.json" }` with sha256 + base64 signature, `signedAt`; payload domain `wisehub-signature-v1\n<name>\n<sha256>\n`). `sign` is preview-by-default; `--apply` writes with backup of an existing differing signature file under `~/wise-skill-hub-backup-<date>/hub/`. Verification requires a locally trusted key (or explicit `--key <public-key-file>`) and checks summary/lock digests and signatures, reporting safe codes (`signature-missing|unsafe|invalid`, `no-trusted-keys`, `trusted-keys-*`, `untrusted-key`, `summary-mismatch`, `lock-mismatch|missing|signature-missing|unsafe|invalid`); `hub.signatures.json` is in snapshot scope. `registry trust-key <file> [--apply]` previews by default and backs up the trust store before updating. `hub pull --verify-signature [--key <file>]` refuses sync on failed verification.
- **Opt-in local stats (`registry stats [--json]`):** disabled by default; enabled only by local user config `"stats": true` or `WISE_SKILL_HUB_STATS=1` (`hub.json` cannot enable it). Append-only `~/.wise-skill-hub/stats.jsonl` (mode 0600, 512 KB cap, symlink/non-regular safe) records fixed event rows only: CLI use/error (`command`, `status`; wrapper records command name only, never argv/paths) and installations from `setup install --apply` / `project apply --install --apply` (`kind`, `installed`, `failed`). No network, no PII. `registry stats` aggregates `uses`, `errors`, `installs`, `installFailures`, `lastUsedAt`, `lastInstallAt`, `lastErrorAt`, `byCommand` with localized human output.
- New modules `src/history.js`, `src/signing.js`, `src/stats.js`; config paths `signaturesFile`, `signingKeyFile`, `signingPublicKeyFile`, `trustedKeysFile`, `statsFile` and `config.stats` (user-only); CLI help/TR parity, exports, snapshot root file `hub.signatures.json`; design spec `docs/specs/2026-12-22-registry-history-signing-design.md`; docs updated; tests total 327.

## [1.9.0] - 2026-12-22

### Added

- **CI gate (`registry gate [--min-score <n>] [--strict] [--json]`):** read-only/offline hub validation returning exit 1 on failures: catalog metadata (`invalid`/`unsafe`; `orphans` under `--strict`), `doctor` errors (`warnings` strict), `security scan` high (`medium` strict), `eval` min-score threshold, `deps` errors (`warnings` strict), and `hub.lock.json` presence/validity/currentness (`lock-missing|invalid|outdated`). JSON contract `{ ok, strict, minScore, checks: { catalog, doctor, security, eval, deps, lock }, failures }` with safe failure codes and no secret/issue messages.
- **Submission pipeline (`src/submissions.js`):** shared setup/profile validation, static security scan of payload strings (findings only `{ severity, code, field }`; high/medium block, low allowed; matched values never printed), and symlink/non-regular-safe hub writer with backups under `~/wise-skill-hub-backup-<date>/hub/<type>/`. Token-gated HTTP publish (`POST /api/v1/publish/setup|profile`) now enforces the security scan and returns `422 { error: "security-blocked", findings }` for high/medium findings.
- **Optional local JSON approval queue (`registry submit`, `registry queue list|show|approve|reject`):** queue file `~/.wise-skill-hub/registry-queue.json` (`version: 1`, ≤ 500 entries / 1 MB, `sub-YYYYMMDD-HHMMSS-<hex8>` IDs, statuses `pending|approved|rejected`). `submit` reads regular non-symlink JSON ≤ 64 KB, infers/accepts `--type setup|profile`, validates + scans, supports `--note`/`--by`, and is preview-by-default (`--apply` queues). `queue list` (status filter, limit 1-500 default 100, summaries only), `queue show <id>` (payload included), `queue approve <id> [--by] [--reason] [--apply]` (revalidate + rescan, preview `fileAction` created/updated/unchanged, safe write + hub backup, queue backup, `queue/approved` audit), `queue reject <id> --reason <text> [--apply]` (required reason, queue only, `queue/rejected` audit). All mutations preview by default; queue/target symlink or non-regular refusal; audit rows carry `id` and never notes/reasons/tokens.
- **Git PR workflow templates:** `docs/templates/hub-pr-ci.yml` (copy to `.github/workflows/`) and `docs/templates/CODEOWNERS.example`; README/report/SKILL docs updated with the primary Git PR + CI review flow and optional queue semantics.
- Helpers exported (`validateSubmission`, `scanSubmission`, `inspectSubmissionTarget`, `writeSubmissionToHub`, `readSubmissionJsonFile`, `validateQueueData`, `loadQueue`, `parseQueueLimit`, `decideQueueSubmission`, queue commands, `runRegistryGate`, `cmdRegistryGate`), new modules `src/submissions.js`, `src/registry-queue.js`, `src/registry-gate.js`, design spec `docs/specs/2026-12-22-registry-contribution-design.md`; tests total 317.

## [1.8.0] - 2026-12-22

### Added

- **Catalog metadata (`<hubRoot>/catalog.json`, phase 4.1):** optional `{ version: 1, items: { "<type>/<name>": { owner?, team?, status?, tags?, notes?, changelog?, replacement?, reviewedBy?, updatedAt? } } }` with statuses `approved` (default), `draft`, `deprecated`, `quarantined`. Strict validation rejects unknown fields, invalid keys, overlong/control-character values, >20 tags, invalid dates/statuses, and hardcoded-secret patterns; the file is read only when regular, non-symlink, and ≤256 KB. Invalid/unsafe/oversized metadata is reported with generic status/error codes and defaults are used; orphan entries are reported; `catalog.json` is included in snapshot scope.
- **Trust badges:** `buildRegistry` enriches each item with read-only badges from `doctor` (error/warning/info counts), `security scan` (high/medium/low), static `eval` (score/grade/status), `deps check` (errors/warnings), and lock state (`locked|changed|unlocked|missing|invalid` for skills), plus hub-wide `catalog.health`. Badges contain counts/scores/status only — never issue messages, env/header values, or secrets. Registry document adds an additive `catalog` field within `schemaVersion: 1`; `items` keeps its original shapes.
- **Search API and dashboard:** `GET /api/v1/search?q=&type=&tag=&owner=&team=&status=` with singular/plural type aliases, case-insensitive exact owner/team, item + metadata tag matching, AND-ed `q` terms, and `400 { error: "invalid-query", detail }` for invalid filters; `/api/v1/items/<type>/<name>` returns `metadata` + `badges`; `/dashboard` adds health badges, metadata/status/owner/team/notes/replacement/changelog display, trust badges, type/status/tag/owner/team filters + search, and escaped metadata rendering.
- **Local publish audit log:** token-gated publish attempts (including `401`, invalid JSON, payload/validation failures) append sanitized JSONL rows to `~/.wise-skill-hub/registry-audit.jsonl` (`ts`, `event`, `type`, safe `name`/`file`, `status`, `outcome`, optional `backup`). Tokens, Authorization headers, bodies, IPs, and raw invalid inputs are never logged; the file is 512 KB-capped, symlink/non-regular-safe, and plain read-only GETs write nothing. Added `GET /api/v1/audit?limit=<n>` and read-only `registry audit [--limit <n>] [--json]` (limit 1-200, default 50).
- New modules `src/catalog-meta.js`, `src/catalog.js`, `src/audit.js`; helper exports (`validateCatalogMetadata`, `loadCatalogMetadata`, `buildCatalog`, `searchCatalog`, `normalizeSearchParams`, `parseAuditLimit`, `appendAuditEntry`, `readAuditLog`, `cmdRegistryAudit`); design spec `docs/specs/2026-12-22-registry-catalog-design.md`; docs updated; tests total 311.

## [1.7.0] - 2026-12-21

### Added

- **Behavioral eval scenarios (`eval --model <name> --scenarios`):** optional `skills/<name>/scenarios.json` (`version: 1`, `scenarios: [{ name, prompt, expect?, forbid?, caseSensitive? }]`) with strict schema validation, regular-file/symlink/256 KB guards, substring expectations/forbidden checks, and per-scenario model calls carrying SKILL.md as agent context. Results attach `modelScenarios` (skipped skills without a file, `invalid-scenarios` errors, per-scenario details and truncated responses, `averageScore`); non-skipped failures/errors exit 1, `--scenarios` without `--model` exits 1. Scenario files are evaluation fixtures excluded from `security scan` and `doctor`'s unused-file check.
- **Multi-model comparison (`eval --model m1,m2`):** sequential review + scenario runs for multiple models; single-model keeps `modelReview`/`modelScenarios`, multi-model adds `modelReviews`/`modelScenarios` arrays per skill and top-level `modelComparison: { models: [{ model, review, scenarios, combinedScore }], bestModel }`; human output prints scenario details and a comparison/best-model section. API keys/endpoint queries are never printed.
- Shared `callChatCompletion` helper, scenario validation/read/run helpers exported (`validateScenarios`, `readScenariosFile`, `runScenarioWithModel`, `evaluateSkillScenarios`, `normalizeModels`, `callChatCompletion`), CLI help/docs updated, design spec `docs/specs/2026-12-21-eval-scenarios-design.md`; tests total 305.

## [1.6.0] - 2026-12-21

### Added

- **`project apply --install`:** applies a hub profile's `.wise/profile.json` and installs its `setups` through the shared setup-install engine (preview by default; `--apply` writes profile, applies setup plans with normal backups/lockfile entries, and runs one final sync; unchanged profiles still install setups when `--install` is set). Missing profile setups fail before any write; missing non-setup references are reported via `install.missing`/warnings.
- **`project apply --install --locked`:** runs one aggregate `hub.lock.json` verification across all profile setup actions before any profile/setup write (exit 1 with lock failure details), and re-verifies `outdated` after apply.
- JSON `install` block (`{ applied, locked, setups: [{ name, source, actions, result }], missing, failed?, syncCode? }`) with sanitized actions that never include expanded MCP env/header values or config bodies; `env`/`syncImpl` injection for isolated tests; design spec `docs/specs/2026-12-21-project-install-design.md`; tests total 300.

## [1.5.0] - 2026-12-21

### Added

- **Lock enforcement (`setup install --locked`):** requires a valid `hub.lock.json` and simulates the resulting hub (planned setup skill copies/overwrites use their source fingerprint and version) against the lock. Emits `lock-missing`, `lock-invalid`, or `lock-mismatch` (`unlocked` / `missing` / `changed`) actions, marks `plan.lockedBlocked`, exits 1 in preview and `--apply`, refuses all writes (including direct `applyInstallPlan`) and skips sync, while a matching source skill can restore drifted hub content to its locked version. Locked applies re-verify `outdated` afterward.
- **Upstream outdated (`outdated --upstream`):** opt-in network check that queries `.skill-lock.json` source entries for locked hub skills (GitHub commits via `checkUpstream`, excluding `sourceType: "setup"`) and configured `updates` tools (npm via `checkUpdate`), adds `upstream: { skills, tools, summary, outdated }` to JSON output, prints an upstream section, and exits 1 on local drift, upstream outdated, or upstream errors. Default `outdated` remains offline and network-free.
- Versioned helper exports: `readSkillVersionFromDir`, `fingerprintSkillDir`, `diffLockSkills`, `collectUpstreamOutdated`; CLI help and docs updated; design spec `docs/specs/2026-12-21-lock-enforcement-design.md`; tests total 297.

## [1.4.0] - 2026-12-21

### Added

- **Managed hooks (`hooks list|status|install|remove`):** hub hook definitions in `<hubRoot>/hooks/<name>.json` (`name`, optional `description`/`matcher`/`timeout`/`harnesses`, canonical `event`, single-line `command`) are validated and installed into Claude (`~/.claude/settings.json`, nested `hooks.<Event>` matcher groups), Codex (`~/.codex/hooks.json`, same nested shape; Codex `/hooks` trust reminder is printed) and Cursor (`~/.cursor/hooks.json`, `version: 1`, flat entries, camelCase events). Preview is the default; `--apply` backs up an existing config on first modification under `~/wise-skill-hub-backup-<date>/hooks/<harness>/<file>`, preserves unrelated settings and user hooks, refuses symlinked/invalid config and state files, and tracks exact generated entries in `~/.wise-skill-hub/hooks-state.json` for safe update/removal. Unsupported harnesses/events report `hooks-unsupported`; `--harness <id>` filters targets; JSON output is available for every subcommand.
- **Codex hooks capability metadata:** `harnesses --json` now reports `codex` hooks as `hooks` (was `none`).
- **Hub validation/scanning/snapshots:** `doctor` reports invalid `hooks/*.json` definitions as `hook.invalid` errors; `security scan` scans hook definition string values for risky command/URL patterns; snapshots include the `hooks/` root.
- Design spec `docs/specs/2026-12-21-hooks-design.md`, updated README/README.tr, SKILL.md/SKILL.tr.md, report.md/report.tr.md, and tests (total 292).

## [1.3.0] - 2026-12-21

### Added

- **Codex TOML MCP support:** `setup install --apply` now writes Codex MCP servers as `[mcp_servers.<name>]` tables in `~/.codex/config.toml` (stdio: `command`/`args`/`env`; HTTP: `url`/`http_headers`) via the new zero-dependency `src/toml.js` reader/writer. Unrelated tables and comments are preserved; updates are backed up under the standard backup directory; symlink targets are skipped; `${VAR}` expansion and `env-missing` behavior match JSON harnesses. Inline/dotted `mcp_servers` definitions, malformed TOML, and unsupported field combinations (stdio `headers`, HTTP `env`) are refused with `mcp-config-invalid` without touching the file.
- **Codex TOML health & inventory:** `mcp doctor` audits enabled Codex `config.toml` MCP servers (including HTTP `http_headers`), `env snapshot` reports Codex MCP server names/config status, and `doctor` recognizes TOML MCP support in harness compatibility checks. `harnesses --json` now shows Codex `mcp.format: "toml"`.

### Fixed

- **MCP Doctor hardening:** shared secret redaction masks env/header values (including `Bearer`/`Basic` token substrings) in live probe errors; `redactUrl` fallback strips query/fragment before userinfo cleanup; `mcp list` sorts servers and trims/omits empty descriptions; issue lines reuse severity icons consistently; bare/empty `--timeout` values fail cleanly; stdio probes wait for process `close` instead of racing `exit`.
- **Security scan:** `mcp/*.json` string values (command/args/description/url) are now scanned for risky command, URL, remote-code-execution, credential-access, and exfiltration patterns (MCP prompt-injection text remains out of scope).
- Tests: 280 passing (including new TOML parser/writer, Codex setup install, MCP doctor/env/doctor integration, and safety tests).

## [1.2.2] - 2026-12-19

### Added

- **Safety test suite** (`scripts/fs-guard.cjs` + `test/safety.test.js`): a Node preload guard blocks every filesystem mutation outside the test's temporary HOME; tests assert preview/read-only commands leave the whole HOME tree byte-identical, mutating commands stay inside the temp HOME with backups/protected/extra files intact, and malicious symlinks/path-traversal inputs never escape to a canary directory. Suite total: 261 tests.

## [1.2.1] - 2026-12-19

### Changed

- **Registry dashboard redesign:** `/dashboard` now renders a responsive, self-contained UI with catalog stat cards, searchable item grids, a secret-free "This machine" section (per-harness skills/agents/MCP server names, including harness-configured MCP servers such as those in `~/.claude.json`), write-status pill, API quick links, and light/dark styling. No external assets or scripts are loaded.

## [1.2.0] - 2026-12-18

### Changed

- **Node.js requirement raised to `>=22`:** Node 18 (EOL April 2025) and Node 20 (EOL April 2026) support dropped; `package.json` `engines.node` is now `>=22`.
- **CI matrix updated:** tests run on Ubuntu, Windows, and macOS with Node 22, 24, and 26 (9-cell matrix).

## [1.1.0] - 2026-12-18

Advanced extensions release.

### Added

- **Skill versioning & ranges:** optional `version: X.Y.Z` in SKILL.md frontmatter; `deps.json` `skillRanges` semver constraints (`^`, `~`, `>=`, `<=`, `>`, `<`, exact, `*`, space-separated AND); `deps check` adds `deps.version-unsatisfied` (error) and `deps.missing-version` (warn); `deps tree` includes merged `skillRanges`.
- **Deterministic hub lock:** `lock [--apply] [--json]` writes `hub.lock.json` (skill versions + content hashes; preview by default, symlink/non-regular target refusal); `outdated [--json]` reports added/removed/changed skills vs the lock (exit 1 on drift). `hub.lock.json` is included in snapshot scope.
- **Environment snapshots:** `env snapshot [--json] [--out <file>]` captures a secret-free harness/skill/agent/MCP/hub inventory (names only); `env compare <file> [<file2>] [--json]` diffs snapshots or a snapshot vs the current environment.
- **Project-scoped profiles:** `project detect [dir]`, `project apply <profile> [dir] [--apply]`, and `project report [dir]` manage `.wise/profile.json` (preview by default, backup on apply, symlink refusal, hub reference checks and setup recommendations).
- **Optional model review:** `eval --model <name>` calls an OpenAI-compatible endpoint from `WISE_SKILL_HUB_EVAL_ENDPOINT` (optional `WISE_SKILL_HUB_EVAL_API_KEY`, never printed), adds `modelReview` per skill, and exits 1 on failures or missing endpoint; offline static rubric unchanged.
- **Registry dashboard & token-gated publishing:** `GET /dashboard`; `POST /api/v1/publish/setup|profile` with `Authorization: Bearer <WISE_SKILL_HUB_REGISTRY_TOKEN>` (write disabled without a token; 401/403/409/413/422 handling; backups under `~/wise-skill-hub-backup-<date>/hub/`).
- **Hooks capability metadata:** `harnesses --json` and human output now include an informational `hooks` descriptor per harness (overridable for custom harnesses).
- Advanced extensions design spec, updated README/README.tr, SKILL.md/SKILL.tr.md, report.md/report.tr.md (257 tests).

## [1.0.1] - 2026-12-18

### Fixed

- Snapshot restore failures now report `action: "failed"` in `changes`, consistent with `summary.failed` and `failures`.
- Dependency validation errors (`deps.json` schema and invalid JSON) are localized in English and Turkish; invalid-JSON errors no longer echo raw parser snippets.
- `deps list` invalid rows include the relative `deps.json` file path.
- Added Turkish help/usage assertions to the CLI test suite and a `readFileSync` regression test proving symlinked `deps.json` files are never opened by `deps tree`.

## [1.0.0] - 2026-12-18

First platform release completing the quality layer and the read-only registry.

### Added

- **Project profiles:** `profile list|show|match|create` manage `profiles/<name>.json` archetypes (tags from the `scan` vocabulary, referenced setups/skills/agents/MCP), match them against project scans, and capture profiles from a project with preview-by-default `--apply` + backup.
- **Skill evaluation:** `eval [skill...] [--min-score <n>] [--json]` scores hub skills with a deterministic offline rubric (metadata 25, structure 25, documentation 20, safety 20 from `security scan`, clarity 10; A–F grades).
- **Read-only registry:** `registry index [--json]` prints the machine-readable catalog (`schemaVersion: 1`, counts, skills/agents/MCP/setups/profiles); `registry serve [--port <port>]` serves the catalog portal plus `/api/v1/health`, `/api/v1/catalog`, and `/api/v1/items/<type>/<name>` on `127.0.0.1` (default port 4180).
- Snapshot scope now includes `profiles/`; snapshot storage/verify reject symlinked snapshot roots, snapshot directories, and intermediate content directories; collision IDs sort numerically.
- Design specs for profiles, evaluation, and registry; expanded English/Turkish README, SKILL, and report documentation.

### Changed

- Package version is now `1.0.0` with `CHANGELOG.md` included in the published file set. Tags `v0.2.0` and `v1.0.0` mark the quality-layer and platform releases.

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
- GitHub-only distribution (`npx -y github:canozturk88/wisehub`), MIT license, English-first docs with Turkish translations.
