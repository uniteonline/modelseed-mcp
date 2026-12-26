import readline from 'node:readline';
import { createModelseedClient } from './api.mjs';
import { resolveRuntimeConfig } from './config.mjs';
import { diagnoseNetwork } from './network.mjs';
import { estimateWorkflowCost, fetchPublicPricing, filterModels, normalizeModelsFromPricing } from './pricing.mjs';
import { buildClientConfig, buildMcpServerEntry } from './setup.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION, SUPPORTED_PAYMENT_METHODS } from './version.mjs';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

export function buildToolDefinitions(config) {
  const keyWriteDesc = config.allowKeyCreation
    ? `Create a scoped Modelseed API key with mandatory budget cap (max $${config.maxKeyLimitUsd} USD / ${Math.round(config.maxKeyLimitUsd * 1000)} credits in MCP mode) and expiry.`
    : 'Create a scoped Modelseed API key (DISABLED by default for prompt-injection safety — pass --allow-key-creation or enable in Modelseed Desktop Plugins to activate).';

  return [
    {
      name: 'list_models',
      description: 'List Modelseed AI models with live USD & RUB per-1M token pricing, Prompt Cache read discounts, and context windows. Works without authentication; if logged in, highlights models available to your account.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional search substring (e.g. "claude", "deepseek", "gpt", "gemini", "seedream").' },
          provider: { type: 'string', description: 'Optional provider/family filter (e.g. "anthropic", "openai", "deepseek", "google").' },
          category: { type: 'string', description: 'Optional category filter (e.g. "text", "image", "video").' },
          max_input_usd: { type: 'number', description: 'Optional max input price in USD per 1M tokens.' },
          limit: { type: 'integer', description: 'Max rows to return (default 25, max 80).' },
        },
      },
    },
    {
      name: 'estimate_cost',
      description: 'Estimate token spend for a single model or a Main + Subagent split (e.g. claude-opus-5-5-kiro + DeepSeek-V4.1-Flash-1214) using live Modelseed prices and Prompt Cache hit ratio.',
      inputSchema: {
        type: 'object',
        properties: {
          model_id: { type: 'string', description: 'Primary flagship model ID (e.g. "claude-opus-5-5-kiro", "gpt-6.3-astra").' },
          subagent_model_id: { type: 'string', description: 'Optional lightweight subagent model ID (e.g. "DeepSeek-V4.1-Flash-1214", "gpt-6.2-sol").' },
          input_tokens: { type: 'number', description: 'Total input tokens (default 1000000).' },
          output_tokens: { type: 'number', description: 'Total output tokens (default 100000).' },
          cache_hit_ratio: { type: 'number', description: 'Prompt Cache hit rate 0..0.99 (default 0.85).' },
          subagent_share: { type: 'number', description: 'Fraction of tokens handled by subagent 0..0.95 (default 0.75).' },
        },
      },
    },
    {
      name: 'diagnose_connection',
      description: 'Run Modelseed 24 KB anti-throttle probes against ruapi.modelseed.dev (Russia Direct, no VPN) and api.modelseed.dev (Global EU), check GeoIP, detect Claude Code / Codex env conflicts, and optionally test your API key.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'get_balance',
      description: 'Fetch live Modelseed account balance (available credits & USD, total spent, account group) or scoped API key remaining quota.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'get_usage_summary',
      description: 'Get Modelseed usage telemetry for the last 1–30 days: today spend, total spend, daily burn rate, request count, and top models breakdown.',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Number of days to aggregate (1..30, default 7).' },
        },
      },
    },
    {
      name: 'create_payment_link',
      description: 'Generate an official Modelseed hosted top-up checkout URL (SBP/RU cards via Lava, Bybit Pay 0% fee, USDT via Coinso/NOWPayments, or Binance Pay). Safe by design: never charges automatically — user opens the link to complete payment.',
      inputSchema: {
        type: 'object',
        properties: {
          amount_usd: { type: 'number', description: 'Top-up amount in USD (1..1000; 1 USD = 1,000 credits).' },
          method: {
            type: 'string',
            enum: Object.keys(SUPPORTED_PAYMENT_METHODS),
            description: 'Payment channel: sbp (Lava SBP/RU cards), lava, bybit (0% fee), usdt, coinso, nowpayments, binance.',
          },
          lang: { type: 'string', enum: ['ru', 'en'], description: 'Checkout page language (default follows server lang).' },
        },
        required: ['amount_usd'],
      },
    },
    {
      name: 'list_api_keys',
      description: 'List your Modelseed API keys with masked previews, remaining quota caps, model restrictions, and expiry dates (never exposes full secret keys).',
      inputSchema: {
        type: 'object',
        properties: {
          page: { type: 'integer', description: 'Page number (default 1).' },
          size: { type: 'integer', description: 'Items per page (default 20, max 100).' },
        },
      },
    },
    {
      name: 'create_api_key',
      description: keyWriteDesc,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Human-readable key label (1–50 chars, e.g. "ci-smoke" or "n8n-bot").' },
          limit_usd: { type: 'number', description: `Hard spending cap in USD (required in MCP mode, max ${config.maxKeyLimitUsd}).` },
          ttl_days: { type: 'number', description: 'Expiration in days (default 7, max 90 in MCP mode).' },
          models: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional allowlist of model IDs this key may call.',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'get_client_config',
      description: 'Generate ready-to-paste Modelseed configuration (Base URL, env vars, TOML, MCP snippet) for Claude Code, Codex CLI, Cursor, Claude Desktop, or Antigravity (agy).',
      inputSchema: {
        type: 'object',
        properties: {
          client: {
            type: 'string',
            enum: ['claude', 'codex', 'cursor', 'claude-desktop', 'antigravity'],
            description: 'Target AI coding client.',
          },
          route: { type: 'string', enum: ['auto', 'ru', 'global'], description: 'Endpoint preference: auto (probe), ru (ruapi.modelseed.dev), or global (api.modelseed.dev).' },
          main_model: { type: 'string', description: 'Primary model ID (default claude-opus-5-5-kiro / gpt-6.3-astra).' },
          subagent_model: { type: 'string', description: 'Subagent model ID for Claude Code (default DeepSeek-V4.1-Flash-1214).' },
        },
        required: ['client'],
      },
    },
  ];
}

export function buildResources() {
  return [
    {
      uri: 'modelseed://pricing/catalog',
      name: 'Modelseed Live Pricing Catalog',
      description: 'Live JSON catalog of all Modelseed models with USD/RUB per-1M pricing and Prompt Cache rates.',
      mimeType: 'application/json',
    },
    {
      uri: 'modelseed://account/status',
      name: 'Modelseed Account Status',
      description: 'Current authenticated Modelseed balance, account group, and 7-day usage summary.',
      mimeType: 'application/json',
    },
  ];
}

export function buildPrompts() {
  return [
    {
      name: 'connect_modelseed',
      description: 'Step-by-step assistant workflow to diagnose network route (ruapi vs api) and connect Claude Code, Codex CLI, or Cursor to Modelseed.',
      arguments: [
        { name: 'client', description: 'Target tool: claude, codex, cursor, or antigravity', required: false },
      ],
    },
    {
      name: 'optimize_agent_spend',
      description: 'Analyze your recent Modelseed usage and recommend a Main + Subagent model split to cut token bills 3-4x.',
      arguments: [],
    },
  ];
}

export function createMcpCore({ config, fetcher = fetch } = {}) {
  const runtimeConfig = config || resolveRuntimeConfig();
  const client = createModelseedClient(runtimeConfig, { fetcher });
  const tools = buildToolDefinitions(runtimeConfig);
  const resources = buildResources();
  const prompts = buildPrompts();
  let pricingCache = { at: 0, doc: null };

  async function loadPricing() {
    if (pricingCache.doc && Date.now() - pricingCache.at < 5 * 60_000) {
      return pricingCache.doc;
    }
    const doc = await fetchPublicPricing({ fetcher });
    pricingCache = { at: Date.now(), doc };
    return doc;
  }

  async function callTool(name, args = {}) {
    switch (name) {
      case 'list_models': {
        const doc = await loadPricing();
        const all = normalizeModelsFromPricing(doc);
        let accountSet = null;
        if (runtimeConfig.authMode !== 'none') {
          try {
            const ids = await client.listAccountModels();
            accountSet = new Set(ids.map((id) => String(id).toLowerCase()));
          } catch {
            accountSet = null;
          }
        }
        const filtered = filterModels(all, {
          query: args.query,
          provider: args.provider,
          category: args.category,
          maxInputUsd: args.max_input_usd,
        });
        const limit = Math.min(80, Math.max(1, Number(args.limit) || 25));
        const items = filtered.slice(0, limit).map((m) => ({
          ...m,
          availableInAccount: accountSet ? accountSet.has(String(m.id).toLowerCase()) : undefined,
        }));
        return {
          totalMatched: filtered.length,
          returned: items.length,
          rubRate: Number(doc?.fx?.rates?.RUB || doc?.rates?.RUB || 82),
          models: items,
        };
      }

      case 'estimate_cost': {
        const doc = await loadPricing();
        const all = normalizeModelsFromPricing(doc);
        const rubRate = Number(doc?.fx?.rates?.RUB || doc?.rates?.RUB || 82);
        return estimateWorkflowCost(all, {
          modelId: args.model_id,
          subagentModelId: args.subagent_model_id,
          inputTokens: args.input_tokens != null ? Number(args.input_tokens) : 1_000_000,
          outputTokens: args.output_tokens != null ? Number(args.output_tokens) : 100_000,
          cacheHitRatio: args.cache_hit_ratio != null ? Number(args.cache_hit_ratio) : 0.85,
          subagentShare: args.subagent_share != null ? Number(args.subagent_share) : 0.75,
          rubRate,
        });
      }

      case 'diagnose_connection': {
        return diagnoseNetwork({
          ruApiOrigin: runtimeConfig.ruApiOrigin,
          globalApiOrigin: runtimeConfig.globalApiOrigin,
          apiKey: runtimeConfig.apiKey,
          fetcher,
        });
      }

      case 'get_balance': {
        return client.getBalance();
      }

      case 'get_usage_summary': {
        return client.getUsage({ days: args.days });
      }

      case 'create_payment_link': {
        return client.createPaymentLink({
          amountUsd: args.amount_usd,
          method: args.method || 'sbp',
          lang: args.lang || runtimeConfig.lang,
        });
      }

      case 'list_api_keys': {
        return {
          keys: await client.listApiKeys({ page: args.page, size: args.size }),
        };
      }

      case 'create_api_key': {
        if (!runtimeConfig.allowKeyCreation) {
          throw new Error(
            'Key creation via MCP is disabled by default to prevent prompt-injection abuse. Start modelseed-mcp with --allow-key-creation (or enable the toggle in Modelseed Desktop -> Plugins -> Modelseed MCP & CLI), or run `modelseed keys create` directly in your terminal.',
          );
        }
        const limitUsd = args.limit_usd != null ? Number(args.limit_usd) : Math.min(2, runtimeConfig.maxKeyLimitUsd);
        if (!Number.isFinite(limitUsd) || limitUsd <= 0 || limitUsd > runtimeConfig.maxKeyLimitUsd) {
          throw new Error(`MCP key creation enforces a hard budget cap between $0.10 and $${runtimeConfig.maxKeyLimitUsd} USD.`);
        }
        const ttlDays = Math.min(90, Math.max(1, Number(args.ttl_days) || 7));
        return client.createApiKey({
          name: args.name,
          unlimitedQuota: false,
          limitUsd,
          ttlDays,
          models: Array.isArray(args.models) ? args.models : [],
          reveal: true,
        });
      }

      case 'get_client_config': {
        let origin = runtimeConfig.preferredApiOrigin || runtimeConfig.ruApiOrigin;
        if (args.route === 'ru') origin = runtimeConfig.ruApiOrigin;
        else if (args.route === 'global') origin = runtimeConfig.globalApiOrigin;
        else if (args.route === 'auto' || !runtimeConfig.preferredApiOrigin) {
          const diag = await diagnoseNetwork({
            ruApiOrigin: runtimeConfig.ruApiOrigin,
            globalApiOrigin: runtimeConfig.globalApiOrigin,
            fetcher,
          });
          origin = diag.recommendedOrigin;
        }
        return buildClientConfig(args.client, {
          origin,
          apiKey: runtimeConfig.apiKey ? 'sk-YOUR_MODELSEED_KEY (stored securely)' : 'sk-YOUR_MODELSEED_KEY',
          mainModel: args.main_model || 'claude-opus-5-5-kiro',
          subagentModel: args.subagent_model || 'DeepSeek-V4.1-Flash-1214',
          withMcp: true,
          mcpEntry: buildMcpServerEntry({ lang: runtimeConfig.lang }),
        });
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  async function handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;

    // Notifications have no id and expect no reply.
    if (id === undefined || id === null) {
      return null;
    }

    try {
      if (method === 'initialize') {
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: {
              name: PACKAGE_NAME,
              version: PACKAGE_VERSION,
            },
            instructions:
              'Modelseed MCP Server provides live model catalog & pricing, RU/Global network diagnostics, account balance/usage telemetry, safe SBP/Bybit/USDT payment checkout links, and opt-in budget-capped API key creation.',
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools } };
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const data = await callTool(toolName, toolArgs);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
              structuredContent: data,
              isError: false,
            },
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
              isError: true,
            },
          };
        }
      }

      if (method === 'resources/list') {
        return { jsonrpc: '2.0', id, result: { resources } };
      }

      if (method === 'resources/read') {
        const uri = params?.uri;
        if (uri === 'modelseed://pricing/catalog') {
          const doc = await loadPricing();
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(doc) }],
            },
          };
        }
        if (uri === 'modelseed://account/status') {
          const balance = await client.getBalance();
          let usage = null;
          if (balance.scope === 'account') {
            usage = await client.getUsage({ days: 7 }).catch(() => null);
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ balance, usage }, null, 2) }],
            },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        };
      }

      if (method === 'prompts/list') {
        return { jsonrpc: '2.0', id, result: { prompts } };
      }

      if (method === 'prompts/get') {
        const pName = params?.name;
        if (pName === 'connect_modelseed') {
          const target = params?.arguments?.client || 'claude';
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Diagnose network and generate Modelseed setup instructions.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Run diagnose_connection first to pick the fastest Modelseed edge (ruapi.modelseed.dev vs api.modelseed.dev), then call get_client_config for "${target}" and show me step-by-step how to connect.`,
                  },
                },
              ],
            },
          };
        }
        if (pName === 'optimize_agent_spend') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Analyze Modelseed spend and suggest main + subagent split.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: 'Call get_balance, get_usage_summary (7 days), and estimate_cost comparing my top model alone vs splitting 75% of subagent calls to DeepSeek-V4.1-Flash-1214 or gpt-6.2-sol. Give concrete savings.',
                  },
                },
              ],
            },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown prompt: ${pName}` },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal MCP error' },
      };
    }
  }

  return { handleRpcMessage, callTool, tools, resources, prompts };
}

export function startStdioMcpServer({ config, fetcher = fetch, stdin = process.stdin, stdout = process.stdout } = {}) {
  const core = createMcpCore({ config, fetcher });
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });

  const writeResponse = (obj) => {
    if (!obj) return;
    stdout.write(JSON.stringify(obj) + '\n');
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    Promise.resolve(core.handleRpcMessage(parsed))
      .then((reply) => writeResponse(reply))
      .catch((err) => {
        if (parsed?.id !== undefined) {
          writeResponse({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: err?.message || 'Internal error' } });
        }
      });
  });

  return { core, close: () => rl.close() };
}
