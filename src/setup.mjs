import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_RU_API_ORIGIN } from './version.mjs';

export function buildMcpServerEntry({
  command = 'npx',
  args = ['-y', 'github:uniteonline/modelseed-mcp'],
  allowKeyCreation = false,
  maxKeyLimitUsd = 5,
  lang = 'ru',
  extraEnv = {},
} = {}) {
  const finalArgs = [...args];
  if (allowKeyCreation && !finalArgs.includes('--allow-key-creation')) {
    finalArgs.push('--allow-key-creation', '--max-key-limit-usd', String(maxKeyLimitUsd));
  }
  const env = {
    MODELSEED_LANG: lang,
    ...extraEnv,
  };
  return { command, args: finalArgs, env };
}

export function buildClientConfig(client, {
  origin = DEFAULT_RU_API_ORIGIN,
  apiKey = 'sk-YOUR_MODELSEED_KEY',
  mainModel = 'claude-opus-5-5-kiro',
  subagentModel = 'DeepSeek-V4.1-Flash-1214',
  codexModel = 'gpt-6.3-astra',
  withMcp = true,
  mcpEntry = null,
} = {}) {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const entry = mcpEntry || buildMcpServerEntry();
  const normalized = String(client || 'claude').trim().toLowerCase();

  if (normalized === 'claude' || normalized === 'claude-code') {
    const settings = {
      env: {
        ANTHROPIC_BASE_URL: cleanOrigin,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_MODEL: mainModel,
        ANTHROPIC_DEFAULT_OPUS_MODEL: mainModel,
        ANTHROPIC_DEFAULT_SONNET_MODEL: mainModel,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: subagentModel,
        CLAUDE_CODE_SUBAGENT_MODEL: subagentModel,
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
      },
    };
    const mcpSnippet = { mcpServers: { modelseed: entry } };
    const cliCommand = `claude mcp add modelseed -- ${entry.command} ${entry.args.join(' ')}`;
    return {
      client: 'claude-code',
      origin: cleanOrigin,
      files: {
        settingsPath: join(homedir(), '.claude', 'settings.json'),
        mcpPath: join(homedir(), '.claude.json'),
      },
      settings,
      mcp: withMcp ? mcpSnippet : null,
      commands: {
        registerMcp: cliCommand,
        powershell: [
          `$env:ANTHROPIC_BASE_URL = '${cleanOrigin}'`,
          `$env:ANTHROPIC_AUTH_TOKEN = '${apiKey}'`,
          `$env:ANTHROPIC_MODEL = '${mainModel}'`,
          `$env:CLAUDE_CODE_SUBAGENT_MODEL = '${subagentModel}'`,
          `$env:CLAUDE_CODE_SUBAGENT_MODEL_FORCE = '1'`,
          'claude',
        ].join('\n'),
        bash: [
          `export ANTHROPIC_BASE_URL='${cleanOrigin}'`,
          `export ANTHROPIC_AUTH_TOKEN='${apiKey}'`,
          `export ANTHROPIC_MODEL='${mainModel}'`,
          `export CLAUDE_CODE_SUBAGENT_MODEL='${subagentModel}'`,
          `export CLAUDE_CODE_SUBAGENT_MODEL_FORCE='1'`,
          'claude',
        ].join('\n'),
      },
    };
  }

  if (normalized === 'codex' || normalized === 'codex-cli') {
    const tomlLines = [
      `model = "${codexModel}"`,
      'model_provider = "modelseed"',
      '',
      '[model_providers.modelseed]',
      'name = "Modelseed"',
      `base_url = "${cleanOrigin}/v1"`,
      'wire_api = "responses"',
      'env_key = "MODELSEED_API_KEY"',
      'requires_openai_auth = false',
    ];
    if (withMcp) {
      tomlLines.push(
        '',
        '[mcp_servers.modelseed]',
        `command = "${entry.command.replace(/\\/g, '\\\\')}"`,
        `args = [${entry.args.map((a) => JSON.stringify(a)).join(', ')}]`,
      );
    }
    return {
      client: 'codex-cli',
      origin: cleanOrigin,
      files: {
        configTomlPath: join(homedir(), '.codex', 'config.toml'),
      },
      toml: tomlLines.join('\n') + '\n',
      commands: {
        registerMcp: `codex mcp add modelseed -- ${entry.command} ${entry.args.join(' ')}`,
        powershell: `$env:MODELSEED_API_KEY = '${apiKey}'\ncodex`,
        bash: `export MODELSEED_API_KEY='${apiKey}'\ncodex`,
      },
    };
  }

  if (normalized === 'cursor') {
    return {
      client: 'cursor',
      origin: cleanOrigin,
      files: {
        mcpPath: join(homedir(), '.cursor', 'mcp.json'),
      },
      openaiBaseUrl: `${cleanOrigin}/v1`,
      mcp: { mcpServers: { modelseed: entry } },
      commands: {
        note: `In Cursor Settings -> Models -> OpenAI API Key, set Override OpenAI Base URL to ${cleanOrigin}/v1 and paste your Modelseed API key.`,
      },
    };
  }

  if (normalized === 'claude-desktop') {
    const appData = process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : join(homedir(), '.config', 'Claude', 'claude_desktop_config.json');
    return {
      client: 'claude-desktop',
      origin: cleanOrigin,
      files: { mcpPath: appData },
      mcp: { mcpServers: { modelseed: entry } },
      commands: {},
    };
  }

  if (normalized === 'antigravity' || normalized === 'agy') {
    return {
      client: 'antigravity',
      origin: cleanOrigin,
      files: {
        settingsPath: join(homedir(), '.gemini', 'antigravity-cli', 'settings.json'),
      },
      commands: {
        powershell: `$env:GOOGLE_GEMINI_BASE_URL = '${cleanOrigin}'\n$env:GEMINI_API_KEY = '${apiKey}'\nagy --model gemini-4-neon`,
        bash: `export GOOGLE_GEMINI_BASE_URL='${cleanOrigin}'\nexport GEMINI_API_KEY='${apiKey}'\nagy --model gemini-4-neon`,
      },
    };
  }

  throw new Error(`Unsupported client "${client}". Supported: claude, codex, cursor, claude-desktop, antigravity`);
}

function readJsonOrEmpty(filePath) {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(filePath, obj) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

export function applyMcpRegistration(client, {
  mcpEntry = null,
  homeOverride = null,
  appDataOverride = null,
} = {}) {
  const entry = mcpEntry || buildMcpServerEntry();
  const home = homeOverride || homedir();
  const normalized = String(client || '').trim().toLowerCase();

  if (normalized === 'claude' || normalized === 'claude-code') {
    const target = join(home, '.claude.json');
    const doc = readJsonOrEmpty(target);
    doc.mcpServers = { ...(doc.mcpServers || {}), modelseed: entry };
    writeJsonAtomic(target, doc);
    return { client: 'claude-code', path: target, registered: true };
  }

  if (normalized === 'cursor') {
    const target = join(home, '.cursor', 'mcp.json');
    const doc = readJsonOrEmpty(target);
    doc.mcpServers = { ...(doc.mcpServers || {}), modelseed: entry };
    writeJsonAtomic(target, doc);
    return { client: 'cursor', path: target, registered: true };
  }

  if (normalized === 'claude-desktop') {
    const base = appDataOverride || (process.platform === 'win32'
      ? join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'Claude')
        : join(home, '.config', 'Claude'));
    const target = join(base, 'claude_desktop_config.json');
    const doc = readJsonOrEmpty(target);
    doc.mcpServers = { ...(doc.mcpServers || {}), modelseed: entry };
    writeJsonAtomic(target, doc);
    return { client: 'claude-desktop', path: target, registered: true };
  }

  if (normalized === 'codex' || normalized === 'codex-cli') {
    const target = join(home, '.codex', 'config.toml');
    mkdirSync(dirname(target), { recursive: true });
    let raw = existsSync(target) ? readFileSync(target, 'utf8') : '';
    const block = [
      '[mcp_servers.modelseed]',
      `command = ${JSON.stringify(entry.command)}`,
      `args = [${entry.args.map((a) => JSON.stringify(a)).join(', ')}]`,
      ...(entry.env && Object.keys(entry.env).length
        ? ['', '[mcp_servers.modelseed.env]', ...Object.entries(entry.env).map(([k, v]) => `${k} = ${JSON.stringify(String(v))}`)]
        : []),
    ].join('\n');

    // Strip any existing [mcp_servers.modelseed] / [mcp_servers.modelseed.env] section cleanly.
    raw = raw.replace(/\r?\n?\[mcp_servers\.modelseed(?:\.env)?\][\s\S]*?(?=\r?\n\[|$)/g, '').trimEnd();
    const next = (raw ? `${raw}\n\n` : '') + block + '\n';
    writeFileSync(target, next, 'utf8');
    return { client: 'codex-cli', path: target, registered: true };
  }

  throw new Error(`Unsupported MCP target "${client}". Supported: claude, codex, cursor, claude-desktop`);
}
