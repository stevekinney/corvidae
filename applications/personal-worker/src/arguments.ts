import { CommandFailure, exitCodes } from './failure.ts';

/** The flags that carry a value, with what the value is called in a refusal. */
const valueFlags = {
  '--home': 'a path',
  '--origin': 'an origin',
  '--scope': 'a scope identifier',
  '--code-fd': 'a file descriptor number',
  '--timeout': 'a number of seconds',
} as const;
type ValueFlag = keyof typeof valueFlags;

/** The flags a command accepts besides `--home`, `--help` and `--version`. */
const commandFlags = new Map<string, readonly string[]>([
  ['status', ['--json']],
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
]);

export type ParsedArguments = {
  readonly command: string | undefined;
  readonly help: boolean;
  readonly version: boolean;
  readonly json: boolean;
  readonly home: string | undefined;
  readonly origin: string | undefined;
  readonly scope: string | undefined;
  readonly yes: boolean;
  readonly codeStdin: boolean;
  readonly codeDescriptor: string | undefined;
  readonly timeout: string | undefined;
  readonly forgetUnrevoked: boolean;
};

/** The flags that are on or off. */
const switchFlags = new Set(['--json', '--yes', '--code-stdin', '--forget-unrevoked']);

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
    } else if (token.startsWith('-')) throw usage(`Unknown flag${flagName(token)}.`);
    else if (command === undefined) {
      if (token === 'pairing' && argumentList[index + 1] === 'status') {
        command = 'pairing status';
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
        ? '--json applies only to status, pairing status and unpair.'
        : `${flag} does not apply to this command.`,
    );
  }
  if (switches.has('--code-stdin') && values.has('--code-fd'))
    throw usage('Use one of --code-stdin and --code-fd.');
  return {
    command,
    help,
    version,
    json: switches.has('--json'),
    home: values.get('--home'),
    origin: values.get('--origin'),
    scope: values.get('--scope'),
    yes: switches.has('--yes'),
    codeStdin: switches.has('--code-stdin'),
    codeDescriptor: values.get('--code-fd'),
    timeout: values.get('--timeout'),
    forgetUnrevoked: switches.has('--forget-unrevoked'),
  };
}
