'use strict';
// wisehub — CLI komut/bayrak belirtimi: yardım metni, komut başına bayrak allow-list'i, kullanım hata metinleri.
// Tek doğruluk kaynağı: HELP_EN / HELP_TR buradan üretilir; runCli bilinmeyen bayrakları buraya karşı doğrular.
// Sıfır bağımlılık, Node >= 22. Yalnız veri + saf fonksiyonlar; dosya okumaz/yazmaz.

/**
 * @typedef {Object} CommandSpec
 * @property {string[]} path                     Komut yolu, örn. ['registry', 'queue', 'show']
 * @property {{ en: string, tr: string }} usage  Yardım satırının `wisehub ` sonrası tam gövdesi (usage + hizalı açıklama); olduğu gibi yazdırılır
 * @property {string[]} [valueFlags]             Değer alan bayraklar: `--key <v>` veya `--key=<v>`
 * @property {string[]} [booleanFlags]           Boolean bayraklar: `--flag` veya `--flag=true|false|1|0|yes|no|on|off`
 */

// Her komutta kabul edilen global boolean bayraklar (allow-list'e her zaman eklenir).
const GLOBAL_BOOLEAN_FLAGS = ['help', 'verbose'];

// `init` yardım satırı iki satıra yayılır; açıklama 41. sütundan başlar (mevcut yardım metniyle bayt bayt aynı).
const INIT_DESC_PAD = ' '.repeat(41);

// Sıra = yardım metnindeki sıra. Yeni komut/alt komut eklerken aynı anda valueFlags/booleanFlags girin;
// runCli'de okunan her bayrak burada olmalı, yoksa "bilinmeyen bayrak" diye reddedilir.
const COMMANDS = [
  { path: ['init'], usage: { en: 'init [<hub-url>] [--dir <dir>] [--harnesses a,b] [--lang tr|en] [--yes] [--dry-run] [--json]\n' + INIT_DESC_PAD + 'Setup: clone the company hub or adopt the personal hub (--dry-run previews; --json structured result)', tr: 'init [<hub-url>] [--dir <dizin>] [--harnesses a,b] [--lang tr|en] [--yes] [--dry-run] [--json]\n' + INIT_DESC_PAD + 'Kurulum: şirket hub\'ı klonla veya kişisel hub\'ı sahiplen (--dry-run önizler; --json yapılandırılmış sonuç)' }, valueFlags: ['dir', 'harnesses', 'lang'], booleanFlags: ['yes', 'dry-run', 'json'] },
  { path: ['report'], usage: { en: 'report [--md <file>] [--json]  Inventory matrix + drift/orphan/broken findings', tr: 'report [--md <dosya>] [--json]  Envanter matrix\'i + drift/öksüz/kırık bulguları' }, valueFlags: ['md'], booleanFlags: ['json'] },
  { path: ['usage'], usage: { en: 'usage [--since <days>] [--harness <id>] [--json]  Show which hub skills were used in recent agent sessions (local only; Claude Code transcripts, read-only)', tr: 'usage [--since <gün>] [--harness <id>] [--json]  Son agent oturumlarında hangi hub skill\'lerinin kullanıldığını gösterir (yalnız yerel; Claude Code kayıtları, salt-okunur)' }, valueFlags: ['since', 'harness'], booleanFlags: ['json'] },
  { path: ['doctor'], usage: { en: 'doctor [--strict] [--spec] [--json]   Static hub health report (skills, agents, MCP, setups; machine compatibility listed separately, not scored; --strict fails on warnings; --spec adds Agent Skills lint)', tr: 'doctor [--strict] [--spec] [--json]   Hub sağlık raporu (statik; makine uyumu ayrı gösterilir, puanlanmaz; --strict uyarıları da hata sayar; --spec Agent Skills lint ekler)' }, booleanFlags: ['strict', 'spec', 'json'] },
  { path: ['mcp', 'list'], usage: { en: 'mcp list [--json]       List hub MCP definitions (env names only; values never shown)', tr: 'mcp list [--json]       Hub MCP tanımlarını listeler (yalnız env adları; değerler asla gösterilmez)' }, booleanFlags: ['json'] },
  { path: ['mcp', 'doctor'], usage: { en: 'mcp doctor [--live] [--timeout <ms>] [--json]  MCP health report (hub definitions + harness configs; --live: probe statically healthy servers with initialize + tools/list; secret-safe)', tr: 'mcp doctor [--live] [--timeout <ms>] [--json]  MCP sağlık raporu (hub tanımları + harness config\'leri; --live: statik sağlıklı sunucuları initialize + tools/list ile yoklar; secret-güvenli)' }, valueFlags: ['timeout'], booleanFlags: ['live', 'json'] },
  { path: ['mcp', 'test'], usage: { en: 'mcp test <name> [--live] [--timeout <ms>] [--json]  Test one MCP server (--live: initialize + tools/list; secret-safe)', tr: 'mcp test <ad> [--live] [--timeout <ms>] [--json]  Tek MCP sunucusunu test eder (--live: initialize + tools/list; secret-güvenli)' }, valueFlags: ['timeout'], booleanFlags: ['live', 'json'] },
  { path: ['mcp', 'remove'], usage: { en: 'mcp remove <name> [--harness <id>] [--apply] [--json] [--remove-hub-definition]  Remove the hub MCP server from harness configs (preview by default; --apply backs up + writes; modified entries are skipped; --remove-hub-definition also deletes mcp/<name>.json)', tr: 'mcp remove <ad> [--harness <id>] [--apply] [--json] [--remove-hub-definition]  Hub MCP sunucusunu harness config\'lerinden kaldırır (varsayılan önizleme; --apply yedekleyip yazar; değiştirilmiş girdiler atlanır; --remove-hub-definition mcp/<ad>.json dosyasını da siler)' }, valueFlags: ['harness'], booleanFlags: ['apply', 'json', 'remove-hub-definition'] },
  { path: ['mcp', 'export'], usage: { en: 'mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]  Capture MCP servers from this machine\'s harness configs into hub mcp/<name>.json definitions (preview by default; every env/header value, secret-like arg and URL credential becomes a ${VAR} placeholder — secrets are never written; --apply writes, backs up + journals)', tr: 'mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]  Bu makinedeki harness config\'lerinden MCP sunucularını hub mcp/<ad>.json tanımlarına yakalar (varsayılan önizleme; her env/headers değeri, secret-like argüman ve URL kimlik bilgisi ${VAR} yer tutucusuna dönüşür — gizli değer asla yazılmaz; --apply yazar, yedekler + günlüğe kaydeder)' }, valueFlags: ['harness'], booleanFlags: ['overwrite', 'apply', 'json'] },
  { path: ['hooks', 'list'], usage: { en: 'hooks list [--json]     List hub hook definitions (hooks/*.json)', tr: 'hooks list [--json]     Hub hook tanımlarını listeler (hooks/*.json)' }, booleanFlags: ['json'] },
  { path: ['hooks', 'status'], usage: { en: 'hooks status [--harness <id>] [--json]  Show hook installation status per harness', tr: 'hooks status [--harness <id>] [--json]  Harness başına hook kurulum durumunu gösterir' }, valueFlags: ['harness'], booleanFlags: ['json'] },
  { path: ['hooks', 'install'], usage: { en: 'hooks install [name...] [--harness <id>] [--apply] [--allow-relative] [--json]  Install hub hooks (preview by default; --apply verifies the hub signature, backs up + writes; relative commands need --allow-relative)', tr: 'hooks install [ad...] [--harness <id>] [--apply] [--allow-relative] [--json]  Hub hook\'larını kurar (varsayılan önizleme; --apply imzayı doğrular, yedekleyip yazar; göreli komutlar için --allow-relative)' }, valueFlags: ['harness'], booleanFlags: ['apply', 'allow-relative', 'json'] },
  { path: ['hooks', 'remove'], usage: { en: 'hooks remove [name...] [--harness <id>] [--apply] [--json]  Remove hub-managed hooks (preview by default; --apply backs up + writes; user-edited entries are left untouched → exit 1)', tr: 'hooks remove [ad...] [--harness <id>] [--apply] [--json]  Hub tarafından kurulan hook\'ları kaldırır (varsayılan önizleme; --apply yedekleyip yazar; kullanıcı tarafından düzenlenmiş kayıtlara dokunulmaz → çıkış 1)' }, valueFlags: ['harness'], booleanFlags: ['apply', 'json'] },
  { path: ['security', 'accept'], usage: { en: 'security accept <skill> [--code <code>] [--by <name>] [--apply] [--json]  Mark a skill\'s current high/medium findings as accepted in catalog.json (preview by default; accepted findings are listed but do not block)', tr: 'security accept <skill> [--code <kod>] [--by <ad>] [--apply] [--json]  Skill\'in bugünkü yüksek/orta bulgularını catalog.json\'da kabul edilmiş işaretler (varsayılan önizleme; kabul edilen bulgular listelenir ama engellemez)' }, valueFlags: ['code', 'by'], booleanFlags: ['apply', 'json'] },
  { path: ['security', 'scan'], usage: { en: 'security scan [--strict] [--json]  Scan hub content (skills, agents, mcp, hooks, setups, profiles, hub.json updates) for risky patterns (static heuristics; not a guarantee)', tr: 'security scan [--strict] [--json]  Hub içeriğini (skills, agents, mcp, hooks, setups, profiles, hub.json updates) risk desenlerine göre tara (statik sezgisel; garanti değil)' }, booleanFlags: ['strict', 'json'] },
  { path: ['snapshot', 'create'], usage: { en: 'snapshot create [label] [--json]  Create a local snapshot of hub content', tr: 'snapshot create [etiket] [--json]  Hub içeriğinin yerel anlık görüntüsünü oluşturur' }, booleanFlags: ['json'] },
  { path: ['snapshot', 'list'], usage: { en: 'snapshot list [--json]  List snapshots (newest first)', tr: 'snapshot list [--json]  Snapshot\'ları listeler (en yeni önce)' }, booleanFlags: ['json'] },
  { path: ['snapshot', 'show'], usage: { en: 'snapshot show <id> [--json]  Show a snapshot manifest', tr: 'snapshot show <id> [--json]  Snapshot manifestini gösterir' }, booleanFlags: ['json'] },
  { path: ['snapshot', 'diff'], usage: { en: 'snapshot diff [<id>] [--json]  Diff a snapshot (default: latest) against the current hub', tr: 'snapshot diff [<id>] [--json]  Bir snapshot\'ı güncel hub ile karşılaştırır (varsayılan: en yeni)' }, booleanFlags: ['json'] },
  { path: ['snapshot', 'verify'], usage: { en: 'snapshot verify <id> [--json]  Verify snapshot content against its manifest', tr: 'snapshot verify <id> [--json]  Snapshot içeriğini manifestine göre doğrular' }, booleanFlags: ['json'] },
  { path: ['snapshot', 'restore'], usage: { en: 'snapshot restore <id> [--apply] [--json]  Restore hub from snapshot (preview; --apply backs up + writes)', tr: 'snapshot restore <id> [--apply] [--json]  Hub\'ı snapshot\'tan geri yükler (önizleme; --apply yedekleyip yazar)' }, booleanFlags: ['apply', 'json'] },
  { path: ['snapshot', 'prune'], usage: { en: 'snapshot prune --keep <n> [--apply] [--json]  Keep the newest n snapshots (preview by default; --apply deletes)', tr: 'snapshot prune --keep <n> [--apply] [--json]  En yeni n snapshot\'ı koru (varsayılan önizleme; --apply siler)' }, valueFlags: ['keep'], booleanFlags: ['apply', 'json'] },
  { path: ['backup', 'list'], usage: { en: 'backup list [--json] [--limit <n>]  List backup folders and the most recent journaled operations (default limit 20)', tr: 'backup list [--json] [--limit <n>]  Yedek klasörlerini ve en son günlüklü işlemleri listeler (varsayılan sınır 20)' }, valueFlags: ['limit'], booleanFlags: ['json'] },
  { path: ['backup', 'undo'], usage: { en: 'backup undo [--id <id>] [--apply] [--json]  Undo the latest (or the given) journaled operation from its backup (preview by default; --apply restores)', tr: 'backup undo [--id <id>] [--apply] [--json]  Son (veya belirtilen) günlüklü işlemi yedeğinden geri al (varsayılan önizleme; --apply geri yükler)' }, valueFlags: ['id'], booleanFlags: ['apply', 'json'] },
  { path: ['backup', 'prune'], usage: { en: 'backup prune [--keep-days <n>] [--apply] [--json]  Delete backup folders older than n days, default 14 (preview by default; --apply deletes)', tr: 'backup prune [--keep-days <n>] [--apply] [--json]  n günden eski yedek klasörlerini sil, varsayılan 14 (varsayılan önizleme; --apply siler)' }, valueFlags: ['keep-days'], booleanFlags: ['apply', 'json'] },
  { path: ['machine', 'save'], usage: { en: 'machine save [name] [--json]  Save this machine\'s secret-free state (skills/agents/MCP/setups names, counts, hashes) to machines/<slug>.json in the hub and remember it as this machine\'s identity', tr: 'machine save [ad] [--json]  Bu makinenin secretsiz durumunu (skill/agent/MCP/setup adları, sayımlar, hash) hub içinde machines/<slug>.json olarak kaydeder ve yerel kimlik olarak hatırlar' }, booleanFlags: ['json'] },
  { path: ['machine', 'list'], usage: { en: 'machine list [--json]  List saved machine states found in machines/ (newest first; * marks this machine)', tr: 'machine list [--json]  machines/ altındaki kayıtlı makine durumlarını listeler (en yeni önce; * bu makine)' }, booleanFlags: ['json'] },
  { path: ['machine', 'compare'], usage: { en: 'machine compare [target] [--all] [--check-upstream] [--json] [--md <file>]  Compare this machine with another saved machine (default: most recent other): to install / to update / only here / differs / newer here, agents, MCP, setups, harness and OS notes (symmetric); lists excluded skills (machine.exclude), missing local env names and security findings of incoming skills', tr: 'machine compare [hedef] [--all] [--check-upstream] [--json] [--md <dosya>]  Bu makineyi başka bir kayıtlı makineyle karşılaştırır (varsayılan: en son diğer): kurulacak / güncellenecek / sadece bende / farklı / bende daha yeni, agent, MCP, setup, harness ve işletim sistemi notları (simetrik); hariç tutulan skill\'leri (machine.exclude), eksik yerel env adlarını ve gelen skill\'lerin güvenlik bulgularını listeler' }, valueFlags: ['md'], booleanFlags: ['all', 'check-upstream', 'json'] },
  { path: ['machine', 'sync'], usage: { en: 'machine sync [target] [--force] [--allow-insecure] [--apply] [--json]  Install missing skills and update older ones from the shared hub repo (preview by default; --apply copies with backups, never deletes; --force also takes conflicting skills; incoming content is security-scanned — a high finding blocks it unless --allow-insecure; on a default hub --apply also brings the agents, MCP servers, setups and catalog entries that are missing here; then runs sync)', tr: 'machine sync [hedef] [--force] [--allow-insecure] [--apply] [--json]  Eksik skill\'leri kur, eskileri paylaşılan hub repo\'dan güncelle (varsayılan önizleme; --apply yedekleyerek kopyalar, asla silmez; --force çakışan skill\'leri de alır; gelen içerik güvenlik taramasından geçer — high bulgusu --allow-insecure yoksa engeller; varsayılan hub\'da --apply bende olmayan agent, MCP, setup ve katalog girdilerini de repodan getirir; ardından sync çalıştırır)' }, booleanFlags: ['force', 'allow-insecure', 'apply', 'json'] },
  { path: ['machine', 'push'], usage: { en: 'machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]  Save this machine\'s named state (optionally hub content + a setup) into the hub repository and push (preview by default; --apply commits and pushes)', tr: 'machine push [ad] [--apply] [--update] [--no-content] [--setup] [--message <metin>] [--tag <ad>] [--repo <url>] [--json]  Bu makinenin adlandırılmış durumunu (isteğe bağlı hub içeriği + setup) hub deposuna kaydet ve push et (varsayılan önizleme; --apply commit edip push eder)' }, valueFlags: ['message', 'tag', 'repo'], booleanFlags: ['apply', 'update', 'no-content', 'setup', 'json'] },
  { path: ['machine', 'pull'], usage: { en: 'machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]  Bring this machine up to date: git pull --ff-only in a git-backed hub (otherwise the managed clone from --repo / machine.repo), compare with another saved machine (default: most recent other), list missing local env + security findings, and with --apply run the sync — on a default hub it also brings the agents, MCP servers, setups and catalog entries that are missing here (preview by default)', tr: 'machine pull [--repo <url>] [--target <makine>] [--allow-insecure] [--json] [--apply]  Bu makineyi güncelle: git-backed hub\'da git pull --ff-only (değilse --repo / machine.repo yönetilen klonu), başka bir kayıtlı makineyle karşılaştır (varsayılan: en son diğer), eksik yerel env + güvenlik bulgularını listele, --apply ile sync çalıştır (varsayılan hub\'da bende olmayan agent, MCP, setup ve katalog girdilerini de getirir; varsayılan önizleme)' }, valueFlags: ['repo', 'target'], booleanFlags: ['allow-insecure', 'json', 'apply'] },
  { path: ['check'], usage: { en: 'check [--json] [--strict] [--hook] [--if-stale <hours>]  Upstream update report (read-only; GitHub skills/releases + npm + wisehub CLI itself; --strict exits 1 on outdated/errors; --hook prints one line only when updates exist; --if-stale serves a cached result younger than N hours)', tr: 'check [--json] [--strict] [--hook] [--if-stale <saat>]  Upstream güncelleme raporu (salt-rapor; GitHub skill/release + npm + wisehub CLI\'nin kendisi; --strict güncel değil/hatada 1 döner; --hook yalnız güncelleme varsa tek satır yazar; --if-stale N saatten taze önbelleği basar)' }, valueFlags: ['if-stale'], booleanFlags: ['strict', 'hook', 'json'] },
  { path: ['collection', 'update'], usage: { en: 'collection update <name> [--apply] [--json] [--add-new] [--accept-moved-tag]  Preview/apply a catalog collection update from its GitHub tag archive (preview by default; --apply backs up, journals and writes atomically with rollback; --add-new also adds archive skills missing locally; SHA pin refuses moved tags; variants: update --all [--apply] [--add-new] [--fail-fast] [--json] updates every outdated collection, update --restore [--backup-dir <dir>] [--apply] [--json] undoes the latest update)', tr: 'collection update <ad> [--apply] [--json] [--add-new] [--accept-moved-tag]  Katalog koleksiyonunu GitHub tag arşivinden güncelle (varsayılan önizleme; --apply yedekler, günlüğe yazar ve geri almayla atomik yazar; --add-new yerelde olmayan arşiv skill\'lerini de ekler; SHA pin taşınan tag\'i reddeder; variantlar: update --all [--apply] [--add-new] [--fail-fast] [--json] güncel olmayan tüm koleksiyonları günceller, update --restore [--backup-dir <dizin>] [--apply] [--json] son güncellemeyi geri alır)' }, valueFlags: ['backup-dir'], booleanFlags: ['apply', 'json', 'add-new', 'accept-moved-tag', 'all', 'restore', 'fail-fast'] },
  { path: ['collection', 'add'], usage: { en: 'collection add <owner/repo> [--name <collection>] [--path <prefix>] [--apply] [--json]  Register a new collection from a GitHub repo archive: preview skills to add + draft catalog.json entries (preview by default; --apply backs up, journals and writes)', tr: 'collection add <owner/repo> [--name <koleksiyon>] [--path <önekin>] [--apply] [--json]  GitHub depo arşivinden yeni koleksiyon kaydet: eklenecek skill\'ler + draft catalog.json girdileri (varsayılan önizleme; --apply yedekler, günlüğe yazar ve yazar)' }, valueFlags: ['name', 'path'], booleanFlags: ['apply', 'json'] },
  { path: ['apply'], usage: { en: 'apply [--update <id>] [--json] [name...]  Apply approved updates + sync (validates skill names; optional skillsCliVersion pin from user config; --json structured result)', tr: 'apply [--update <id>] [--json] [isim...]  Onaylanan güncellemeleri uygula + senkronla (skill adlarını doğrular; kullanıcı config\'inde isteğe bağlı skillsCliVersion sabitlemesi; --json yapılandırılmış sonuç)' }, valueFlags: ['update'], booleanFlags: ['json'] },
  { path: ['sync'], usage: { en: 'sync [--dry-run] [--json] [--verbose] [--set <name>|none] [--save] [--adopt <harness>/<name>] [--prune-redundant] [--apply]  Hub→agent sync (--adopt / --prune-redundant apply only with --apply)', tr: 'sync [--dry-run] [--json] [--verbose] [--set <ad>|none] [--save] [--adopt <harness>/<ad>] [--prune-redundant] [--apply]  Hub→ajan senkronu (--adopt / --prune-redundant yalnız --apply ile uygular)' }, valueFlags: ['set', 'adopt'], booleanFlags: ['dry-run', 'json', 'save', 'prune-redundant', 'apply'] },
  { path: ['skill-set', 'list'], usage: { en: 'skill-set list [--json]  List skill sets defined in hub.json / user config', tr: 'skill-set list [--json]  hub.json / kullanıcı config\'indeki skill setlerini listeler' }, booleanFlags: ['json'] },
  { path: ['skill-set', 'show'], usage: { en: 'skill-set show <name> [--json]  Show which hub skills a set selects', tr: 'skill-set show <ad> [--json]  Bir setin hangi hub skill\'lerini seçtiğini gösterir' }, booleanFlags: ['json'] },
  { path: ['skill', 'install'], usage: { en: 'skill install [--apply] [--json]  Install the agent skill that ships with wisehub into the hub (preview by default; --apply writes, backs up an older copy, then syncs)', tr: 'skill install [--apply] [--json]  wisehub ile gelen agent skill\'ini hub\'a kurar (varsayılan önizleme; --apply yazar, eski kopyayı yedekler, sonra sync eder)' }, booleanFlags: ['apply', 'json'] },
  { path: ['export-hub'], usage: { en: 'export-hub [file] [--json]  Export hub + lock + integrity manifest as tar.gz (default: ~/wisehub-export-<date>.tar.gz)', tr: 'export-hub [dosya] [--json]  Hub + lock + bütünlük manifestini tar.gz olarak dışa aktar (default: ~/wisehub-export-<tarih>.tar.gz)' }, booleanFlags: ['json'] },
  { path: ['import-hub'], usage: { en: 'import-hub <file> [--apply] [--no-verify] [--json]  Compare/apply archive (verifies .wisehub-manifest.json; symlinks refused)', tr: 'import-hub <dosya> [--apply] [--no-verify] [--json]  Archive\'ı karşılaştır/uygula (.wisehub-manifest.json doğrular; symlink reddedilir)' }, booleanFlags: ['apply', 'no-verify', 'json'] },
  { path: ['marketplace'], usage: { en: 'marketplace [--format claude|codex|agent-plugins|all] [--out <dir>] [--apply] [--json]  Export the hub as a plugin marketplace (one plugin per setup: skills, agents, MCP; .claude-plugin/marketplace.json or Agent Plugins packages; preview by default; --apply backs up + journals)', tr: 'marketplace [--format claude|codex|agent-plugins|all] [--out <dizin>] [--apply] [--json]  Hub\'ı eklenti pazarı olarak dışa aktar (setup başına bir eklenti: skill, agent, MCP; .claude-plugin/marketplace.json veya Agent Plugins paketleri; varsayılan önizleme; --apply yedekleyip yazar)' }, valueFlags: ['format', 'out'], booleanFlags: ['apply', 'json'] },
  { path: ['harnesses'], usage: { en: 'harnesses [--json]      Harness table (6 built-ins + custom; enabled/detected)', tr: 'harnesses [--json]      Harness tablosu (6 yerleşik + custom; etkin/tespit edildi)' }, booleanFlags: ['json'] },
  { path: ['config'], usage: { en: 'config                  Print the effective config as JSON', tr: 'config                  Etkin config\'i JSON olarak yaz' } },
  { path: ['hub', 'pull'], usage: { en: 'hub pull [--no-sync] [--verify-signature] [--key <file>]  Update the company hub with git pull (+ verify signature + sync)', tr: 'hub pull [--no-sync] [--verify-signature] [--key <dosya>]  Şirket hub\'ını git pull ile güncelle (+ imza doğrula + senkron)' }, valueFlags: ['key'], booleanFlags: ['no-sync', 'verify-signature'] },
  { path: ['setup', 'list'], usage: { en: 'setup list [--refresh] [--source <name>]  List setups (--refresh updates sources via git)', tr: 'setup list [--refresh] [--source <ad>]  Setup\'ları listele (--refresh kaynakları git ile günceller)' }, valueFlags: ['source'], booleanFlags: ['refresh'] },
  { path: ['setup', 'show'], usage: { en: 'setup show <name>       Setup content + install plan (read-only preview)', tr: 'setup show <ad>         Setup içeriği + kurulum planı (salt-önizleme)' } },
  { path: ['setup', 'install'], usage: { en: 'setup install <name> [--apply] [--locked]  Install setup (default preview; --apply writes; --locked requires exact hub.lock.json match)', tr: 'setup install <ad> [--apply] [--locked]  Setup kur (varsayılan önizleme; --apply yazar; --locked tam hub.lock.json eşleşmesi ister)' }, booleanFlags: ['apply', 'locked'] },
  { path: ['setup', 'uninstall'], usage: { en: 'setup uninstall <name> [--apply] [--json]  Uninstall a hub setup (skills, agents, MCP) from the harnesses (preview by default; --apply backs up + writes)', tr: 'setup uninstall <ad> [--apply] [--json]  Hub setup\'ını (skill, agent, MCP) harness\'lerden kaldır (varsayılan önizleme; --apply yedekleyip yazar)' }, booleanFlags: ['apply', 'json'] },
  { path: ['setup', 'publish'], usage: { en: 'setup publish <file> [--apply]  Publish a setup file to the hub (setups/<name>.json; preview by default; --apply writes)', tr: 'setup publish <dosya> [--apply]  Setup dosyasını hub\'a yayınla (setups/<ad>.json; varsayılan önizleme; --apply yazar)' }, booleanFlags: ['apply'] },
  { path: ['scan'], usage: { en: 'scan [dir] [--json]     Scan the project and recommend setups by technology', tr: 'scan [dizin] [--json]   Projeyi tara, teknolojilere göre setup öner' }, booleanFlags: ['json'] },
  { path: ['site'], usage: { en: 'site [--out <dir>]      Generate a static web catalog from hub content (default: ./wisehub-site)', tr: 'site [--out <dizin>]     Hub içeriğinden statik web kataloğu üret (default: ./wisehub-site)' }, valueFlags: ['out'] },
  { path: ['serve'], usage: { en: 'serve [--port <port>]   Serve the catalog on localhost (127.0.0.1, default port 4173)', tr: 'serve [--port <port>]    Kataloğu localhost\'ta aç (127.0.0.1, default port 4173)' }, valueFlags: ['port'] },
  { path: ['version'], usage: { en: 'version [--json]        Print CLI version and check hub minCliVersion compatibility', tr: 'version [--json]        CLI sürümünü yazdırır ve hub minCliVersion uyumluluğunu kontrol eder' }, booleanFlags: ['json'] },
  { path: ['deps', 'list'], usage: { en: 'deps list [--json]      List skill dependency declarations (deps.json)', tr: 'deps list [--json]      Skill bağımlılık bildirimlerini listeler (deps.json)' }, booleanFlags: ['json'] },
  { path: ['deps', 'check'], usage: { en: 'deps check [--strict] [--json]  Check hub refs, cycles, PATH commands and env names (--strict fails on warnings)', tr: 'deps check [--strict] [--json]  Hub başvurularını, döngüleri, PATH komutlarını ve env adlarını denetler (--strict uyarılarda da başarısız olur)' }, booleanFlags: ['strict', 'json'] },
  { path: ['deps', 'tree'], usage: { en: 'deps tree <skill> [--json]  Show transitive dependencies for a skill', tr: 'deps tree <skill> [--json]  Bir skill\'in geçişli bağımlılıklarını gösterir' }, booleanFlags: ['json'] },
  { path: ['profile', 'list'], usage: { en: 'profile list [--json]     List project profiles (profiles/*.json)', tr: 'profile list [--json]     Proje profillerini listeler (profiles/*.json)' }, booleanFlags: ['json'] },
  { path: ['profile', 'show'], usage: { en: 'profile show <name> [--json]  Show a project profile and missing hub references', tr: 'profile show <ad> [--json]  Proje profilini ve eksik hub referanslarını gösterir' }, booleanFlags: ['json'] },
  { path: ['profile', 'match'], usage: { en: 'profile match [dir] [--json]  Match a project\'s detected tags against profiles', tr: 'profile match [dizin] [--json]  Projenin algılanan etiketlerini profillerle eşleştirir' }, booleanFlags: ['json'] },
  { path: ['profile', 'create'], usage: { en: 'profile create <name> [dir] [--apply] [--json]  Capture a project profile (preview; --apply writes)', tr: 'profile create <ad> [dizin] [--apply] [--json]  Projeden profil yakalar (önizleme; --apply yazar)' }, booleanFlags: ['apply', 'json'] },
  { path: ['eval'], usage: { en: 'eval [skill...] [--min-score <n>] [--model <name[,name...]>] [--scenarios] [--json]  Static skill quality evaluation (rubric; optional model review/scenarios/comparison)', tr: 'eval [skill...] [--min-score <n>] [--model <ad[,ad...]>] [--scenarios] [--json]  Statik skill kalite değerlendirmesi (rubrik; isteğe bağlı model incelemesi/senaryolar/karşılaştırma)' }, valueFlags: ['min-score', 'model'], booleanFlags: ['scenarios', 'json'] },
  { path: ['context'], usage: { en: 'context [--collisions] [--fitness] [--json]   Context budget report (description tokens per harness/collection, Agent Skills limits; --collisions: near-duplicate descriptions; --fitness: per-skill fitness score)', tr: 'context [--collisions] [--fitness] [--json]   Context bütçesi raporu (harness/koleksiyon başına description token, Agent Skills limitleri; --collisions: birbirine benzeyen açıklamalar; --fitness: skill başına fitness skoru)' }, valueFlags: [], booleanFlags: ['json', 'collisions', 'fitness'] },
  { path: ['registry', 'index'], usage: { en: 'registry index [--json]  Print the machine-readable registry catalog (read-only)', tr: 'registry index [--json]  Makine-okunur registry kataloğunu yazdırır (salt-okunur)' }, booleanFlags: ['json'] },
  { path: ['registry', 'serve'], usage: { en: 'registry serve [--port <port>] [--bind <addr>] [--trusted-proxy] [--trusted-proxies <cidrs>] [--roles-file <file>] [--jwks-file <file>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>] [--allowed-hosts <hosts>] [--audit-actor]  Serve catalog portal + registry API (default 127.0.0.1:4180; optional SSO proxy/JWKS roles; --allowed-hosts: extra host names accepted on loopback binds; --audit-actor with --trusted-proxy: record the authenticated user on audit rows)', tr: 'registry serve [--port <port>] [--bind <adres>] [--trusted-proxy] [--trusted-proxies <cidrler>] [--roles-file <dosya>] [--jwks-file <dosya>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>] [--allowed-hosts <ana makineler>] [--audit-actor]  Katalog portalı + registry API\'sini açar (varsayılan 127.0.0.1:4180; isteğe bağlı SSO proxy/JWKS rolleri; --allowed-hosts: loopback bind\'de kabul edilen ek ana makine adları; --trusted-proxy ile --audit-actor: kimliği doğrulanmış kullanıcıyı audit satırlarına yazar)' }, valueFlags: ['port', 'bind', 'trusted-proxies', 'roles-file', 'jwks-file', 'jwt-issuer', 'jwt-audience', 'rate-limit', 'allowed-hosts'], booleanFlags: ['trusted-proxy', 'audit-actor'] },
  { path: ['registry', 'audit'], usage: { en: 'registry audit [--limit <n>] [--verify] [--json]  Show the publish/queue audit log (--verify checks the hash chain)', tr: 'registry audit [--limit <n>] [--verify] [--json]  Yayın/kuyruk denetim günlüğünü gösterir (--verify hash zincirini doğrular)' }, valueFlags: ['limit'], booleanFlags: ['verify', 'json'] },
  { path: ['registry', 'gate'], usage: { en: 'registry gate [--min-score <n>] [--strict] [--json]  Run the hub CI gate (catalog, doctor, security, eval, deps, lock)', tr: 'registry gate [--min-score <n>] [--strict] [--json]  Hub CI kapısını çalıştırır (catalog, doctor, security, eval, deps, lock)' }, valueFlags: ['min-score'], booleanFlags: ['strict', 'json'] },
  { path: ['registry', 'submit'], usage: { en: 'registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]  Validate and queue a submission (preview by default; --apply writes)', tr: 'registry submit <dosya> [--type setup|profile] [--note <metin>] [--by <ad>] [--apply] [--json]  Gönderimi doğrular ve kuyruğa alır (varsayılan önizleme; --apply yazar)' }, valueFlags: ['type', 'note', 'by'], booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'queue', 'list'], usage: { en: 'registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]  List queued submissions', tr: 'registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]  Kuyruktaki gönderimleri listeler' }, valueFlags: ['status', 'limit'], booleanFlags: ['json'] },
  { path: ['registry', 'queue', 'show'], usage: { en: 'registry queue show <id> [--json]  Show one queued submission', tr: 'registry queue show <id> [--json]  Bir gönderimi gösterir' }, booleanFlags: ['json'] },
  { path: ['registry', 'queue', 'approve'], usage: { en: 'registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]  Approve a submission and write it to the hub (preview; --apply writes)', tr: 'registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]  Gönderimi onaylayıp hub\'a yazar (önizleme; --apply yazar)' }, valueFlags: ['by', 'reason'], booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'queue', 'reject'], usage: { en: 'registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]  Reject a submission with a reason (preview; --apply writes)', tr: 'registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]  Gönderimi gerekçeyle reddeder (önizleme; --apply yazar)' }, valueFlags: ['by', 'reason'], booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'queue', 'prune'], usage: { en: 'registry queue prune [--status approved|rejected] [--older-than <days>] [--apply] [--json]  Remove decided submissions older than N days (preview by default; --apply writes)', tr: 'registry queue prune [--status approved|rejected] [--older-than <gün>] [--apply] [--json]  N günden eski karara bağlanmış gönderimleri kaldırır (önizleme varsayılan; --apply yazar)' }, valueFlags: ['status', 'older-than'], booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'history'], usage: { en: 'registry history <item> [--limit <n>] [--json]  Show Git/snapshot/lock version history for a catalog item (read-only)', tr: 'registry history <öğe> [--limit <n>] [--json]  Katalog öğesi için Git/snapshot/lock sürüm geçmişini gösterir (salt-okunur)' }, valueFlags: ['limit'], booleanFlags: ['json'] },
  { path: ['registry', 'keygen'], usage: { en: 'registry keygen [--json]  Generate a local Ed25519 signing keypair and trust it locally', tr: 'registry keygen [--json]  Yerel Ed25519 imza anahtar çifti üretir ve yerelde güvenilir sayar' }, booleanFlags: ['json'] },
  { path: ['registry', 'sign'], usage: { en: 'registry sign [--apply] [--json]  Sign hub.lock.json and catalog summary into hub.signatures.json (preview by default)', tr: 'registry sign [--apply] [--json]  hub.lock.json ve katalog özetini hub.signatures.json içine imzalar (varsayılan önizleme)' }, booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'trust-key'], usage: { en: 'registry trust-key <file> [--apply] [--json]  Add an Ed25519 public key to the local trust store (preview by default)', tr: 'registry trust-key <dosya> [--apply] [--json]  Ed25519 açık anahtarını yerel güven deposuna ekler (varsayılan önizleme)' }, booleanFlags: ['apply', 'json'] },
  { path: ['registry', 'verify-signature'], usage: { en: 'registry verify-signature [--key <file>] [--json]  Verify hub.signatures.json with local/trusted keys (read-only)', tr: 'registry verify-signature [--key <dosya>] [--json]  hub.signatures.json imzasını yerel/güvenilen anahtarlarla doğrular (salt-okunur)' }, valueFlags: ['key'], booleanFlags: ['json'] },
  { path: ['registry', 'stats'], usage: { en: 'registry stats [--json]  Show opt-in local usage/install counters (read-only)', tr: 'registry stats [--json]  Opt-in yerel kullanım/kurulum sayaçlarını gösterir (salt-okunur)' }, booleanFlags: ['json'] },
  { path: ['lock'], usage: { en: 'lock [--apply] [--json]  Create/update hub.lock.json (skill versions + hashes; preview by default)', tr: 'lock [--apply] [--json]  hub.lock.json oluşturur/günceller (skill sürümleri + hash\'ler; varsayılan önizleme)' }, booleanFlags: ['apply', 'json'] },
  { path: ['outdated'], usage: { en: 'outdated [--upstream] [--json]  Compare hub skills against hub.lock.json (--upstream: network GitHub/npm check)', tr: 'outdated [--upstream] [--json]  Hub skill\'lerini hub.lock.json ile karşılaştırır (--upstream: ağ üzerinden GitHub/npm kontrolü)' }, booleanFlags: ['upstream', 'json'] },
  { path: ['env', 'snapshot'], usage: { en: 'env snapshot [--json] [--out <file>]  Capture AI harness environment snapshot (secret-free)', tr: 'env snapshot [--json] [--out <dosya>]  AI harness ortam snapshot\'ı alır (secret içermez)' }, valueFlags: ['out'], booleanFlags: ['json'] },
  { path: ['env', 'compare'], usage: { en: 'env compare <file> [<file2>] [--json]  Compare environment snapshots (or one snapshot to current)', tr: 'env compare <dosya> [<dosya2>] [--json]  Ortam snapshot\'larını (veya bir snapshot\'ı güncel ortamla) karşılaştırır' }, booleanFlags: ['json'] },
  { path: ['project', 'detect'], usage: { en: 'project detect [dir] [--json]  Detect project tags, matching profiles, and local .wise profile', tr: 'project detect [dizin] [--json]  Proje etiketlerini, eşleşen profilleri ve yerel .wise profilini tespit eder' }, booleanFlags: ['json'] },
  { path: ['project', 'apply'], usage: { en: 'project apply <profile> [dir] [--apply] [--install] [--locked] [--json]  Write .wise/profile.json; --install also installs profile setups (preview by default)', tr: 'project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]  .wise/profile.json yazar; --install profil setup\'larını da kurar (varsayılan önizleme)' }, booleanFlags: ['apply', 'install', 'locked', 'json'] },
  { path: ['project', 'report'], usage: { en: 'project report [dir] [--json]  Report project tags, local profile, hub profile, and recommendations', tr: 'project report [dizin] [--json]  Proje etiketleri, yerel profil, hub profili ve önerileri raporlar' }, booleanFlags: ['json'] },
];

// Tam yardım metninin başlık/dipnot satırları (gövde COMMANDS'tan üretilir).
const HELP_FRAME = {
  en: {
    head: 'wisehub (aliases: wsh, legacy wise-skill-hub) — hub → agent skill sync + update checks\n\nUsage:',
    tail: 'Note: registry is read-only by default; setting WISE_SKILL_HUB_REGISTRY_TOKEN enables authenticated setup/profile publishing.',
  },
  tr: {
    head: 'wisehub (kısa alias: wsh; legacy: wise-skill-hub) — hub → ajan skill senkronu + güncelleme kontrolü\n\nKullanım:',
    tail: 'Not: registry varsayılan olarak salt-okunurdur; WISE_SKILL_HUB_REGISTRY_TOKEN ayarlanırsa token\'lı setup/profil yayınlama açılır.',
  },
};

// Kullanım hataları / odaklı yardım metinleri (messages.js'e dokunmadan; aynı {param} sözdizimi).
const CLI_TEXT = {
  en: {
    'usage.header': 'Usage:',
    'usage.otherSubcommands': 'Other subcommands of "wisehub {parent}": {subs}',
    'usage.unknownFlag': 'Unknown flag "--{flag}" for command "{command}". Run "wisehub {command} --help".',
    'usage.invalidBoolean': 'Invalid value "{value}" for boolean flag "--{flag}" (expected true|false|1|0|yes|no|on|off). Run "wisehub {command} --help".',
    'usage.fatalHint': 'Run with --verbose for details.',
  },
  tr: {
    'usage.header': 'Kullanım:',
    'usage.otherSubcommands': '"wisehub {parent}" için diğer alt komutlar: {subs}',
    'usage.unknownFlag': '"{command}" komutu için bilinmeyen bayrak "--{flag}". "wisehub {command} --help" çalıştırın.',
    'usage.invalidBoolean': '"--{flag}" boolean bayrağı için geçersiz değer "{value}" (beklenen true|false|1|0|yes|no|on|off). "wisehub {command} --help" çalıştırın.',
    'usage.fatalHint': 'Ayrıntılar için --verbose ile çalıştırın.',
  },
};

const BOOL_TRUE = new Set(['true', '1', 'yes', 'on']);
const BOOL_FALSE = new Set(['false', '0', 'no', 'off']);

function normLang(lang) {
  return lang === 'tr' ? 'tr' : 'en';
}

// messages.t ile aynı {param} dönüştürmesi; tablo CLI_TEXT.
function text(lang, key, params = {}) {
  const table = CLI_TEXT[normLang(lang)];
  if (!Object.prototype.hasOwnProperty.call(table, key)) {
    throw new Error(`Bilinmeyen CLI metin anahtarı: ${key}`);
  }
  const p = params || {};
  return table[key].replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(p, name) ? String(p[name]) : match
  );
}

// 'true|1|yes|on' → true, 'false|0|no|off' → false (büyük/küçük harf duyarsız); aksi halde null.
function parseBoolLiteral(value) {
  if (typeof value !== 'string') return null;
  const v = value.toLowerCase();
  if (BOOL_TRUE.has(v)) return true;
  if (BOOL_FALSE.has(v)) return false;
  return null;
}

function samePath(a, b) {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function startsWith(path, prefix) {
  return prefix.length <= path.length && prefix.every((t, i) => t === path[i]);
}

function allFlagsOf(entry) {
  return [...(entry.valueFlags || []), ...(entry.booleanFlags || [])];
}

// Derin dondur: çağıranlar belirtimi kazıyamaz.
for (const entry of COMMANDS) {
  Object.freeze(entry.path);
  Object.freeze(entry.usage.en);
  Object.freeze(entry.usage.tr);
  Object.freeze(entry.usage);
  if (entry.valueFlags) Object.freeze(entry.valueFlags);
  if (entry.booleanFlags) Object.freeze(entry.booleanFlags);
  Object.freeze(entry);
}
Object.freeze(COMMANDS);
Object.freeze(GLOBAL_BOOLEAN_FLAGS);

const ALL_VALUE_FLAGS = new Set(COMMANDS.flatMap((c) => c.valueFlags || []));
const ALL_BOOLEAN_FLAGS = new Set(COMMANDS.flatMap((c) => c.booleanFlags || []));
const COMMAND_NAMES = new Set(COMMANDS.map((c) => c.path[0]));

/** Tam yardım metni (HELP_EN / HELP_TR kaynağı). */
function helpText(lang) {
  const frame = HELP_FRAME[normLang(lang)];
  return [frame.head, ...COMMANDS.map((c) => `  wisehub ${c.usage[normLang(lang)]}`), '', frame.tail].join('\n');
}

/** Belirli bir komut yolunun girdisi; yoksa null. */
function findEntry(path) {
  return COMMANDS.find((c) => samePath(c.path, path)) || null;
}

/** `path` altında (kendisi dahil) tüm girdiler, yardım sırasında. */
function entriesUnder(path) {
  return COMMANDS.filter((c) => startsWith(c.path, path));
}

function hasChildren(path) {
  return COMMANDS.some((c) => c.path.length > path.length && startsWith(c.path, path));
}

/**
 * Komut + pozisyonel argümanların belirtimle eşleşen en derin önek uzunluğu (0 = bilinmeyen komut).
 * Grup düğümleri (kendi girdisi olmayan `mcp`, `registry queue`) da eşleşir: `['mcp', 'nope']` → 1.
 */
function matchDepth(tokens) {
  let depth = 0;
  for (let d = 1; d <= tokens.length; d++) {
    if (COMMANDS.some((c) => c.path.length >= d && samePath(c.path.slice(0, d), tokens.slice(0, d)))) depth = d;
  }
  return depth;
}

/**
 * Komut + pozisyonel argümanlardan en derin eşleşen komutu çözer.
 * Bilinmeyen komutta null. Grup (alt komutu eksik, örn. `mcp` tek başına veya `mcp nope`) için
 * `entry` null'dur ve allow-list alt ağacın birleşimidir; böylece "alt komut eksik" hatası
 * "bilinmeyen bayrak"la gölgelenmez.
 * @returns {{ entry: CommandSpec|null, prefix: string[], command: string, isGroup: boolean, allowed: Set<string> } | null}
 */
function resolveCommand(cmd, rest = []) {
  if (typeof cmd !== 'string') return null;
  const tokens = [cmd, ...(Array.isArray(rest) ? rest : [])];
  const depth = matchDepth(tokens);
  if (depth === 0) return null;
  const prefix = tokens.slice(0, depth);
  const isGroup = hasChildren(prefix);
  const allowed = new Set(GLOBAL_BOOLEAN_FLAGS);
  for (const c of entriesUnder(prefix)) {
    for (const f of allFlagsOf(c)) allowed.add(f);
  }
  return { entry: findEntry(prefix), prefix, command: prefix.join(' '), isGroup, allowed };
}

/**
 * Kullanım hatalarını toplar: parseCliArgs'in boolean değer hataları + allow-list dışı bayraklar.
 * Bilinmeyen komutta [] (bilinmeyen komut hatası önceliklidir).
 * @returns {Array<{ kind: 'invalid-boolean'|'unknown-flag', flag: string, value?: string, command: string }>}
 */
function collectUsageErrors({ cmd, rest = [], flags = {}, parseErrors = [] } = {}) {
  const resolved = resolveCommand(cmd, rest);
  if (!resolved) return [];
  const out = [];
  for (const pe of parseErrors) {
    out.push({ kind: 'invalid-boolean', flag: pe.flag, value: pe.value, command: resolved.command });
  }
  for (const key of Object.keys(flags)) {
    if (!resolved.allowed.has(key)) out.push({ kind: 'unknown-flag', flag: key, command: resolved.command });
  }
  return out;
}

/** Kullanım hatası nesnesini UI dilinde tek satıra çevirir. */
function formatError(lang, err) {
  if (err && err.kind === 'invalid-boolean') {
    return text(lang, 'usage.invalidBoolean', { flag: err.flag, value: err.value, command: err.command });
  }
  return text(lang, 'usage.unknownFlag', { flag: err && err.flag, command: err && err.command });
}

/**
 * Komut odaklı yardım: en derin eşleşen komut yolu altındaki tüm yardım satırları
 * (+ alt komutsa kardeş alt komutları veren tek satırlık ipucu). Bilinmeyen komutta null.
 * Örn. `registry queue show` → show satırı + "diğer alt komutlar: list, approve, reject";
 * bilinmeyen alt komut (`mcp nope`) → üst komutun (`mcp`) tüm satırları.
 * @returns {string[] | null}
 */
function focusedHelp(cmd, rest = [], lang = 'en') {
  const L = normLang(lang);
  if (typeof cmd !== 'string') return null;
  const tokens = [cmd, ...(Array.isArray(rest) ? rest : [])];
  const depth = matchDepth(tokens);
  if (depth === 0) return null;
  const prefix = tokens.slice(0, depth);
  const lines = [text(L, 'usage.header'), ...entriesUnder(prefix).map((c) => `  wisehub ${c.usage[L]}`)];
  if (depth >= 2) {
    const parent = prefix.slice(0, -1);
    const siblings = COMMANDS
      .filter((c) => c.path.length === depth && samePath(c.path.slice(0, -1), parent) && !samePath(c.path, prefix))
      .map((c) => c.path[depth - 1]);
    if (siblings.length) {
      lines.push(text(L, 'usage.otherSubcommands', { parent: parent.join(' '), subs: siblings.join(', ') }));
    }
  }
  return lines;
}

module.exports = {
  COMMANDS,
  COMMAND_NAMES,
  GLOBAL_BOOLEAN_FLAGS,
  ALL_VALUE_FLAGS,
  ALL_BOOLEAN_FLAGS,
  HELP_FRAME,
  text,
  parseBoolLiteral,
  helpText,
  findEntry,
  entriesUnder,
  hasChildren,
  matchDepth,
  resolveCommand,
  collectUsageErrors,
  formatError,
  focusedHelp,
};
