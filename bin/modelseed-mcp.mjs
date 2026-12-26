#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

const args = process.argv.slice(2);
// If invoked with a known CLI subcommand (e.g. `npx modelseed-mcp doctor`), dispatch to CLI;
// otherwise start the MCP Stdio server directly.
const cliSubcommands = new Set([
  'models', 'estimate', 'doctor', 'login', 'logout', 'whoami',
  'balance', 'usage', 'topup', 'keys', 'setup', 'help', 'version',
]);

const finalArgs = args.length > 0 && (cliSubcommands.has(args[0]) || args.includes('--help') || args.includes('-h') || args.includes('--version') || args.includes('-v'))
  ? args
  : ['mcp', ...args];

runCli(finalArgs)
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  })
  .catch((err) => {
    process.stderr.write(`Error: ${err?.message || String(err)}\n`);
    process.exit(1);
  });
