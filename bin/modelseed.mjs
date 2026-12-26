#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

runCli(process.argv.slice(2))
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  })
  .catch((err) => {
    process.stderr.write(`Error: ${err?.message || String(err)}\n`);
    process.exit(1);
  });
