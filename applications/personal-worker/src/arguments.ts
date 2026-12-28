import { CommandFailure, exitCodes } from './failure.ts';

/** The flags that carry a value, with what the value is called in a refusal. */
const valueFlags = {
  '--home': 'a path',
  '--origin': 'an origin',
  '--scope': 'a scope identifier',
  '--code-fd': 'a file descriptor number',
  '--timeout': 'a number of seconds',
  '--provider': 'a provider, chatgpt or openai',
  '--key-fd': 'a file descriptor number',
  '--engine': 'an engine address',
  '--model': 'a model identifier',
} as const;
type ValueFlag = keyof typeof valueFlags;

/** The flags a command accepts besides `--home`, `--help` and `--version`. */
const commandFlags = new Map<string, readonly string[]>([
  ['status', ['--json']],
  ['doctor', ['--json', '--check-controller']],
  [
    'pair',
    [
      '--origin',
      '--scope',
      '--yes',
      '--code-stdin',
      '--code-fd',
      '--timeout',
      '--forget-unrevoked',
    ],
  ],
  ['pairing status', ['--json']],
  ['unpair', ['--json', '--code-stdin', '--code-fd', '--timeout']],
  ['connect', ['--provider', '--key-stdin', '--key-fd', '--timeout']],
  ['connections', ['--json']],
  ['models', ['--provider', '--json']],
  ['refresh', ['--provider']],
  ['disconnect', ['--provider', '--json']],
  ['capability', ['--share', '--withdraw']],
  ['run', ['--engine', '--provider', '--model', '--key-stdin', '--key-fd', '--timeout']],
  [
    'service install',
    ['--engine', '--provider', '--model', '--key-stdin', '--key-fd', '--timeout', '--dry-run'],
  ],
  ['service status', []],
  ['service stop', ['--dry-run']],
  ['service restart', ['--dry-run']],
  ['service remove', ['--dry-run']],
]);

/** The words that name a command together. */
const commandPairs = new Map<string, ReadonlySet<string>>([
  ['pairing', new Set(['status'])],
  ['service', new Set(['install', 'status', 'stop', 'restart', 'remove'])],
]);

export type ParsedArguments = {
  readonly command: string | undefined;
  readonly help: boolean;
  readonly version: boolean;
  readonly json: boolean;
  readonly checkController: boolean;
  readonly home: string | undefined;
  readonly origin: string | undefined;
  readonly scope: string | undefined;
  readonly yes: boolean;
  readonly codeStdin: boolean;
  readonly codeDescriptor: string | undefined;
  readonly timeout: string | undefined;
  readonly forgetUnrevoked: boolean;
  readonly provider: string | undefined;
  readonly keyStdin: boolean;
  readonly keyDescriptor: string | undefined;
  readonly share: boolean;
  readonly withdraw: boolean;
  readonly engine: string | undefined;
  readonly model: string | undefined;
  readonly dryRun: boolean;
};

/** The flags that are on or off. */
const switchFlags = new Set([
  '--json',
  '--check-controller',
  '--yes',
  '--code-stdin',
  '--forget-unrevoked',
  '--key-stdin',
  '--share',
  '--withdraw',
  '--dry-run',
]);

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

/**
 * A flag is named back only when it looks like one, and never with its value. After a single dash
 * only one letter counts, because the rest of such a token can be an attached value.
 */
function flagName(token: string): string {
  const name = token.split('=', 1)[0] ?? '';
  return /^(?:-[a-zA-Z]|--[a-z][a-z-]{0,30})$/.test(name) ? ` ${name}` : '';
}

function isValueFlag(name: string): name is ValueFlag {
  return Object.hasOwn(valueFlags, name);
}

/**
 * Parses the arguments, refusing anything unrecognized. A positional argument is never repeated back,
 * because it may be a secret typed by mistake.
 */
export function parseArguments(
  argumentList: readonly string[],
  commands: ReadonlySet<string>,
): ParsedArguments {
  let command: string | undefined;
  let help = false;
  let version = false;
  const switches = new Set<string>();
  const values = new Map<ValueFlag, string>();

  for (let index = 0; index < argumentList.length; index += 1) {
    const token = argumentList[index]!;
    const name = token.split('=', 1)[0]!;
    if (token === '--help' || token === '-h') help = true;
    else if (token === '--version') version = true;
    else if (switchFlags.has(token)) switches.add(token);
    else if (isValueFlag(name)) {
      if (values.has(name)) throw usage(`${name} was given twice.`);
      let value: string | undefined;
      if (token === name) {
        index += 1;
        value = argumentList[index];
        if (value?.startsWith('-')) value = undefined;
      } else value = token.slice(name.length + 1);
      if (value === undefined || value === '') throw usage(`${name} needs ${valueFlags[name]}.`);
      values.set(name, value);
    } else if (name === '--code') {
      throw usage(
        'A pairing code is never taken from an argument, where other processes can read it. Use the prompt, --code-stdin or --code-fd, and get a new code.',
      );
    } else if (name === '--key' || name === '--api-key') {
      throw usage(
        'A key is never taken from an argument, where other processes can read it. Use the prompt, --key-stdin or --key-fd, and replace the key where it was issued.',
      );
    } else if (token.startsWith('-')) throw usage(`Unknown flag${flagName(token)}.`);
    else if (command === undefined) {
      const second = argumentList[index + 1];
      if (second !== undefined && commandPairs.get(token)?.has(second) === true) {
        command = `${token} ${second}`;
        index += 1;
      } else command = token;
      if (!commands.has(command)) throw usage('Unknown command.');
    } else throw usage('Too many arguments.');
  }

  if (command === undefined && !help && !version) throw usage('A command is required.');
  const allowed = commandFlags.get(command ?? '') ?? [];
  for (const flag of [...switches, ...values.keys()]) {
    if (flag === '--home' || allowed.includes(flag) || help) continue;
    throw usage(
      flag === '--json'
        ? '--json applies only to status, doctor, pairing status, unpair, connections, models and disconnect.'
        : `${flag} does not apply to this command.`,
    );
  }
  if (switches.has('--code-stdin') && values.has('--code-fd'))
    throw usage('Use one of --code-stdin and --code-fd.');
  if (switches.has('--key-stdin') && values.has('--key-fd'))
    throw usage('Use one of --key-stdin and --key-fd.');
  if (switches.has('--share') && switches.has('--withdraw'))
    throw usage('Use one of --share and --withdraw.');
  return {
    command,
    help,
    version,
    json: switches.has('--json'),
    checkController: switches.has('--check-controller'),
    home: values.get('--home'),
    origin: values.get('--origin'),
    scope: values.get('--scope'),
    yes: switches.has('--yes'),
    codeStdin: switches.has('--code-stdin'),
    codeDescriptor: values.get('--code-fd'),
    timeout: values.get('--timeout'),
    forgetUnrevoked: switches.has('--forget-unrevoked'),
    provider: values.get('--provider'),
    keyStdin: switches.has('--key-stdin'),
    keyDescriptor: values.get('--key-fd'),
    share: switches.has('--share'),
    withdraw: switches.has('--withdraw'),
    engine: values.get('--engine'),
    model: values.get('--model'),
    dryRun: switches.has('--dry-run'),
  };
}
