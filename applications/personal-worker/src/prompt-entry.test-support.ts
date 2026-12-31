/**
 * One terminal prompt as a process of its own, left in one named way while more has been typed than
 * the process has read. It holds the event loop from the prompt until the test says its typing is
 * done, and leaves the prompt before the loop goes on, so nothing typed meanwhile can have been read.
 *
 * Arguments: the way out, and the file the test creates once it has typed.
 */
import { existsSync, writeSync } from 'node:fs';

import { createCredentialInput } from './credential-input.ts';
import { openTypedInput } from './typed-input.ts';

const [way, typedPath] = Bun.argv.slice(2) as [string, string];
const deadline = new AbortController();
const { stdin } = process;

const ways: Readonly<Record<string, () => void>> = {
  'a signal': () => void process.emit('SIGTERM', 'SIGTERM'),
  'Ctrl-C': () => void stdin.emit('data', Buffer.from('\u0003')),
  'Ctrl-D': () => void stdin.emit('data', Buffer.from('\u0004')),
  'the end of input': () => void stdin.emit('end'),
  'a time out': () => deadline.abort(),
  'a line that is too long': () => void stdin.emit('data', Buffer.from(`${'x'.repeat(5000)}\r`)),
  'an answer': () => void stdin.emit('data', Buffer.from('answer\r')),
};

const input = createCredentialInput({
  terminal: stdin,
  signalSource: process,
  write(text) {
    writeSync(2, text);
    if (text !== 'Key: ') return;
    // Once the prompt is waiting for its line, and before the event loop can read the terminal.
    queueMicrotask(() => {
      writeSync(2, 'Type now.');
      while (!existsSync(typedPath)) Bun.sleepSync(1);
      ways[way]!();
    });
  },
  openTyped: () => openTypedInput(0),
  open: () => new Blob([]).stream(),
});

const outcome = await input.readTerminal('Key: ', false, deadline.signal).then(
  () => 'answered',
  (error: { reason?: string }) => error.reason,
);
input.end();
writeSync(2, `Outcome: ${outcome}.\n`);
