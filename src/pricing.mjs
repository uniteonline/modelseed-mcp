import { DEFAULT_SITE_EN_ORIGIN } from './version.mjs';

const FALLBACK_RUB_RATE = 82.5;

export async function fetchPublicPricing({ siteOrigin = DEFAULT_SITE_EN_ORIGIN, fetcher = fetch } = {}) {
  const res = await fetcher(`${siteOrigin.replace(/\/+$/, '')}/pricing.json`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch public pricing (${res.status})`);
  }
  return res.json();
}

export function extractRubRate(pricingDoc) {
  const rate = Number(
    pricingDoc?.referenceRubPerUSD
    || pricingDoc?.fx?.rates?.RUB
    || pricingDoc?.rates?.RUB
    || FALLBACK_RUB_RATE,
  );
  return Number.isFinite(rate) && rate > 0 ? rate : FALLBACK_RUB_RATE;
}

function matchTariff(tariffs, kind) {
  const normalized = tariffs.map((t) => ({
    raw: t,
    en: String(t?.componentLabel?.en || '').toLowerCase(),
    zh: String(t?.component || '').toLowerCase(),
  }));
  if (kind === 'input') {
    const hit = normalized.find((x) => (x.en.includes('input') && !x.en.includes('cache')) || x.zh.includes('输入未缓存') || x.zh === '输入')
      || normalized.find((x) => x.en.includes('input') && !x.en.includes('read'));
    return hit?.raw || null;
  }
  if (kind === 'output') {
    const hit = normalized.find((x) => x.en.includes('output') || x.zh.includes('输出'));
    return hit?.raw || null;
  }
  if (kind === 'cache_read') {
    const hit = normalized.find((x) =>
      x.en.includes('cache read')
      || x.en.includes('cache hit')
      || x.en.includes('cached input')
      || x.zh.includes('缓存命中')
      || x.zh.includes('缓存读取')
      || x.zh.includes('输入缓存'),
    );
    return hit?.raw || null;
  }
  return null;
}

export function normalizeModelsFromPricing(pricingDoc) {
  const rubRate = extractRubRate(pricingDoc);
  const rawModels = Array.isArray(pricingDoc?.models) ? pricingDoc.models : [];

  return rawModels.map((m) => {
    const tariffs = Array.isArray(m.tariffs) ? m.tariffs : [];
    const inT = matchTariff(tariffs, 'input');
    const outT = matchTariff(tariffs, 'output');
    const cacheT = matchTariff(tariffs, 'cache_read');

    const inputUsd = m.inputUsd != null ? Number(m.inputUsd) : (inT ? Number(inT.usd ?? inT.priceUsd) : null);
    const outputUsd = m.outputUsd != null ? Number(m.outputUsd) : (outT ? Number(outT.usd ?? outT.priceUsd) : null);
    const cacheReadUsd = m.cacheReadUsd != null ? Number(m.cacheReadUsd) : (cacheT ? Number(cacheT.usd ?? cacheT.priceUsd) : null);
    const officialInputUsd = m.officialInputUsd != null ? Number(m.officialInputUsd) : (inT && inT.officialUSD != null ? Number(inT.officialUSD) : null);
    const discountPct = Number.isFinite(inputUsd) && Number.isFinite(officialInputUsd) && officialInputUsd > 0
      ? Math.round((1 - inputUsd / officialInputUsd) * 100)
      : null;

    return {
      id: m.id,
      name: m.name || m.id,
      aliases: Array.isArray(m.aliases) ? m.aliases : [],
      provider: m.brand || m.provider || m.family || 'other',
      category: m.kind || m.category || m.type || 'text',
      contextWindow: m.context || m.contextWindow || null,
      inputUsdPer1M: Number.isFinite(inputUsd) ? round4(inputUsd) : null,
      outputUsdPer1M: Number.isFinite(outputUsd) ? round4(outputUsd) : null,
      cacheReadUsdPer1M: Number.isFinite(cacheReadUsd) ? round4(cacheReadUsd) : null,
      inputRubPer1M: Number.isFinite(inputUsd) ? round2(inputUsd * rubRate) : null,
      outputRubPer1M: Number.isFinite(outputUsd) ? round2(outputUsd * rubRate) : null,
      cacheReadRubPer1M: Number.isFinite(cacheReadUsd) ? round2(cacheReadUsd * rubRate) : null,
      officialInputUsdPer1M: Number.isFinite(officialInputUsd) ? round4(officialInputUsd) : null,
      discountVsOfficialPct: discountPct,
      unit: inT?.unitLabel?.en || tariffs[0]?.unitLabel?.en || '1M tokens',
      unitPriceUsd: !Number.isFinite(inputUsd) && tariffs[0]?.usd != null ? round4(Number(tariffs[0].usd)) : null,
      unitPriceRub: !Number.isFinite(inputUsd) && tariffs[0]?.usd != null ? round2(Number(tariffs[0].usd) * rubRate) : null,
    };
  });
}

const PROVIDER_ALIASES = {
  anthropic: 'claude',
  openai: 'gpt',
  google: 'gemini',
  moonshot: 'kimi',
  alibaba: 'qwen',
  dashscope: 'qwen',
  zhipu: 'glm',
  zhipuai: 'glm',
  bytedance: 'seedance',
  doubao: 'seedance',
};

export function filterModels(models, { query = '', provider = '', category = '', maxInputUsd = null } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const rawP = String(provider || '').trim().toLowerCase();
  const p = PROVIDER_ALIASES[rawP] || rawP;
  const c = String(category || '').trim().toLowerCase();
  return models.filter((m) => {
    const hay = `${m.id} ${m.name} ${(m.aliases || []).join(' ')} ${m.provider}`.toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (p) {
      const mProv = String(m.provider || '').toLowerCase();
      const mId = String(m.id || '').toLowerCase();
      if (!mProv.includes(p) && !mId.includes(p) && (!rawP || (!mProv.includes(rawP) && !mId.includes(rawP)))) {
        return false;
      }
    }
    if (c && String(m.category || '').toLowerCase() !== c) return false;
    if (maxInputUsd != null && Number.isFinite(Number(maxInputUsd))) {
      if (m.inputUsdPer1M == null || m.inputUsdPer1M > Number(maxInputUsd)) return false;
    }
    return true;
  });
}

export function estimateWorkflowCost(models, {
  modelId = '',
  subagentModelId = '',
  inputTokens = 1_000_000,
  outputTokens = 100_000,
  cacheHitRatio = 0.85,
  subagentShare = 0.75,
  rubRate = FALLBACK_RUB_RATE,
} = {}) {
  const findModel = (id) => {
    if (!id) return null;
    const lower = id.toLowerCase();
    return models.find((m) => m.id.toLowerCase() === lower || (m.aliases || []).some((a) => a.toLowerCase() === lower))
      || models.find((m) => m.id.toLowerCase().includes(lower));
  };

  const main = findModel(modelId) || findModel('claude-opus-5-5-kiro') || findModel('claude-sonnet-5-6') || models[0];
  if (!main) throw new Error('No pricing models available');
  const sub = subagentModelId ? findModel(subagentModelId) : null;

  const calcSingle = (m, inTok, outTok, hitRatio) => {
    const inPrice = m.inputUsdPer1M ?? 0;
    const outPrice = m.outputUsdPer1M ?? 0;
    const cachePrice = m.cacheReadUsdPer1M ?? (inPrice * 0.1);
    const cachedTok = inTok * Math.max(0, Math.min(0.99, hitRatio));
    const freshTok = inTok - cachedTok;
    return (freshTok / 1e6) * inPrice + (cachedTok / 1e6) * cachePrice + (outTok / 1e6) * outPrice;
  };

  const singleUsd = calcSingle(main, inputTokens, outputTokens, cacheHitRatio);
  let blendedUsd = singleUsd;
  if (sub) {
    const mainShare = 1 - Math.max(0, Math.min(0.95, subagentShare));
    blendedUsd = calcSingle(main, inputTokens * mainShare, outputTokens * mainShare, cacheHitRatio)
      + calcSingle(sub, inputTokens * (1 - mainShare), outputTokens * (1 - mainShare), cacheHitRatio);
  }

  return {
    mainModel: main.id,
    subagentModel: sub ? sub.id : null,
    assumptions: { inputTokens, outputTokens, cacheHitRatio, subagentShare: sub ? subagentShare : 0 },
    singleModelUsd: round4(singleUsd),
    singleModelRub: round2(singleUsd * rubRate),
    blendedUsd: round4(blendedUsd),
    blendedRub: round2(blendedUsd * rubRate),
    savingsPct: sub && singleUsd > 0 ? Math.round(((singleUsd - blendedUsd) / singleUsd) * 100) : 0,
    rubRate,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10_000) / 10_000;
}
