/**
 * The command as a process of its own, for the tests of restart and death: everything `main.ts`
 * supplies, except that the provider and the browser are the test process's, over loopback. The
 * shipped binary has no way to be pointed anywhere else.
 *
 * Arguments: the test server's address, when to die (0 for never, a number for after that durable
 * write, `answer` for the moment the issuer answers a token request), then the command's own.
 */
import { homedir } from 'node:os';

import { openTypedInput } from '@lostgradient/terminal-prompt';

import { runCommandLine } from './command-line.ts';
import { createCredentialInput, startDeadline } from './credential-input.ts';
import { noServiceManager, personalMachine } from './worker.test-support.ts';

const [server, dieAfter, ...argumentList] = Bun.argv.slice(2);
let writes = 0;

process.exitCode = await runCommandLine(argumentList, {
  environment: {},
  currentDirectory: process.cwd(),
  userHomeDirectory: homedir,
  transport: () => Promise.reject(new Error('No connection command reaches a controller.')),
  input: createCredentialInput({
    terminal: process.stdin,
    signalSource: process,
    write: (text) => process.stderr.write(text),
    openTyped: () => openTypedInput(0),
    open: (source) => (source === 'stdin' ? Bun.stdin : Bun.file(source)).stream(),
  }),
  startDeadline,
  connections: {
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-target', input);
      const response = await fetch(`${server}/proxy`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body ?? null,
      });
      // The issuer has answered and nothing of the answer is saved yet.
      if (dieAfter === 'answer' && input.endsWith('/oauth/token'))
        process.kill(process.pid, 'SIGKILL');
      return response;
    },
    openPage: async (page) => {
      await fetch(`${server}/browser`, { method: 'POST', body: page });
    },
    probes: personalMachine,
    afterWrite: () => {
      writes += 1;
      if (writes === Number(dieAfter)) process.kill(process.pid, 'SIGKILL');
    },
  },
  service: noServiceManager,
  writeOutput: (text) => void process.stdout.write(text),
  writeError: (text) => process.stderr.write(text),
});
