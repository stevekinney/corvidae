/**
 * The private channels a one-use code arrives on, and the confirmation prompt: a terminal read in
 * raw mode, or protected input (standard input or an inherited descriptor). Prompts go to standard
 * error, so standard output stays the command's result.
 */
import { isatty } from 'node:tty';

/** Far longer than any code or answer. */
const maximumCharacters = 4096;

/**
 * How long a prompt waits for what was already typed to be read. A terminal that has only now been
 * resumed delivers it some turns of the event loop later, not on the next one.
 */
const typedAheadMilliseconds = 20;

export type InputFailureReason = 'timed_out' | 'interrupted' | 'unreadable' | 'too_long';

/** Why nothing was read. It never carries what was typed. */
export class InputFailure extends Error {
  constructor(readonly reason: InputFailureReason) {
    super('The input could not be read.');
    this.name = 'InputFailure';
  }
}

type Deadline = { readonly signal: AbortSignal; readonly cancel: () => void };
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
  /** Restores the terminal, if a prompt took it over. */
  end(): void;
  /** The first line of standard input, or of an inherited descriptor. Never a terminal. */
  readProtected(source: 'stdin' | number, signal: AbortSignal): Promise<string>;
};

/** What the terminal prompt needs of `process.stdin`. */
type TerminalStream = {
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
type SignalSource = {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
};

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;
type Signal = (typeof signals)[number];

/** In raw mode these keys arrive as characters and send no signal. */
const signalKeys = new Map<string, Signal>([
  ['\u0003', 'SIGINT'],
  ['\u001c', 'SIGQUIT'],
]);

/** The prompt waiting for a line. */
type Waiting = {
  readonly type: (character: string) => void;
  readonly fail: (reason: InputFailureReason) => void;
};

/**
 * The terminal from the first prompt until `end`. It stays in raw mode, which echoes nothing, and
 * is read all along, so what is typed while no prompt is shown is neither shown nor taken as an
 * answer. It is restored by `end`, by a failed prompt, and by a signal or its key. What was typed
 * and not read is thrown away first: a terminal echoes text as it arrives, not as it is read, and
 * keeps what nobody read for the next program, such as the shell.
 */
function terminalSession(
  stream: TerminalStream,
  signalSource: SignalSource,
  write: (text: string) => void,
  openTyped: () => () => void,
  raise: (signal: Signal) => void,
) {
  let open = false;
  let discardTyped: () => void = () => undefined;
  let waiting: Waiting | undefined;
  /** Keeps the start of a character whose rest arrives with the next chunk. */
  const decoder = new TextDecoder();

  function end(): void {
    if (!open) return;
    open = false;
    stream.off('data', onData);
    stream.off('end', onEnd);
    for (const [name, listener] of listeners) signalSource.off(name, listener);
    discardTyped();
    stream.setRawMode(false);
    // What arrived between those two calls is not left for the next program either.
    discardTyped();
    stream.pause();
  }

  /** A prompt handles its own interruption. Between prompts the process ends, as it would have. */
  function interrupt(name: Signal): void {
    if (waiting) return waiting.fail('interrupted');
    end();
    raise(name);
  }

  const listeners = signals.map((name) => [name, () => interrupt(name)] as const);

  function onEnd(): void {
    if (waiting) waiting.fail('interrupted');
    else end();
  }

  function onData(chunk: Buffer | string): void {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    for (const character of text) {
      if (!open) return;
      const key = signalKeys.get(character);
      if (key !== undefined) interrupt(key);
      else waiting?.type(character);
    }
  }

  function begin(): void {
    if (open) return;
    try {
      discardTyped = openTyped();
    } catch {
      // Without it an interrupted prompt could show what was typed, so no prompt is shown.
      throw new InputFailure('unreadable');
    }
    open = true;
    for (const [name, listener] of listeners) signalSource.on(name, listener);
    stream.setRawMode(true);
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.resume();
  }

  async function readLine(prompt: string, echo: boolean, signal: AbortSignal): Promise<string> {
    begin();
    // What was typed before now is delivered, and discarded, before the prompt is shown.
    await Bun.sleep(typedAheadMilliseconds);
    if (!open) throw new InputFailure('interrupted');

    const { promise, resolve, reject } = Promise.withResolvers<string>();
    let typed = '';
    let tooLong = false;

    const settle = (answer: () => void) => {
      waiting = undefined;
      signal.removeEventListener('abort', onAbort);
      write('\n');
      answer();
    };
    const fail = (reason: InputFailureReason) => {
      end();
      settle(() => reject(new InputFailure(reason)));
    };
    const onAbort = () => fail('timed_out');
    const type = (character: string) => {
      if (character === '\r' || character === '\n') {
        if (tooLong) fail('too_long');
        else settle(() => resolve(typed));
      } else if (character === '\u0004') fail('interrupted');
      // Read to its end before it is refused: the rest of a paste is still on its way, and would be
      // shown if echo came back now.
      else if (tooLong) return;
      else if (character === '\u007f' || character === '\b') {
        if (typed !== '' && echo) write('\b \b');
        typed = typed.slice(0, -1);
      } else if (character >= ' ') {
        typed += character;
        tooLong = typed.length > maximumCharacters;
        if (echo && !tooLong) write(character);
      }
    };

    waiting = { type, fail };
    signal.addEventListener('abort', onAbort);
    write(prompt);
    if (signal.aborted) onAbort();
    return promise;
  }

  return { readLine, end };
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
  /** Prepares to throw away what was typed at `terminal` and not read. */
  readonly openTyped: () => () => void;
  readonly open: (source: 'stdin' | number) => ReadableStream<Uint8Array>;
  readonly isTerminalDescriptor?: (descriptor: number) => boolean;
  /** Delivers a signal to this process again, once nothing here listens for it. */
  readonly raise?: (signal: NodeJS.Signals) => void;
};

export function createCredentialInput(sources: CredentialInputSources): CredentialInput {
  const { terminal, signalSource, write, open } = sources;
  const isTerminalDescriptor = sources.isTerminalDescriptor ?? isatty;
  const raise = sources.raise ?? ((name) => void process.kill(process.pid, name));
  const session = terminalSession(terminal, signalSource, write, sources.openTyped, raise);
  return {
    isTerminal: terminal.isTTY === true,
    readTerminal: session.readLine,
    end: session.end,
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
