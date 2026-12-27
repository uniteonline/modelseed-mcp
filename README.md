# Modelseed MCP Server & CLI

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/modelseed-mcp.svg?color=10b981)](https://www.npmjs.com/package/modelseed-mcp)
[![Node.js >= 18.18](https://img.shields.io/badge/Node.js-%3E%3D18.18-10b981.svg)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0ea5e9.svg)](#)
[![Modelseed MCP server](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp/badges/score.svg)](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-uniteonline-modelseed-mcp-1634e120/badge.svg)](https://www.tensorblock.co/mcp/servers/github-uniteonline-modelseed-mcp-1634e120)


**Official zero-dependency CLI & Model Context Protocol (MCP) server for [Modelseed AI API](https://en.modelseed.dev/mcp/).**

Give Claude Code, Codex CLI, Cursor, Claude Desktop, and your own terminal live access to:
- **Live Model Catalog & Pricing** (`list_models`, `estimate_cost`) — 40+ OpenAI, Anthropic, Google Gemini 4, DeepSeek, Qwen, Seedream & Video models with Prompt Cache read rates and Main + Subagent cost splits.
- **Smart Network Doctor** (`diagnose_connection` / `modelseed doctor`) — runs 24 KB anti-throttle probes against `ruapi.modelseed.dev` (Russia Direct, no VPN) and `api.modelseed.dev` (Global EU), checks GeoIP, and flags conflicting Claude Code / Codex env vars.
- **Live Balance & Usage Telemetry** (`get_balance`, `get_usage_summary`) — real-time credit balance, today's spend, daily burn rate, and top models.
- **Safe Official Top-Up Checkout Links** (`create_payment_link` / `modelseed topup`) — generates hosted payment links for SBP / RU cards (Lava), Bybit Pay (0% fee), USDT (Coinso / NOWPayments), or Binance Pay. Never auto-charges.
- **Scoped API Key Management** (`list_api_keys`, opt-in `create_api_key`, `modelseed keys`) — mint budget-capped, expiring, model-restricted keys for CI/CD, n8n, or project isolation.
- **1-Command Client Setup** (`modelseed setup claude|codex|cursor|antigravity --apply-mcp`) — configures endpoints and registers `modelseed-mcp` cleanly.

> [Русская документация (README.ru.md)](README.ru.md) · [Interactive Setup Guide](https://en.modelseed.dev/mcp/) · [Modelseed Desktop for Windows (1-click GUI)](https://en.modelseed.dev/downloads/)

---

## Quick Start (MCP Server)

### Claude Code
```bash
claude mcp add modelseed -- npx -y modelseed-mcp
```

### Codex CLI
```bash
codex mcp add modelseed -- npx -y modelseed-mcp
```

### Cursor (`~/.cursor/mcp.json`) & Claude Desktop
```json
{
  "mcpServers": {
    "modelseed": {
      "command": "npx",
      "args": ["-y", "modelseed-mcp"],
      "env": {
        "MODELSEED_LANG": "en"
      }
    }
  }
}
```

### Try Online on Glama
Explore **[Modelseed MCP on Glama](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp)** before installing:
- browse the server's tools, schemas, and quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

<a href="https://glama.ai/mcp/servers/uniteonline/modelseed-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/uniteonline/modelseed-mcp/badge" alt="Modelseed MCP server" />
</a>

### Prefer a GUI on Windows?
Download **[Modelseed Desktop](https://en.modelseed.dev/downloads/)**: it registers `modelseed-mcp` into Claude Code, Codex, and Cursor in 1 click, installs the `modelseed` CLI to your `PATH`, shares your desktop session automatically (no second login), and includes the built-in **Alice AI** onboarding assistant.

---

## Quick Start (CLI)

```bash
# Zero-login discovery & diagnostics
npx -y modelseed-mcp doctor
npx -y modelseed-mcp models --query claude
npx -y modelseed-mcp estimate --model claude-opus-5-5-kiro --subagent DeepSeek-V4.1-Flash-1214

# Or install globally for the short `modelseed` command
npm i -g modelseed-mcp

# Sign in via browser PKCE OAuth (reuses Modelseed console auth)
modelseed login

# Or authenticate headlessly in CI/SSH with a Scoped Personal Access Token
modelseed login --token <YOUR_PAT> --user-id <YOUR_USER_ID>

# Daily workflow
modelseed balance
modelseed usage --days 7
modelseed topup 5 --method usdt
modelseed keys list
modelseed keys create ci-runner --limit 5 --ttl 14 --models DeepSeek-V4.1-Flash-1214
modelseed setup claude --apply-mcp
```

All commands support `--json` for scripting and automation.

---

## MCP Tools Reference

| Tool | Auth Required | Description |
|---|---|---|
| `list_models` | No (optional account filter) | Live USD & RUB pricing per 1M tokens, Prompt Cache rates, official discount %. |
| `estimate_cost` | No | Compare single-model vs Main + Subagent blended token spend. |
| `diagnose_connection` | No | 24 KB anti-throttle probe (`ruapi` vs `api`), GeoIP, env-conflict check, optional key test. |
| `get_client_config` | No | Ready-to-use Base URL, env vars, TOML & MCP snippet for Claude Code, Codex, Cursor, Antigravity. |
| `get_balance` | Yes (`profile:read` or API key) | Live account credit balance or scoped API key remaining quota. |
| `get_usage_summary` | Yes (`usage:read`) | Today's spend, 1–30 day totals, daily burn rate, and top models. |
| `create_payment_link` | Yes (`wallet:write`) | Generates an official hosted checkout URL (SBP/Lava, Bybit Pay 0%, USDT, Binance Pay). |
| `list_api_keys` | Yes (`api_key:read`) | Masked list of keys with quota caps, expiry, and model allowlists (never exposes secrets). |
| `create_api_key` | Opt-in (`--allow-key-creation` + `api_key:write`) | Creates a budget-capped, expiring key (disabled by default for prompt-injection defense). |

---

## Security Model

1. **Zero Auto-Debit**: `create_payment_link` only returns an official `console.modelseed.dev` checkout URL. An AI agent can never debit funds on its own.
2. **Prompt-Injection Defense for Key Creation**: In MCP server mode, `create_api_key` is **disabled by default**. To enable it, pass `--allow-key-creation --max-key-limit-usd 5` (or toggle it in Modelseed Desktop -> Plugins -> Modelseed MCP & CLI). MCP-created keys always enforce a hard spending cap and expiry.
3. **Scoped Personal Access Tokens**: Create least-privilege tokens in [`console.modelseed.dev/security`](https://console.modelseed.dev/security) using granular scopes (`profile:read`, `usage:read`, `wallet:read`, `wallet:write`, `api_key:read`, `api_key:write`). Never grant `api_key:reveal` unless you explicitly want new keys printed to the agent.
4. **Zero Runtime Dependencies**: Pure Node.js ESM (`>= 18.18`) — auditable in minutes with zero transitive npm supply-chain bloat.

---

## Development & Tests

```bash
git clone https://github.com/uniteonline/modelseed-mcp.git
cd modelseed-mcp
npm test
```

## License

MIT © Modelseed (`uniteonline`)
