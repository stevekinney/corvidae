/**
 * The launchd agent of one installation: its label, the text of its file and the `launchctl` calls
 * that load, unload and ask about it. Everything here is computed; `service.ts` acts on it.
 */
import { join } from 'node:path';

import { CommandFailure } from './failure.ts';

/** How long launchd waits after `SIGTERM` before it kills. Longer than the Worker's 30 second drain. */
const exitTimeOutSeconds = 45;

/** `077` in decimal, because a property list takes no octal. */
const umask = 63;

/**
 * The home folder in this account's entry of the password database, as `id -P` prints it:
 * `name:password:uid:gid:class:change:expire:comment:home:shell`. launchd reads agents from it.
 */
export function accountHomeFrom(read: () => string): string {
  const [line, ...others] = read().trimEnd().split('\n');
  const fields = line?.split(':') ?? [];
  const home = fields[8];
  if (others.length > 0 || fields.length !== 10 || home?.startsWith('/') !== true)
    throw new CommandFailure(
      'This account’s home folder could not be read from /usr/bin/id -P, so nothing was changed.',
    );
  return home;
}

/** The installation's identifier stays the same when the home is paired again. */
export const agentLabel = (installationId: string): string =>
  `com.lostgradient.corvidae-worker.${installationId}`;

export type AgentDefinition = {
  readonly label: string;
  readonly programArguments: readonly string[];
  /** The one environment variable the agent is given. */
  readonly path: string;
  /** A file the agent reads as its standard input, or nothing. */
  readonly standardInput: string | undefined;
  /** Standard output is discarded: what it says is in `status` and `receipts.jsonl`. */
  readonly standardError: string;
};

function escaped(text: string): string {
  // A property list cannot carry these, or a reader would change them.
  if (/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(text))
    throw new CommandFailure(
      'A path or value for the service holds a character a property list cannot.',
    );
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const string = (text: string) => `<string>${escaped(text)}</string>`;

/** The whole file. The same definition gives the same bytes. */
export function agentFileText(definition: AgentDefinition): string {
  const { label, programArguments, path, standardInput, standardError } = definition;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  ${string(label)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArguments.map((argument) => `    ${string(argument)}`),
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>PATH</key>',
    `    ${string(path)}`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    // `run` waits out what passes, so each coded exit needs a person. Only a crash is restarted.
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>Crashed</key>',
    '    <true/>',
    '  </dict>',
    '  <key>ExitTimeOut</key>',
    `  <integer>${exitTimeOutSeconds}</integer>`,
    '  <key>Umask</key>',
    `  <integer>${umask}</integer>`,
    ...(standardInput === undefined
      ? []
      : ['  <key>StandardInPath</key>', `  ${string(standardInput)}`]),
    '  <key>StandardErrorPath</key>',
    `  ${string(standardError)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export type AgentAddress = {
  readonly userId: number;
  readonly label: string;
  /** The file under `LaunchAgents`. */
  readonly file: string;
};

/** The arguments of each `launchctl` call. */
export function launchctlCalls({ userId, label, file }: AgentAddress) {
  const domain = `gui/${userId}`;
  return {
    bootstrap: ['bootstrap', domain, file],
    bootout: ['bootout', `${domain}/${label}`],
    print: ['print', `${domain}/${label}`],
  } as const;
}

/** Where the files of an agent are: the person's `Library` and the installation home. */
export function agentPaths(userHome: string, home: string, label: string) {
  const library = join(userHome, 'Library');
  const agents = join(library, 'LaunchAgents');
  const service = join(home, 'service');
  return {
    agents,
    file: join(agents, `${label}.plist`),
    // Beside `LaunchAgents` and not in it, on the same volume, so it can be linked into place.
    staged: join(library, `${label}.plist.staged`),
    service,
    copy: join(service, 'agent.plist'),
    engineKey: join(service, 'engine-key'),
    errorLog: join(service, 'error.log'),
    lock: join(home, 'service.lock'),
  };
}
