# Terminal Prompt

`@lostgradient/terminal-prompt` asks a question at a terminal and reads one line, on macOS and Linux under Bun. The [personal Worker command](../../applications/personal-worker/README.md) asks for its codes and keys with it, and [Interborough](../../applications/interborough/README.md) asks for a provider's secret.

```ts
import { createTerminalPrompt, openTypedInput } from '@lostgradient/terminal-prompt';

const prompt = createTerminalPrompt({
  terminal: process.stdin,
  signalSource: process,
  write: (text) => process.stderr.write(text),
  openTyped: () => openTypedInput(0),
});
try {
  const key = await prompt.readLine('Key: ', false, AbortSignal.timeout(60_000));
} finally {
  prompt.end();
}
```

- The terminal is in raw mode from the first prompt until `end`, a failed prompt, or a signal, so it shows nothing by itself. `readLine` shows what is typed only when its second argument is `true`. What is typed while no prompt is shown is discarded.
- What was typed and not read is thrown away before the terminal is restored, and again right after. A terminal shows text as it arrives, not as it is read, and keeps what nobody read for the next program, such as the shell. Only what arrives after `end` goes there.
- Enter ends the line. Backspace and Ctrl-H erase one character. Ctrl-C, Ctrl-\ and Ctrl-D cancel the prompt, and other control characters are ignored.
- A prompt that is not answered rejects with an `InputFailure`, which never carries what was typed. Its `reason` is `interrupted`, `timed_out` (the caller's `AbortSignal`), `too_long` (only with `maximumCharacters`), or `unreadable`.
- `SIGINT`, `SIGTERM`, `SIGHUP` and `SIGQUIT` restore the terminal. At a prompt the read rejects, and `InputFailure.signal` names the signal so the caller can end the process with it. It names `SIGHUP` too when the terminal has gone. Between prompts the signal is delivered to the process again.
- A program stopped from elsewhere and continued with `fg` keeps what it has read of the line and hides the rest, from the moment it handles `SIGCONT`. While it is stopped the terminal belongs to the shell, and so does what the program had not read. If the terminal cannot be hidden again, the prompt ends as `interrupted`.
- `openTypedInput` calls `tcflush` in the system's C library: `/usr/lib/libSystem.B.dylib` on macOS, and glibc's `libc.so.6` on Linux. Where that library cannot be loaded, `readLine` rejects as `unreadable` before it shows the prompt or changes the terminal.
