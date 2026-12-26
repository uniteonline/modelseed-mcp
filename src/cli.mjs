import { spawn } from 'node:child_process';
import { createModelseedClient, loginWithBrowserOAuth } from './api.mjs';
import { clearCredentials, maskSecret, resolveRuntimeConfig, saveCredentials } from './config.mjs';
import { startStdioMcpServer } from './mcp-server.mjs';
import { diagnoseNetwork } from './network.mjs';
import { estimateWorkflowCost, extractRubRate, fetchPublicPricing, filterModels, normalizeModelsFromPricing } from './pricing.mjs';
import { applyMcpRegistration, buildClientConfig, buildMcpServerEntry } from './setup.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION, SUPPORTED_PAYMENT_METHODS } from './version.mjs';

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else if (token === '-v') {
      flags.version = true;
    } else if (token === '-j') {
      flags.json = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // User can always copy/paste the printed URL.
  }
}

export function formatHelp() {
  return `${PACKAGE_NAME} v${PACKAGE_VERSION} — Official Modelseed CLI & MCP Server

Usage:
  modelseed <command> [options]
  modelseed-mcp [--allow-key-creation] [--max-key-limit-usd 5] [--lang ru|en]

Discovery & Diagnostics (no login required):
  modelseed models [--query claude] [--provider anthropic] [--category text] [--json]
  modelseed estimate [--model claude-opus-5-5-kiro] [--subagent DeepSeek-V4.1-Flash-1214] [--tokens 1000000]
  modelseed doctor                         Probe ruapi vs api (24 KB), check GeoIP & Claude/Codex env conflicts
  modelseed setup <claude|codex|cursor|claude-desktop|antigravity> [--apply-mcp] [--route auto|ru|global]

Account, Billing & Keys:
  modelseed login [--token <PAT> [--user-id <id>]] [--provider account|google|yandex|github|telegram]
  modelseed whoami                         Show current auth status & credential source
  modelseed logout                         Remove local CLI credentials
  modelseed balance [--json]               Live available balance (credits & USD)
  modelseed usage [--days 7] [--json]      Spend, request count, daily burn & top models
  modelseed topup <amount_usd> [--method sbp|lava|bybit|usdt|coinso|nowpayments|binance] [--open]
  modelseed keys list [--json]             List API keys (masked)
  modelseed keys create <name> [--limit 5 | --unlimited] [--ttl 7] [--models m1,m2]
  modelseed keys revoke <id>               Delete an API key by ID

MCP Server (Stdio JSON-RPC 2.0):
  modelseed mcp [--allow-key-creation] [--max-key-limit-usd 5] [--lang ru|en]

Examples:
  npx -y github:uniteonline/modelseed-mcp                     Start MCP server for Claude Code / Codex / Cursor
  claude mcp add modelseed -- npx -y github:uniteonline/modelseed-mcp
  modelseed doctor
  modelseed topup 5 --method sbp
  modelseed keys create n8n-bot --limit 3 --ttl 14

Docs & Desktop App: https://modelseed.dev/mcp/
`;
}

export async function runCli(argv, { env = process.env, fetcher = fetch, stdout = process.stdout, stderr = process.stderr } = {}) {
  const { positionals, flags } = parseCliArgs(argv);
  const cmd = positionals[0] || '';
  const asJson = Boolean(flags.json);
  const out = (text) => stdout.write(text + '\n');
  const printResult = (obj, textFn) => {
    if (asJson) out(JSON.stringify(obj, null, 2));
    else out(textFn(obj));
  };

  if (flags.version || cmd === 'version') {
    out(`${PACKAGE_NAME} ${PACKAGE_VERSION}`);
    return 0;
  }
  if (!cmd || flags.help || cmd === 'help') {
    out(formatHelp());
    return 0;
  }

  const runtimeConfig = resolveRuntimeConfig({
    env,
    flags: {
      accessToken: typeof flags.token === 'string' ? flags.token : undefined,
      userId: typeof flags['user-id'] === 'string' ? flags['user-id'] : undefined,
      apiKey: typeof flags['api-key'] === 'string' ? flags['api-key'] : undefined,
      consoleOrigin: typeof flags['console-origin'] === 'string' ? flags['console-origin'] : undefined,
      apiOrigin: typeof flags['api-origin'] === 'string' ? flags['api-origin'] : undefined,
      allowKeyCreation: flags['allow-key-creation'] ? true : undefined,
      maxKeyLimitUsd: flags['max-key-limit-usd'] ? Number(flags['max-key-limit-usd']) : undefined,
      lang: typeof flags.lang === 'string' ? flags.lang : undefined,
    },
  });

  if (cmd === 'mcp') {
    startStdioMcpServer({ config: runtimeConfig, fetcher });
    return null; // keeps running on stdio
  }

  const client = createModelseedClient(runtimeConfig, { fetcher });

  if (cmd === 'models') {
    const doc = await fetchPublicPricing({ fetcher });
    const all = normalizeModelsFromPricing(doc);
    const matched = filterModels(all, {
      query: typeof flags.query === 'string'
        ? flags.query
        : (typeof flags.search === 'string' ? flags.search : (positionals[1] || '')),
      provider: typeof flags.provider === 'string' ? flags.provider : '',
      category: typeof flags.category === 'string' ? flags.category : '',
      maxInputUsd: flags['max-input-usd'] ? Number(flags['max-input-usd']) : null,
    });
    const limit = Math.min(100, Math.max(1, Number(flags.limit) || 30));
    const slice = matched.slice(0, limit);
    printResult({ total: matched.length, models: slice }, () => {
      const header = `Modelseed Models (${slice.length}/${matched.length}) — https://modelseed.dev/pricing/`;
      const rows = slice.map((m) => {
        const priceStr = runtimeConfig.lang === 'ru'
          ? (m.inputRubPer1M != null ? `${m.inputRubPer1M} ₽ / ${m.outputRubPer1M ?? '—'} ₽ (кэш ${m.cacheReadRubPer1M ?? '—'} ₽)` : 'по запросу')
          : (m.inputUsdPer1M != null ? `$${m.inputUsdPer1M} / $${m.outputUsdPer1M ?? '—'} (cache $${m.cacheReadUsdPer1M ?? '—'})` : 'unit');
        return `  ${m.id.padEnd(32)} ${priceStr}`;
      });
      return [header, '', ...rows].join('\n');
    });
    return 0;
  }

  if (cmd === 'estimate') {
    const doc = await fetchPublicPricing({ fetcher });
    const all = normalizeModelsFromPricing(doc);
    const rubRate = extractRubRate(doc);
    const est = estimateWorkflowCost(all, {
      modelId: typeof flags.model === 'string' ? flags.model : (positionals[1] || 'claude-opus-5-5-kiro'),
      subagentModelId: typeof flags.subagent === 'string' ? flags.subagent : '',
      inputTokens: flags.tokens ? Number(flags.tokens) : 1_000_000,
      outputTokens: flags['output-tokens'] ? Number(flags['output-tokens']) : 100_000,
      cacheHitRatio: flags.cache ? Number(flags.cache) : 0.85,
      subagentShare: flags['subagent-share'] ? Number(flags['subagent-share']) : 0.75,
      rubRate,
    });
    printResult(est, (r) => {
      const lines = [
        `Main model:     ${r.mainModel}`,
        `Subagent model: ${r.subagentModel || 'none'}`,
        `Tokens:         ${r.assumptions.inputTokens.toLocaleString()} in / ${r.assumptions.outputTokens.toLocaleString()} out (cache ${Math.round(r.assumptions.cacheHitRatio * 100)}%)`,
        `Single model:   $${r.singleModelUsd} (~${r.singleModelRub} ₽)`,
      ];
      if (r.subagentModel) {
        lines.push(`Blended split:  $${r.blendedUsd} (~${r.blendedRub} ₽) — saves ${r.savingsPct}%`);
      }
      return lines.join('\n');
    });
    return 0;
  }

  if (cmd === 'doctor') {
    const diag = await diagnoseNetwork({
      ruApiOrigin: runtimeConfig.ruApiOrigin,
      globalApiOrigin: runtimeConfig.globalApiOrigin,
      apiKey: runtimeConfig.apiKey,
      env,
      fetcher,
    });
    printResult(diag, (d) => {
      const lines = [
        `Modelseed Network Doctor`,
        `  Recommended: ${d.recommendedOrigin} (${d.recommendedRoute.toUpperCase()})`,
        `  Reason:      ${runtimeConfig.lang === 'ru' ? d.reasonRu : d.reasonEn}`,
        `  GeoIP:       ${d.geo.country}`,
        `  RU edge:     ${d.probes.ru.ok ? `OK (${d.probes.ru.latencyMs}ms, ${d.probes.ru.bytes}B)` : `FAIL (${d.probes.ru.error})`}`,
        `  Global edge: ${d.probes.global.ok ? `OK (${d.probes.global.latencyMs}ms, ${d.probes.global.bytes}B)` : `FAIL (${d.probes.global.error})`}`,
      ];
      if (d.apiKeyCheck) {
        lines.push(`  API key:     ${d.apiKeyCheck.ok ? `OK (${d.apiKeyCheck.modelsCount} models, ${d.apiKeyCheck.latencyMs}ms)` : `FAIL (HTTP ${d.apiKeyCheck.status})`}`);
      }
      if (d.envIssues.length) {
        lines.push('', 'Environment warnings:');
        for (const issue of d.envIssues) {
          lines.push(`  [${issue.severity.toUpperCase()}] ${runtimeConfig.lang === 'ru' ? issue.messageRu : issue.messageEn}`);
          lines.push(`    Fix: ${issue.fix}`);
        }
      } else {
        lines.push('  Env check:   Clean (0 conflicts)');
      }
      return lines.join('\n');
    });
    return 0;
  }

  if (cmd === 'login') {
    if (typeof flags.token === 'string' && flags.token.trim()) {
      const token = flags.token.trim();
      const userId = flags['user-id'] ? Number(flags['user-id']) : undefined;
      const testCfg = { ...runtimeConfig, authMode: 'pat', accessToken: token, userId };
      const testClient = createModelseedClient(testCfg, { fetcher });
      const bal = await testClient.getBalance();
      const saved = saveCredentials({
        consoleOrigin: runtimeConfig.consoleOrigin,
        apiOrigin: runtimeConfig.preferredApiOrigin || runtimeConfig.ruApiOrigin,
        authMode: 'pat',
        accessToken: token,
        userId: bal.userId || userId,
        email: bal.email || '',
        username: bal.username || '',
      }, env);
      printResult({ loggedIn: true, authMode: 'pat', userId: bal.userId, email: bal.email, path: saved.filePath }, () =>
        `Logged in with Personal Access Token (user #${bal.userId || userId || '?'}, ${bal.email || bal.username || 'verified'}). Saved to ${saved.filePath}`,
      );
      return 0;
    }

    const provider = typeof flags.provider === 'string' ? flags.provider : 'account';
    const session = await loginWithBrowserOAuth({
      consoleOrigin: runtimeConfig.consoleOrigin,
      provider,
      lang: runtimeConfig.lang,
      fetcher,
      openUrl: (url) => {
        if (!asJson) {
          out(`Opening browser for Modelseed login:\n  ${url}`);
        }
        if (!flags['no-open']) openBrowser(url);
      },
    });
    const diag = await diagnoseNetwork({
      ruApiOrigin: runtimeConfig.ruApiOrigin,
      globalApiOrigin: runtimeConfig.globalApiOrigin,
      fetcher,
    }).catch(() => null);
    const saved = saveCredentials({
      ...session,
      consoleOrigin: runtimeConfig.consoleOrigin,
      apiOrigin: diag?.recommendedOrigin || runtimeConfig.ruApiOrigin,
    }, env);
    printResult({ loggedIn: true, authMode: 'session', userId: session.userId, email: session.email, apiOrigin: saved.credentials.apiOrigin, path: saved.filePath }, () =>
      `Modelseed CLI connected (user #${session.userId}, ${session.email || session.username}). Optimal edge: ${saved.credentials.apiOrigin}`,
    );
    return 0;
  }

  if (cmd === 'logout') {
    const removed = clearCredentials(env);
    printResult({ loggedOut: true, removed }, () => (removed ? 'Removed local Modelseed CLI credentials.' : 'No local CLI credentials found.'));
    return 0;
  }

  if (cmd === 'whoami') {
    const info = {
      authenticated: runtimeConfig.authMode !== 'none',
      authMode: runtimeConfig.authMode,
      source: runtimeConfig.source,
      userId: runtimeConfig.userId || null,
      email: runtimeConfig.email || null,
      tokenHint: maskSecret(runtimeConfig.accessToken || runtimeConfig.apiKey),
      consoleOrigin: runtimeConfig.consoleOrigin,
      preferredApiOrigin: runtimeConfig.preferredApiOrigin || runtimeConfig.ruApiOrigin,
      allowKeyCreation: runtimeConfig.allowKeyCreation,
    };
    printResult(info, (i) =>
      i.authenticated
        ? `Authenticated (${i.authMode} via ${i.source}) · user=${i.userId || '—'} · ${i.email || i.tokenHint} · edge=${i.preferredApiOrigin}`
        : 'Not authenticated. Run `modelseed login` or set MODELSEED_ACCESS_TOKEN.',
    );
    return 0;
  }

  if (cmd === 'balance') {
    const bal = await client.getBalance();
    printResult(bal, (b) => {
      if (b.scope === 'api_key') {
        return `API Key "${b.tokenName}": ${b.unlimitedQuota ? 'Unlimited (uses account balance)' : `${b.availableCredits} credits ($${b.availableUsd}) remaining`} · used ${b.usedCredits} credits`;
      }
      return [
        `Modelseed Balance (User #${b.userId}${b.email ? ` · ${b.email}` : ''})`,
        `  Available: ${b.availableCredits.toLocaleString()} credits ($${b.availableUsd})`,
        `  Total used: ${b.usedCredits.toLocaleString()} credits ($${b.usedUsd}) · ${b.requestCount} requests`,
        `  Group: ${b.group}`,
      ].join('\n');
    });
    return 0;
  }

  if (cmd === 'usage') {
    const days = flags.days ? Number(flags.days) : 7;
    const summary = await client.getUsage({ days });
    printResult(summary, (u) => {
      const lines = [
        `Modelseed Usage (last ${u.days} days)`,
        `  Today:   ${u.todayCredits.toLocaleString()} credits ($${u.todayUsd})`,
        `  Total:   ${u.totalCredits.toLocaleString()} credits ($${u.totalUsd}) across ${u.totalRequests} requests`,
        `  Avg/day: $${u.dailyBurnUsd}`,
      ];
      if (u.topModels.length) {
        lines.push('', '  Top models:');
        for (const m of u.topModels) {
          lines.push(`    ${m.model.padEnd(30)} ${String(m.requests).padStart(5)} req · ${m.spendCredits} credits ($${m.spendUsd})`);
        }
      }
      return lines.join('\n');
    });
    return 0;
  }

  if (cmd === 'topup') {
    const amountRaw = positionals[1] || flags.amount;
    if (!amountRaw) {
      throw new Error(`Usage: modelseed topup <amount_usd> [--method ${Object.keys(SUPPORTED_PAYMENT_METHODS).join('|')}] [--open]`);
    }
    const method = typeof flags.method === 'string' ? flags.method : 'sbp';
    const link = await client.createPaymentLink({
      amountUsd: Number(amountRaw),
      method,
      lang: runtimeConfig.lang,
    });
    if (flags.open) openBrowser(link.checkoutUrl);
    printResult(link, (l) => [
      `Modelseed Top-Up Checkout Ready`,
      `  Method:   ${l.label}`,
      `  Amount:   $${l.amountUsd} (${l.credits.toLocaleString()} credits)`,
      ...(l.orderId ? [`  Order ID: ${l.orderId}`] : []),
      `  Pay URL:  ${l.checkoutUrl}`,
    ].join('\n'));
    return 0;
  }

  if (cmd === 'keys') {
    const sub = positionals[1] || 'list';
    if (sub === 'list' || sub === 'ls') {
      const keys = await client.listApiKeys({ page: flags.page, size: flags.size });
      printResult({ keys }, () => {
        if (!keys.length) return 'No API keys found.';
        return [
          `Modelseed API Keys (${keys.length})`,
          ...keys.map((k) => {
            const cap = k.unlimitedQuota ? 'unlimited' : `${k.remainCredits} cr left`;
            return `  #${String(k.id).padEnd(6)} ${k.name.padEnd(24)} ${k.status.padEnd(9)} ${cap.padEnd(16)} ${k.maskedKey}`;
          }),
        ].join('\n');
      });
      return 0;
    }
    if (sub === 'create') {
      const name = positionals[2] || (typeof flags.name === 'string' ? flags.name : '');
      if (!name) throw new Error('Usage: modelseed keys create <name> [--limit 5 | --unlimited] [--ttl 7] [--models m1,m2]');
      const unlimitedQuota = Boolean(flags.unlimited);
      const limitUsd = flags.limit != null ? Number(flags.limit) : 5;
      const ttlDays = flags.ttl != null ? Number(flags.ttl) : (unlimitedQuota ? 0 : 7);
      const models = typeof flags.models === 'string' ? flags.models.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const created = await client.createApiKey({ name, unlimitedQuota, limitUsd, ttlDays, models, reveal: true });
      printResult(created, (k) => [
        `Created API Key #${k.id} (${k.name})`,
        `  Quota:   ${k.unlimitedQuota ? 'Unlimited' : `$${k.limitUsd} (${k.limitCredits} credits)`}`,
        `  Expires: ${k.expiredAt || 'Never'}`,
        ...(k.models.length ? [`  Models:  ${k.models.join(', ')}`] : []),
        `  Key:     ${k.key || `${k.maskedKey} (${k.revealNote || k.consoleUrl})`}`,
      ].join('\n'));
      return 0;
    }
    if (sub === 'revoke' || sub === 'delete' || sub === 'rm') {
      const id = positionals[2];
      if (!id) throw new Error('Usage: modelseed keys revoke <id>');
      const res = await client.revokeApiKey(id);
      printResult(res, (r) => `Revoked API Key #${r.id}.`);
      return 0;
    }
    throw new Error(`Unknown keys subcommand "${sub}". Use: list, create, revoke.`);
  }

  if (cmd === 'setup') {
    const target = positionals[1] || 'claude';
    let origin = runtimeConfig.preferredApiOrigin || runtimeConfig.ruApiOrigin;
    const route = typeof flags.route === 'string' ? flags.route : 'auto';
    if (route === 'ru') origin = runtimeConfig.ruApiOrigin;
    else if (route === 'global') origin = runtimeConfig.globalApiOrigin;
    else if (route === 'auto') {
      const diag = await diagnoseNetwork({
        ruApiOrigin: runtimeConfig.ruApiOrigin,
        globalApiOrigin: runtimeConfig.globalApiOrigin,
        fetcher,
      }).catch(() => null);
      if (diag?.recommendedOrigin) origin = diag.recommendedOrigin;
    }

    const mcpEntry = buildMcpServerEntry({
      allowKeyCreation: runtimeConfig.allowKeyCreation,
      maxKeyLimitUsd: runtimeConfig.maxKeyLimitUsd,
      lang: runtimeConfig.lang,
    });
    const cfg = buildClientConfig(target, {
      origin,
      apiKey: runtimeConfig.apiKey || 'sk-YOUR_MODELSEED_KEY',
      mainModel: typeof flags.model === 'string' ? flags.model : 'claude-opus-5-5-kiro',
      subagentModel: typeof flags.subagent === 'string' ? flags.subagent : 'DeepSeek-V4.1-Flash-1214',
      withMcp: !flags['no-mcp'],
      mcpEntry,
    });

    let applied = null;
    if (flags['apply-mcp']) {
      applied = applyMcpRegistration(target, { mcpEntry });
    }

    printResult({ ...cfg, applied }, (c) => {
      const lines = [
        `Modelseed Setup for ${c.client} (endpoint: ${c.origin})`,
        ...(c.applied ? [`  [APPLIED] Registered modelseed MCP in ${c.applied.path}`] : []),
        ...(c.commands?.registerMcp ? ['', 'Register MCP:', `  ${c.commands.registerMcp}`] : []),
        ...(c.commands?.powershell ? ['', 'PowerShell:', c.commands.powershell] : []),
        ...(c.commands?.bash ? ['', 'macOS / Linux:', c.commands.bash] : []),
        ...(c.toml ? ['', '~/.codex/config.toml:', c.toml.trimEnd()] : []),
        ...(c.commands?.note ? ['', c.commands.note] : []),
      ];
      return lines.join('\n');
    });
    return 0;
  }

  stderr.write(`Unknown command: ${cmd}\nRun \`modelseed --help\` for usage.\n`);
  return 1;
}
