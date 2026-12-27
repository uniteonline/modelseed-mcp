# Modelseed MCP Server & CLI

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/modelseed-mcp.svg?color=10b981)](https://www.npmjs.com/package/modelseed-mcp)
[![Node.js >= 18.18](https://img.shields.io/badge/Node.js-%3E%3D18.18-10b981.svg)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/зависимости-0-0ea5e9.svg)](#)
[![Modelseed MCP server](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp/badges/score.svg)](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-uniteonline-modelseed-mcp-1634e120/badge.svg)](https://www.tensorblock.co/mcp/servers/github-uniteonline-modelseed-mcp-1634e120)


**Официальный CLI и MCP-сервер (Model Context Protocol) без единой внешней зависимости для единого AI API-шлюза [Modelseed](https://modelseed.dev/mcp/).**

Работает напрямую из России без VPN через московский узел `ruapi.modelseed.dev` (и глобальный `api.modelseed.dev`) — российский аналог OpenRouter MCP для Claude Code, Codex CLI, Cursor, Claude Desktop и Antigravity.

> [English documentation (README.md)](README.md) · [Страница Modelseed MCP](https://modelseed.dev/mcp/) · [Modelseed Desktop для Windows (настройка в 1 клик)](https://modelseed.dev/downloads/)

---

## Зачем это нужно разработчику

- **Диагностика ошибок API (`modelseed doctor`)** — за 2 секунды прогоняет 24 КБ пробу на `ruapi.modelseed.dev` и `api.modelseed.dev`, выявляет обрыв провайдера на 16 КБ и находит конфликты переменных `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` в Claude Code и Codex.
- **Каталог моделей и живые цены в рублях (`list_models`, `estimate_cost`)** — актуальные тарифы 40+ моделей (Claude Opus/Sonnet 5.5–5.6, GPT-6.3 Astra, DeepSeek V4.1 Flash, Gemini 4, Qwen, Seedream 5.0 Pro) с учётом скидки Prompt Cache и расчётом экономии «главная модель + субагент».
- **Баланс и расход прямо в чате агента (`get_balance`, `get_usage_summary`)** — доступные кредиты, расход за сегодня, скорость расхода за 7 дней и топ моделей.
- **Мгновенная ссылка на пополнение (`create_payment_link` / `modelseed topup`)** — создаёт официальную платёжную ссылку **СБП / карты РФ (Lava)**, **Bybit Pay (0% комиссия)** или **USDT** прямо в терминале или диалоге Claude Code. Агент никогда не списывает деньги сам — оплату подтверждаете только вы.
- **Управление API-ключами с лимитами (`list_api_keys`, `create_api_key`, `modelseed keys`)** — выпуск изолированных ключей с лимитом кредитов, сроком действия и списком разрешённых моделей для CI/CD, n8n и команд.

---

## Быстрое подключение MCP-сервера

### Claude Code
```bash
claude mcp add modelseed -- npx -y modelseed-mcp
```

### Codex CLI
```bash
codex mcp add modelseed -- npx -y modelseed-mcp
```

### Cursor (`~/.cursor/mcp.json`) и Claude Desktop
```json
{
  "mcpServers": {
    "modelseed": {
      "command": "npx",
      "args": ["-y", "modelseed-mcp"],
      "env": {
        "MODELSEED_LANG": "ru"
      }
    }
  }
}
```

### Онлайн-проверка на Glama
Страница сервера на **[Glama MCP Registry](https://glama.ai/mcp/servers/uniteonline/modelseed-mcp)** — можно изучить список инструментов и протестировать сервер онлайн через [MCP Inspector](https://glama.ai/mcp/inspector).

### На Windows проще через Modelseed Desktop
Скачайте **[Modelseed Desktop](https://modelseed.dev/downloads/)**: клиент сам регистрирует `modelseed-mcp` в Claude Code, Codex и Cursor в 1 клик, устанавливает CLI `modelseed` в `PATH`, автоматически передаёт ваш вход (без повторной авторизации) и даёт встроенного ИИ-ассистента **Алиса**, который пошагово подключает Claude Code / Codex и выпускает ключи по нажатию кнопки.

---

## Команды CLI

```bash
# Работает даже без регистрации и ключа
npx -y github:uniteonline/modelseed-mcp doctor
npx -y github:uniteonline/modelseed-mcp models --query claude --lang ru
npx -y github:uniteonline/modelseed-mcp estimate --model claude-opus-5-5-kiro --subagent DeepSeek-V4.1-Flash-1214

# Глобальная установка короткой команды `modelseed`
npm i -g github:uniteonline/modelseed-mcp

# Вход через браузер (PKCE OAuth — Яндекс ID, Google, GitHub, Telegram)
modelseed login

# Или вход по токену доступа (Scoped PAT) на сервере / в CI
modelseed login --token <ВАШ_PAT> --user-id <ID>

# Ежедневная работа
modelseed balance
modelseed usage --days 7
modelseed topup 5 --method sbp --open
modelseed keys list
modelseed keys create n8n-bot --limit 3 --ttl 14 --models DeepSeek-V4.1-Flash-1214
modelseed setup claude --apply-mcp
```

Все команды поддерживают флаг `--json` для скриптов и автоматизации.

---

## Безопасность

1. **Никаких автосписаний**: инструмент `create_payment_link` только возвращает официальную ссылку на кассу `console.modelseed.dev`. Оплатить можно только вручную.
2. **Защита от Prompt Injection при выпуске ключей**: в режиме MCP-сервера инструмент `create_api_key` **выключен по умолчанию**. Включить его можно флагом `--allow-key-creation --max-key-limit-usd 5` или переключателем в Modelseed Desktop → Плагины → Modelseed MCP & CLI.
3. **Разграничение прав (Scoped PAT)**: в [`console.modelseed.dev/security`](https://console.modelseed.dev/security) выдавайте токену только нужные права (`profile:read`, `usage:read`, `wallet:read`, `wallet:write`, `api_key:read`, `api_key:write`).
4. **0 внешних зависимостей**: чистый Node.js ESM (`>= 18.18`) — быстро запускается даже при нестабильном доступе к npm-реестру.

---

## Запуск тестов

```bash
git clone https://github.com/uniteonline/modelseed-mcp.git
cd modelseed-mcp
npm test
```

## Лицензия

MIT © Modelseed (`uniteonline`)
