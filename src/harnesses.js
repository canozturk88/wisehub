'use strict';
// wise-skill-hub — harness adapter tablosu: 6 yerleşik + config'ten custom harness.
// Sıfır bağımlılık, Node >= 22. Sadece okur; dosya yazmaz.

const fs = require('fs');
const { expandHome } = require('./config.js');

/**
 * @typedef {Object} McpConfig
 * @property {'json'|'toml'} format
 * @property {string} configPath
 * @property {string[]} keyPath
 */

/**
 * @typedef {Object} HarnessDef
 * @property {string} id
 * @property {string} label
 * @property {string} skillsDir
 * @property {string|null} agentsDir
 * @property {string} detectPath
 * @property {McpConfig|null} mcp
 */

/**
 * @typedef {Object} HarnessResolved
 * @property {string} id
 * @property {string} label
 * @property {boolean} enabled
 * @property {boolean} detected
 * @property {boolean} custom
 * @property {string|null} skillsDir
 * @property {string|null} agentsDir
 * @property {McpConfig|null} mcp
 */

/** @type {HarnessDef[]} */
const BUILTIN_HARNESSES = [
  {
    id: 'claude',
    label: 'Claude',
    skillsDir: '~/.claude/skills',
    agentsDir: '~/.claude/agents',
    detectPath: '~/.claude',
    mcp: { format: 'json', configPath: '~/.claude.json', keyPath: ['mcpServers'] },
    hooks: 'hooks',
  },
  {
    id: 'opencode',
    label: 'opencode',
    skillsDir: '~/.config/opencode/skills',
    agentsDir: '~/.config/opencode/agent',
    detectPath: '~/.config/opencode',
    mcp: null,
    hooks: 'plugins',
  },
  {
    id: 'pi',
    label: 'pi',
    skillsDir: '~/.pi/agent/skills',
    agentsDir: null,
    detectPath: '~/.pi/agent',
    mcp: null,
    hooks: 'extensions',
  },
  {
    id: 'codex',
    label: 'Codex',
    skillsDir: '~/.codex/skills',
    agentsDir: '~/.codex/agents',
    detectPath: '~/.codex',
    mcp: { format: 'toml', configPath: '~/.codex/config.toml', keyPath: ['mcp_servers'] },
    hooks: 'hooks',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    skillsDir: '~/.cursor/skills',
    agentsDir: null,
    detectPath: '~/.cursor',
    mcp: { format: 'json', configPath: '~/.cursor/mcp.json', keyPath: ['mcpServers'] },
    hooks: 'hooks',
  },
  {
    id: 'copilot',
    label: 'Copilot',
    skillsDir: '~/.copilot/skills',
    agentsDir: null,
    detectPath: '~/.copilot',
    mcp: null,
    hooks: 'none',
  },
];

// Legacy modda daima etkin olan 3 eski ajan.
const LEGACY_IDS = new Set(['claude', 'opencode', 'pi']);

function configError(message) {
  const err = new Error(message);
  err.code = 'ECONFIG';
  return err;
}

function resolveDir(value, homeDir) {
  if (value === null || value === undefined) return null;
  return expandHome(value, homeDir);
}

function resolveMcp(mcp, homeDir) {
  if (!mcp || typeof mcp !== 'object') return null;
  const out = { ...mcp };
  if (typeof out.configPath === 'string') out.configPath = expandHome(out.configPath, homeDir);
  if (Array.isArray(out.keyPath)) out.keyPath = [...out.keyPath];
  return out;
}

function resolveBuiltin(def, override, { homeDir, legacy }) {
  const detected = fs.existsSync(expandHome(def.detectPath, homeDir));
  let enabled;
  if (legacy) {
    enabled = LEGACY_IDS.has(def.id) ? override.enabled !== false : override.enabled === true;
  } else if (override.enabled === true) {
    enabled = true;
  } else if (override.enabled === false) {
    enabled = false;
  } else {
    enabled = detected;
  }

  const skillsDir = override.skillsDir === undefined
    ? expandHome(def.skillsDir, homeDir)
    : resolveDir(override.skillsDir, homeDir);
  const agentsDir = override.agentsDir === undefined
    ? resolveDir(def.agentsDir, homeDir)
    : resolveDir(override.agentsDir, homeDir);
  const mcp = override.mcp === undefined
    ? resolveMcp(def.mcp, homeDir)
    : resolveMcp(override.mcp, homeDir);

  return {
    id: def.id,
    label: def.label,
    enabled,
    detected,
    custom: false,
    skillsDir,
    agentsDir,
    mcp,
    hooks: typeof override.hooks === 'string' ? override.hooks : (def.hooks || 'unknown'),
  };
}

function resolveCustom(id, override, homeDir) {
  if (!override || typeof override !== 'object' || typeof override.skillsDir !== 'string' || override.skillsDir.length === 0) {
    throw configError(`Custom harness "${id}" için skillsDir zorunlu`);
  }
  const skillsDir = expandHome(override.skillsDir, homeDir);
  const agentsDir = override.agentsDir === undefined ? null : resolveDir(override.agentsDir, homeDir);
  const mcp = override.mcp === undefined ? null : resolveMcp(override.mcp, homeDir);
  return {
    id,
    label: id,
    enabled: override.enabled !== false,
    detected: fs.existsSync(skillsDir),
    custom: true,
    skillsDir,
    agentsDir,
    mcp,
    hooks: typeof override.hooks === 'string' ? override.hooks : 'unknown',
  };
}

/**
 * Config'teki harness tanımlarını çözümler: önce yerleşikler (tablo sırası),
 * sonra custom id'ler alfabetik.
 * @param {{ config: { harnesses?: Record<string, object> }, paths?: object, homeDir?: string, legacy?: boolean }} opts
 * @returns {HarnessResolved[]}
 */
function resolveHarnesses({ config, paths, homeDir, legacy = false } = {}) {
  const userHarnesses = (config && config.harnesses && typeof config.harnesses === 'object' && !Array.isArray(config.harnesses))
    ? config.harnesses
    : {};
  const builtinIds = new Set(BUILTIN_HARNESSES.map(h => h.id));

  const builtins = BUILTIN_HARNESSES.map(def => {
    const override = userHarnesses[def.id] || {};
    return resolveBuiltin(def, override, { homeDir, legacy: legacy === true });
  });

  const customIds = Object.keys(userHarnesses)
    .filter(id => !builtinIds.has(id))
    .sort();
  const customs = customIds.map(id => resolveCustom(id, userHarnesses[id], homeDir));

  return [...builtins, ...customs];
}

/**
 * Etkin harness'ları sync ajanları listesine çevirir ({name, dir}); sıra korunur.
 * @param {HarnessResolved[]} harnesses
 * @returns {Array<{ name: string, dir: string }>}
 */
function harnessAgents(harnesses) {
  return (harnesses || [])
    .filter(h => h && h.enabled && typeof h.skillsDir === 'string' && h.skillsDir.length > 0)
    .map(h => ({ name: h.id, dir: h.skillsDir }));
}

module.exports = {
  BUILTIN_HARNESSES,
  resolveHarnesses,
  harnessAgents,
};
