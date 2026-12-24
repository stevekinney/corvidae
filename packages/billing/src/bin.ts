#!/usr/bin/env node
// The `billing` command of this process.
import { writeSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { redact, runBillingCommand } from './command.ts';
import { processEnvironment } from './environment-configuration.ts';

const environment = processEnvironment();
const key = environment['STRIPE_SECRET_KEY'];

/**
 * A catalog module can fail after the command has moved on, and the runtime would print that
 * failure as it is.
 */
function fail(error: unknown): never {
  // The message alone: an error object can carry request headers.
  const message = error instanceof Error ? error.message : String(error);
  writeSync(process.stderr.fd, redact(message, key) + '\n');
  process.exit(1);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

process.exitCode = await runBillingCommand(process.argv.slice(2), {
  environment,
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
