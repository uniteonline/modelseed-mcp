import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import {
  CREDITS_PER_USD,
  DEFAULT_CONSOLE_ORIGIN,
  DEFAULT_RU_API_ORIGIN,
  QUOTA_PER_USD,
  SUPPORTED_PAYMENT_METHODS,
} from './version.mjs';

export class ModelseedApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ModelseedApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function buildAuthHeaders(config) {
  const headers = {
    Accept: 'application/json',
    Origin: config.consoleOrigin || DEFAULT_CONSOLE_ORIGIN,
    'X-Modelseed-Surface': 'user',
  };
  if (config.authMode === 'session') {
    headers.Authorization = `Bearer ${config.accessToken}`;
    headers['X-Auth-Session'] = config.sessionId;
    headers['New-Api-User'] = String(config.userId);
    headers['X-Auth-Renew'] = '1';
  } else if (config.authMode === 'pat') {
    headers.Authorization = `Bearer ${config.accessToken}`;
    if (config.userId) headers['New-Api-User'] = String(config.userId);
  } else if (config.authMode === 'api_key') {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

export function createModelseedClient(config, { fetcher = fetch } = {}) {
  const consoleOrigin = (config.consoleOrigin || DEFAULT_CONSOLE_ORIGIN).replace(/\/+$/, '');
  const apiOrigin = (config.preferredApiOrigin || config.ruApiOrigin || DEFAULT_RU_API_ORIGIN).replace(/\/+$/, '');

  async function requestConsole(path, { method = 'GET', body = undefined, requireAccount = true } = {}) {
    if (requireAccount && !['session', 'pat'].includes(config.authMode)) {
      throw new ModelseedApiError(
        'Account authentication required. Run `modelseed login` or set MODELSEED_ACCESS_TOKEN (scoped Personal Access Token from console.modelseed.dev/security).',
        { status: 401, code: 'AUTH_REQUIRED' },
      );
    }
    const headers = buildAuthHeaders(config);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetcher(`${consoleOrigin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.message || json?.error?.message || `HTTP ${res.status} on ${path}`;
      throw new ModelseedApiError(msg, { status: res.status, code: json?.code || `HTTP_${res.status}`, details: json });
    }
    if (json && json.success === false) {
      throw new ModelseedApiError(json.message || `Request failed on ${path}`, { status: res.status, code: json.code || 'API_FAILURE', details: json });
    }
    return json;
  }

  async function getBalance() {
    if (config.authMode === 'api_key') {
      const res = await fetcher(`${apiOrigin}/api/usage/token/`, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.data) {
        throw new ModelseedApiError(json?.message || `Token balance lookup failed (${res.status})`, { status: res.status });
      }
      const d = json.data;
      const availQuota = Number(d.total_available || 0);
      const usedQuota = Number(d.total_used || 0);
      return {
        scope: 'api_key',
        tokenName: d.name || '',
        unlimitedQuota: Boolean(d.unlimited_quota),
        availableUsd: round4(availQuota / QUOTA_PER_USD),
        availableCredits: Math.round((availQuota / QUOTA_PER_USD) * CREDITS_PER_USD),
        usedUsd: round4(usedQuota / QUOTA_PER_USD),
        usedCredits: Math.round((usedQuota / QUOTA_PER_USD) * CREDITS_PER_USD),
        expiresAt: d.expires_at ? new Date(d.expires_at * 1000).toISOString() : null,
      };
    }

    const res = await requestConsole('/api/user/self');
    const u = res.data || {};
    const quota = Number(u.quota || 0);
    const usedQuota = Number(u.used_quota || 0);
    const availableUsd = round4(quota / QUOTA_PER_USD);
    const usedUsd = round4(usedQuota / QUOTA_PER_USD);
    return {
      scope: 'account',
      userId: u.id,
      username: u.username || '',
      email: u.email || '',
      group: u.group || 'default',
      availableUsd,
      availableCredits: Math.round(availableUsd * CREDITS_PER_USD),
      usedUsd,
      usedCredits: Math.round(usedUsd * CREDITS_PER_USD),
      requestCount: Number(u.request_count || 0),
    };
  }

  async function getUsage({ days = 7 } = {}) {
    const safeDays = Math.max(1, Math.min(30, Number(days) || 7));
    const nowSec = Math.floor(Date.now() / 1000);
    const startSec = Math.floor(nowSec / 86_400) * 86_400 - (safeDays - 1) * 86_400;
    const res = await requestConsole(`/api/data/self?start_timestamp=${startSec}&end_timestamp=${nowSec}`);
    const rows = Array.isArray(res.data) ? res.data : [];

    let totalQuota = 0;
    let totalRequests = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let todayQuota = 0;
    const todayStart = Math.floor(nowSec / 86_400) * 86_400;
    const byModel = new Map();

    for (const row of rows) {
      const q = Number(row.quota || 0);
      const reqs = Number(row.count || 0);
      const pTok = Number(row.prompt_tokens || 0);
      const cTok = Number(row.completion_tokens || 0);
      const modelName = row.model_name || 'unknown';
      const ts = Number(row.created_at || 0);

      totalQuota += q;
      totalRequests += reqs;
      totalPromptTokens += pTok;
      totalCompletionTokens += cTok;
      if (ts >= todayStart) todayQuota += q;

      const cur = byModel.get(modelName) || { model: modelName, requests: 0, quota: 0, promptTokens: 0, completionTokens: 0 };
      cur.requests += reqs;
      cur.quota += q;
      cur.promptTokens += pTok;
      cur.completionTokens += cTok;
      byModel.set(modelName, cur);
    }

    const totalUsd = round4(totalQuota / QUOTA_PER_USD);
    const todayUsd = round4(todayQuota / QUOTA_PER_USD);
    const dailyBurnUsd = round4(totalUsd / safeDays);
    const topModels = [...byModel.values()]
      .sort((a, b) => b.quota - a.quota)
      .slice(0, 10)
      .map((m) => ({
        model: m.model,
        requests: m.requests,
        spendUsd: round4(m.quota / QUOTA_PER_USD),
        spendCredits: Math.round((m.quota / QUOTA_PER_USD) * CREDITS_PER_USD),
        promptTokens: m.promptTokens,
        completionTokens: m.completionTokens,
      }));

    return {
      days: safeDays,
      totalRequests,
      totalUsd,
      totalCredits: Math.round(totalUsd * CREDITS_PER_USD),
      todayUsd,
      todayCredits: Math.round(todayUsd * CREDITS_PER_USD),
      dailyBurnUsd,
      totalPromptTokens,
      totalCompletionTokens,
      topModels,
    };
  }

  async function listAccountModels() {
    if (config.authMode === 'api_key') {
      const res = await fetcher(`${apiOrigin}/v1/models`, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(json?.data)) {
        throw new ModelseedApiError(`Failed to fetch /v1/models (${res.status})`, { status: res.status });
      }
      return json.data.map((m) => m.id);
    }
    const res = await requestConsole('/api/user/models');
    return Array.isArray(res.data) ? res.data : [];
  }

  async function listApiKeys({ page = 1, size = 30 } = {}) {
    const res = await requestConsole(`/api/token/?p=${Math.max(1, Number(page) || 1)}&size=${Math.min(100, Math.max(1, Number(size) || 30))}`);
    const items = Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : []);
    return items.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status === 1 ? 'enabled' : (t.status === 2 ? 'disabled' : (t.status === 3 ? 'expired' : 'exhausted')),
      maskedKey: t.key || '',
      unlimitedQuota: Boolean(t.unlimited_quota),
      remainUsd: t.unlimited_quota ? null : round4(Number(t.remain_quota || 0) / QUOTA_PER_USD),
      remainCredits: t.unlimited_quota ? null : Math.round((Number(t.remain_quota || 0) / QUOTA_PER_USD) * CREDITS_PER_USD),
      usedUsd: round4(Number(t.used_quota || 0) / QUOTA_PER_USD),
      usedCredits: Math.round((Number(t.used_quota || 0) / QUOTA_PER_USD) * CREDITS_PER_USD),
      modelLimitsEnabled: Boolean(t.model_limits_enabled),
      modelLimits: t.model_limits ? String(t.model_limits).split(',').filter(Boolean) : [],
      expiredAt: t.expired_time && t.expired_time > 0 ? new Date(t.expired_time * 1000).toISOString() : null,
      createdAt: t.created_time ? new Date(t.created_time * 1000).toISOString() : null,
    }));
  }

  async function createApiKey({
    name,
    unlimitedQuota = false,
    limitUsd = 5,
    ttlDays = 7,
    models = [],
    group = '',
    reveal = true,
  }) {
    const cleanName = String(name || '').trim().slice(0, 50);
    if (!cleanName) throw new ModelseedApiError('API key name is required', { code: 'INVALID_NAME' });

    const remainQuota = unlimitedQuota ? 0 : Math.max(1, Math.round(Number(limitUsd) * QUOTA_PER_USD));
    const expiredTime = ttlDays && Number(ttlDays) > 0
      ? Math.floor(Date.now() / 1000) + Math.round(Number(ttlDays) * 86_400)
      : -1;
    const cleanModels = Array.isArray(models)
      ? models.map((m) => String(m).trim()).filter(Boolean)
      : [];

    const payload = {
      name: cleanName,
      remain_quota: remainQuota,
      expired_time: expiredTime,
      unlimited_quota: Boolean(unlimitedQuota),
      model_limits_enabled: cleanModels.length > 0,
      model_limits: cleanModels.join(','),
      allow_ips: '',
      group: group || '',
      allow_user_quota_query: true,
    };

    const created = await requestConsole('/api/token/', { method: 'POST', body: payload });
    const item = created.data || {};
    let fullKey = null;
    let revealNote = null;

    if (reveal && item.id) {
      try {
        const keyRes = await requestConsole(`/api/token/${item.id}/key`, { method: 'POST' });
        if (keyRes?.data?.key) {
          fullKey = keyRes.data.key.startsWith('sk-') ? keyRes.data.key : `sk-${keyRes.data.key}`;
        }
      } catch (err) {
        revealNote = `Key created (ID #${item.id}) but full key reveal requires session auth or api_key:reveal scope. Copy it in ${consoleOrigin}/keys (${err.message}).`;
      }
    }

    return {
      id: item.id,
      name: item.name || cleanName,
      key: fullKey,
      maskedKey: item.key || '',
      unlimitedQuota: Boolean(unlimitedQuota),
      limitUsd: unlimitedQuota ? null : Number(limitUsd),
      limitCredits: unlimitedQuota ? null : Math.round(Number(limitUsd) * CREDITS_PER_USD),
      expiredAt: expiredTime > 0 ? new Date(expiredTime * 1000).toISOString() : null,
      models: cleanModels,
      consoleUrl: `${consoleOrigin}/keys`,
      revealNote,
    };
  }

  async function revokeApiKey(id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      throw new ModelseedApiError('Valid numeric API key ID is required', { code: 'INVALID_ID' });
    }
    await requestConsole(`/api/token/${numId}`, { method: 'DELETE' });
    return { id: numId, revoked: true };
  }

  async function getTopupInfo() {
    const res = await requestConsole('/api/user/topup/info');
    return res.data || {};
  }

  async function createPaymentLink({ amountUsd, method = 'sbp', lang = 'ru' } = {}) {
    const key = String(method || 'sbp').trim().toLowerCase();
    const spec = SUPPORTED_PAYMENT_METHODS[key];
    if (!spec) {
      throw new ModelseedApiError(
        `Unsupported payment method "${method}". Supported: ${Object.keys(SUPPORTED_PAYMENT_METHODS).join(', ')}`,
        { code: 'INVALID_PAYMENT_METHOD' },
      );
    }

    const numUsd = Number(amountUsd);
    if (!Number.isFinite(numUsd) || numUsd < spec.minUsd || numUsd > 1000) {
      throw new ModelseedApiError(
        `Amount must be between ${spec.minUsd} and 1000 USD (${spec.minUsd * CREDITS_PER_USD}–1,000,000 credits).`,
        { code: 'INVALID_AMOUNT' },
      );
    }

    const body = spec.gatewayMethod === 'binance'
      ? { amount_cents: Math.round(numUsd * 100), payment_method: 'binance' }
      : { amount: Math.max(spec.minUsd, Math.round(numUsd)), payment_method: spec.gatewayMethod };

    const res = await requestConsole('/api/user/pay', { method: 'POST', body });
    if (res?.message && res.message !== 'success') {
      throw new ModelseedApiError(String(res.data || res.message), { code: 'PAYMENT_ERROR', details: res });
    }
    const submitUrl = new URL(res.url);
    const params = res.data && typeof res.data === 'object' ? res.data : {};
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) submitUrl.searchParams.set(k, String(v));
    }
    if (spec.preferredMethod) {
      submitUrl.searchParams.set('preferred_method', spec.preferredMethod);
    }

    // Attempt to resolve the 303 redirect to a clean short hosted checkout URL (e.g. /payments/lava/checkout/<id>).
    let checkoutUrl = submitUrl.toString();
    try {
      const probe = await fetcher(checkoutUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'Accept-Language': lang === 'en' ? 'en-US,en;q=0.9' : 'ru-RU,ru;q=0.9',
        },
        signal: AbortSignal.timeout(10_000),
      });
      const loc = probe.headers.get('location');
      if (loc && (probe.status === 302 || probe.status === 303 || probe.status === 307)) {
        checkoutUrl = new URL(loc, consoleOrigin).toString();
      }
    } catch {
      // Keep signed submitUrl fallback; opening it in browser redirects cleanly.
    }

    return {
      method: key,
      gatewayMethod: spec.gatewayMethod,
      label: lang === 'en' ? spec.labelEn : spec.labelRu,
      amountUsd: body.amount_cents ? round2(body.amount_cents / 100) : body.amount,
      credits: Math.round((body.amount_cents ? body.amount_cents / 100 : body.amount) * CREDITS_PER_USD),
      orderId: params.out_trade_no || null,
      checkoutUrl,
      walletUrl: `${consoleOrigin}/wallet`,
    };
  }

  return {
    requestConsole,
    getBalance,
    getUsage,
    listAccountModels,
    listApiKeys,
    createApiKey,
    revokeApiKey,
    getTopupInfo,
    createPaymentLink,
  };
}

/**
 * Browser PKCE Loopback OAuth reusing Modelseed's existing /api/installer/desktop/ flow.
 */
export async function loginWithBrowserOAuth({
  consoleOrigin = DEFAULT_CONSOLE_ORIGIN,
  provider = 'account',
  lang = 'ru',
  openUrl = null,
  fetcher = fetch,
  timeoutMs = 180_000,
} = {}) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('hex');

  const callbackPromise = new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/modelseed/callback') {
        res.writeHead(404).end('Not found');
        return;
      }
      const retState = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      if (retState !== state || !code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Invalid state or code.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
        '<!doctype html><html><body style="font-family:system-ui;background:#090d0b;color:#e5f2e9;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Modelseed CLI connected</h2><p>You can close this tab and return to your terminal.</p></div></body></html>',
      );
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        server.close();
        resolvePromise({ code });
      }
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        server.close();
        rejectPromise(new Error('Login timed out waiting for browser callback.'));
      }
    }, timeoutMs);

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const platform = process.platform === 'darwin'
        ? (process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64')
        : 'windows-x64';
      const authUrl = new URL('/api/installer/desktop/start', consoleOrigin);
      authUrl.searchParams.set('provider', provider);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('challenge', challenge);
      authUrl.searchParams.set('port', String(port));
      authUrl.searchParams.set('platform', platform);
      authUrl.searchParams.set('lng', lang);
      if (typeof openUrl === 'function') openUrl(authUrl.toString());
    });
  });

  const { code } = await callbackPromise;
  const exchangeRes = await fetcher(`${consoleOrigin.replace(/\/+$/, '')}/api/installer/desktop/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: consoleOrigin },
    body: JSON.stringify({ code, verifier }),
    signal: AbortSignal.timeout(15_000),
  });
  const exchangeJson = await exchangeRes.json().catch(() => ({}));
  if (!exchangeRes.ok || !exchangeJson?.success || !exchangeJson?.data?.session) {
    throw new ModelseedApiError(exchangeJson?.message || 'Failed to exchange OAuth code', { status: exchangeRes.status });
  }
  const data = exchangeJson.data;
  return {
    authMode: 'session',
    accessToken: data.session.access_token,
    sessionId: data.session.session?.sid || '',
    userId: data.session.user_id || data.session.user?.id,
    email: data.session.user?.email || '',
    username: data.session.user?.username || '',
    apiKey: data.api_key || '',
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10_000) / 10_000;
}
