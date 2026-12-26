import { DEFAULT_GLOBAL_API_ORIGIN, DEFAULT_RU_API_ORIGIN } from './version.mjs';

async function probeOne(origin, fetcher = fetch, timeoutMs = 4500) {
  const started = Date.now();
  try {
    const res = await fetcher(`${origin}/edge-probe-24k`, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const buf = await res.arrayBuffer();
    const latencyMs = Date.now() - started;
    const ok = res.ok && buf.byteLength >= 16_384;
    return {
      origin,
      ok,
      status: res.status,
      bytes: buf.byteLength,
      latencyMs,
      error: ok ? null : `HTTP ${res.status} (${buf.byteLength} bytes)`,
    };
  } catch (err) {
    return {
      origin,
      ok: false,
      status: 0,
      bytes: 0,
      latencyMs: Date.now() - started,
      error: err?.name === 'TimeoutError' ? 'timeout (>4.5s — possible 16 KB ISP throttle)' : String(err?.message || err),
    };
  }
}

async function probeGeo(origins, fetcher = fetch, timeoutMs = 3500) {
  for (const origin of origins) {
    try {
      const res = await fetcher(`${origin}/edge-geo`, {
        method: 'GET',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && (data.country || data.country_code)) {
        return {
          origin,
          country: String(data.country || data.country_code || '').toUpperCase(),
          isRu: String(data.country || data.country_code || '').toUpperCase() === 'RU',
        };
      }
    } catch {
      // try next edge
    }
  }
  return { origin: null, country: 'UNKNOWN', isRu: false };
}

export function detectEnvConflicts(env = process.env) {
  const issues = [];
  if (env.ANTHROPIC_API_KEY && env.ANTHROPIC_AUTH_TOKEN) {
    issues.push({
      severity: 'warning',
      tool: 'claude-code',
      code: 'ANTHROPIC_DUAL_AUTH',
      messageRu: 'Одновременно заданы ANTHROPIC_API_KEY и ANTHROPIC_AUTH_TOKEN — Claude Code может отправить конфликтные заголовки.',
      messageEn: 'Both ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are set — Claude Code may send conflicting auth headers.',
      fix: 'Unset ANTHROPIC_API_KEY and keep only ANTHROPIC_AUTH_TOKEN with Modelseed.',
    });
  }
  if (env.ANTHROPIC_BASE_URL && /\/v1\/?$/.test(env.ANTHROPIC_BASE_URL)) {
    issues.push({
      severity: 'error',
      tool: 'claude-code',
      code: 'ANTHROPIC_BASE_URL_TRAILING_V1',
      messageRu: `ANTHROPIC_BASE_URL заканчивается на /v1 (${env.ANTHROPIC_BASE_URL}) — Claude Code сам добавляет /v1/messages, получится /v1/v1/messages (404).`,
      messageEn: `ANTHROPIC_BASE_URL ends with /v1 (${env.ANTHROPIC_BASE_URL}) — Claude Code appends /v1/messages automatically, causing 404.`,
      fix: `Set ANTHROPIC_BASE_URL=${env.ANTHROPIC_BASE_URL.replace(/\/v1\/?$/, '')}`,
    });
  }
  if (env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY) {
    issues.push({
      severity: 'warning',
      tool: 'claude-code',
      code: 'CLAUDE_CLOUD_OVERRIDE',
      messageRu: 'Включена переменная CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY — она перехватывает ANTHROPIC_BASE_URL.',
      messageEn: 'CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY is set and overrides ANTHROPIC_BASE_URL.',
      fix: 'Unset CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX, CLAUDE_CODE_USE_FOUNDRY.',
    });
  }
  return issues;
}

export async function diagnoseNetwork({
  ruApiOrigin = DEFAULT_RU_API_ORIGIN,
  globalApiOrigin = DEFAULT_GLOBAL_API_ORIGIN,
  apiKey = '',
  env = process.env,
  fetcher = fetch,
} = {}) {
  const [ruProbe, globalProbe, geo] = await Promise.all([
    probeOne(ruApiOrigin, fetcher),
    probeOne(globalApiOrigin, fetcher),
    probeGeo([ruApiOrigin, globalApiOrigin], fetcher),
  ]);

  let recommendedOrigin = globalApiOrigin;
  let recommendedRoute = 'global';
  let reasonEn = 'Global EU node responded fastest.';
  let reasonRu = 'Прямой узел Global (EU) ответил быстрее.';

  if (ruProbe.ok && !globalProbe.ok) {
    recommendedOrigin = ruApiOrigin;
    recommendedRoute = 'ru';
    reasonEn = 'Russia Direct node passed the 24 KB anti-throttle probe while Global failed or stalled.';
    reasonRu = 'Российский узел ruapi прошёл 24 КБ пробу (без обрыва на 16 КБ), а Global недоступен или режется провайдером.';
  } else if (globalProbe.ok && !ruProbe.ok) {
    recommendedOrigin = globalApiOrigin;
    recommendedRoute = 'global';
    reasonEn = 'Global EU node passed the 24 KB probe while RU node did not respond.';
    reasonRu = 'Узел Global (EU) прошёл 24 КБ пробу, а узел ruapi не ответил.';
  } else if (ruProbe.ok && globalProbe.ok) {
    if (geo.isRu || ruProbe.latencyMs + 40 < globalProbe.latencyMs) {
      recommendedOrigin = ruApiOrigin;
      recommendedRoute = 'ru';
      reasonEn = geo.isRu
        ? `GeoIP detected RU (${ruProbe.latencyMs}ms RU vs ${globalProbe.latencyMs}ms Global) — ruapi avoids ISP 16 KB throttling.`
        : `RU edge was faster (${ruProbe.latencyMs}ms vs ${globalProbe.latencyMs}ms).`;
      reasonRu = geo.isRu
        ? `GeoIP определил РФ (${ruProbe.latencyMs} мс RU против ${globalProbe.latencyMs} мс Global) — ruapi защищает от обрыва на 16 КБ без VPN.`
        : `Узел ruapi быстрее (${ruProbe.latencyMs} мс против ${globalProbe.latencyMs} мс).`;
    } else {
      recommendedOrigin = globalApiOrigin;
      recommendedRoute = 'global';
      reasonEn = `Non-RU network (${geo.country}, ${globalProbe.latencyMs}ms Global vs ${ruProbe.latencyMs}ms RU).`;
      reasonRu = `Зарубежная сеть или VPN (${geo.country}, ${globalProbe.latencyMs} мс Global против ${ruProbe.latencyMs} мс RU).`;
    }
  } else {
    reasonEn = 'Both edges failed the 24 KB probe. Check internet connectivity, DNS, or corporate firewall.';
    reasonRu = 'Оба узла не прошли 24 КБ пробу. Проверьте интернет, DNS или корпоративный фаервол.';
  }

  let apiKeyCheck = null;
  if (apiKey) {
    const start = Date.now();
    try {
      const res = await fetcher(`${recommendedOrigin}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
      const json = await res.json().catch(() => ({}));
      apiKeyCheck = {
        ok: res.ok && Array.isArray(json.data),
        status: res.status,
        modelsCount: Array.isArray(json.data) ? json.data.length : 0,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      apiKeyCheck = { ok: false, status: 0, modelsCount: 0, latencyMs: Date.now() - start, error: String(err?.message || err) };
    }
  }

  const envIssues = detectEnvConflicts(env);

  return {
    recommendedRoute,
    recommendedOrigin,
    reasonRu,
    reasonEn,
    geo,
    probes: { ru: ruProbe, global: globalProbe },
    apiKeyCheck,
    envIssues,
  };
}
