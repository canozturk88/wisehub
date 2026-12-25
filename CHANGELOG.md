# Changelog

All notable changes to `wisehub` are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
