/** Helpers shared by the Worker command's tests. */
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';

import { runCommandLine, type CommandLineDependencies } from './command-line.ts';
import type { HostProbes } from './host-profile.ts';
import type { ProcessTable } from './instance-guard.ts';
import type { ServiceManager } from './service.ts';

const made: string[] = [];

/** A fresh directory, by its real path so it compares equal to what the command records. */
export function freshDirectory(label: string): string {
  const directory = createTemporaryDirectory(`personal-worker-${label}`);
  made.push(directory);
  return realpathSync.native(directory);
}

export function removeFreshDirectories(): void {
  for (const directory of made.splice(0)) removeTemporaryPath(directory);
}

/** Every entry below `root` with its mode and contents, to show that nothing changed. */
export function snapshot(root: string): Record<string, string> {
  const entries: [string, string][] = [];
  const visit = (directory: string) => {
    for (const name of readdirSync(directory).toSorted()) {
      const path = join(directory, name);
      const status = lstatSync(path);
      const mode = (status.mode & 0o777).toString(8);
      if (status.isSymbolicLink())
        entries.push([relative(root, path), `link ${readlinkSync(path)}`]);
      else if (status.isDirectory()) {
        entries.push([relative(root, path), `directory ${mode}`]);
        visit(path);
      } else entries.push([relative(root, path), `${mode} ${readFileSync(path, 'utf8')}`]);
    }
  };
  visit(root);
  return Object.fromEntries(entries);
}

/** A process table holding only the processes named, each with its start time. */
export function processTable(running: ReadonlyMap<number, string>): ProcessTable {
  return {
    isAlive: (processIdentifier) => running.has(processIdentifier),
    startTime: (processIdentifier) => running.get(processIdentifier),
  };
}

/** A person's own machine, whatever the machine running the tests is. */
export const personalMachine: HostProbes = {
  platform: 'linux',
  environment: {},
  inspect: () => {
    throw Object.assign(new Error('No such file.'), { code: 'ENOENT' });
  },
};

/** For every command but `service`: no test reaches the real service manager by leaving one out. */
export const noServiceManager: ServiceManager = {
  platform: 'darwin',
  userId: 0,
  accountHomeDirectory: () => {
    throw new Error('This test stands in no service manager.');
  },
  program: '',
  findBun: () => null,
  launchctl: () => Promise.reject(new Error('This test stands in no service manager.')),
  wait: () => Promise.resolve(),
};

/** Runs the command in process and collects what it did. */
export async function invoke(
  argumentList: readonly string[],
  overrides: Partial<CommandLineDependencies> & { readonly userHome?: string } = {},
) {
  let output = '';
  let errors = '';
  const requests: Request[] = [];
  const userHome = overrides.userHome ?? freshDirectory('user-home');
  const code = await runCommandLine(argumentList, {
    environment: { HOME: userHome },
    currentDirectory: userHome,
    userHomeDirectory: () => userHome,
    transport: (request) => {
      requests.push(request);
      return Promise.reject(new Error('No command should reach the network.'));
    },
    input: {
      isTerminal: false,
      readTerminal: () => Promise.reject(new Error('No command should prompt.')),
      readProtected: () => Promise.reject(new Error('No command should read input.')),
      end: () => undefined,
    },
    startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
    connections: {
      fetch: () => Promise.reject(new Error('No command should reach a provider.')),
      openPage: () => Promise.reject(new Error('No command should open a browser.')),
      probes: personalMachine,
    },
    writeOutput: (text) => {
      output += text;
    },
    writeError: (text) => {
      errors += text;
    },
    service: noServiceManager,
    ...overrides,
  });
  return { code, output, errors, requests, userHome };
}
