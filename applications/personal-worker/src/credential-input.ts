/**
 * The private channels a one-use code arrives on, and the confirmation prompt: a terminal read in
 * raw mode, or protected input (standard input or an inherited descriptor). Prompts go to standard
 * error, so standard output stays the command's result.
 */
import { isatty } from 'node:tty';

/** Far longer than any code or answer. */
const maximumCharacters = 4096;

export type InputFailureReason = 'timed_out' | 'interrupted' | 'unreadable' | 'too_long';

/** Why nothing was read. It never carries what was typed. */
export class InputFailure extends Error {
  constructor(readonly reason: InputFailureReason) {
    super('The input could not be read.');
    this.name = 'InputFailure';
  }
}

export type Deadline = { readonly signal: AbortSignal; readonly cancel: () => void };
export type StartDeadline = (milliseconds: number) => Deadline;

export const startDeadline: StartDeadline = (milliseconds) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  return { signal: controller.signal, cancel: () => clearTimeout(timer) };
};

export type CredentialInput = {
  /** Whether standard input is a terminal someone can answer. */
  readonly isTerminal: boolean;
  /** One line typed at the terminal. `echo` false keeps it off the screen. */
  readTerminal(prompt: string, echo: boolean, signal: AbortSignal): Promise<string>;
  /** The first line of standard input, or of an inherited descriptor. Never a terminal. */
  readProtected(source: 'stdin' | number, signal: AbortSignal): Promise<string>;
};

/** What the terminal prompt needs of `process.stdin`. */
export type TerminalStream = {
  readonly isTTY?: boolean | undefined;
  setRawMode(raw: boolean): unknown;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  off(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  off(event: 'end', listener: () => void): unknown;
  resume(): unknown;
  pause(): unknown;
};

/** The process signals that must not leave the terminal with echo off. */
export type SignalSource = {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
};

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Reads one line with the terminal in raw mode, which echoes nothing, and restores it however the
 * read ends: the line, Ctrl-C, Ctrl-D, a signal or the deadline.
 */
function readLine(
  stream: TerminalStream,
  signalSource: SignalSource,
  write: (text: string) => void,
  prompt: string,
  echo: boolean,
  signal: AbortSignal,
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let typed = '';
  let settled = false;

  const finish = (settle: () => void) => {
    if (settled) return;
    settled = true;
    stream.off('data', onData);
    stream.off('end', onEnd);
    signal.removeEventListener('abort', onAbort);
    for (const name of signals) signalSource.off(name, onSignal);
    stream.setRawMode(false);
    stream.pause();
    write('\n');
    settle();
  };
  const fail = (reason: InputFailureReason) => finish(() => reject(new InputFailure(reason)));
  const onAbort = () => fail('timed_out');
  const onSignal = () => fail('interrupted');
  const onEnd = () => fail('interrupted');
  const onData = (chunk: Buffer | string) => {
    for (const character of chunk.toString()) {
      if (settled) return;
      if (character === '\r' || character === '\n') finish(() => resolve(typed));
      // Ctrl-C and Ctrl-D arrive as characters in raw mode, not as signals.
      else if (character === '\u0003' || character === '\u0004') fail('interrupted');
      else if (character === '\u007f' || character === '\b') {
        if (typed !== '' && echo) write('\b \b');
        typed = typed.slice(0, -1);
      } else if (character >= ' ') {
        typed += character;
        if (typed.length > maximumCharacters) fail('too_long');
        else if (echo) write(character);
      }
    }
  };

  for (const name of signals) signalSource.on(name, onSignal);
  signal.addEventListener('abort', onAbort);
  // Before the prompt is shown, so nothing typed in answer to it is ever echoed.
  stream.setRawMode(true);
  write(prompt);
  stream.on('data', onData);
  stream.on('end', onEnd);
  stream.resume();
  if (signal.aborted) onAbort();
  return promise;
}

async function readFirstLine(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const reader = stream.getReader();
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(new InputFailure('timed_out'));
  signal.addEventListener('abort', onAbort);
  if (signal.aborted) onAbort();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (!text.includes('\n')) {
      const { value, done } = await Promise.race([reader.read(), aborted.promise]);
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > maximumCharacters) throw new InputFailure('too_long');
    }
    return text.split('\n', 1)[0]!;
  } catch (error) {
    // The stream's own error may quote a path, so only the closed reason is kept.
    throw error instanceof InputFailure ? error : new InputFailure('unreadable');
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => undefined);
  }
}

export type CredentialInputSources = {
  readonly terminal: TerminalStream;
  readonly signalSource: SignalSource;
  readonly write: (text: string) => void;
  readonly open: (source: 'stdin' | number) => ReadableStream<Uint8Array>;
  readonly isTerminalDescriptor?: (descriptor: number) => boolean;
};

export function createCredentialInput(sources: CredentialInputSources): CredentialInput {
  const { terminal, signalSource, write, open } = sources;
  const isTerminalDescriptor = sources.isTerminalDescriptor ?? isatty;
  return {
    isTerminal: terminal.isTTY === true,
    readTerminal: (prompt, echo, signal) =>
      readLine(terminal, signalSource, write, prompt, echo, signal),
    async readProtected(source, signal) {
      // A terminal would show what is typed into it.
      if (isTerminalDescriptor(source === 'stdin' ? 0 : source))
        throw new InputFailure('unreadable');
      let stream: ReadableStream<Uint8Array>;
      try {
        stream = open(source);
      } catch {
        throw new InputFailure('unreadable');
      }
      return readFirstLine(stream, signal);
    },
  };
}
