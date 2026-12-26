import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CONSOLE_ORIGIN,
  DEFAULT_GLOBAL_API_ORIGIN,
  DEFAULT_RU_API_ORIGIN,
} from './version.mjs';

export function getConfigDir(env = process.env) {
  if (env.MODELSEED_HOME) return env.MODELSEED_HOME;
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return join(env.LOCALAPPDATA, 'Modelseed', 'cli');
  }
  return join(homedir(), '.modelseed');
}

export function getCredentialsPath(env = process.env) {
  return join(getConfigDir(env), 'credentials.json');
}

export function getDesktopBridgePaths(env = process.env) {
  const candidates = [];
  if (env.MODELSEED_DESKTOP_BRIDGE) candidates.push(env.MODELSEED_DESKTOP_BRIDGE);
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    candidates.push(join(env.LOCALAPPDATA, 'Modelseed', 'mcp-bridge.json'));
  } else if (process.platform === 'darwin') {
    candidates.push(join(homedir(), 'Library', 'Application Support', 'Modelseed', 'mcp-bridge.json'));
  } else {
    candidates.push(join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'Modelseed', 'mcp-bridge.json'));
  }
  candidates.push(join(homedir(), '.modelseed', 'desktop-bridge.json'));
  return candidates;
}

function safeReadJson(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function loadStoredCredentials(env = process.env) {
  const cliFile = safeReadJson(getCredentialsPath(env));
  if (cliFile) return { ...cliFile, _source: 'cli-file' };
  for (const bridgePath of getDesktopBridgePaths(env)) {
    const bridge = safeReadJson(bridgePath);
    if (bridge) return { ...bridge, _source: 'desktop-bridge' };
  }
  return null;
}

export function saveCredentials(payload, env = process.env) {
  const filePath = getCredentialsPath(env);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const clean = {
    version: 1,
    savedAt: new Date().toISOString(),
    consoleOrigin: payload.consoleOrigin || DEFAULT_CONSOLE_ORIGIN,
    apiOrigin: payload.apiOrigin || DEFAULT_RU_API_ORIGIN,
    authMode: payload.authMode || 'pat',
    accessToken: payload.accessToken || '',
    sessionId: payload.sessionId || '',
    userId: payload.userId ? Number(payload.userId) : undefined,
    email: payload.email || '',
    username: payload.username || '',
    apiKey: payload.apiKey || '',
    allowKeyCreation: Boolean(payload.allowKeyCreation),
    maxKeyLimitUsd: Number.isFinite(Number(payload.maxKeyLimitUsd)) ? Number(payload.maxKeyLimitUsd) : 5,
  };
  writeFileSync(filePath, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows does not enforce POSIX chmod bits; file stays inside user LOCALAPPDATA.
  }
  return { filePath, credentials: clean };
}

export function clearCredentials(env = process.env) {
  const filePath = getCredentialsPath(env);
  if (existsSync(filePath)) {
    rmSync(filePath, { force: true });
    return true;
  }
  return false;
}

export function resolveRuntimeConfig({ env = process.env, flags = {} } = {}) {
  const stored = loadStoredCredentials(env) || {};
  const accessToken = flags.accessToken || env.MODELSEED_ACCESS_TOKEN || stored.accessToken || '';
  const sessionId = flags.sessionId || env.MODELSEED_SESSION_ID || stored.sessionId || '';
  const userIdRaw = flags.userId || env.MODELSEED_USER_ID || stored.userId || '';
  const userId = userIdRaw ? Number(userIdRaw) : undefined;
  const apiKey = flags.apiKey || env.MODELSEED_API_KEY || env.ANTHROPIC_AUTH_TOKEN || stored.apiKey || '';

  let authMode = 'none';
  if (accessToken && sessionId && userId) authMode = 'session';
  else if (accessToken) authMode = 'pat';
  else if (apiKey) authMode = 'api_key';

  const consoleOrigin = (flags.consoleOrigin || env.MODELSEED_CONSOLE_ORIGIN || stored.consoleOrigin || DEFAULT_CONSOLE_ORIGIN).replace(/\/+$/, '');
  const ruApiOrigin = (env.MODELSEED_RU_API_ORIGIN || DEFAULT_RU_API_ORIGIN).replace(/\/+$/, '');
  const globalApiOrigin = (env.MODELSEED_GLOBAL_API_ORIGIN || DEFAULT_GLOBAL_API_ORIGIN).replace(/\/+$/, '');
  const preferredApiOrigin = (flags.apiOrigin || env.MODELSEED_BASE_URL || stored.apiOrigin || '').replace(/\/+$/, '');

  const allowKeyCreation = flags.allowKeyCreation !== undefined
    ? Boolean(flags.allowKeyCreation)
    : env.MODELSEED_ALLOW_KEY_CREATION != null
      ? /^(1|true|yes)$/i.test(String(env.MODELSEED_ALLOW_KEY_CREATION))
      : Boolean(stored.allowKeyCreation);

  const maxKeyLimitUsd = flags.maxKeyLimitUsd != null
    ? Number(flags.maxKeyLimitUsd)
    : env.MODELSEED_MAX_KEY_LIMIT_USD != null
      ? Number(env.MODELSEED_MAX_KEY_LIMIT_USD)
      : Number(stored.maxKeyLimitUsd || 5);

  const lang = (flags.lang || env.MODELSEED_LANG || (/^ru/i.test(env.LANG || env.LC_ALL || '') ? 'ru' : 'en')).toLowerCase().startsWith('ru')
    ? 'ru'
    : 'en';

  return {
    authMode,
    source: env.MODELSEED_ACCESS_TOKEN ? 'env' : (stored._source || (apiKey ? 'env-api-key' : 'none')),
    accessToken,
    sessionId,
    userId,
    apiKey,
    email: stored.email || '',
    username: stored.username || '',
    consoleOrigin,
    ruApiOrigin,
    globalApiOrigin,
    preferredApiOrigin,
    allowKeyCreation,
    maxKeyLimitUsd: Number.isFinite(maxKeyLimitUsd) && maxKeyLimitUsd > 0 ? maxKeyLimitUsd : 5,
    lang,
  };
}

export function maskSecret(secret) {
  if (!secret) return '';
  if (secret.length <= 10) return '****';
  return `${secret.slice(0, 6)}...${secret.slice(-4)}`;
}
