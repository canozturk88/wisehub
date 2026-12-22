'use strict';

(function () {
  const SUPPORTED_LANGS = ['en', 'tr'];
  const COPY_LABELS = {
    copy: { en: 'Copy', tr: 'Kopyala' },
    copied: { en: 'Copied', tr: 'Kopyalandı' },
  };
  const META = {
    title: {
      en: 'wisehub — One Git hub. Every coding harness.',
      tr: "wisehub — Tek Git hub'ı. Tüm kodlama harness'ları.",
    },
    description: {
      en: "wisehub keeps your team's skills, agents, MCP servers, and setups in one Git hub and syncs them across coding harnesses with preview, backups, and zero npm dependencies.",
      tr: "wisehub; ekibinizin skill, agent, MCP sunucu ve proje setup'larını tek bir Git hub'ında tutar ve önizleme, yedekleme ve sıfır npm bağımlılığıyla kodlama harness'larına dağıtır.",
    },
  };

  const HARNESSES = {
    claude: {
      name: 'claude',
      rows: [
        ['skills', '~/.claude/skills'],
        ['agents', '~/.claude/agents'],
        ['mcp', '~/.claude.json'],
        ['hooks', '~/.claude/settings.json'],
      ],
    },
    opencode: {
      name: 'opencode',
      rows: [
        ['skills', '~/.config/opencode/skills'],
        ['agents', '~/.config/opencode/agent'],
        ['mcp', '—'],
        ['hooks', { en: 'plugins (metadata only)', tr: 'plugins (yalnız metadata)' }],
      ],
    },
    pi: {
      name: 'pi',
      rows: [
        ['skills', '~/.pi/agent/skills'],
        ['agents', '—'],
        ['mcp', '—'],
        ['hooks', { en: 'extensions (metadata only)', tr: 'extensions (yalnız metadata)' }],
      ],
    },
    codex: {
      name: 'codex',
      rows: [
        ['skills', '~/.codex/skills'],
        ['agents', '~/.codex/agents'],
        ['mcp', '~/.codex/config.toml'],
        ['hooks', '~/.codex/hooks.json'],
      ],
    },
    cursor: {
      name: 'cursor',
      rows: [
        ['skills', '~/.cursor/skills'],
        ['agents', '—'],
        ['mcp', '~/.cursor/mcp.json'],
        ['hooks', '~/.cursor/hooks.json'],
      ],
    },
    copilot: {
      name: 'copilot',
      rows: [
        ['skills', '~/.copilot/skills'],
        ['agents', '—'],
        ['mcp', '—'],
        ['hooks', '—'],
      ],
    },
  };

  const ANATOMY = {
    skills: {
      path: 'skills/<name>/SKILL.md',
      title: 'skills/',
      desc: {
        en: 'Reusable instructions with optional deps.json declarations, semver ranges, and behavioral scenarios. Linked into every enabled harness.',
        tr: "İsteğe bağlı deps.json bildirimleri, semver aralıkları ve davranışsal senaryolarla yeniden kullanılabilir talimatlar. Etkin her harness'a bağlanır.",
      },
      cmd: 'wisehub deps check --strict',
    },
    agents: {
      path: 'agents/<name>.md',
      title: 'agents/',
      desc: {
        en: 'Markdown agent definitions. Codex receives a generated TOML equivalent; the other supported harnesses receive the canonical Markdown file.',
        tr: 'Markdown agent tanımları. Codex üretilmiş TOML karşılığını alır; desteklenen diğer harness\'lar kanonik Markdown dosyasını alır.',
      },
      cmd: 'wisehub doctor --strict',
    },
    mcp: {
      path: 'mcp/<name>.json',
      title: 'mcp/',
      desc: {
        en: 'MCP server definitions with environment variable names only. Values are expanded at install time and never printed or embedded in catalogs.',
        tr: "Yalnız ortam değişkeni adlarını içeren MCP sunucu tanımları. Değerler kurulum sırasında açılır; asla yazdırılmaz veya katalog içine gömülmez.",
      },
      cmd: 'wisehub mcp doctor --json',
    },
    setups: {
      path: 'setups/<name>.json',
      title: 'setups/',
      desc: {
        en: 'Recommended bundles of skills, agents, and MCP servers. Preview the plan, then apply with a timestamped backup and lockfile entry.',
        tr: 'Skill, agent ve MCP sunucularının önerilen paketleri. Planı önizleyin; ardından zaman damgalı yedek ve lockfile kaydıyla uygulayın.',
      },
      cmd: 'wisehub setup install postgres',
    },
    profiles: {
      path: 'profiles/<name>.json',
      title: 'profiles/',
      desc: {
        en: "Project archetypes matched against detected technology tags. project apply writes .wise/profile.json and can install the profile's setups.",
        tr: "Algılanan teknoloji etiketleriyle eşleşen proje arketipleri. project apply .wise/profile.json yazar ve profilin setup'larını kurabilir.",
      },
      cmd: 'wisehub profile match',
    },
    hooks: {
      path: 'hooks/<name>.json',
      title: 'hooks/',
      desc: {
        en: 'Managed hook definitions for Claude, Codex, and Cursor. Install or remove exact generated entries with preview and backup safety.',
        tr: 'Claude, Codex ve Cursor için yönetilen hook tanımları. Üretilen kayıtları önizleme ve yedek güvenliğiyle kurun veya kaldırın.',
      },
      cmd: 'wisehub hooks status',
    },
    catalog: {
      path: 'catalog.json',
      title: 'catalog.json',
      desc: {
        en: 'Optional ownership, status, tags, review, and changelog metadata. Drives trust badges and search in the registry portal and API.',
        tr: "İsteğe bağlı sahiplik, durum, etiket, inceleme ve değişiklik günlüğü metadata'sı. Registry portalı ve API'sindeki güven rozetlerini ve aramayı besler.",
      },
      cmd: 'wisehub registry index --json',
    },
    hub: {
      path: 'hub.json',
      title: 'hub.json',
      desc: {
        en: 'Hub-wide defaults: default setups, protected names, setup sources, update checks, and language. User config overrides it.',
        tr: "Hub geneli varsayılanlar: varsayılan setup'lar, korunan adlar, setup kaynakları, güncelleme kontrolleri ve dil. Kullanıcı config'i bunu geçersiz kılar.",
      },
      cmd: 'wisehub config',
    },
  };

  const TASKS = {
    onboard: {
      title: { en: 'Onboard a developer', tr: 'Bir geliştiriciyi kur' },
      desc: {
        en: 'Clone the team hub, write the user config, detect installed harnesses, link them after approval, and verify the result with a strict health check.',
        tr: 'Ekip hub\'ını klonla, kullanıcı config\'ini yaz, kurulu harness\'ları algıla, onay sonrası bağla ve sonucu katı bir sağlık kontrolüyle doğrula.',
      },
      commands: [
        { cmd: 'wisehub init <hub-url>', note: { en: 'clones, configures, previews, then syncs', tr: 'klonlar, yapılandırır, önizler, sonra senkronlar' } },
        { cmd: 'wisehub doctor --strict', note: { en: 'fails on warnings; exits 1 on problems', tr: 'uyarılarda da başarısız olur; sorunda çıkış 1' } },
      ],
    },
    recommend: {
      title: { en: 'Recommend a setup', tr: 'Bir setup öner' },
      desc: {
        en: 'Read the project from manifests only — never .env files — rank matching hub setups by tag score, then preview or install the chosen setup.',
        tr: 'Projeyi yalnız manifest dosyalarından oku — .env dosyalarını asla — eşleşen hub setup\'larını etiket puanına göre sırala, sonra seçilen setup\'ı önizle veya kur.',
      },
      commands: [
        { cmd: 'wisehub scan --json', note: { en: 'detected tags + ranked setups', tr: 'algılanan etiketler + sıralı setup\'lar' } },
        { cmd: 'wisehub setup install <name>', note: { en: 'preview only; add --apply with approval', tr: 'yalnız önizleme; onayla --apply ekleyin' } },
      ],
    },
    audit: {
      title: { en: 'Audit before sharing', tr: 'Paylaşmadan önce denetle' },
      desc: {
        en: 'Run static health, security, dependency, and lock checks offline. High or medium findings block registry submissions and CI gates.',
        tr: 'Statik sağlık, güvenlik, bağımlılık ve lock kontrollerini çevrimdışı çalıştır. Yüksek veya orta bulgular registry gönderimlerini ve CI kapılarını engeller.',
      },
      commands: [
        { cmd: 'wisehub security scan --strict', note: { en: 'heuristic risk patterns, secret-safe', tr: 'sezgisel risk desenleri, secret-güvenli' } },
        { cmd: 'wisehub registry gate --strict', note: { en: 'catalog, doctor, security, eval, deps, lock', tr: 'catalog, doctor, security, eval, deps, lock' } },
      ],
    },
    share: {
      title: { en: 'Share the catalog', tr: 'Kataloğu paylaş' },
      desc: {
        en: 'Generate a single-file static catalog or serve the live registry portal on localhost. Optional SSO, roles, JWKS, and rate limits sit behind a trusted proxy.',
        tr: 'Tek dosyalık statik katalog üret veya canlı registry portalını localhost\'ta sun. İsteğe bağlı SSO, roller, JWKS ve hız sınırları güvenilen proxy arkasında çalışır.',
      },
      commands: [
        { cmd: 'wisehub site --out _site', note: { en: 'self-contained HTML, no external requests', tr: 'kendi kendine yeterli HTML, harici istek yok' } },
        { cmd: 'wisehub registry serve', note: { en: 'portal + API on 127.0.0.1:4180', tr: '127.0.0.1:4180 üzerinde portal + API' } },
      ],
    },
  };

  let currentLang = 'en';
  let activeHarness = 'claude';
  let activeFile = 'skills';
  let activeTask = 'onboard';
  const copyTimers = new WeakMap();

  function readInitialLang() {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromQuery = params.get('lang');
      if (SUPPORTED_LANGS.includes(fromQuery)) return fromQuery;
      const saved = window.localStorage.getItem('wisehub-lang');
      if (SUPPORTED_LANGS.includes(saved)) return saved;
    } catch (err) { /* storage or URL may be unavailable */ }
    try {
      if ((navigator.language || '').toLowerCase().startsWith('tr')) return 'tr';
    } catch (err) { /* keep default */ }
    return 'en';
  }

  function rememberLang(lang) {
    try { window.localStorage.setItem('wisehub-lang', lang); } catch (err) { /* ignore */ }
    try {
      const url = new URL(window.location.href);
      if (lang === 'en') url.searchParams.delete('lang');
      else url.searchParams.set('lang', lang);
      window.history.replaceState(null, '', url.toString());
    } catch (err) { /* ignore */ }
  }

  function setCopyButtonLabel(btn) {
    if (!btn) return;
    const copied = btn.dataset.copied === 'true';
    btn.textContent = copied ? COPY_LABELS.copied[currentLang] : COPY_LABELS.copy[currentLang];
    btn.classList.toggle('copied', copied);
  }

  function applyLanguage(lang) {
    currentLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
    document.documentElement.lang = currentLang;
    document.title = META.title[currentLang];
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', META.description[currentLang]);

    document.querySelectorAll('[data-en]').forEach((el) => {
      const value = el.getAttribute(currentLang === 'tr' ? 'data-tr' : 'data-en');
      if (value !== null) el.textContent = value;
    });

    const docsLink = document.getElementById('docs-link');
    if (docsLink) {
      docsLink.href = currentLang === 'tr'
        ? 'https://github.com/canozturk88/wisehub/blob/main/README.tr.md'
        : 'https://github.com/canozturk88/wisehub#readme';
    }

    const toggle = document.getElementById('lang-toggle');
    if (toggle) {
      toggle.textContent = currentLang === 'tr' ? 'English' : 'Türkçe';
      toggle.setAttribute('aria-label', currentLang === 'tr' ? 'İngilizceye geç' : 'Switch language to Turkish');
    }

    document.querySelectorAll('[data-copy]').forEach(setCopyButtonLabel);
    renderReadout();
    renderAnatomy();
    renderTask();
  }

  function renderReadout() {
    const data = HARNESSES[activeHarness] || HARNESSES.claude;
    const nameEl = document.getElementById('readout-name');
    const rowsEl = document.getElementById('readout-rows');
    if (nameEl) nameEl.textContent = data.name;
    if (!rowsEl) return;
    rowsEl.textContent = '';
    data.rows.forEach(([label, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = typeof value === 'string' ? value : value[currentLang];
      rowsEl.appendChild(dt);
      rowsEl.appendChild(dd);
    });
  }

  function renderAnatomy() {
    const data = ANATOMY[activeFile] || ANATOMY.skills;
    const pathEl = document.getElementById('anatomy-path');
    const titleEl = document.getElementById('anatomy-title');
    const descEl = document.getElementById('anatomy-desc');
    const cmdEl = document.getElementById('anatomy-cmd');
    const copyBtn = document.getElementById('anatomy-copy');
    if (pathEl) pathEl.textContent = data.path;
    if (titleEl) titleEl.textContent = data.title;
    if (descEl) descEl.textContent = data.desc[currentLang];
    if (cmdEl) cmdEl.textContent = data.cmd;
    if (copyBtn) {
      copyBtn.dataset.copy = data.cmd;
      copyBtn.dataset.copied = 'false';
      setCopyButtonLabel(copyBtn);
    }
  }

  function makeCopyButton(command) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-button';
    btn.dataset.copy = command;
    btn.dataset.copied = 'false';
    btn.textContent = COPY_LABELS.copy[currentLang];
    return btn;
  }

  function renderTask() {
    const data = TASKS[activeTask] || TASKS.onboard;
    const titleEl = document.getElementById('task-title');
    const descEl = document.getElementById('task-desc');
    const commandsEl = document.getElementById('task-commands');
    if (titleEl) titleEl.textContent = data.title[currentLang];
    if (descEl) descEl.textContent = data.desc[currentLang];
    if (!commandsEl) return;
    commandsEl.textContent = '';

    data.commands.forEach(({ cmd, note }) => {
      const row = document.createElement('div');
      row.className = 'task-command-row';

      const textWrap = document.createElement('div');
      const code = document.createElement('code');
      const dollar = document.createElement('span');
      dollar.className = 'dollar';
      dollar.setAttribute('aria-hidden', 'true');
      dollar.textContent = '$';
      code.appendChild(dollar);
      code.appendChild(document.createTextNode(' ' + cmd));
      textWrap.appendChild(code);

      if (note) {
        const noteEl = document.createElement('span');
        noteEl.className = 'task-command-note';
        noteEl.textContent = note[currentLang];
        textWrap.appendChild(noteEl);
      }

      row.appendChild(textWrap);
      row.appendChild(makeCopyButton(cmd));
      commandsEl.appendChild(row);
    });
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) { /* fall through to legacy path */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function announce(message) {
    const live = document.getElementById('live-status');
    if (!live) return;
    live.textContent = '';
    window.setTimeout(() => { live.textContent = message; }, 30);
  }

  function handleCopyClick(btn) {
    const text = btn.getAttribute('data-copy');
    if (!text) return;
    copyText(text).then((ok) => {
      if (!ok) return;
      const existing = copyTimers.get(btn);
      if (existing) window.clearTimeout(existing);
      btn.dataset.copied = 'true';
      setCopyButtonLabel(btn);
      announce(COPY_LABELS.copied[currentLang]);
      const timer = window.setTimeout(() => {
        btn.dataset.copied = 'false';
        setCopyButtonLabel(btn);
        copyTimers.delete(btn);
      }, 1600);
      copyTimers.set(btn, timer);
    });
  }

  function selectButtonGroup(selector, attr, activeValue) {
    document.querySelectorAll(selector).forEach((btn) => {
      const isActive = btn.getAttribute(attr) === activeValue;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  document.addEventListener('click', (event) => {
    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      handleCopyClick(copyBtn);
      return;
    }

    const harnessBtn = event.target.closest('[data-harness]');
    if (harnessBtn) {
      const key = harnessBtn.getAttribute('data-harness');
      if (HARNESSES[key]) {
        activeHarness = key;
        selectButtonGroup('[data-harness]', 'data-harness', activeHarness);
        renderReadout();
      }
      return;
    }

    const fileBtn = event.target.closest('[data-file]');
    if (fileBtn) {
      const key = fileBtn.getAttribute('data-file');
      if (ANATOMY[key]) {
        activeFile = key;
        selectButtonGroup('[data-file]', 'data-file', activeFile);
        renderAnatomy();
      }
      return;
    }

    const taskBtn = event.target.closest('[data-task]');
    if (taskBtn) {
      const key = taskBtn.getAttribute('data-task');
      if (TASKS[key]) {
        activeTask = key;
        selectButtonGroup('[data-task]', 'data-task', activeTask);
        renderTask();
      }
      return;
    }

    const langBtn = event.target.closest('#lang-toggle');
    if (langBtn) {
      const next = currentLang === 'en' ? 'tr' : 'en';
      rememberLang(next);
      applyLanguage(next);
    }
  });

  currentLang = readInitialLang();
  applyLanguage(currentLang);
})();
