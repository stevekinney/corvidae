#!/usr/bin/env -S BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null
// The line above applies when this file is run as the `corvidae-worker` executable. The setting
// stops Bun caching these sources under HOME, so `help` and `version` create nothing. The flags
// stop Bun reading `.env` and `bunfig.toml` from the working directory, and `tsconfig.json` and
// `jsconfig.json` from it and the folders above it, which could redirect the command, turn
// certificate verification off or run other code.
import { homedir } from 'node:os';

import { openTypedInput } from '@lostgradient/terminal-prompt';

import { openPage } from './browser.ts';
import { endProcess, runCommandLine } from './command-line.ts';
import { createCredentialInput, startDeadline } from './credential-input.ts';
import {
  bypassProxyForLoopback,
  readContainerEnvironment,
  readHomeEnvironment,
} from './environment-configuration.ts';
import { inspectPath } from './host-profile.ts';
import { accountHomeFrom } from './launch-agent.ts';

bypassProxyForLoopback();

// A reader that has gone is not a crash. On standard output whoever waits for the write is told; on
// standard error nobody is left to tell, and the command's exit code stands.
process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);

const exitCode = await runCommandLine(Bun.argv.slice(2), {
  environment: readHomeEnvironment(),
  currentDirectory: process.cwd(),
  userHomeDirectory: homedir,
  // Never verbose, whatever `BUN_CONFIG_VERBOSE_FETCH` says: a request carries the code and proof.
  // Always verified, whatever `NODE_TLS_REJECT_UNAUTHORIZED` says, so a proxy cannot read them.
  transport: (request) => fetch(request, { verbose: false, tls: { rejectUnauthorized: true } }),
  input: createCredentialInput({
    terminal: process.stdin,
    signalSource: process,
    write: (text) => process.stderr.write(text),
    openTyped: () => openTypedInput(0),
    open: (source) => (source === 'stdin' ? Bun.stdin : Bun.file(source)).stream(),
  }),
  startDeadline,
  connections: {
    // As above, and never redirected: a request carries a token or a key.
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        redirect: 'error',
        verbose: false,
        tls: { rejectUnauthorized: true },
      }),
    openPage: (path) => openPage(path, process.platform),
    probes: {
      platform: process.platform,
      environment: readContainerEnvironment(),
      inspect: inspectPath,
    },
  },
  // The only place the real `launchctl` is named. Every other caller supplies its own.
  service: {
    platform: process.platform,
    userId: process.getuid?.() ?? -1,
    // From the password database. Bun's `userInfo().homedir` is `HOME`, which would match itself.
    accountHomeDirectory: () =>
      accountHomeFrom(() => Bun.spawnSync(['/usr/bin/id', '-P']).stdout.toString()),
    program: Bun.main,
    findBun: () => Bun.which('bun'),
    launchctl: (argumentList) =>
      Bun.spawn(['/bin/launchctl', ...argumentList], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      }).exited,
    wait: (milliseconds) => Bun.sleep(milliseconds),
  },
  writeOutput: (text) => {
    const written = new Promise<void>((resolve, reject) => {
      process.stdout.write(text, (error) => (error ? reject(error) : resolve()));
    });
    written.catch(() => undefined);
    return written;
  },
  writeError: (text) => process.stderr.write(text),
});
await endProcess(exitCode);
