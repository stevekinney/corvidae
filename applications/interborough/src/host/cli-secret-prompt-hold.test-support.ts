/**
 * Preloaded into the command: once it asks for the secret, this holds the event loop until the test
 * says its typing is done, and leaves the prompt before the loop goes on, so nothing typed meanwhile
 * can have been read.
 *
 * The test names the way out in the file `leave-by` in the working directory, and creates the file
 * `typed` there once it has typed.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';

const way = readFileSync('leave-by', 'utf8');

const ways: Readonly<Record<string, () => void>> = {
  'an answer': () => void process.stdin.emit('data', Buffer.from('answer\r')),
  'Ctrl-C': () => void process.stdin.emit('data', Buffer.from('\u0003')),
  'an abort': () => void process.emit('SIGINT', 'SIGINT'),
};

const write = process.stderr.write.bind(process.stderr);
process.stderr.write = (text: string | Uint8Array) => {
  const written = write(text);
  if (text === 'Secret: ')
    queueMicrotask(() => {
      writeSync(2, 'Type now.');
      while (!existsSync('typed')) Bun.sleepSync(1);
      ways[way]!();
    });
  return written;
};
