import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli.mjs';
import { applyMcpRegistration, buildMcpServerEntry } from '../src/setup.mjs';

function makeStream() {
  let buf = '';
  return {
    write(chunk) { buf += String(chunk); },
    text() { return buf; },
  };
}

function mockFetch() {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/pricing.json')) {
      return new Response(JSON.stringify({
        referenceRubPerUSD: 82.5,
        models: [
          {
            id: 'claude-opus-5-5-kiro',
            brand: 'anthropic',
            kind: 'text',
            tariffs: [
              { componentLabel: { en: 'Input · no cache' }, usd: 0.2954, officialUSD: 5.0 },
              { componentLabel: { en: 'Output' }, usd: 1.4769 },
              { componentLabel: { en: 'Cache read' }, usd: 0.0148 },
            ],
          },
        ],
      }), { status: 200 });
    }
    if (u.includes('/edge-probe-24k')) return new Response(new Uint8Array(24576), { status: 200 });
    if (u.includes('/edge-geo')) return new Response(JSON.stringify({ country: 'RU' }), { status: 200 });
    if (u.endsWith('/api/user/self')) {
      return new Response(JSON.stringify({ success: true, data: { id: 7, username: 'tester', email: 't@modelseed.dev', quota: 1_000_000, used_quota: 250_000, request_count: 10, group: 'default' } }), { status: 200 });
    }
    if (u.endsWith('/api/user/pay')) {
      return new Response(JSON.stringify({ message: 'success', url: 'https://console.modelseed.dev/payments/submit.php', data: { out_trade_no: 'ORD777', type: 'bybit', money: '10.00', sign: 'abc' } }), { status: 200 });
    }
    if (u.includes('/payments/submit.php')) {
      return new Response('', { status: 303, headers: { location: '/payments/bybit/checkout/ORD777' } });
    }
    if (u.endsWith('/api/token/') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({ success: true, data: { id: 55, name: body.name, key: 'sk-test...55' } }), { status: 200 });
    }
    if (u.endsWith('/api/token/55/key')) {
      return new Response(JSON.stringify({ success: true, data: { key: 'sk-full-55' } }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  };
}

test('CLI models, doctor, balance, topup, and keys create work with --json', async () => {
  const fetcher = mockFetch();
  const tmpHome = mkdtempSync(join(tmpdir(), 'ms-cli-'));
  try {
    const env = {
      MODELSEED_HOME: tmpHome,
      MODELSEED_ACCESS_TOKEN: 'msat_test_token',
      MODELSEED_USER_ID: '7',
      ANTHROPIC_BASE_URL: 'https://ruapi.modelseed.dev/v1',
    };

    const sModels = makeStream();
    assert.equal(await runCli(['models', '--query', 'claude', '--json'], { env, fetcher, stdout: sModels, stderr: makeStream() }), 0);
    const modelsJson = JSON.parse(sModels.text());
    assert.equal(modelsJson.models[0].id, 'claude-opus-5-5-kiro');
    assert.equal(modelsJson.models[0].discountVsOfficialPct, 94);

    const sDoctor = makeStream();
    assert.equal(await runCli(['doctor', '--json'], { env, fetcher, stdout: sDoctor, stderr: makeStream() }), 0);
    const docJson = JSON.parse(sDoctor.text());
    assert.equal(docJson.recommendedRoute, 'ru');
    assert.equal(docJson.envIssues[0].code, 'ANTHROPIC_BASE_URL_TRAILING_V1');

    const sBal = makeStream();
    assert.equal(await runCli(['balance', '--json'], { env, fetcher, stdout: sBal, stderr: makeStream() }), 0);
    assert.equal(JSON.parse(sBal.text()).availableCredits, 2000);

    const sTopup = makeStream();
    assert.equal(await runCli(['topup', '10', '--method', 'bybit', '--json'], { env, fetcher, stdout: sTopup, stderr: makeStream() }), 0);
    assert.equal(JSON.parse(sTopup.text()).checkoutUrl, 'https://console.modelseed.dev/payments/bybit/checkout/ORD777');

    const sKey = makeStream();
    assert.equal(await runCli(['keys', 'create', 'my-project', '--unlimited', '--json'], { env, fetcher, stdout: sKey, stderr: makeStream() }), 0);
    const keyJson = JSON.parse(sKey.text());
    assert.equal(keyJson.key, 'sk-full-55');
    assert.equal(keyJson.unlimitedQuota, true);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('applyMcpRegistration cleanly registers Claude Code, Cursor, and Codex without clobbering existing config', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'ms-mcp-reg-'));
  try {
    const entry = buildMcpServerEntry({ command: 'node', args: ['/opt/modelseed-mcp.mjs'], lang: 'ru' });
    const claudeRes = applyMcpRegistration('claude', { mcpEntry: entry, homeOverride: tmpHome });
    assert.equal(claudeRes.registered, true);
    const claudeDoc = JSON.parse(readFileSync(claudeRes.path, 'utf8'));
    assert.equal(claudeDoc.mcpServers.modelseed.command, 'node');

    const cursorRes = applyMcpRegistration('cursor', { mcpEntry: entry, homeOverride: tmpHome });
    const cursorDoc = JSON.parse(readFileSync(cursorRes.path, 'utf8'));
    assert.equal(cursorDoc.mcpServers.modelseed.env.MODELSEED_LANG, 'ru');

    const codexRes = applyMcpRegistration('codex', { mcpEntry: entry, homeOverride: tmpHome });
    const toml1 = readFileSync(codexRes.path, 'utf8');
    assert.match(toml1, /\[mcp_servers\.modelseed\]/);
    // Re-applying must be idempotent (only 1 block).
    applyMcpRegistration('codex', { mcpEntry: entry, homeOverride: tmpHome });
    const toml2 = readFileSync(codexRes.path, 'utf8');
    assert.equal((toml2.match(/\[mcp_servers\.modelseed\]/g) || []).length, 1);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
