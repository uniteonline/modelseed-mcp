import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createMcpCore, startStdioMcpServer } from '../src/mcp-server.mjs';

const MOCK_PRICING = {
  referenceRubPerUSD: 82.5,
  models: [
    {
      id: 'claude-opus-5-5-kiro',
      brand: 'claude',
      kind: 'text',
      tariffs: [
        { componentLabel: { en: 'Input · no cache' }, usd: 0.2954, officialUSD: 5.0 },
        { componentLabel: { en: 'Output' }, usd: 1.4769 },
        { componentLabel: { en: 'Cache read' }, usd: 0.0148 },
      ],
    },
    {
      id: 'gpt-6.3-astra',
      brand: 'gpt',
      kind: 'text',
      tariffs: [
        { componentLabel: { en: 'Input · no cache' }, usd: 0.35, officialUSD: 2.0 },
        { componentLabel: { en: 'Output' }, usd: 1.75 },
        { componentLabel: { en: 'Cache read' }, usd: 0.035 },
      ],
    },
    {
      id: 'gemini-4-neon',
      brand: 'gemini',
      kind: 'text',
      tariffs: [
        { componentLabel: { en: 'Input · no cache' }, usd: 0.4081, officialUSD: 3.0 },
        { componentLabel: { en: 'Output' }, usd: 2.0405 },
        { componentLabel: { en: 'Cache read' }, usd: 0.0204 },
      ],
    },
    {
      id: 'DeepSeek-V4.1-Flash-1214',
      brand: 'deepseek',
      kind: 'text',
      tariffs: [
        { componentLabel: { en: 'Input · no cache' }, usd: 0.0822, officialUSD: 0.14 },
        { componentLabel: { en: 'Output' }, usd: 0.3289 },
        { componentLabel: { en: 'Cache read' }, usd: 0.0016 },
      ],
    },
  ],
};

function makeMockFetcher() {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body });
    if (u.endsWith('/pricing.json')) {
      return new Response(JSON.stringify(MOCK_PRICING), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/edge-probe-24k')) {
      const payload = u.includes('ruapi') ? new Uint8Array(24576) : new Uint8Array(24576);
      return new Response(payload, { status: 200 });
    }
    if (u.includes('/edge-geo')) {
      return new Response(JSON.stringify({ country: 'RU' }), { status: 200 });
    }
    if (u.endsWith('/api/user/self')) {
      return new Response(JSON.stringify({
        success: true,
        data: { id: 42, username: 'alice_dev', email: 'dev@example.ru', group: 'default', quota: 2_500_000, used_quota: 750_000, request_count: 120 },
      }), { status: 200 });
    }
    if (u.endsWith('/api/user/models')) {
      return new Response(JSON.stringify({ success: true, data: ['claude-opus-5-5-kiro', 'DeepSeek-V4.1-Flash-1214'] }), { status: 200 });
    }
    if (u.includes('/api/data/self')) {
      const now = Math.floor(Date.now() / 1000);
      return new Response(JSON.stringify({
        success: true,
        data: [{ model_name: 'claude-opus-5-5-kiro', count: 14, quota: 250_000, prompt_tokens: 400_000, completion_tokens: 18_000, created_at: now }],
      }), { status: 200 });
    }
    if (u.includes('/api/token/?')) {
      return new Response(JSON.stringify({
        success: true,
        data: { items: [{ id: 10, name: 'desktop', status: 1, key: 'sk-abcd...1234', unlimited_quota: true, remain_quota: 0, used_quota: 100_000 }] },
      }), { status: 200 });
    }
    if (u.endsWith('/api/token/') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        success: true,
        data: { id: 99, name: body.name, key: 'sk-new...9999', unlimited_quota: body.unlimited_quota, remain_quota: body.remain_quota },
      }), { status: 200 });
    }
    if (u.endsWith('/api/token/99/key') && init.method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { key: 'sk-live-secret-9999' } }), { status: 200 });
    }
    if (u.endsWith('/api/user/pay') && init.method === 'POST') {
      return new Response(JSON.stringify({
        message: 'success',
        url: 'https://console.modelseed.dev/payments/submit.php',
        data: { pid: '1001', type: 'lava', out_trade_no: 'USR42NO123456', money: '5.00', sign: 'deadbeef' },
      }), { status: 200 });
    }
    if (u.includes('/payments/submit.php')) {
      return new Response('', { status: 303, headers: { location: '/payments/lava/checkout/USR42NO123456' } });
    }
    return new Response(JSON.stringify({ success: false, message: `Unhandled mock URL ${u}` }), { status: 404 });
  };
  return { fetcher, calls };
}

test('MCP initialize, tools/list, resources/list, and read tools work cleanly', async () => {
  const { fetcher } = makeMockFetcher();
  const core = createMcpCore({
    config: {
      authMode: 'session',
      accessToken: 'jwt-token',
      sessionId: 'sid-1',
      userId: 42,
      consoleOrigin: 'https://console.modelseed.dev',
      ruApiOrigin: 'https://ruapi.modelseed.dev',
      globalApiOrigin: 'https://api.modelseed.dev',
      allowKeyCreation: false,
      maxKeyLimitUsd: 5,
      lang: 'ru',
    },
    fetcher,
  });

  const init = await core.handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'modelseed-mcp');

  const listed = await core.handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listed.result.tools.length, 9);

  const modelsRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'list_models', arguments: { query: 'claude' } },
  });
  assert.equal(modelsRes.result.isError, false);
  assert.equal(modelsRes.result.structuredContent.rubRate, 82.5);
  assert.equal(modelsRes.result.structuredContent.models[0].id, 'claude-opus-5-5-kiro');
  assert.equal(modelsRes.result.structuredContent.models[0].availableInAccount, true);

  // Provider alias normalization against live pricing.json brand names (claude/gpt/gemini)
  const anthropicRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 301, method: 'tools/call',
    params: { name: 'list_models', arguments: { provider: 'anthropic' } },
  });
  assert.equal(anthropicRes.result.structuredContent.models[0].id, 'claude-opus-5-5-kiro');
  const openaiRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 302, method: 'tools/call',
    params: { name: 'list_models', arguments: { provider: 'openai' } },
  });
  assert.equal(openaiRes.result.structuredContent.models[0].id, 'gpt-6.3-astra');
  const googleRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 303, method: 'tools/call',
    params: { name: 'list_models', arguments: { provider: 'google' } },
  });
  assert.equal(googleRes.result.structuredContent.models[0].id, 'gemini-4-neon');

  const balRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'get_balance', arguments: {} },
  });
  assert.equal(balRes.result.structuredContent.availableUsd, 5);
  assert.equal(balRes.result.structuredContent.availableCredits, 5000);

  const payRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'create_payment_link', arguments: { amount_usd: 5, method: 'sbp' } },
  });
  assert.equal(payRes.result.isError, false);
  assert.equal(payRes.result.structuredContent.checkoutUrl, 'https://console.modelseed.dev/payments/lava/checkout/USR42NO123456');

  const diagRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'diagnose_connection', arguments: {} },
  });
  assert.equal(diagRes.result.structuredContent.recommendedRoute, 'ru');

  const estRes = await core.handleRpcMessage({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'estimate_cost', arguments: { model_id: 'claude-opus-5-5-kiro', subagent_model_id: 'DeepSeek-V4.1-Flash-1214' } },
  });
  assert.ok(estRes.result.structuredContent.savingsPct > 40);
});

test('MCP create_api_key enforces prompt-injection guardrail by default and caps budget when enabled', async () => {
  const { fetcher } = makeMockFetcher();
  const locked = createMcpCore({
    config: { authMode: 'session', accessToken: 't', sessionId: 's', userId: 42, allowKeyCreation: false, maxKeyLimitUsd: 5, lang: 'en', consoleOrigin: 'https://console.modelseed.dev', ruApiOrigin: 'https://ruapi.modelseed.dev', globalApiOrigin: 'https://api.modelseed.dev' },
    fetcher,
  });
  const blocked = await locked.handleRpcMessage({
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'create_api_key', arguments: { name: 'evil-key', limit_usd: 2 } },
  });
  assert.equal(blocked.result.isError, true);
  assert.match(blocked.result.content[0].text, /disabled by default/i);

  const unlocked = createMcpCore({
    config: { authMode: 'session', accessToken: 't', sessionId: 's', userId: 42, allowKeyCreation: true, maxKeyLimitUsd: 5, lang: 'en', consoleOrigin: 'https://console.modelseed.dev', ruApiOrigin: 'https://ruapi.modelseed.dev', globalApiOrigin: 'https://api.modelseed.dev' },
    fetcher,
  });
  const overCap = await unlocked.handleRpcMessage({
    jsonrpc: '2.0', id: 11, method: 'tools/call',
    params: { name: 'create_api_key', arguments: { name: 'too-big', limit_usd: 50 } },
  });
  assert.equal(overCap.result.isError, true);
  assert.match(overCap.result.content[0].text, /hard budget cap/i);

  const ok = await unlocked.handleRpcMessage({
    jsonrpc: '2.0', id: 12, method: 'tools/call',
    params: { name: 'create_api_key', arguments: { name: 'ci-smoke', limit_usd: 3, ttl_days: 7 } },
  });
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.structuredContent.key, 'sk-live-secret-9999');
  assert.equal(ok.result.structuredContent.limitUsd, 3);
});

test('Stdio transport processes newline-delimited JSON-RPC cleanly', async () => {
  const { fetcher } = makeMockFetcher();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', (chunk) => { output += chunk.toString(); });

  const srv = startStdioMcpServer({
    config: { authMode: 'none', lang: 'en', allowKeyCreation: false, maxKeyLimitUsd: 5, consoleOrigin: 'https://console.modelseed.dev', ruApiOrigin: 'https://ruapi.modelseed.dev', globalApiOrigin: 'https://api.modelseed.dev' },
    fetcher,
    stdin,
    stdout,
  });

  stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
  stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  stdin.end();
  await new Promise((r) => setTimeout(r, 40));
  srv.close();

  const lines = output.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], { jsonrpc: '2.0', id: 1, result: {} });
});
