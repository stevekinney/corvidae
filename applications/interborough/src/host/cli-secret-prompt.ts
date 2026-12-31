import { createTerminalPrompt, InputFailure, openTypedInput } from '@lostgradient/terminal-prompt';

/**
 * Asks for a secret at the terminal and never shows it. The question goes to standard error. A
 * canceled prompt rejects with an `AbortError`, and a signal other than the one that aborts
 * `signal` ends the process as it would without a prompt, once the terminal is restored.
 */
export async function promptSecret(
  question: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
  if (!process.stdin.isTTY || process.stdin.setRawMode === undefined)
    throw new Error('A protected secret prompt requires a TTY.');
  /** The command itself handles the signal that aborts it, and says so. */
  const raise = (name: NodeJS.Signals) => {
    if (!signal.aborted) process.kill(process.pid, name);
  };
  const prompt = createTerminalPrompt({
    terminal: process.stdin,
    signalSource: process,
    write: (text) => process.stderr.write(text),
    openTyped: () => openTypedInput(0),
    raise,
  });
  try {
    return await prompt.readLine(question, false, signal);
  } catch (error) {
    if (!(error instanceof InputFailure)) throw error;
    if (error.reason === 'unreadable')
      throw Object.assign(
        new Error(
          'This system cannot ask for a secret safely. Use --secret-stdin or --secret-file.',
        ),
        { usage: true },
      );
    if (error.signal !== undefined) raise(error.signal);
    throw new DOMException('Aborted', 'AbortError');
  } finally {
    prompt.end();
  }
}
