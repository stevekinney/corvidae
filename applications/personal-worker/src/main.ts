#!/usr/bin/env -S BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun
// The setting above stops Bun caching these sources under HOME, so `help` and `version` create
// nothing. It applies when this file is run as the `corvidae-worker` executable.
import { homedir } from 'node:os';

import { runCommandLine } from './command-line.ts';
import { createCredentialInput, startDeadline } from './credential-input.ts';
import { bypassProxyForLoopback, readHomeEnvironment } from './environment-configuration.ts';

bypassProxyForLoopback();

// `exitCode` rather than `exit`, so piped output is not cut off.
process.exitCode = await runCommandLine(Bun.argv.slice(2), {
  environment: readHomeEnvironment(),
  currentDirectory: process.cwd(),
  userHomeDirectory: homedir,
  // Never verbose, whatever `BUN_CONFIG_VERBOSE_FETCH` says: a request carries the code and proof.
  transport: (request) => fetch(request, { verbose: false }),
  input: createCredentialInput({
    terminal: process.stdin,
    signalSource: process,
    write: (text) => process.stderr.write(text),
    open: (source) => (source === 'stdin' ? Bun.stdin : Bun.file(source)).stream(),
  }),
  startDeadline,
  writeOutput: (text) => process.stdout.write(text),
  writeError: (text) => process.stderr.write(text),
});
