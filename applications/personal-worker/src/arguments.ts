import { CommandFailure, exitCodes } from './failure.ts';

export type ParsedArguments = {
  readonly command: string | undefined;
  readonly help: boolean;
  readonly version: boolean;
  readonly json: boolean;
  readonly home: string | undefined;
};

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
  let json = false;
  let home: string | undefined;

  for (let index = 0; index < argumentList.length; index += 1) {
    const token = argumentList[index]!;
    if (token === '--help' || token === '-h') help = true;
    else if (token === '--version') version = true;
    else if (token === '--json') json = true;
    else if (token === '--home' || token.startsWith('--home=')) {
      if (home !== undefined) throw usage('--home was given twice.');
      let value: string | undefined;
      if (token === '--home') {
        index += 1;
        value = argumentList[index];
        if (value?.startsWith('-')) value = undefined;
      } else value = token.slice('--home='.length);
      if (value === undefined || value === '') throw usage('--home needs a path.');
      home = value;
    } else if (token.startsWith('-')) throw usage(`Unknown flag${flagName(token)}.`);
    else if (command === undefined) {
      if (!commands.has(token)) throw usage('Unknown command.');
      command = token;
    } else throw usage('Too many arguments.');
  }

  if (command === undefined && !help && !version) throw usage('A command is required.');
  if (json && command !== 'status') throw usage('--json applies only to status.');
  return { command, help, version, json, home };
}
