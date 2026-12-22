/**
 * The command as a process of its own, for the tests of restart and death: everything `main.ts`
 * supplies, except that the provider and the browser are the test process's, over loopback. The
 * shipped binary has no way to be pointed anywhere else.
 *
 * Arguments: the test server's address, the durable write to die after (0 for none), then the
 * command's own.
 */
import { homedir } from 'node:os';

import { runCommandLine } from './command-line.ts';
import { createCredentialInput, startDeadline } from './credential-input.ts';
import { personalMachine } from './worker.test-support.ts';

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
      });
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
  writeOutput: (text) => process.stdout.write(text),
  writeError: (text) => process.stderr.write(text),
});
