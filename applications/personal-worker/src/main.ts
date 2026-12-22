#!/usr/bin/env -S BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun
// The setting above stops Bun caching these sources under HOME, so `help` and `version` create
// nothing. It applies when this file is run as the `corvidae-worker` executable.
import { homedir } from 'node:os';

import { runCommandLine } from './command-line.ts';
import { readHomeEnvironment } from './environment-configuration.ts';

// `exitCode` rather than `exit`, so piped output is not cut off.
process.exitCode = await runCommandLine(Bun.argv.slice(2), {
  environment: readHomeEnvironment(),
  currentDirectory: process.cwd(),
  userHomeDirectory: homedir,
  transport: (request) => fetch(request),
  writeOutput: (text) => process.stdout.write(text),
  writeError: (text) => process.stderr.write(text),
});
