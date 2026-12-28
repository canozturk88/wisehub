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
const setupUninstall = require('./src/setup-uninstall.js');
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
const mcpRemove = require('./src/mcp-remove.js');
const mcpExport = require('./src/mcp-export.js');
const backupMod = require('./src/backup.js');
const machineMod = require('./src/machine.js');
const machineRepo = require('./src/machine-repo.js');
const machineExtras = require('./src/machine-extras.js');
const usageMod = require('./src/usage.js');
const skillSets = require('./src/skill-sets.js');
const skillInstall = require('./src/skill-install.js');
const fingerprintMod = require('./src/fingerprint.js');
const registryCacheMod = require('./src/registry-cache.js');
const safeWrite = require('./src/safe-write.js');
const redact = require('./src/redact.js');
const contextMod = require('./src/context.js');
const marketplaceMod = require('./src/marketplace.js');
const messages = require('./src/messages.js');
const cliSpec = require('./src/cli-spec.js');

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

// Değer/boolean bayrak kümeleri src/cli-spec.js'ten türer (komut başına allow-list'in kümelere uygulanmış hali).
const VALUE_FLAGS = cliSpec.ALL_VALUE_FLAGS;
const BOOLEAN_FLAGS = cliSpec.ALL_BOOLEAN_FLAGS;

/**
 * Komut sonrası argümanları ayrıştırır.
 * - Değer bayrakları (`--k v` / `--k=v`) string kalır; değer yoksa `false` (geriye uyumlu sözleşme).
 * - Boolean bayraklar `--k` → true; `--k=true|false|1|0|yes|no|on|off` → gerçek boolean.
 *   Boolean bayrakta başka bir `=` değeri `errors`'a düşer (komut çalıştırılmaz, çıkış 2).
 * - Bilinmeyen anahtarlar geriye uyumlu olarak `true` (veya `=` değerleri string) kalır;
 *   komut allow-list'ine göre reddedilmesi runCli'de yapılır.
 * @param {string[]} args
 * @returns {{ flags: Record<string, string|boolean>, rest: string[], errors: Array<{ kind: string, flag: string, value: string }> }}
 */
function parseCliArgs(args = []) {
  const flags = {};
  const rest = [];
  const errors = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a === 'string' && a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        const key = a.slice(2, eq);
        const value = a.slice(eq + 1);
        if (VALUE_FLAGS.has(key)) {
          flags[key] = value;
        } else if (BOOLEAN_FLAGS.has(key)) {
          const parsed = cliSpec.parseBoolLiteral(value);
          if (parsed === null) errors.push({ kind: 'invalid-boolean', flag: key, value });
          flags[key] = parsed === null ? value : parsed;
        } else {
          flags[key] = value;
        }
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
  return { flags, rest, errors };
}

// Yardım metni src/cli-spec.js'teki komut belirtiminden üretilir (başlık "wisehub (aliases: wsh, legacy wise-skill-hub) — …"
// ve dipnot da orada; gövde bayt bayt eski metinle aynı).
const HELP_EN = cliSpec.helpText('en');
const HELP_TR = cliSpec.helpText('tr');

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

// Çıkış kodları: 0 başarı/önizleme, 1 komut çalıştı ve sorun buldu, 2 kullanım hatası (hiçbir şey çalıştırılmadı).
const EXIT_CODES = Object.freeze({ OK: 0, FAILED: 1, USAGE: 2 });

// Bilinen üst düzey komutlar (init dahil) cli-spec'ten türer; switch'teki case'lerle aynı kaynak.
const RESOLVED_COMMANDS = cliSpec.COMMAND_NAMES;

// `--version` yalnız package.json okur; config/hub'a dokunmaz, minCliVersion kontrolü yapmaz.
function cliVersion() {
  const read = config.loadJsonFile(path.join(__dirname, 'package.json'));
  const v = read.exists && !read.error && read.value && typeof read.value.version === 'string' ? read.value.version : '';
  return v || '0.0.0';
}

// Beklenmeyen exception raporu: --verbose ile stack trace, aksi halde mesaj + ipucu (çıkış kodu 1 korunur).
function formatFatalError(e, { verbose = false, lang = 'en' } = {}) {
  const message = e && e.message ? e.message : String(e);
  if (verbose) return [e && typeof e.stack === 'string' && e.stack ? e.stack : message];
  return [message, cliSpec.text(lang, 'usage.fatalHint')];
}

async function runCli(argv = []) {
  const cmd = argv[0];
  const { flags, rest, errors } = parseCliArgs(argv.slice(1));

  try {
    if (cmd === undefined || cmd === 'help' || cmd === '-h' || cmd === '--help') {
      const helpLang = uiLang();
      console.log(helpLang === 'tr' ? HELP_TR : HELP_EN);
      return EXIT_CODES.OK;
    }

    // `--version` / `-v`: yalnız CLI sürümü; hub/config okunmaz.
    if (cmd === '--version' || cmd === '-v') {
      console.log(`wisehub ${cliVersion()}`);
      return EXIT_CODES.OK;
    }

    const known = RESOLVED_COMMANDS.has(cmd);
    const unknownCommand = () => {
      const ulang = uiLang();
      console.error(`${messages.t(ulang, 'cli.unknownCommand', { cmd })}\n\n${ulang === 'tr' ? HELP_TR : HELP_EN}`);
      return EXIT_CODES.USAGE;
    };

    // Güvenlik: komut/alt komut sonrası --help veya -h → o komutun odaklı yardımı; HİÇBİR ŞEY çalıştırılmaz.
    if (flags.help === true || rest.includes('-h')) {
      if (!known) return unknownCommand();
      const helpLang = uiLang();
      for (const line of cliSpec.focusedHelp(cmd, rest, helpLang)) console.log(line);
      return EXIT_CODES.OK;
    }

    // Kullanım hataları (bilinmeyen bayrak, boolean bayrakta geçersiz değer): çıkış 2, hiçbir şey çalıştırılmaz.
    const usageErrors = cliSpec.collectUsageErrors({ cmd, rest, flags, parseErrors: errors });
    if (usageErrors.length) {
      const ulang = uiLang();
      for (const err of usageErrors) console.error(cliSpec.formatError(ulang, err));
      return EXIT_CODES.USAGE;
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
        dryRun: !!flags['dry-run'],
        json: !!flags.json,
      });
    }

    if (!known) return unknownCommand();

    const resolved = config.resolveConfig();
    const lang = resolved.config.lang || 'en';
    const usage = (u) => console.error(messages.t(lang, 'cli.usage', { usage: u }));

    switch (cmd) {
      case 'report':
        return await sync.cmdReport({ mdPath: flags.md || rest[0] || null, json: !!flags.json, resolved });
      case 'usage':
        if (flags.harness === false || flags.harness === '') {
          usage('wisehub usage [--since <days>] [--harness <id>] [--json]');
          return EXIT_CODES.USAGE;
        }
        // Geçersiz --since değerini komut doğrular (yerelleştirilmiş mesaj, çıkış 2).
        return await usageMod.cmdUsage({
          resolved,
          sinceDays: flags.since === undefined ? 30 : flags.since,
          harnesses: flags.harness,
          json: !!flags.json,
        });
      case 'doctor':
        return await doctorMod.cmdDoctor({ resolved, strict: !!flags.strict, spec: !!flags.spec, json: !!flags.json });
      case 'sync':
        if (flags.set === false || flags.set === '') {
          usage('wisehub sync [--dry-run] [--json] [--verbose] [--set <name>|none] [--save] [--adopt <harness>/<name>] [--prune-redundant] [--apply]');
          return EXIT_CODES.USAGE;
        }
        return await sync.cmdSync({
          dryRun: !!flags['dry-run'],
          apply: flags.apply === undefined ? undefined : !!flags.apply,
          json: !!flags.json,
          verbose: !!flags.verbose,
          adopt: typeof flags.adopt === 'string' ? flags.adopt : null,
          setName: flags.set === undefined ? undefined : String(flags.set),
          save: !!flags.save,
          pruneRedundant: !!flags['prune-redundant'],
          resolved,
        });
      case 'check':
        if (flags['if-stale'] === false || flags['if-stale'] === '') {
          usage('wisehub check [--json] [--strict] [--hook] [--if-stale <hours>]');
          return EXIT_CODES.USAGE;
        }
        return await updates.cmdCheck({
          resolved,
          json: !!flags.json,
          strict: !!flags.strict,
          hook: !!flags.hook,
          ifStale: flags['if-stale'] !== undefined ? flags['if-stale'] : null,
        });
      case 'collection': {
        // Çok biçimli grup kullanımı (update <name> | update --all | update --restore | add <owner/repo>); tek satırlık sarmalayıcı.
        const collectionUsage = 'wisehub collection update <name> [--apply] [--json] [--add-new] [--accept-moved-tag] | '
          + 'wisehub collection update --all [--apply] [--add-new] [--fail-fast] [--json] | '
          + 'wisehub collection update --restore [--backup-dir <dir>] [--apply] [--json] | '
          + 'wisehub collection add <owner/repo> [--name <collection>] [--path <prefix>] [--apply] [--json]';
        if (rest[0] === 'update') {
          const all = !!flags.all;
          const restore = !!flags.restore;
          if (!rest[1] && !all && !restore) {
            usage(collectionUsage);
            return EXIT_CODES.USAGE;
          }
          return await collectionUpdate.cmdCollectionUpdate({
            resolved,
            name: rest[1] || undefined,
            apply: !!flags.apply,
            json: !!flags.json,
            all,
            addNew: !!flags['add-new'],
            failFast: !!flags['fail-fast'],
            acceptMovedTag: !!flags['accept-moved-tag'],
            restore,
            backupDir: typeof flags['backup-dir'] === 'string' ? flags['backup-dir'] : null,
          });
        }
        if (rest[0] === 'add') {
          if (!rest[1]) {
            usage('wisehub collection add <owner/repo> [--name <collection>] [--path <prefix>] [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return await collectionUpdate.cmdCollectionAdd({
            resolved,
            repo: rest[1],
            name: typeof flags.name === 'string' ? flags.name : null,
            pathPrefix: typeof flags.path === 'string' ? flags.path : null,
            apply: !!flags.apply,
            json: !!flags.json,
          });
        }
        usage(collectionUsage);
        return EXIT_CODES.USAGE;
      }
      case 'apply':
        return await updates.cmdApply(rest, flags, { resolved, json: !!flags.json });
      case 'export-hub':
        return await transfer.cmdExportHub({
          out: rest[0],
          hubDir: resolved.paths.skillsDir,
          lockFile: resolved.paths.lockFile,
          json: !!flags.json,
          resolved,
        });
      case 'import-hub':
        return await transfer.cmdImportHub(rest[0], {
          apply: !!flags.apply,
          hubDir: resolved.paths.skillsDir,
          lockFile: resolved.paths.lockFile,
          protectedNames: new Set(resolved.config.protected),
          syncImpl: () => sync.cmdSync({ resolved }),
          noVerify: !!flags['no-verify'],
          json: !!flags.json,
          resolved,
        });
      case 'skill-set': {
        const sub = rest[0];
        if (sub === 'list') {
          return await skillSets.cmdSkillSetList({ resolved, json: !!flags.json });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub skill-set show <name> [--json]');
            return EXIT_CODES.USAGE;
          }
          return await skillSets.cmdSkillSetShow({ name: rest[1], resolved, json: !!flags.json });
        }
        usage('wisehub skill-set <list|show> ...');
        return EXIT_CODES.USAGE;
      }
      case 'skill':
        // 1.22: paketle gelen agent skill'i (önizleme varsayılanı; --apply yazar + sync).
        if (rest[0] === 'install') {
          return skillInstall.cmdSkillInstall({ resolved, apply: !!flags.apply, json: !!flags.json });
        }
        usage('wisehub skill install [--apply] [--json]');
        return EXIT_CODES.USAGE;
      case 'marketplace':
        // Çıplak/boş --format / --out → kullanım hatası (çıkış 2); biçim/out doğrulaması komut içinde (çıkış 1).
        if (flags.format === false || flags.format === '' || flags.out === false || flags.out === '') {
          usage('wisehub marketplace [--format claude|codex|agent-plugins|all] [--out <dir>] [--apply] [--json]');
          return EXIT_CODES.USAGE;
        }
        return await marketplaceMod.cmdMarketplace({
          resolved,
          formats: flags.format === undefined ? undefined : String(flags.format).split(','),
          out: flags.out === undefined ? null : flags.out,
          apply: !!flags.apply,
          json: !!flags.json,
        });
      case 'harnesses':
        return await initMod.cmdHarnesses({ resolved, json: !!flags.json });
      case 'config':
        return await initMod.cmdConfig({ resolved });
      case 'hub':
        if (rest[0] === 'pull') {
          if (flags.key === false || flags.key === '') {
            usage('wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]');
            return EXIT_CODES.USAGE;
          }
          return await git.cmdHubPull({
            resolved,
            noSync: !!flags['no-sync'],
            verifySignature: !!flags['verify-signature'],
            keyFile: typeof flags.key === 'string' && flags.key ? flags.key : null,
          });
        }
        usage('wisehub hub pull [--no-sync] [--verify-signature] [--key <file>]');
        return EXIT_CODES.USAGE;
      case 'setup': {
        const sub = rest[0];
        if (sub === 'list') {
          return await setups.cmdSetupList({ resolved, refresh: !!flags.refresh, source: flags.source || null });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub setup show <ad>');
            return EXIT_CODES.USAGE;
          }
          return await setupInstall.cmdSetupShow({ name: rest[1], resolved });
        }
        if (sub === 'install') {
          if (!rest[1]) {
            usage('wisehub setup install <ad> [--apply] [--locked]');
            return EXIT_CODES.USAGE;
          }
          return await setupInstall.cmdSetupInstall({
            name: rest[1], apply: !!flags.apply, locked: !!flags.locked, resolved,
          });
        }
        if (sub === 'uninstall') {
          if (!rest[1]) {
            usage('wisehub setup uninstall <name> [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return await setupUninstall.cmdSetupUninstall({
            name: rest[1], apply: !!flags.apply, json: !!flags.json, resolved,
          });
        }
        if (sub === 'publish') {
          if (!rest[1]) {
            usage('wisehub setup publish <file> [--apply]');
            return EXIT_CODES.USAGE;
          }
          // 1.20: varsayılan önizleme; --apply yazar.
          return await setups.cmdSetupPublish({ file: rest[1], apply: !!flags.apply, resolved });
        }
        usage('wisehub setup <list|show|install|uninstall|publish> ...');
        return EXIT_CODES.USAGE;
      }
      case 'scan':
        return await scan.cmdScan({ projectDir: rest[0] || '.', json: !!flags.json, resolved });
      case 'site':
        if (flags.out === '') {
          usage('wisehub site [--out <dizin>]');
          return EXIT_CODES.USAGE;
        }
        return await siteMod.cmdSite({ out: flags.out || rest[0] || null, resolved });
      case 'serve': {
        const rawPort = flags.port === undefined || flags.port === false ? 4173 : flags.port;
        return await serveMod.cmdServe({ port: rawPort, resolved });
      }
      case 'mcp': {
        const sub = rest[0];
        // `--timeout` (test/doctor ortak): çıplak/boş → kullanım hatası (çıkış 2); sayısal doğrulama komut içinde (çıkış 1).
        const timeoutFlag = () => {
          if (flags.timeout === undefined) return 10000;
          if (flags.timeout === false || flags.timeout === '') {
            console.error(messages.t(lang, 'mcp.invalidTimeout', { value: flags.timeout === false ? '--timeout' : '--timeout=' }));
            return null;
          }
          return Number(flags.timeout);
        };
        if (sub === 'list') {
          return await mcpDoctor.cmdMcpList({ resolved, json: !!flags.json });
        }
        if (sub === 'doctor') {
          const timeoutMs = timeoutFlag();
          if (timeoutMs === null) return EXIT_CODES.USAGE;
          return await mcpDoctor.cmdMcpDoctor({ resolved, json: !!flags.json, live: !!flags.live, timeoutMs });
        }
        if (sub === 'remove') {
          if (!rest[1] || flags.harness === false || flags.harness === '') {
            usage('wisehub mcp remove <name> [--harness <id>] [--apply] [--json] [--remove-hub-definition]');
            return EXIT_CODES.USAGE;
          }
          return await mcpRemove.cmdMcpRemove({
            name: rest[1],
            harnessIds: flags.harness === undefined ? null : String(flags.harness),
            apply: !!flags.apply,
            json: !!flags.json,
            resolved,
            removeHubDefinition: !!flags['remove-hub-definition'],
          });
        }
        if (sub === 'export') {
          // 1.21: bu makinedeki harness config'lerinden secretsız mcp/<ad>.json tanımları (varsayılan önizleme).
          if (flags.harness === false || flags.harness === '') {
            usage('wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return await mcpExport.cmdMcpExport({
            resolved,
            harnessIds: flags.harness === undefined ? null : String(flags.harness),
            apply: !!flags.apply,
            overwrite: !!flags.overwrite,
            json: !!flags.json,
          });
        }
        if (sub === 'test') {
          if (!rest[1]) {
            usage('wisehub mcp test <name> [--live] [--timeout <ms>] [--json]');
            return EXIT_CODES.USAGE;
          }
          const timeoutMs = timeoutFlag();
          if (timeoutMs === null) return EXIT_CODES.USAGE;
          return await mcpDoctor.cmdMcpTest({
            name: rest[1],
            live: !!flags.live,
            timeoutMs,
            resolved,
            json: !!flags.json,
          });
        }
        usage('wisehub mcp <list|doctor|test|remove|export> ...');
        return EXIT_CODES.USAGE;
      }
      case 'hooks': {
        const sub = rest[0];
        if (flags.harness === false || flags.harness === '') {
          usage('wisehub hooks <list|status|install|remove> ...');
          return EXIT_CODES.USAGE;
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
            names: rest.slice(1), harnessIds, apply: !!flags.apply, allowRelative: !!flags['allow-relative'],
            resolved, json: !!flags.json,
          });
        }
        if (sub === 'remove') {
          return hooksMod.cmdHooksRemove({
            names: rest.slice(1), harnessIds, apply: !!flags.apply, resolved, json: !!flags.json,
          });
        }
        usage('wisehub hooks <list|status|install|remove> ...');
        return EXIT_CODES.USAGE;
      }
      case 'security':
        if (rest[0] === 'scan') {
          return await security.cmdSecurityScan({ resolved, strict: !!flags.strict, json: !!flags.json });
        }
        // 1.23: skill'in bugünkü yüksek/orta bulgularını catalog.json'da kabul edilmiş işaretler (önizleme varsayılanı).
        if (rest[0] === 'accept') {
          // Çıplak/boş değer bayrakları CLI katmanında reddedilir (çıkış 2).
          if (!rest[1] || flags.code === false || flags.code === '' || flags.by === false || flags.by === '') {
            usage('wisehub security accept <skill> [--code <code>] [--by <name>] [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return security.cmdSecurityAccept({
            resolved,
            skill: rest[1],
            codes: flags.code === undefined ? null : String(flags.code).split(','),
            by: flags.by === undefined ? null : String(flags.by),
            apply: !!flags.apply,
            json: !!flags.json,
          });
        }
        usage('wisehub security <scan|accept> ...');
        return EXIT_CODES.USAGE;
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
            return EXIT_CODES.USAGE;
          }
          return await snapshotMod.cmdSnapshotShow({ id: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'diff') {
          return await snapshotMod.cmdSnapshotDiff({ id: rest[1] || null, resolved, json: !!flags.json });
        }
        if (sub === 'verify') {
          if (!rest[1]) {
            usage('wisehub snapshot verify <id> [--json]');
            return EXIT_CODES.USAGE;
          }
          return await snapshotMod.cmdSnapshotVerify({ id: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'restore') {
          if (!rest[1]) {
            usage('wisehub snapshot restore <id> [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return await snapshotMod.cmdSnapshotRestore({ id: rest[1], apply: !!flags.apply, resolved, json: !!flags.json });
        }
        if (sub === 'prune') {
          // --keep sayısal doğrulaması komut içinde (geçersiz → çıkış 1).
          return await snapshotMod.cmdSnapshotPrune({
            keep: flags.keep === undefined ? undefined : String(flags.keep), apply: !!flags.apply, resolved, json: !!flags.json,
          });
        }
        usage('wisehub snapshot <create|list|show|diff|restore|verify|prune> ...');
        return EXIT_CODES.USAGE;
      }
      case 'backup': {
        const sub = rest[0];
        // Çıplak/boş değer bayrakları CLI katmanında reddedilir (çıkış 2); --keep-days sayısal doğrulaması komut içinde (çıkış 2).
        if (sub === 'list') {
          let limit;
          if (flags.limit !== undefined) {
            const n = Number(flags.limit);
            if (flags.limit === false || flags.limit === '' || !Number.isInteger(n) || n < 1) {
              usage('wisehub backup list [--json] [--limit <n>]');
              return EXIT_CODES.USAGE;
            }
            limit = n;
          }
          return backupMod.cmdBackupList({ resolved, json: !!flags.json, limit });
        }
        if (sub === 'undo') {
          return backupMod.cmdBackupUndo({
            resolved, id: typeof flags.id === 'string' ? flags.id : null, apply: !!flags.apply, json: !!flags.json,
          });
        }
        if (sub === 'prune') {
          if (flags['keep-days'] === false || flags['keep-days'] === '') {
            usage('wisehub backup prune [--keep-days <n>] [--apply] [--json]');
            return EXIT_CODES.USAGE;
          }
          return backupMod.cmdBackupPrune({
            resolved, keepDays: flags['keep-days'], apply: !!flags.apply, json: !!flags.json,
          });
        }
        usage('wisehub backup <list|undo|prune> ...');
        return EXIT_CODES.USAGE;
      }
      case 'machine': {
        // machine <save|list|compare|sync|push|pull>: alt komut rest[0]; isteğe bağlı ad/hedef rest[1] (bayrak değilse).
        const sub = rest[0] && !rest[0].startsWith('-') ? rest[0] : null;
        const positional = rest[1] && !rest[1].startsWith('-') ? rest[1] : null;
        const str = (v) => (typeof v === 'string' && v ? v : null);
        if (sub === 'save') {
          return machineMod.cmdMachineSave({ resolved, name: positional, json: !!flags.json });
        }
        if (sub === 'list') {
          return machineMod.cmdMachineList({ resolved, json: !!flags.json });
        }
        if (sub === 'compare') {
          // Çıplak/boş --md → kullanım hatası (çıkış 2).
          if (flags.md === false || flags.md === '') {
            usage('wisehub machine compare [target] [--all] [--check-upstream] [--json] [--md <file>]');
            return EXIT_CODES.USAGE;
          }
          return await machineMod.cmdMachineCompare({
            resolved,
            target: flags.all ? '*all*' : positional,
            checkUpstream: !!flags['check-upstream'],
            json: !!flags.json,
            md: str(flags.md),
          });
        }
        if (sub === 'sync') {
          return await machineMod.cmdMachineSync({
            resolved, target: positional, force: !!flags.force, allowInsecure: !!flags['allow-insecure'],
            apply: !!flags.apply, json: !!flags.json,
          });
        }
        if (sub === 'push') {
          // Çıplak/boş değer bayrakları CLI katmanında reddedilir (çıkış 2).
          if (flags.message === false || flags.message === '' || flags.tag === false || flags.tag === ''
              || flags.repo === false || flags.repo === '') {
            usage('wisehub machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]');
            return EXIT_CODES.USAGE;
          }
          return await machineRepo.cmdMachinePush({
            resolved,
            name: rest[1] || null,
            apply: !!flags.apply,
            update: !!flags.update,
            includeContent: !flags['no-content'],
            setup: !!flags.setup,
            message: str(flags.message),
            tag: str(flags.tag),
            repo: str(flags.repo),
            json: !!flags.json,
          });
        }
        if (sub === 'pull') {
          if (flags.repo === false || flags.repo === '' || flags.target === false || flags.target === '') {
            usage('wisehub machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]');
            return EXIT_CODES.USAGE;
          }
          return await machineMod.cmdMachinePull({
            resolved, repo: str(flags.repo), target: str(flags.target), allowInsecure: !!flags['allow-insecure'],
            apply: !!flags.apply, json: !!flags.json,
          });
        }
        usage('wisehub machine <save|list|compare|sync|push|pull> ...');
        return EXIT_CODES.USAGE;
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
            return EXIT_CODES.USAGE;
          }
          return await depsMod.cmdDepsTree({ skill: rest[1], resolved, json: !!flags.json });
        }
        usage('wisehub deps <list|check|tree> ...');
        return EXIT_CODES.USAGE;
      }
      case 'profile': {
        const sub = rest[0];
        if (sub === 'list') {
          return await profilesMod.cmdProfileList({ resolved, json: !!flags.json });
        }
        if (sub === 'show') {
          if (!rest[1]) {
            usage('wisehub profile show <name> [--json]');
            return EXIT_CODES.USAGE;
          }
          return await profilesMod.cmdProfileShow({ name: rest[1], resolved, json: !!flags.json });
        }
        if (sub === 'match') {
          return await profilesMod.cmdProfileMatch({ projectDir: rest[1] || '.', resolved, json: !!flags.json });
        }
        if (sub === 'create') {
          if (!rest[1]) {
            usage('wisehub profile create <name> [dir] [--apply] [--json]');
            return EXIT_CODES.USAGE;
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
        return EXIT_CODES.USAGE;
      }
      case 'eval': {
        const minScore = flags['min-score'] === undefined || flags['min-score'] === false ? null : flags['min-score'];
        const model = flags.model === undefined || flags.model === false ? null : String(flags.model);
        return await evalMod.cmdEval({
          skillNames: rest, resolved, json: !!flags.json, minScore, model, scenarios: !!flags.scenarios,
        });
      }
      case 'context':
        // Danışma niteliğinde rapor: her zaman çıkış 0 (--json: { budget, collisions?, fitness? }).
        return contextMod.cmdContext({
          resolved, json: !!flags.json, collisions: !!flags.collisions, fitness: !!flags.fitness,
        });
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
            return EXIT_CODES.USAGE;
          }
          return await envMod.cmdEnvCompare({
            fileA: rest[1],
            fileB: rest[2] || null,
            resolved,
            json: !!flags.json,
          });
        }
        usage('wisehub env <snapshot|compare> ...');
        return EXIT_CODES.USAGE;
      }
      case 'project': {
        const sub = rest[0];
        if (sub === 'detect') {
          return await projectMod.cmdProjectDetect({ projectDir: rest[1] || '.', resolved, json: !!flags.json });
        }
        if (sub === 'apply') {
          if (!rest[1]) {
            usage('wisehub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]');
            return EXIT_CODES.USAGE;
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
        return EXIT_CODES.USAGE;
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
            allowedHosts: flags['allowed-hosts'] === undefined ? undefined : flags['allowed-hosts'],
            auditActor: !!flags['audit-actor'],
          });
        }
        if (sub === 'audit') {
          return await registryMod.cmdRegistryAudit({
            resolved,
            limit: flags.limit === undefined ? undefined : flags.limit,
            json: !!flags.json,
            verify: !!flags.verify,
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
            return EXIT_CODES.USAGE;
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
            return EXIT_CODES.USAGE;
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
            return EXIT_CODES.USAGE;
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
            return EXIT_CODES.USAGE;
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
              return EXIT_CODES.USAGE;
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
              return EXIT_CODES.USAGE;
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
              return EXIT_CODES.USAGE;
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
          if (qsub === 'prune') {
            // --status / --older-than sayısal/değer doğrulaması komut içinde (geçersiz → çıkış 1).
            return await registryQueueMod.cmdRegistryQueuePrune({
              status: flags.status === undefined ? null : flags.status,
              olderThan: flags['older-than'] === undefined ? undefined : flags['older-than'],
              apply: !!flags.apply,
              resolved,
              json: !!flags.json,
            });
          }
          usage('wisehub registry queue <list|show|approve|reject|prune> ...');
          return EXIT_CODES.USAGE;
        }
        usage('wisehub registry <index|serve|audit|gate|submit|queue|history|keygen|sign|trust-key|verify-signature|stats> ...');
        return EXIT_CODES.USAGE;
      }
      default:
        return EXIT_CODES.USAGE;
    }
  } catch (e) {
    if (e && (e.code === 'ECONFIG' || e.code === 'EINVALID')) {
      console.error(e.message);
      return EXIT_CODES.FAILED;
    }
    throw e;
  }
}

function recordCliUsage(cmd, sub, status) {
  try {
    const resolved = config.resolveConfig();
    if (!statsMod.statsEnabled(resolved)) return;
    const name = typeof cmd === 'string' && /^[a-z][a-z0-9-]*$/i.test(cmd) ? cmd.toLowerCase() : 'help';
    // Alt komut etiketi (örn. "registry queue"): yalnız düz alt komut adı; pozisyonel/bayrak değil.
    const subcommand = typeof sub === 'string' && /^[a-z][a-z0-9-]*$/.test(sub) ? sub : null;
    statsMod.recordUse({ resolved, command: name, subcommand, status });
  } catch { /* stats are best-effort and opt-in */ }
}

async function main(argv = []) {
  const cmd = argv[0];
  const { rest } = parseCliArgs(argv.slice(1));
  try {
    const code = await runCli(argv);
    recordCliUsage(cmd, rest[0], code === 0 ? 'ok' : 'error');
    return code;
  } catch (e) {
    recordCliUsage(cmd, rest[0], 'error');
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
  parseAdoptRef: sync.parseAdoptRef, validateAdopt: sync.validateAdopt, applyAdopt: sync.applyAdopt,
  // Skill sets (seçici kurulum) + parmak izi
  SKILL_SET_NONE: skillSets.NONE, globToRegExp: skillSets.globToRegExp,
  resolveSkillSet: skillSets.resolveSkillSet, listSkillSets: skillSets.listSkillSets,
  saveActiveSet: skillSets.saveActiveSet,
  cmdSkillSetList: skillSets.cmdSkillSetList, cmdSkillSetShow: skillSets.cmdSkillSetShow,
  fingerprintDir: fingerprintMod.fingerprintDir,
  // Agent skill (1.22): paketle gelen skill'in hub'a kurulması
  SKILL_NAME: skillInstall.SKILL_NAME, BUNDLED_SKILL_DIR: skillInstall.BUNDLED_DIR,
  bundledVersion: skillInstall.bundledVersion, listBundledFiles: skillInstall.listBundledFiles,
  planSkillInstall: skillInstall.planSkillInstall, installContext: skillInstall.installContext,
  applySkillInstall: skillInstall.applySkillInstall, cmdSkillInstall: skillInstall.cmdSkillInstall,
  // Kullanım analitiği (yerel, salt-okunur)
  collectSkillUsage: usageMod.collectSkillUsage, compareUsageWithHub: usageMod.compareUsageWithHub,
  cmdUsage: usageMod.cmdUsage,
  // Yedek list|undo|prune + güvenli yazma
  DEFAULT_LIST_LIMIT: backupMod.DEFAULT_LIST_LIMIT, collectJournal: backupMod.collectJournal,
  cmdBackupList: backupMod.cmdBackupList, cmdBackupUndo: backupMod.cmdBackupUndo,
  cmdBackupPrune: backupMod.cmdBackupPrune,
  DEFAULT_KEEP_DAYS: safeWrite.DEFAULT_KEEP_DAYS, JOURNAL_FILE: safeWrite.JOURNAL_FILE,
  backupFile: safeWrite.backupFile, backupTree: safeWrite.backupTree, appendJournal: safeWrite.appendJournal,
  readJournal: safeWrite.readJournal, undoEntry: safeWrite.undoEntry, listBackupDirs: safeWrite.listBackupDirs,
  pruneBackups: safeWrite.pruneBackups, writeFileAtomic: safeWrite.writeFileAtomic,
  writeJsonAtomic: safeWrite.writeJsonAtomic, copyTree: safeWrite.copyTree,
  // Machine sync (1.21): save|list|compare|sync|pull + depo tarafı (push) + güvenlik ekleri
  MACHINE_STATE_VERSION: machineMod.MACHINE_STATE_VERSION, MACHINES_DIR: machineMod.MACHINES_DIR,
  cmdMachineSave: machineMod.cmdMachineSave, cmdMachineList: machineMod.cmdMachineList,
  cmdMachineCompare: machineMod.cmdMachineCompare, cmdMachineSync: machineMod.cmdMachineSync,
  cmdMachinePull: machineMod.cmdMachinePull, planMachineCompare: machineMod.planMachineCompare,
  planMachineSync: machineMod.planMachineSync, collectMachineState: machineMod.collectMachineState,
  writeMachineState: machineMod.writeMachineState, listMachineStates: machineMod.listMachineStates,
  slugifyMachineName: machineMod.slugifyMachineName, readLocalIdentity: machineMod.readLocalIdentity,
  localMachineName: machineMod.localMachineName, localMachineSlug: machineMod.localMachineSlug,
  executeMachineSync: machineMod.executeMachineSync, resolveMachineSource: machineMod.resolveMachineSource,
  repoSlug: machineRepo.repoSlug, ensureRepoClone: machineRepo.ensureRepoClone,
  resolveHubRepo: machineRepo.resolveHubRepo, planMirror: machineRepo.planMirror,
  applyMirror: machineRepo.applyMirror, setupFromState: machineRepo.setupFromState,
  cmdMachinePush: machineRepo.cmdMachinePush, ensureByteExactCheckout: machineRepo.ensureByteExactCheckout,
  collectMissingEnv: machineExtras.collectMissingEnv, scanIncomingSkills: machineExtras.scanIncomingSkills,
  securityGate: machineExtras.securityGate, computeExtras: machineExtras.computeExtras,
  securityLines: machineExtras.securityLines, extrasSections: machineExtras.extrasSections,
  // Updates modülü
  repoFromUrl: updates.repoFromUrl, checkUpstream: updates.checkUpstream,
  checkCatalogUpstream: updates.checkCatalogUpstream, compareReleaseVersions: updates.compareReleaseVersions,
  parseVersionMarker: updates.parseVersionMarker,
  shellSplit: updates.shellSplit,
  checkUpdate: updates.checkUpdate, cmdCheck: updates.cmdCheck, cmdApply: updates.cmdApply,
  resolveTagSha: updates.resolveTagSha, checkSelfUpdate: updates.checkSelfUpdate,
  collectionSkillStatuses: updates.collectionSkillStatuses, isValidSkillCliName: updates.isValidSkillCliName,
  skillsCliPin: updates.skillsCliPin,
  cmdCollectionUpdate: collectionUpdate.cmdCollectionUpdate,
  planCollectionUpdate: collectionUpdate.planCollectionUpdate,
  parseCollectionArchive: collectionUpdate.parseTarGz,
  isSafeRelativePath: collectionUpdate.isSafeRelativePath, applyCollectionPlan: collectionUpdate.applyCollectionPlan,
  cmdCollectionAdd: collectionUpdate.cmdCollectionAdd, cmdCollectionRestore: collectionUpdate.cmdCollectionRestore,
  buildCollectionUpdatePlan: collectionUpdate.buildCollectionUpdatePlan,
  suggestReplacements: collectionUpdate.suggestReplacements, nameSimilarity: collectionUpdate.nameSimilarity,
  parseRepoRef: collectionUpdate.parseRepoRef, loadCollectionPins: collectionUpdate.loadPins,
  recordCollectionPin: collectionUpdate.recordPin, collectionPinsFile: collectionUpdate.collectionPinsFile,
  // Transfer modülü
  cmdExportHub: transfer.cmdExportHub, cmdImportHub: transfer.cmdImportHub,
  MANIFEST_NAME: transfer.MANIFEST_NAME, buildManifest: transfer.buildManifest,
  // Marketplace (eklenti pazarı dışa aktarımı)
  planMarketplace: marketplaceMod.planMarketplace, cmdMarketplace: marketplaceMod.cmdMarketplace,
  normalizeFormats: marketplaceMod.normalizeFormats, MARKETPLACE_FORMATS: marketplaceMod.KNOWN_FORMATS,
  // Config modülü
  expandHome: config.expandHome, loadJsonFile: config.loadJsonFile,
  configPaths: config.configPaths, mergeConfig: config.mergeConfig,
  resolveConfig: config.resolveConfig, legacyResolved: config.legacyResolved,
  isLegacyHubRoot: config.isLegacyHubRoot, legacyPaths: config.legacyPaths,
  normalizeSkillSets: config.normalizeSkillSets,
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
  readMcpConfig: mcp.readMcpConfig, removeMcpServer: mcp.removeMcpServer, deepEqual: mcp.deepEqual,
  // MCP remove
  planMcpRemove: mcpRemove.planMcpRemove, applyMcpRemove: mcpRemove.applyMcpRemove,
  cmdMcpRemove: mcpRemove.cmdMcpRemove,
  // MCP export (1.21): harness config'lerinden secretsız hub tanımları
  placeholderizeValue: mcpExport.placeholderizeValue, placeholderizeUrl: mcpExport.placeholderizeUrl,
  planMcpExport: mcpExport.planMcpExport, applyMcpExport: mcpExport.applyMcpExport,
  cmdMcpExport: mcpExport.cmdMcpExport,
  // TOML modülü (Codex MCP)
  formatTomlString: toml.formatTomlString, formatTomlKey: toml.formatTomlKey,
  formatTomlTablePath: toml.formatTomlTablePath, serializeTomlValue: toml.serializeTomlValue,
  toTomlMcpServer: toml.toTomlMcpServer, parseTomlMcpServers: toml.parseTomlMcpServers,
  readTomlMcpConfig: toml.readTomlMcpConfig, mergeTomlMcpServer: toml.mergeTomlMcpServer,
  removeTomlMcpServer: toml.removeTomlMcpServer,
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
  hasRelativeCommand: hooksMod.hasRelativeCommand, hubSignatureState: hooksMod.hubSignatureState,
  // Setup install modülü
  FAILURE_KINDS: setupInstall.FAILURE_KINDS, loadSetupPlan: setupInstall.loadSetupPlan,
  buildInstallPlan: setupInstall.buildInstallPlan, applyInstallPlan: setupInstall.applyInstallPlan,
  cmdSetupShow: setupInstall.cmdSetupShow, cmdSetupInstall: setupInstall.cmdSetupInstall,
  // Setup uninstall
  planSetupUninstall: setupUninstall.planSetupUninstall, applyUninstallPlan: setupUninstall.applyUninstallPlan,
  cmdSetupUninstall: setupUninstall.cmdSetupUninstall,
  UNINSTALL_INFO_KINDS: setupUninstall.INFO_KINDS, UNINSTALL_WRITE_KINDS: setupUninstall.WRITE_KINDS,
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
  stripInlineComment: doctorMod.stripInlineComment, stripFencedCodeBlocks: doctorMod.stripFencedCodeBlocks,
  stripInlineCode: doctorMod.stripInlineCode, stripCode: doctorMod.stripCode,
  lintSkillSpec: doctorMod.lintSkillSpec, BROKEN_REFERENCE_WARN_CAP: doctorMod.BROKEN_REFERENCE_WARN_CAP,
  SPEC_ALLOWED_FIELDS: doctorMod.SPEC_ALLOWED_FIELDS,
  // MCP Doctor modülü
  resolveExecutable: mcpDoctor.resolveExecutable, redactUrl: mcpDoctor.redactUrl,
  isValidHttpUrl: mcpDoctor.isValidHttpUrl, runMcpDoctor: mcpDoctor.runMcpDoctor,
  cmdMcpList: mcpDoctor.cmdMcpList, cmdMcpDoctor: mcpDoctor.cmdMcpDoctor,
  cmdMcpTest: mcpDoctor.cmdMcpTest,
  isLoopbackHost: mcpDoctor.isLoopbackHost, runnerPackage: mcpDoctor.runnerPackage,
  packagePin: mcpDoctor.packagePin,
  probeMcpServer: mcpProbe.probeMcpServer, CLIENT_INFO: mcpProbe.CLIENT_INFO,
  // Redaction (secret maskeleme)
  MIN_SECRET_LENGTH: redact.MIN_SECRET_LENGTH, isSecretKey: redact.isSecretKey,
  collectSecrets: redact.collectSecrets, maskSecrets: redact.maskSecrets,
  redactServerSecrets: redact.redactServerSecrets, makeRedactor: redact.makeRedactor,
  expandSecretVariants: redact.expandSecretVariants,
  // Security modülü
  SECURITY_PATTERNS: security.SECURITY_PATTERNS,
  scanSecurity: security.scanSecurity, cmdSecurityScan: security.cmdSecurityScan,
  // Güvenlik tarayıcısı (1.23): değinme ayırt etme + katalogda kabul edilmiş bulgular
  FINDING_CODES: security.FINDING_CODES, isFetchPipeMention: security.isFetchPipeMention, itemKeyOf: security.itemKeyOf,
  cmdSecurityAccept: security.cmdSecurityAccept,
  isLiteralSecret: security.isLiteralSecret, commentModeFor: security.commentModeFor,
  stripHtmlComments: security.stripHtmlComments,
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
  listSnapshotManifests: snapshotMod.listSnapshotManifests, pruneSnapshots: snapshotMod.pruneSnapshots,
  cmdSnapshotPrune: snapshotMod.cmdSnapshotPrune,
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
  ALIGNMENT_THRESHOLD: evalMod.ALIGNMENT_THRESHOLD, tokenizeWords: evalMod.tokenizeWords,
  descriptionAlignment: evalMod.descriptionAlignment,
  // Context modülü (bütçe, çakışma, fitness)
  computeContextBudget: contextMod.computeContextBudget, detectCollisions: contextMod.detectCollisions,
  computeFitness: contextMod.computeFitness, cmdContext: contextMod.cmdContext,
  // Registry modülü
  REGISTRY_SCHEMA_VERSION: registryMod.REGISTRY_SCHEMA_VERSION,
  REGISTRY_ITEM_TYPES: registryMod.ITEM_TYPES,
  buildRegistry: registryMod.buildRegistry,
  createRegistryServer: registryMod.createRegistryServer,
  cmdRegistryIndex: registryMod.cmdRegistryIndex,
  cmdRegistryServe: registryMod.cmdRegistryServe,
  cmdRegistryAudit: registryMod.cmdRegistryAudit,
  getRegistry: registryMod.getRegistry, parseAllowedHosts: registryMod.parseAllowedHosts,
  isAllowedHost: registryMod.isAllowedHost, stableInvalidCode: registryMod.stableInvalidCode,
  createUpdatesCache: registryMod.createUpdatesCache,
  sendQueueSubmitHttpError: registryMod.sendQueueSubmitHttpError,
  sendQueueDecisionHttpError: registryMod.sendQueueDecisionHttpError,
  REGISTRY_TTL_MS: registryMod.REGISTRY_TTL_MS, UPDATES_TTL_MS: registryMod.UPDATES_TTL_MS,
  DEFAULT_TIMEOUTS: registryMod.DEFAULT_TIMEOUTS, CONTENT_SECURITY_POLICY: registryMod.CONTENT_SECURITY_POLICY,
  // Registry cache (süreç içi memoization)
  hubFingerprint: registryCacheMod.hubFingerprint, createRegistryCache: registryCacheMod.createRegistryCache,
  DEFAULT_TTL_MS: registryCacheMod.DEFAULT_TTL_MS,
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
  DISPLAY_STATUSES: catalogMod.DISPLAY_STATUSES, UNKNOWN_STATUS: catalogMod.UNKNOWN_STATUS,
  parseAuditLimit: auditMod.parseAuditLimit,
  appendAuditEntry: auditMod.appendAuditEntry,
  readAuditLog: auditMod.readAuditLog,
  verifyAuditLog: auditMod.verifyAuditLog, auditState: auditMod.auditState,
  rotatedPath: auditMod.rotatedPath, AUDIT_KEEP_ROTATED: auditMod.AUDIT_KEEP_ROTATED,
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
  cmdRegistryQueuePrune: registryQueueMod.cmdRegistryQueuePrune, pruneQueue: registryQueueMod.pruneQueue,
  saveQueueState: registryQueueMod.saveQueueState, parsePruneDays: registryQueueMod.parsePruneDays,
  normalizeIdentity: registryQueueMod.normalizeIdentity, submitQueueErrorToLog: registryQueueMod.submitQueueErrorToLog,
  reportDecisionError: registryQueueMod.reportDecisionError, DECIDED_STATUSES: registryQueueMod.DECIDED_STATUSES,
  MAX_QUEUE_TOTAL_ENTRIES: registryQueueMod.MAX_QUEUE_TOTAL_ENTRIES,
  MAX_IDENTITY_LENGTH: registryQueueMod.MAX_IDENTITY_LENGTH,
  PRUNE_DEFAULT_DAYS: registryQueueMod.PRUNE_DEFAULT_DAYS, PRUNE_MAX_DAYS: registryQueueMod.PRUNE_MAX_DAYS,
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
  buildCatalogSummary: signingMod.buildCatalogSummary, summaryCounts: signingMod.summaryCounts,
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
  cmdRegistryStats: statsMod.cmdRegistryStats, normalizeCommandLabel: statsMod.normalizeCommandLabel,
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
  EXIT_CODES, cliVersion, formatFatalError, CLI_SPEC: cliSpec,
};

if (require.main === module) {
  main(process.argv.slice(2))
    .then(code => { process.exitCode = code ?? 0; })
    .catch(e => {
      // Beklenmeyen hata: --verbose ile stack trace, aksi halde mesaj + ipucu. Çıkış kodu 1.
      const { flags } = parseCliArgs(process.argv.slice(2));
      const lines = formatFatalError(e, { verbose: flags.verbose === true, lang: uiLang() });
      for (const line of lines) console.error(line);
      process.exitCode = EXIT_CODES.FAILED;
    });
}
