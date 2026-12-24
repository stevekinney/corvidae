#!/usr/bin/env node
// The `billing` command of this process.
import { createInterface } from 'node:readline/promises';
import { runBillingCommand } from './command.ts';
import { stripeEnvironment } from './environment-configuration.ts';

process.exitCode = await runBillingCommand(process.argv.slice(2), {
  environment: stripeEnvironment(),
  isTerminal: process.stdin.isTTY && process.stdout.isTTY,
  async confirm(question) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await terminal.question(`${question} [y/N] `);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      terminal.close();
    }
  },
  write: (line) => void process.stdout.write(line + '\n'),
  writeError: (line) => void process.stderr.write(line + '\n'),
});
