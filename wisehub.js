#!/usr/bin/env node
'use strict';
// wisehub — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
// Çapraz platform: Windows junction, Unix symlink. Sıfır bağımlılık, Node >= 22.
const path = require('path');
const os = require('os');
const transfer = require('./src/transfer.js');
const config = require('./src/config.js');
const harnesses = require('./src/harnesses.js');
const sync = require('./src/sync.js');
const updates = require('./src/updates.js');
const collectionUpdate = require('./src/collection-update.js');
const git = require('./src/git.js');
const initMod = require('./src/init.js');
const setups = require('./src/setups.js');
const agents = require('./src/agents.js');
const mcp = require('./src/mcp.js');
const setupInstall = require('./src/setup-install.js');
const scan = require('./src/scan.js');
const siteMod = require('./src/site.js');
const serveMod = require('./src/serve.js');
const doctorMod = require('./src/doctor.js');
const mcpDoctor = require('./src/mcp-doctor.js');
const mcpProbe = require('./src/mcp-probe.js');
const security = require('./src/security.js');
const snapshotMod = require('./src/snapshot.js');
const depsMod = require('./src/deps.js');
const versionMod = require('./src/version.js');
const profilesMod = require('./src/profiles.js');
const evalMod = require('./src/eval.js');
const registryMod = require('./src/registry.js');
const catalogMetaMod = require('./src/catalog-meta.js');
const catalogMod = require('./src/catalog.js');
const auditMod = require('./src/audit.js');
const submissionsMod = require('./src/submissions.js');
const registryQueueMod = require('./src/registry-queue.js');
const registryGateMod = require('./src/registry-gate.js');
const historyMod = require('./src/history.js');
const signingMod = require('./src/signing.js');
const statsMod = require('./src/stats.js');
const registryAuthMod = require('./src/registry-auth.js');
const versioningMod = require('./src/versioning.js');
const envMod = require('./src/env.js');
const projectMod = require('./src/project.js');
const toml = require('./src/toml.js');
const hooksMod = require('./src/hooks.js');
const messages = require('./src/messages.js');

// --- Geriye uyumlu sabitler (legacy mod varsayılanları) ---
const HOME = os.homedir();
const LEGACY_PATHS = config.legacyPaths(HOME);
const P = {
  hub: LEGACY_PATHS.skillsDir,
  lockFile: LEGACY_PATHS.lockFile,
};
const AGENTS = [
  { name: 'claude', dir: path.join(HOME, '.claude', 'skills') },
  { name: 'opencode', dir: path.join(HOME, '.config', 'opencode', 'skills') },
  { name: 'pi', dir: path.join(HOME, '.pi', 'agent', 'skills') },
];
const PROTECTED = new Set(config.LEGACY_PROTECTED);

const VALUE_FLAGS = new Set([
  'dir', 'harnesses', 'harness', 'lang', 'md', 'source', 'out', 'port', 'update', 'timeout',
  'min-score', 'model', 'type', 'note', 'by', 'reason', 'status', 'limit', 'key',
  'bind', 'trusted-proxies', 'roles-file', 'jwks-file', 'jwt-issuer', 'jwt-audience', 'rate-limit',
]);

/**
 * Komut sonrası argümanları ayrıştırır.
 * @param {string[]} args
 * @returns {{ flags: Record<string, string|boolean>, rest: string[] }}
 */
function parseCliArgs(args = []) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a === 'string' && a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      if (VALUE_FLAGS.has(key)) {
        const next = args[i + 1];
        if (i + 1 < args.length && typeof next === 'string' && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = false;
        }
      } else {
        flags[key] = true;
      }
    } else {
      rest.push(a);
    }
  }
  return { flags, rest };
}

const HELP_EN = `wisehub (aliases: wsh, legacy wise-skill-hub) — hub → agent skill sync + update checks

Usage:
  wisehub init [<hub-url>] [--dir <dir>] [--harnesses a,b] [--lang tr|en] [--yes]
                                         Setup: clone the company hub or adopt the personal hub
  wisehub report [--md <file>]    Inventory matrix + drift/orphan/broken findings
  wisehub doctor [--strict] [--json]   Static hub health report (skills, agents, MCP, setups; --strict fails on warnings)
  wisehub mcp list [--json]       List hub MCP definitions (env names only; values never shown)
  wisehub mcp doctor [--json]     Static MCP health report (hub definitions + harness configs)
  wisehub mcp test <name> [--live] [--timeout <ms>] [--json]  Test one MCP server (--live: initialize + tools/list; secret-safe)
  wisehub hooks list [--json]     List hub hook definitions (hooks/*.json)
  wisehub hooks status [--harness <id>] [--json]  Show hook installation status per harness
  wisehub hooks install [name...] [--harness <id>] [--apply] [--json]  Install hub hooks (preview by default; --apply backs up + writes)
  wisehub hooks remove [name...] [--harness <id>] [--apply] [--json]  Remove hub-managed hooks (preview by default; --apply backs up + writes)
  wisehub security scan [--strict] [--json]  Scan hub content for risky patterns (static heuristics; not a guarantee)
  wisehub snapshot create [label] [--json]  Create a local snapshot of hub content
  wisehub snapshot list [--json]  List snapshots (newest first)
  wisehub snapshot show <id> [--json]  Show a snapshot manifest
  wisehub snapshot diff [<id>] [--json]  Diff a snapshot (default: latest) against the current hub
  wisehub snapshot verify <id> [--json]  Verify snapshot content against its manifest
  wisehub snapshot restore <id> [--apply] [--json]  Restore hub from snapshot (preview; --apply backs up + writes)
  wisehub check [--json]          Upstream update report (read-only; GitHub skills/releases + npm)
  wisehub collection update <name> [--apply] [--json]  Preview/apply a catalog collection update from its GitHub tag archive (preview by default; --apply backs up + writes)
  wisehub apply [--update <id>] [name...] Apply approved updates + sync
  wisehub sync [--dry-run]        Hub→agent sync (missing links, copy→link, moves into hub)
  wisehub export-hub [file]       Export hub + lock as tar.gz (default: ~/wisehub-export-<date>.tar.gz)
  wisehub import-hub <file> [--apply]  Compare archive against hub (default report; --apply backs up and writes)
  wisehub harnesses [--json]      Harness table (6 built-ins + custom; enabled/detected)
  wisehub config                  Print the effective config as JSON
  wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]  Update the company hub with git pull (+ verify signature + sync)
  wisehub setup list [--refresh] [--source <name>]  List setups (--refresh updates sources via git)
  wisehub setup show <name>       Setup content + install plan (read-only preview)
  wisehub setup install <name> [--apply] [--locked]  Install setup (default preview; --apply writes; --locked requires exact hub.lock.json match)
  wisehub setup publish <file>    Publish a setup file to the hub (setups/<name>.json)
  wisehub scan [dir] [--json]     Scan the project and recommend setups by technology
  wisehub site [--out <dir>]      Generate a static web catalog from hub content (default: ./wisehub-site)
  wisehub serve [--port <port>]   Serve the catalog on localhost (127.0.0.1, default port 4173)
  wisehub version [--json]        Print CLI version and check hub minCliVersion compatibility
  wisehub deps list [--json]      List skill dependency declarations (deps.json)
  wisehub deps check [--strict] [--json]  Check hub refs, cycles, PATH commands and env names (--strict fails on warnings)
  wisehub deps tree <skill> [--json]  Show transitive dependencies for a skill
  wisehub profile list [--json]     List project profiles (profiles/*.json)
  wisehub profile show <name> [--json]  Show a project profile and missing hub references
  wisehub profile match [dir] [--json]  Match a project's detected tags against profiles
  wisehub profile create <name> [dir] [--apply] [--json]  Capture a project profile (preview; --apply writes)
  wisehub eval [skill...] [--min-score <n>] [--model <name[,name...]>] [--scenarios] [--json]  Static skill quality evaluation (rubric; optional model review/scenarios/comparison)
  wisehub registry index [--json]  Print the machine-readable registry catalog (read-only)
  wisehub registry serve [--port <port>] [--bind <addr>] [--trusted-proxy] [--trusted-proxies <cidrs>] [--roles-file <file>] [--jwks-file <file>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>]  Serve catalog portal + registry API (default 127.0.0.1:4180; optional SSO proxy/JWKS roles)
  wisehub registry audit [--limit <n>] [--json]  Print the local registry publish audit log
  wisehub registry gate [--min-score <n>] [--strict] [--json]  Run the hub CI gate (catalog, doctor, security, eval, deps, lock)
  wisehub registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]  Validate and queue a submission (preview by default; --apply writes)
  wisehub registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]  List queued submissions
  wisehub registry queue show <id> [--json]  Show one queued submission
  wisehub registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]  Approve a submission and write it to the hub (preview; --apply writes)
  wisehub registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]  Reject a submission with a reason (preview; --apply writes)
  wisehub registry history <item> [--limit <n>] [--json]  Show Git/snapshot/lock version history for a catalog item (read-only)
  wisehub registry keygen [--json]  Generate a local Ed25519 signing keypair and trust it locally
  wisehub registry sign [--apply] [--json]  Sign hub.lock.json and catalog summary into hub.signatures.json (preview by default)
  wisehub registry trust-key <file> [--apply] [--json]  Add an Ed25519 public key to the local trust store (preview by default)
  wisehub registry verify-signature [--key <file>] [--json]  Verify hub.signatures.json with local/trusted keys (read-only)
  wisehub registry stats [--json]  Show opt-in local usage/install counters (read-only)
  wisehub lock [--apply] [--json]  Create/update hub.lock.json (skill versions + hashes; preview by default)
  wisehub outdated [--upstream] [--json]  Compare hub skills against hub.lock.json (--upstream: network GitHub/npm check)
  wisehub env snapshot [--json] [--out <file>]  Capture AI harness environment snapshot (secret-free)
  wisehub env compare <file> [<file2>] [--json]  Compare environment snapshots (or one snapshot to current)
  wisehub project detect [dir] [--json]  Detect project tags, matching profiles, and local .wise profile
  wisehub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]  Write .wise/profile.json; --install also installs profile setups (preview by default)
  wisehub project report [dir] [--json]  Report project tags, local profile, hub profile, and recommendations

Note: registry is read-only by default; setting WISE_SKILL_HUB_REGISTRY_TOKEN enables authenticated setup/profile publishing.`;

const HELP_TR = `wisehub (kısa alias: wsh; legacy: wise-skill-hub) — hub → ajan skill senkronu + güncelleme kontrolü

Kullanım:
  wisehub init [<hub-url>] [--dir <dizin>] [--harnesses a,b] [--lang tr|en] [--yes]
                                         Kurulum: şirket hub'ı klonla veya kişisel hub'ı sahiplen
  wisehub report [--md <dosya>]   Envanter matrix'i + drift/öksüz/kırık bulguları
  wisehub doctor [--strict] [--json]   Hub sağlık raporu (statik; --strict uyarıları da hata sayar)
  wisehub mcp list [--json]       Hub MCP tanımlarını listeler (yalnız env adları; değerler asla gösterilmez)
  wisehub mcp doctor [--json]     Statik MCP sağlık raporu (hub tanımları + harness config'leri)
  wisehub mcp test <ad> [--live] [--timeout <ms>] [--json]  Tek MCP sunucusunu test eder (--live: initialize + tools/list; secret-güvenli)
  wisehub hooks list [--json]     Hub hook tanımlarını listeler (hooks/*.json)
  wisehub hooks status [--harness <id>] [--json]  Harness başına hook kurulum durumunu gösterir
  wisehub hooks install [ad...] [--harness <id>] [--apply] [--json]  Hub hook'larını kurar (varsayılan önizleme; --apply yedekleyip yazar)
  wisehub hooks remove [ad...] [--harness <id>] [--apply] [--json]  Hub tarafından kurulan hook'ları kaldırır (varsayılan önizleme)
  wisehub security scan [--strict] [--json]  Hub içeriğini risk desenlerine göre tara (statik sezgisel; garanti değil)
  wisehub snapshot create [etiket] [--json]  Hub içeriğinin yerel anlık görüntüsünü oluşturur
  wisehub snapshot list [--json]  Snapshot'ları listeler (en yeni önce)
  wisehub snapshot show <id> [--json]  Snapshot manifestini gösterir
  wisehub snapshot diff [<id>] [--json]  Bir snapshot'ı güncel hub ile karşılaştırır (varsayılan: en yeni)
  wisehub snapshot verify <id> [--json]  Snapshot içeriğini manifestine göre doğrular
  wisehub snapshot restore <id> [--apply] [--json]  Hub'ı snapshot'tan geri yükler (önizleme; --apply yedekleyip yazar)
  wisehub check [--json]          Upstream güncelleme raporu (salt-rapor; GitHub skill/release + npm)
  wisehub collection update <ad> [--apply] [--json]  Katalog koleksiyonunu GitHub tag arşivinden güncelle (varsayılan önizleme; --apply yedekleyip yazar)
  wisehub apply [--update <id>] [isim...] Onaylanan güncellemeleri uygula + senkronla
  wisehub sync [--dry-run]        Hub→ajan senkronu (eksik link, kopya→link, taşınacakları hub'a)
  wisehub export-hub [dosya]      Hub + lock'u tar.gz olarak dışa aktar (default: ~/wisehub-export-<tarih>.tar.gz)
  wisehub import-hub <dosya> [--apply]  Archive'dan hub'ı karşılaştırmalı kur (default salt-rapor; --apply yedekleyip yazar)
  wisehub harnesses [--json]      Harness tablosu (6 yerleşik + custom; etkin/tespit edildi)
  wisehub config                  Etkin config'i JSON olarak yaz
  wisehub hub pull [--no-sync] [--verify-signature] [--key <dosya>]  Şirket hub'ını git pull ile güncelle (+ imza doğrula + senkron)
  wisehub setup list [--refresh] [--source <ad>]  Setup'ları listele (--refresh kaynakları git ile günceller)
  wisehub setup show <ad>         Setup içeriği + kurulum planı (salt-önizleme)
  wisehub setup install <ad> [--apply] [--locked]  Setup kur (varsayılan önizleme; --apply yazar; --locked tam hub.lock.json eşleşmesi ister)
  wisehub setup publish <dosya>   Setup dosyasını hub'a yayınla (setups/<ad>.json)
  wisehub scan [dizin] [--json]   Projeyi tara, teknolojilere göre setup öner
  wisehub site [--out <dizin>]     Hub içeriğinden statik web kataloğu üret (default: ./wisehub-site)
  wisehub serve [--port <port>]    Kataloğu localhost'ta aç (127.0.0.1, default port 4173)
  wisehub version [--json]        CLI sürümünü yazdırır ve hub minCliVersion uyumluluğunu kontrol eder
  wisehub deps list [--json]      Skill bağımlılık bildirimlerini listeler (deps.json)
  wisehub deps check [--strict] [--json]  Hub başvurularını, döngüleri, PATH komutlarını ve env adlarını denetler (--strict uyarılarda da başarısız olur)
  wisehub deps tree <skill> [--json]  Bir skill'in geçişli bağımlılıklarını gösterir
  wisehub profile list [--json]     Proje profillerini listeler (profiles/*.json)
  wisehub profile show <ad> [--json]  Proje profilini ve eksik hub referanslarını gösterir
  wisehub profile match [dizin] [--json]  Projenin algılanan etiketlerini profillerle eşleştirir
  wisehub profile create <ad> [dizin] [--apply] [--json]  Projeden profil yakalar (önizleme; --apply yazar)
  wisehub eval [skill...] [--min-score <n>] [--model <ad[,ad...]>] [--scenarios] [--json]  Statik skill kalite değerlendirmesi (rubrik; isteğe bağlı model incelemesi/senaryolar/karşılaştırma)
  wisehub registry index [--json]  Makine-okunur registry kataloğunu yazdırır (salt-okunur)
  wisehub registry serve [--port <port>] [--bind <adres>] [--trusted-proxy] [--trusted-proxies <cidrler>] [--roles-file <dosya>] [--jwks-file <dosya>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>]  Katalog portalı + registry API'sini açar (varsayılan 127.0.0.1:4180; isteğe bağlı SSO proxy/JWKS rolleri)
  wisehub registry audit [--limit <n>] [--json]  Yerel registry yayın denetim günlüğünü yazdırır
  wisehub registry gate [--min-score <n>] [--strict] [--json]  Hub CI kapısını çalıştırır (catalog, doctor, security, eval, deps, lock)
  wisehub registry submit <dosya> [--type setup|profile] [--note <metin>] [--by <ad>] [--apply] [--json]  Gönderimi doğrular ve kuyruğa alır (varsayılan önizleme; --apply yazar)
  wisehub registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]  Kuyruktaki gönderimleri listeler
  wisehub registry queue show <id> [--json]  Bir gönderimi gösterir
  wisehub registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]  Gönderimi onaylayıp hub'a yazar (önizleme; --apply yazar)
  wisehub registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]  Gönderimi gerekçeyle reddeder (önizleme; --apply yazar)
  wisehub registry history <öğe> [--limit <n>] [--json]  Katalog öğesi için Git/snapshot/lock sürüm geçmişini gösterir (salt-okunur)
  wisehub registry keygen [--json]  Yerel Ed25519 imza anahtar çifti üretir ve yerelde güvenilir sayar
  wisehub registry sign [--apply] [--json]  hub.lock.json ve katalog özetini hub.signatures.json içine imzalar (varsayılan önizleme)
  wisehub registry trust-key <dosya> [--apply] [--json]  Ed25519 açık anahtarını yerel güven deposuna ekler (varsayılan önizleme)
  wisehub registry verify-signature [--key <dosya>] [--json]  hub.signatures.json imzasını yerel/güvenilen anahtarlarla doğrular (salt-okunur)
  wisehub registry stats [--json]  Opt-in yerel kullanım/kurulum sayaçlarını gösterir (salt-okunur)
  wisehub lock [--apply] [--json]  hub.lock.json oluşturur/günceller (skill sürümleri + hash'ler; varsayılan önizleme)
  wisehub outdated [--upstream] [--json]  Hub skill'lerini hub.lock.json ile karşılaştırır (--upstream: ağ üzerinden GitHub/npm kontrolü)
  wisehub env snapshot [--json] [--out <dosya>]  AI harness ortam snapshot'ı alır (secret içermez)
  wisehub env compare <dosya> [<dosya2>] [--json]  Ortam snapshot'larını (veya bir snapshot'ı güncel ortamla) karşılaştırır
  wisehub project detect [dizin] [--json]  Proje etiketlerini, eşleşen profilleri ve yerel .wise profilini tespit eder
  wisehub project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]  .wise/profile.json yazar; --install profil setup'larını da kurar (varsayılan önizleme)
  wisehub project report [dizin] [--json]  Proje etiketleri, yerel profil, hub profili ve önerileri raporlar

Not: registry varsayılan olarak salt-okunurdur; WISE_SKILL_HUB_REGISTRY_TOKEN ayarlanırsa token'lı setup/profil yayınlama açılır.`;

const HELP = HELP_EN;

// Etkin dil config'ten okunur; config yoksa/bozuksa `en` (help/usage için güvenli varsayılan).
function uiLang() {
  try {
    const r = config.resolveConfig();
    return (r.config.lang || 'en') === 'tr' ? 'tr' : 'en';
  } catch {
    return 'en';
  }
}

const RESOLVED_COMMANDS = new Set([
  'report', 'sync', 'check', 'collection', 'apply', 'export-hub', 'import-hub',
  'doctor', 'harnesses', 'config', 'hub', 'setup', 'scan', 'site', 'serve', 'mcp', 'hooks', 'security', 'snapshot',
  'version', 'deps', 'profile', 'eval', 'registry', 'lock', 'outdated', 'env', 'project',
]);

async function runCli(argv = []) {
  const cmd = argv[0];
  const { flags, rest } = parseCliArgs(argv.slice(1));

  try {
    if (cmd === undefined || cmd === 'help' || cmd === '-h' || cmd === '--help') {
      const helpLang = uiLang();
      console.log(helpLang === 'tr' ? HELP_TR : HELP_EN);
      return 0;
    }

    // init kendi config çözümlemesini/doğrulamasını yapar; resolveConfig önceden çağrılmaz.
    if (cmd === 'init') {
      return await initMod.cmdInit({
        hubUrl: rest[0] || null,
        dir: flags.dir || null,
        harnesses: flags.harnesses
          ? String(flags.harnesses).split(',').map(s => s.trim()).filter(Boolean)
          : null,
        lang: flags.lang || null,
        yes: !!flags.yes,
      });
    }

    if (!RESOLVED_COMMANDS.has(cmd)) {
      const lang = uiLang();
      console.error(`${messages.t(lang, 'cli.unknownCommand', { cmd })}\n\n${lang === 'tr' ? HELP_TR : HELP_EN}`);
      return 1;
    }

    const resolved = config.resolveConfig();
    const lang = resolved.config.lang || 'en';
    const usage = (u) => console.error(messages.t(lang, 'cli.usage', { usage: u }));

    switch (cmd) {
      case 'report':
        return await sync.cmdReport({ mdPath: flags.md || rest[0] || null, resolved });
      case 'doctor':
        return await doctorMod.cmdDoctor({ resolved, strict: !!flags.strict, json: !!flags.json });
      case 'sync':
        return await sync.cmdSync({ dryRun: !!flags['dry-run'], resolved });
      case 'check':
        return await updates.cmdCheck({ resolved, json: !!flags.json });
      case 'collection': {
        if (rest[0] === 'update') {
          if (!rest[1]) {
            usage('wisehub collection update <name> [--apply] [--json]');
            return 1;
          }
          return await collectionUpdate.cmdCollectionUpdate({
            resolved,
            name: rest[1],
            apply: !!flags.apply,
            json: !!flags.json,
          });
        }
        usage('wisehub collection update <name> [--apply] [--json]');
        return 1;
      }
      case 'apply':
        return await updates.cmdApply(rest, flags, { resolved });
      case 'export-hub':
        return await transfer.cmdExportHub({
          out: rest[0],
          hubDir: resolved.paths.skillsDir,
          lockFile: resolved.paths.lockFile,
        });
      case 'import-hub':
        return await transfer.cmdImportHub(rest[0], {
          apply: !!flags.apply,
          hubDir: resolved.paths.skillsDir,
          lockFile: resolved.paths.lockFile,
          protectedNames: new Set(resolved.config.protected),
          syncImpl: () => sync.cmdSync({ resolved }),
        });
      case 'harnesses':
        return await initMod.cmdHarnesses({ resolved, json: !!flags.json });
      case 'config':
        return await initMod.cmdConfig({ resolved });
      case 'hub':
        if (rest[0] === 'pull') {
          if (flags.key === false || flags.key === '') {
            usage('wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]');
            return 1;
          }
          return await git.cmdHubPull({
            resolved,
            noSync: !!flags['no-sync'],
            verifySignature: !!flags['verify-signature'],
            keyFile: typeof flags.key === 'string' && flags.key ? flags.key : null,
          });
        }
        usage('wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]');
        return 1;
      case 'setup': {
        const sub = rest[0];
        if (sub === 'list') {
          return await setups.cmdSetupList({ resolved, refresh: !!flags.refresh, source: flags.source || null });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub setup show <ad>');
            return 1;
          }
          return await setupInstall.cmdSetupShow({ name: rest[1], resolved });
        }
        if (sub === 'install') {
          if (!rest[1]) {
            usage('wisehub setup install <ad> [--apply] [--locked]');
            return 1;
          }
          return await setupInstall.cmdSetupInstall({
            name: rest[1], apply: !!flags.apply, locked: !!flags.locked, resolved,
          });
        }
        if (sub === 'publish') {
          if (!rest[1]) {
            usage('wisehub setup publish <dosya>');
            return 1;
          }
          return await setups.cmdSetupPublish({ file: rest[1], resolved });
        }
        usage('wisehub setup <list|show|install|publish> ...');
        return 1;
      }
      case 'scan':
        return await scan.cmdScan({ projectDir: rest[0] || '.', json: !!flags.json, resolved });
      case 'site':
        if (flags.out === '') {
          usage('wisehub site [--out <dizin>]');
          return 1;
        }
        return await siteMod.cmdSite({ out: flags.out || rest[0] || null, resolved });
      case 'serve': {
        const rawPort = flags.port === undefined || flags.port === false ? 4173 : flags.port;
        return await serveMod.cmdServe({ port: rawPort, resolved });
      }
      case 'mcp': {
        const sub = rest[0];
        if (sub === 'list') {
          return await mcpDoctor.cmdMcpList({ resolved, json: !!flags.json });
        }
        if (sub === 'doctor') {
          return await mcpDoctor.cmdMcpDoctor({ resolved, json: !!flags.json });
        }
        if (sub === 'test') {
          if (!rest[1]) {
            usage('wisehub mcp test <name> [--live] [--timeout <ms>] [--json]');
            return 1;
          }
          let timeoutMs = 10000;
          if (flags.timeout !== undefined) {
            if (flags.timeout === false || flags.timeout === '') {
              const bad = flags.timeout === false ? '--timeout' : '--timeout=';
              console.error(messages.t(lang, 'mcp.invalidTimeout', { value: bad }));
              return 1;
            }
            timeoutMs = Number(flags.timeout);
          }
          return await mcpDoctor.cmdMcpTest({
            name: rest[1],
            live: !!flags.live,
            timeoutMs,
            resolved,
            json: !!flags.json,
          });
        }
        usage('wisehub mcp <list|doctor|test> ...');
        return 1;
      }
      case 'hooks': {
        const sub = rest[0];
        if (flags.harness === false || flags.harness === '') {
          usage('wisehub hooks <list|status|install|remove> ...');
          return 1;
        }
        const harnessIds = flags.harness === undefined ? null : String(flags.harness);
        if (sub === 'list') {
          return hooksMod.cmdHooksList({ resolved, json: !!flags.json });
        }
        if (sub === 'status') {
          return hooksMod.cmdHooksStatus({ resolved, harnessIds, json: !!flags.json });
        }
        if (sub === 'install') {
          return hooksMod.cmdHooksInstall({
            names: rest.slice(1), harnessIds, apply: !!flags.apply, resolved, json: !!flags.json,
          });
        }
        if (sub === 'remove') {
          return hooksMod.cmdHooksRemove({
            names: rest.slice(1), harnessIds, apply: !!flags.apply, resolved, json: !!flags.json,
          });
        }
        usage('wisehub hooks <list|status|install|remove> ...');
        return 1;
      }
      case 'security':
        if (rest[0] === 'scan') {
          return await security.cmdSecurityScan({ resolved, strict: !!flags.strict, json: !!flags.json });
        }
        usage('wisehub security scan [--strict] [--json]');
        return 1;
      case 'snapshot': {
        const sub = rest[0];
        if (sub === 'create') {
          return await snapshotMod.cmdSnapshotCreate({ label: rest[1] || null, resolved, json: !!flags.json });
        }
        if (sub === 'list') {
          return await snapshotMod.cmdSnapshotList({ resolved, json: !!flags.json });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub snapshot show <id> [--json]');
            return 1;
          }
          return await snapshotMod.cmdSnapshotShow({ id: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'diff') {
          return await snapshotMod.cmdSnapshotDiff({ id: rest[1] || null, resolved, json: !!flags.json });
        }
        if (sub === 'verify') {
          if (!rest[1]) {
            usage('wisehub snapshot verify <id> [--json]');
            return 1;
          }
          return await snapshotMod.cmdSnapshotVerify({ id: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'restore') {
          if (!rest[1]) {
            usage('wisehub snapshot restore <id> [--apply] [--json]');
            return 1;
          }
          return await snapshotMod.cmdSnapshotRestore({ id: rest[1], apply: !!flags.apply, resolved, json: !!flags.json });
        }
        usage('wisehub snapshot <create|list|show|diff|restore|verify> ...');
        return 1;
      }
      case 'version':
        return await versionMod.cmdVersion({ resolved, json: !!flags.json });
      case 'deps': {
        const sub = rest[0];
        if (sub === 'list') {
          return await depsMod.cmdDepsList({ resolved, json: !!flags.json });
        }
        if (sub === 'check') {
          return await depsMod.cmdDepsCheck({ resolved, strict: !!flags.strict, json: !!flags.json });
        }
        if (sub === 'tree') {
          if (!rest[1]) {
            usage('wisehub deps tree <skill> [--json]');
            return 1;
          }
          return await depsMod.cmdDepsTree({ skill: rest[1], resolved, json: !!flags.json });
        }
        usage('wisehub deps <list|check|tree> ...');
        return 1;
      }
      case 'profile': {
        const sub = rest[0];
        if (sub === 'list') {
          return await profilesMod.cmdProfileList({ resolved, json: !!flags.json });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub profile show <name> [--json]');
            return 1;
          }
          return await profilesMod.cmdProfileShow({ name: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'match') {
          return await profilesMod.cmdProfileMatch({ projectDir: rest[1] || '.', resolved, json: !!flags.json });
        }
        if (sub === 'create') {
          if (!rest[1]) {
            usage('wisehub profile create <name> [dir] [--apply] [--json]');
            return 1;
          }
          return await profilesMod.cmdProfileCreate({
            name: rest[1],
            projectDir: rest[2] || '.',
            apply: !!flags.apply,
            resolved,
            json: !!flags.json,
          });
        }
        usage('wisehub profile <list|show|match|create> ...');
        return 1;
      }
      case 'eval': {
        const minScore = flags['min-score'] === undefined || flags['min-score'] === false ? null : flags['min-score'];
        const model = flags.model === undefined || flags.model === false ? null : String(flags.model);
        return await evalMod.cmdEval({
          skillNames: rest, resolved, json: !!flags.json, minScore, model, scenarios: !!flags.scenarios,
        });
      }
      case 'lock':
        return await versioningMod.cmdLock({ resolved, apply: !!flags.apply, json: !!flags.json });
      case 'outdated':
        return await versioningMod.cmdOutdated({ resolved, json: !!flags.json, upstream: !!flags.upstream });
      case 'env': {
        const sub = rest[0];
        if (sub === 'snapshot') {
          return await envMod.cmdEnvSnapshot({ resolved, json: !!flags.json, out: flags.out || null });
        }
        if (sub === 'compare') {
          if (!rest[1]) {
            usage('wisehub env compare <file> [<file2>] [--json]');
            return 1;
          }
          return await envMod.cmdEnvCompare({
            fileA: rest[1],
            fileB: rest[2] || null,
            resolved,
            json: !!flags.json,
          });
        }
        usage('wisehub env <snapshot|compare> ...');
        return 1;
      }
      case 'project': {
        const sub = rest[0];
        if (sub === 'detect') {
          return await projectMod.cmdProjectDetect({ projectDir: rest[1] || '.', resolved, json: !!flags.json });
        }
        if (sub === 'apply') {
          if (!rest[1]) {
            usage('wisehub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]');
            return 1;
          }
          return await projectMod.cmdProjectApply({
            profileName: rest[1],
            projectDir: rest[2] || '.',
            apply: !!flags.apply,
            install: !!flags.install,
            locked: !!flags.locked,
            resolved,
            json: !!flags.json,
          });
        }
        if (sub === 'report') {
          return await projectMod.cmdProjectReport({ projectDir: rest[1] || '.', resolved, json: !!flags.json });
        }
        usage('wisehub project <detect|apply|report> ...');
        return 1;
      }
      case 'registry': {
        const sub = rest[0];
        if (sub === 'index') {
          return await registryMod.cmdRegistryIndex({ resolved, json: !!flags.json });
        }
        if (sub === 'serve') {
          const rawPort = flags.port === undefined || flags.port === false ? 4180 : flags.port;
          return await registryMod.cmdRegistryServe({
            port: rawPort,
            bind: flags.bind === undefined ? '127.0.0.1' : flags.bind,
            resolved,
            trustedProxy: !!flags['trusted-proxy'],
            trustedProxies: flags['trusted-proxies'],
            rolesFile: flags['roles-file'] === undefined ? null : flags['roles-file'],
            jwksFile: flags['jwks-file'] === undefined ? null : flags['jwks-file'],
            jwtIssuer: flags['jwt-issuer'] === undefined ? null : flags['jwt-issuer'],
            jwtAudience: flags['jwt-audience'] === undefined ? null : flags['jwt-audience'],
            rateLimit: flags['rate-limit'],
          });
        }
        if (sub === 'audit') {
          return await registryMod.cmdRegistryAudit({
            resolved,
            limit: flags.limit === undefined ? undefined : flags.limit,
            json: !!flags.json,
          });
        }
        if (sub === 'gate') {
          const minScore = flags['min-score'] === undefined ? null : flags['min-score'];
          return await registryGateMod.cmdRegistryGate({
            resolved,
            strict: !!flags.strict,
            minScore,
            json: !!flags.json,
          });
        }
        if (sub === 'history') {
          if (!rest[1]) {
            usage('wisehub registry history <item> [--limit <n>] [--json]');
            return 1;
          }
          return await historyMod.cmdRegistryHistory({
            item: rest[1],
            limit: flags.limit === undefined ? undefined : flags.limit,
            resolved,
            json: !!flags.json,
            defaultGitImpl: git.defaultGitImpl,
          });
        }
        if (sub === 'keygen') {
          return await signingMod.cmdRegistryKeygen({ resolved, json: !!flags.json });
        }
        if (sub === 'sign') {
          return await signingMod.cmdRegistrySign({ apply: !!flags.apply, resolved, json: !!flags.json });
        }
        if (sub === 'trust-key') {
          if (!rest[1]) {
            usage('wisehub registry trust-key <file> [--apply] [--json]');
            return 1;
          }
          return await signingMod.cmdRegistryTrustKey({
            file: rest[1],
            apply: !!flags.apply,
            resolved,
            json: !!flags.json,
          });
        }
        if (sub === 'verify-signature') {
          if (flags.key === false || flags.key === '') {
            usage('wisehub registry verify-signature [--key <file>] [--json]');
            return 1;
          }
          return await signingMod.cmdRegistryVerifySignature({
            resolved,
            keyFile: typeof flags.key === 'string' && flags.key ? flags.key : null,
            json: !!flags.json,
          });
        }
        if (sub === 'stats') {
          return await statsMod.cmdRegistryStats({ resolved, json: !!flags.json });
        }
        if (sub === 'submit') {
          if (!rest[1]) {
            usage('wisehub registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]');
            return 1;
          }
          return await registryQueueMod.cmdRegistrySubmit({
            file: rest[1],
            type: flags.type === undefined ? null : flags.type,
            note: flags.note === undefined ? null : flags.note,
            by: flags.by === undefined ? null : flags.by,
            apply: !!flags.apply,
            resolved,
            json: !!flags.json,
          });
        }
        if (sub === 'queue') {
          const qsub = rest[1];
          if (qsub === 'list') {
            return await registryQueueMod.cmdRegistryQueueList({
              status: flags.status === undefined ? null : flags.status,
              limit: flags.limit === undefined ? undefined : flags.limit,
              resolved,
              json: !!flags.json,
            });
          }
          if (qsub === 'show') {
            if (!rest[2]) {
              usage('wisehub registry queue show <id> [--json]');
              return 1;
            }
            return await registryQueueMod.cmdRegistryQueueShow({
              id: rest[2],
              resolved,
              json: !!flags.json,
            });
          }
          if (qsub === 'approve') {
            if (!rest[2]) {
              usage('wisehub registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]');
              return 1;
            }
            return await registryQueueMod.cmdRegistryQueueApprove({
              id: rest[2],
              by: flags.by === undefined ? null : flags.by,
              reason: flags.reason === undefined ? null : flags.reason,
              apply: !!flags.apply,
              resolved,
              json: !!flags.json,
            });
          }
          if (qsub === 'reject') {
            if (!rest[2]) {
              usage('wisehub registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]');
              return 1;
            }
            return await registryQueueMod.cmdRegistryQueueReject({
              id: rest[2],
              by: flags.by === undefined ? null : flags.by,
              reason: flags.reason === undefined ? null : flags.reason,
              apply: !!flags.apply,
              resolved,
              json: !!flags.json,
            });
          }
          usage('wisehub registry queue <list|show|approve|reject> ...');
          return 1;
        }
        usage('wisehub registry <index|serve|audit|gate|submit|queue|history|keygen|sign|trust-key|verify-signature|stats> ...');
        return 1;
      }
      default:
        return 1;
    }
  } catch (e) {
    if (e && (e.code === 'ECONFIG' || e.code === 'EINVALID')) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

function recordCliUsage(cmd, status) {
  try {
    const resolved = config.resolveConfig();
    if (!statsMod.statsEnabled(resolved)) return;
    const name = typeof cmd === 'string' && /^[a-z][a-z0-9-]*$/i.test(cmd) ? cmd.toLowerCase() : 'help';
    statsMod.recordUse({ resolved, command: name, status });
  } catch { /* stats are best-effort and opt-in */ }
}

async function main(argv = []) {
  const cmd = argv[0];
  try {
    const code = await runCli(argv);
    recordCliUsage(cmd, code === 0 ? 'ok' : 'error');
    return code;
  } catch (e) {
    recordCliUsage(cmd, 'error');
    throw e;
  }
}

module.exports = {
  // Geriye uyumlu sabitler
  HOME, P, AGENTS, PROTECTED,
  // Sync modülü
  scanDir: sync.scanDir, dirHash: sync.dirHash, isEmptyDir: sync.isEmptyDir,
  makeLink: sync.makeLink, isLinkTarget: sync.isLinkTarget, planSync: sync.planSync,
  executePlan: sync.executePlan, readLock: sync.readLock, defaultBackupDir: sync.defaultBackupDir,
  collectState: sync.collectState, cmdReport: sync.cmdReport, cmdSync: sync.cmdSync,
  // Updates modülü
  repoFromUrl: updates.repoFromUrl, checkUpstream: updates.checkUpstream,
  checkCatalogUpstream: updates.checkCatalogUpstream, compareReleaseVersions: updates.compareReleaseVersions,
  parseVersionMarker: updates.parseVersionMarker,
  shellSplit: updates.shellSplit,
  checkUpdate: updates.checkUpdate, cmdCheck: updates.cmdCheck, cmdApply: updates.cmdApply,
  cmdCollectionUpdate: collectionUpdate.cmdCollectionUpdate,
  planCollectionUpdate: collectionUpdate.planCollectionUpdate,
  parseCollectionArchive: collectionUpdate.parseTarGz,
  // Transfer modülü
  cmdExportHub: transfer.cmdExportHub, cmdImportHub: transfer.cmdImportHub,
  // Config modülü
  expandHome: config.expandHome, loadJsonFile: config.loadJsonFile,
  configPaths: config.configPaths, mergeConfig: config.mergeConfig,
  resolveConfig: config.resolveConfig, legacyResolved: config.legacyResolved,
  isLegacyHubRoot: config.isLegacyHubRoot, legacyPaths: config.legacyPaths,
  LEGACY_PROTECTED: config.LEGACY_PROTECTED, LEGACY_UPDATES: config.LEGACY_UPDATES,
  // Harness modülü
  BUILTIN_HARNESSES: harnesses.BUILTIN_HARNESSES,
  resolveHarnesses: harnesses.resolveHarnesses,
  harnessAgents: harnesses.harnessAgents,
  // Git modülü
  defaultGitImpl: git.defaultGitImpl, gitClone: git.gitClone, gitPull: git.gitPull,
  cmdHubPull: git.cmdHubPull,
  // Init modülü
  buildInitConfig: initMod.buildInitConfig, buildHarnessOverrides: initMod.buildHarnessOverrides,
  cmdInit: initMod.cmdInit, cmdHarnesses: initMod.cmdHarnesses, cmdConfig: initMod.cmdConfig,
  // Setup modülü
  isValidName: setups.isValidName, normalizeTags: setups.normalizeTags,
  validateSetup: setups.validateSetup, readSetupFile: setups.readSetupFile,
  parseQualifiedName: setups.parseQualifiedName, sourceCacheDir: setups.sourceCacheDir,
  refreshSources: setups.refreshSources, loadCatalog: setups.loadCatalog,
  findCatalogEntry: setups.findCatalogEntry, cmdSetupList: setups.cmdSetupList,
  cmdSetupPublish: setups.cmdSetupPublish,
  // Agent modülü
  parseAgentMarkdown: agents.parseAgentMarkdown, validateAgentFile: agents.validateAgentFile,
  normalizeNewlines: agents.normalizeNewlines, sameText: agents.sameText,
  renderCodexAgent: agents.renderCodexAgent, agentFileForHarness: agents.agentFileForHarness,
  // MCP modülü
  SERVER_FIELDS: mcp.SERVER_FIELDS, stripMcpDef: mcp.stripMcpDef,
  expandMcpEnv: mcp.expandMcpEnv, mergeMcpServer: mcp.mergeMcpServer,
  readMcpConfig: mcp.readMcpConfig,
  // TOML modülü (Codex MCP)
  formatTomlString: toml.formatTomlString, formatTomlKey: toml.formatTomlKey,
  formatTomlTablePath: toml.formatTomlTablePath, serializeTomlValue: toml.serializeTomlValue,
  toTomlMcpServer: toml.toTomlMcpServer, parseTomlMcpServers: toml.parseTomlMcpServers,
  readTomlMcpConfig: toml.readTomlMcpConfig, mergeTomlMcpServer: toml.mergeTomlMcpServer,
  // Hooks modülü
  HOOKS_STATE_VERSION: hooksMod.HOOKS_STATE_VERSION,
  HOOK_EVENTS: hooksMod.HOOK_EVENTS,
  MANAGED_HARNESS_IDS: hooksMod.MANAGED_HARNESS_IDS,
  validateHookDefinition: hooksMod.validateHookDefinition,
  collectHookDefinitions: hooksMod.collectHookDefinitions,
  buildHooksPlan: hooksMod.buildHooksPlan,
  applyHooksPlan: hooksMod.applyHooksPlan,
  cmdHooksList: hooksMod.cmdHooksList,
  cmdHooksStatus: hooksMod.cmdHooksStatus,
  cmdHooksInstall: hooksMod.cmdHooksInstall,
  cmdHooksRemove: hooksMod.cmdHooksRemove,
  // Setup install modülü
  FAILURE_KINDS: setupInstall.FAILURE_KINDS, loadSetupPlan: setupInstall.loadSetupPlan,
  buildInstallPlan: setupInstall.buildInstallPlan, applyInstallPlan: setupInstall.applyInstallPlan,
  cmdSetupShow: setupInstall.cmdSetupShow, cmdSetupInstall: setupInstall.cmdSetupInstall,
  // Scan modülü
  TAG_VOCABULARY: scan.TAG_VOCABULARY, detectProjectTags: scan.detectProjectTags,
  buildRecommendations: scan.buildRecommendations, cmdScan: scan.cmdScan,
  // Site modülü
  collectCatalogData: siteMod.collectCatalogData, renderSiteHtml: siteMod.renderSiteHtml,
  escapeHtml: siteMod.escapeHtml, cmdSite: siteMod.cmdSite,
  // Serve modülü
  createCatalogServer: serveMod.createCatalogServer, parsePort: serveMod.parsePort,
  cmdServe: serveMod.cmdServe,
  // Doctor modülü
  parseSkillFrontmatter: doctorMod.parseSkillFrontmatter, runDoctor: doctorMod.runDoctor,
  cmdDoctor: doctorMod.cmdDoctor,
  // MCP Doctor modülü
  resolveExecutable: mcpDoctor.resolveExecutable, redactUrl: mcpDoctor.redactUrl,
  isValidHttpUrl: mcpDoctor.isValidHttpUrl, runMcpDoctor: mcpDoctor.runMcpDoctor,
  cmdMcpList: mcpDoctor.cmdMcpList, cmdMcpDoctor: mcpDoctor.cmdMcpDoctor,
  cmdMcpTest: mcpDoctor.cmdMcpTest,
  probeMcpServer: mcpProbe.probeMcpServer,
  // Security modülü
  SECURITY_PATTERNS: security.SECURITY_PATTERNS,
  scanSecurity: security.scanSecurity, cmdSecurityScan: security.cmdSecurityScan,
  // Snapshot modülü
  SNAPSHOT_VERSION: snapshotMod.SNAPSHOT_VERSION,
  SNAPSHOT_ROOTS: snapshotMod.SNAPSHOT_ROOTS,
  SNAPSHOT_ROOT_FILES: snapshotMod.SNAPSHOT_ROOT_FILES,
  isValidSnapshotId: snapshotMod.isValidSnapshotId,
  validateSnapshotLabel: snapshotMod.validateSnapshotLabel,
  collectHubFiles: snapshotMod.collectHubFiles,
  createSnapshot: snapshotMod.createSnapshot,
  listSnapshots: snapshotMod.listSnapshots,
  diffSnapshot: snapshotMod.diffSnapshot,
  verifySnapshot: snapshotMod.verifySnapshot,
  restoreSnapshot: snapshotMod.restoreSnapshot,
  cmdSnapshotCreate: snapshotMod.cmdSnapshotCreate,
  cmdSnapshotList: snapshotMod.cmdSnapshotList,
  cmdSnapshotShow: snapshotMod.cmdSnapshotShow,
  cmdSnapshotDiff: snapshotMod.cmdSnapshotDiff,
  cmdSnapshotVerify: snapshotMod.cmdSnapshotVerify,
  cmdSnapshotRestore: snapshotMod.cmdSnapshotRestore,
  // Deps modülü
  DEPS_FILE: depsMod.DEPS_FILE,
  DEPS_VERSION: depsMod.DEPS_VERSION,
  validateDeps: depsMod.validateDeps,
  collectDeps: depsMod.collectDeps,
  checkDeps: depsMod.checkDeps,
  depsTree: depsMod.depsTree,
  cmdDepsList: depsMod.cmdDepsList,
  cmdDepsCheck: depsMod.cmdDepsCheck,
  cmdDepsTree: depsMod.cmdDepsTree,
  // Version modülü
  parseSemver: versionMod.parseSemver,
  compareSemver: versionMod.compareSemver,
  getVersionInfo: versionMod.getVersionInfo,
  cmdVersion: versionMod.cmdVersion,
  // Profiles modülü
  PROFILE_VERSION: profilesMod.PROFILE_VERSION,
  PROFILE_FIELDS: profilesMod.PROFILE_FIELDS,
  validateProfile: profilesMod.validateProfile,
  collectProfiles: profilesMod.collectProfiles,
  missingReferences: profilesMod.missingReferences,
  matchProfiles: profilesMod.matchProfiles,
  cmdProfileList: profilesMod.cmdProfileList,
  cmdProfileShow: profilesMod.cmdProfileShow,
  cmdProfileMatch: profilesMod.cmdProfileMatch,
  cmdProfileCreate: profilesMod.cmdProfileCreate,
  // Eval modülü
  MAX_EVAL_BYTES: evalMod.MAX_EVAL_BYTES,
  SCENARIO_FILE: evalMod.SCENARIO_FILE,
  EVAL_CHECKS: evalMod.CHECKS,
  evaluateSkills: evalMod.evaluateSkills,
  gradeFor: evalMod.gradeFor,
  parseMinScore: evalMod.parseMinScore,
  callChatCompletion: evalMod.callChatCompletion,
  validateScenarios: evalMod.validateScenarios,
  readScenariosFile: evalMod.readScenariosFile,
  runScenarioWithModel: evalMod.runScenarioWithModel,
  evaluateSkillScenarios: evalMod.evaluateSkillScenarios,
  normalizeModels: evalMod.normalizeModels,
  cmdEval: evalMod.cmdEval,
  // Registry modülü
  REGISTRY_SCHEMA_VERSION: registryMod.REGISTRY_SCHEMA_VERSION,
  REGISTRY_ITEM_TYPES: registryMod.ITEM_TYPES,
  buildRegistry: registryMod.buildRegistry,
  createRegistryServer: registryMod.createRegistryServer,
  cmdRegistryIndex: registryMod.cmdRegistryIndex,
  cmdRegistryServe: registryMod.cmdRegistryServe,
  cmdRegistryAudit: registryMod.cmdRegistryAudit,
  // Registry auth (trusted proxy / JWKS / roles)
  ROLES: registryAuthMod.ROLES,
  DEFAULT_ROLES: registryAuthMod.DEFAULT_ROLES,
  DEFAULT_TRUSTED_PROXIES: registryAuthMod.DEFAULT_TRUSTED_PROXIES,
  parseIp: registryAuthMod.parseIp,
  parseCidr: registryAuthMod.parseCidr,
  parseTrustedProxies: registryAuthMod.parseTrustedProxies,
  ipInCidr: registryAuthMod.ipInCidr,
  isTrustedProxyAddress: registryAuthMod.isTrustedProxyAddress,
  isLoopbackAddress: registryAuthMod.isLoopbackAddress,
  validateRolesConfig: registryAuthMod.validateRolesConfig,
  loadRolesFile: registryAuthMod.loadRolesFile,
  resolveRole: registryAuthMod.resolveRole,
  roleCapabilities: registryAuthMod.roleCapabilities,
  hasCapability: registryAuthMod.hasCapability,
  validateJwks: registryAuthMod.validateJwks,
  loadJwksFile: registryAuthMod.loadJwksFile,
  verifyJwt: registryAuthMod.verifyJwt,
  authenticateRequest: registryAuthMod.authenticateRequest,
  // Catalog metadata + trust badges + audit helpers
  CATALOG_META_VERSION: catalogMetaMod.CATALOG_META_VERSION,
  CATALOG_META_FILE: catalogMetaMod.CATALOG_META_FILE,
  CATALOG_STATUSES: catalogMetaMod.CATALOG_STATUSES,
  DEFAULT_CATALOG_STATUS: catalogMetaMod.DEFAULT_STATUS,
  validateCatalogMetadata: catalogMetaMod.validateCatalogMetadata,
  loadCatalogMetadata: catalogMetaMod.loadCatalogMetadata,
  buildCatalog: catalogMod.buildCatalog,
  searchCatalog: catalogMod.searchCatalog,
  normalizeSearchParams: catalogMod.normalizeSearchParams,
  parseAuditLimit: auditMod.parseAuditLimit,
  appendAuditEntry: auditMod.appendAuditEntry,
  readAuditLog: auditMod.readAuditLog,
  // Registry submissions + approval queue + CI gate
  MAX_SUBMISSION_BYTES: submissionsMod.MAX_SUBMISSION_BYTES,
  validateSubmission: submissionsMod.validateSubmission,
  scanSubmission: submissionsMod.scanSubmission,
  inspectSubmissionTarget: submissionsMod.inspectSubmissionTarget,
  writeSubmissionToHub: submissionsMod.writeSubmissionToHub,
  readSubmissionJsonFile: submissionsMod.readSubmissionJsonFile,
  QUEUE_VERSION: registryQueueMod.QUEUE_VERSION,
  QUEUE_STATUSES: registryQueueMod.QUEUE_STATUSES,
  MAX_QUEUE_ENTRIES: registryQueueMod.MAX_QUEUE_ENTRIES,
  MAX_QUEUE_BYTES: registryQueueMod.MAX_QUEUE_BYTES,
  validateQueueData: registryQueueMod.validateQueueData,
  loadQueue: registryQueueMod.loadQueue,
  parseQueueLimit: registryQueueMod.parseQueueLimit,
  decideQueueSubmission: registryQueueMod.decideQueueSubmission,
  submitQueuePayload: registryQueueMod.submitQueuePayload,
  summarizeSubmission: registryQueueMod.summarizeSubmission,
  isValidSubmissionId: registryQueueMod.isValidSubmissionId,
  cmdRegistrySubmit: registryQueueMod.cmdRegistrySubmit,
  cmdRegistryQueueList: registryQueueMod.cmdRegistryQueueList,
  cmdRegistryQueueShow: registryQueueMod.cmdRegistryQueueShow,
  cmdRegistryQueueApprove: registryQueueMod.cmdRegistryQueueApprove,
  cmdRegistryQueueReject: registryQueueMod.cmdRegistryQueueReject,
  runRegistryGate: registryGateMod.runRegistryGate,
  cmdRegistryGate: registryGateMod.cmdRegistryGate,
  // Registry history + signing + opt-in stats
  HISTORY_LIMIT_DEFAULT: historyMod.HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX: historyMod.HISTORY_LIMIT_MAX,
  parseHistoryLimit: historyMod.parseHistoryLimit,
  parseGitLog: historyMod.parseGitLog,
  resolveItemRef: historyMod.resolveItemRef,
  getItemHistory: historyMod.getItemHistory,
  cmdRegistryHistory: historyMod.cmdRegistryHistory,
  SIGNATURE_VERSION: signingMod.SIGNATURE_VERSION,
  SIGNATURE_ALGORITHM: signingMod.SIGNATURE_ALGORITHM,
  SIGNATURES_FILE: signingMod.SIGNATURES_FILE,
  SIGNATURE_NAMES: signingMod.SIGNATURE_NAMES,
  buildCatalogSummary: signingMod.buildCatalogSummary,
  catalogSummaryDigest: signingMod.catalogSummaryDigest,
  parsePublicKey: signingMod.parsePublicKey,
  loadTrustedKeys: signingMod.loadTrustedKeys,
  saveTrustedKeys: signingMod.saveTrustedKeys,
  generateSigningKey: signingMod.generateSigningKey,
  loadSigningPrivateKey: signingMod.loadSigningPrivateKey,
  validateEnvelope: signingMod.validateEnvelope,
  readSignaturesFile: signingMod.readSignaturesFile,
  signHubArtifacts: signingMod.signHubArtifacts,
  verifyHubSignatures: signingMod.verifyHubSignatures,
  cmdRegistryKeygen: signingMod.cmdRegistryKeygen,
  cmdRegistryTrustKey: signingMod.cmdRegistryTrustKey,
  cmdRegistrySign: signingMod.cmdRegistrySign,
  cmdRegistryVerifySignature: signingMod.cmdRegistryVerifySignature,
  STATS_EVENT_VERSION: statsMod.STATS_EVENT_VERSION,
  statsEnabled: statsMod.statsEnabled,
  statsFilePath: statsMod.statsFilePath,
  recordUse: statsMod.recordUse,
  recordInstall: statsMod.recordInstall,
  readStats: statsMod.readStats,
  aggregateStats: statsMod.aggregateStats,
  cmdRegistryStats: statsMod.cmdRegistryStats,
  loadManifest: snapshotMod.loadManifest,
  // Versioning modülü
  HUB_LOCK_VERSION: versioningMod.HUB_LOCK_VERSION,
  parseRangeTokens: versioningMod.parseRangeTokens,
  isValidRange: versioningMod.isValidRange,
  satisfiesRange: versioningMod.satisfiesRange,
  readSkillVersion: versioningMod.readSkillVersion,
  readSkillVersionFromDir: versioningMod.readSkillVersionFromDir,
  skillFingerprint: versioningMod.skillFingerprint,
  fingerprintSkillDir: versioningMod.fingerprintSkillDir,
  diffLockSkills: versioningMod.diffLockSkills,
  collectUpstreamOutdated: versioningMod.collectUpstreamOutdated,
  buildLock: versioningMod.buildLock,
  readHubLock: versioningMod.readHubLock,
  computeOutdated: versioningMod.computeOutdated,
  cmdLock: versioningMod.cmdLock,
  cmdOutdated: versioningMod.cmdOutdated,
  // Env modülü
  ENV_SNAPSHOT_VERSION: envMod.ENV_SNAPSHOT_VERSION,
  collectEnvSnapshot: envMod.collectEnvSnapshot,
  diffEnvSnapshots: envMod.diffEnvSnapshots,
  cmdEnvSnapshot: envMod.cmdEnvSnapshot,
  cmdEnvCompare: envMod.cmdEnvCompare,
  // Project modülü
  PROJECT_PROFILE_VERSION: projectMod.PROJECT_PROFILE_VERSION,
  validateProjectProfile: projectMod.validateProjectProfile,
  readProjectProfile: projectMod.readProjectProfile,
  cmdProjectDetect: projectMod.cmdProjectDetect,
  cmdProjectApply: projectMod.cmdProjectApply,
  cmdProjectReport: projectMod.cmdProjectReport,
  // Eval model
  extractModelJson: evalMod.extractModelJson,
  reviewSkillWithModel: evalMod.reviewSkillWithModel,
  // Mesajlar
  MESSAGES: messages.MESSAGES, t: messages.t,
  // CLI
  parseCliArgs, HELP, HELP_EN, HELP_TR, main, runCli,
};

if (require.main === module) {
  main(process.argv.slice(2))
    .then(code => { process.exitCode = code ?? 0; })
    .catch(e => {
      console.error(e && e.message ? e.message : String(e));
      process.exitCode = 1;
    });
}
