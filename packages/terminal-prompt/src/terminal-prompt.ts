/** A question at a terminal, answered by one line read in raw mode. */

/**
 * How long a prompt waits for what was already typed to be read. A terminal that has only now been
 * resumed delivers it some turns of the event loop later, not on the next one.
 */
const typedAheadMilliseconds = 20;

/** Why a prompt was not answered. */
export type InputFailureReason = 'timed_out' | 'interrupted' | 'unreadable' | 'too_long';

/** Why nothing was read. It never carries what was typed. */
export class InputFailure extends Error {
  constructor(
    /** Why the prompt was not answered. */
    readonly reason: InputFailureReason,
    /** The signal that interrupted the prompt, `SIGHUP` when the terminal went. A key sends none. */
    readonly signal?: NodeJS.Signals,
  ) {
    super('The input could not be read.');
    this.name = 'InputFailure';
  }
}

/** What the prompt needs of `process.stdin`. */
export type TerminalStream = {
  /** Whether the stream is a terminal. */
  readonly isTTY?: boolean | undefined;
  /** Turns raw mode, in which the terminal echoes nothing, on or off. */
  setRawMode(raw: boolean): unknown;
  /** Listens for what is typed. */
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  /** Listens for the end of the input. */
  on(event: 'end', listener: () => void): unknown;
  /** Stops listening for what is typed. */
  off(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  /** Stops listening for the end of the input. */
  off(event: 'end', listener: () => void): unknown;
  /** Starts reading. */
  resume(): unknown;
  /** Stops reading. */
  pause(): unknown;
};

/** The process signals that must not leave the terminal with echo off. */
export type SignalSource = {
  /** Listens for a signal. */
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  /** Stops listening for a signal. */
  off(signal: NodeJS.Signals, listener: () => void): unknown;
};

/** What `createTerminalPrompt` reads from, writes to and limits. */
export type TerminalPromptSources = {
  /** The terminal, usually `process.stdin`. */
  readonly terminal: TerminalStream;
  /** Where signals arrive, usually `process`. */
  readonly signalSource: SignalSource;
  /** Shows the prompt and any echo. */
  readonly write: (text: string) => void;
  /** Prepares to throw away what was typed at `terminal` and not read. */
  readonly openTyped: () => () => void;
  /**
   * Delivers a signal to this process again, once nothing here listens for it. Without it the signal
   * is sent with `process.kill`.
   */
  readonly raise?: (signal: NodeJS.Signals) => void;
  /** The longest line accepted. Without it a line may be any length. */
  readonly maximumCharacters?: number;
};

/** Prompts at one terminal. */
export type TerminalPrompt = {
  /** Shows `prompt` and reads one line. `echo` false keeps what is typed off the screen. */
  readonly readLine: (prompt: string, echo: boolean, signal: AbortSignal) => Promise<string>;
  /** Restores the terminal, if a prompt took it over. */
  readonly end: () => void;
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
  readonly fail: (reason: InputFailureReason, signal?: Signal) => void;
};

/** `text` without its last character, which can be two code units long. */
function withoutLast(text: string): string {
  const last = text.at(-1)!.codePointAt(0)!;
  return text.slice(0, last >= 0xdc00 && last <= 0xdfff ? -2 : -1);
}

/**
 * The terminal from the first prompt until `end`. It stays in raw mode, which echoes nothing, and
 * is read all along, so what is typed while no prompt is shown is neither shown nor taken as an
 * answer. It is restored by `end`, by a failed prompt, and by a signal or its key. What was typed
 * and not read is thrown away first: a terminal echoes text as it arrives, not as it is read, and
 * keeps what nobody read for the next program, such as the shell.
 */
export function createTerminalPrompt(sources: TerminalPromptSources): TerminalPrompt {
  const { terminal, signalSource, write, openTyped, maximumCharacters = Infinity } = sources;
  const raise = sources.raise ?? ((name) => void process.kill(process.pid, name));
  let open = false;
  let discardTyped: () => void = () => undefined;
  let waiting: Waiting | undefined;
  /** Keeps the start of a character whose rest arrives with the next chunk. */
  const decoder = new TextDecoder();

  function end(): void {
    if (!open) return;
    open = false;
    terminal.off('data', onData);
    terminal.off('end', onEnd);
    for (const [name, listener] of listeners) signalSource.off(name, listener);
    discardTyped();
    try {
      terminal.setRawMode(false);
    } catch {
      // The terminal has gone, for example with its window, so there is nothing to restore.
    }
    // What arrived between those two calls is not left for the next program either.
    discardTyped();
    terminal.pause();
  }

  /** A prompt handles its own interruption. Between prompts the process ends, as it would have. */
  function interrupt(name: Signal, received?: Signal): void {
    if (waiting) return waiting.fail('interrupted', received);
    end();
    raise(name);
  }

  const listeners: readonly (readonly [NodeJS.Signals, () => void])[] = [
    ...signals.map(
      (name) =>
        [
          name,
          () => {
            // An earlier listener of the same signal can have ended the prompt through its deadline.
            if (open) interrupt(name, name);
          },
        ] as const,
    ),
    ['SIGCONT', onContinue],
  ];

  /** While a program is stopped its shell has the terminal, and gives it back with echo on. */
  function onContinue(): void {
    if (!open) return;
    try {
      // Raw mode still counts as on here, and turning on what is on changes nothing.
      terminal.setRawMode(false);
      terminal.setRawMode(true);
    } catch {
      // The rest of the line would be shown.
      onEnd();
    }
  }

  /** A terminal's input ends when the terminal hangs up, whether or not the signal came first. */
  function onEnd(): void {
    if (waiting) waiting.fail('interrupted', 'SIGHUP');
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
    terminal.setRawMode(true);
    terminal.on('data', onData);
    terminal.on('end', onEnd);
    terminal.resume();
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
    const fail = (reason: InputFailureReason, received?: Signal) => {
      end();
      settle(() => reject(new InputFailure(reason, received)));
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
        if (typed === '') return;
        if (echo) write('\b \b');
        typed = withoutLast(typed);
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
