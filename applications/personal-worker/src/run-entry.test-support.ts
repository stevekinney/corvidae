/**
 * The command as a process of its own, for the tests of `run`: everything `main.ts` supplies, except
 * that the provider, the sign-in service and the browser are the test process's, over loopback, and
 * the machine reads as a personal one. The controller and the engine are named by the arguments and
 * reached as the shipped command reaches them.
 *
 * Arguments: the test server's address, then the command's own.
 */
import { homedir } from 'node:os';

import { openTypedInput } from '@lostgradient/terminal-prompt';

import { endProcess, runCommandLine } from './command-line.ts';
import { createCredentialInput, startDeadline } from './credential-input.ts';
import { bypassProxyForLoopback } from './environment-configuration.ts';
import { noServiceManager, personalMachine } from './worker.test-support.ts';

const [server, ...argumentList] = Bun.argv.slice(2);

bypassProxyForLoopback();

const exitCode = await runCommandLine(argumentList, {
  environment: {},
  currentDirectory: process.cwd(),
  userHomeDirectory: homedir,
  transport: (request) => fetch(request),
  input: createCredentialInput({
    terminal: process.stdin,
    signalSource: process,
    write: (text) => process.stderr.write(text),
    openTyped: () => openTypedInput(0),
    open: (source) => (source === 'stdin' ? Bun.stdin : Bun.file(source)).stream(),
  }),
  startDeadline,
  connections: {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-target', input);
      return fetch(`${server}/proxy`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body ?? null,
        signal: init?.signal ?? null,
      });
    },
    openPage: async (page) => {
      await fetch(`${server}/browser`, { method: 'POST', body: page });
    },
    probes: personalMachine,
  },
  service: noServiceManager,
  writeOutput: (text) => void process.stdout.write(text),
  writeError: (text) => process.stderr.write(text),
});
await endProcess(exitCode);
