/**
 * The private channels a one-use code arrives on, and the confirmation prompt: a terminal read in
 * raw mode, or protected input (standard input or an inherited descriptor). Prompts go to standard
 * error, so standard output stays the command's result.
 */
import { isatty } from 'node:tty';

import {
  createTerminalPrompt,
  InputFailure,
  type TerminalPromptSources,
} from '@lostgradient/terminal-prompt';

/** Far longer than any code or answer. */
const maximumCharacters = 4096;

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

export type CredentialInputSources = Omit<TerminalPromptSources, 'maximumCharacters'> & {
  readonly open: (source: 'stdin' | number) => ReadableStream<Uint8Array>;
  readonly isTerminalDescriptor?: (descriptor: number) => boolean;
};

export function createCredentialInput(sources: CredentialInputSources): CredentialInput {
  const { open, isTerminalDescriptor = isatty, ...prompt } = sources;
  const session = createTerminalPrompt({ ...prompt, maximumCharacters });
  return {
    isTerminal: prompt.terminal.isTTY === true,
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
