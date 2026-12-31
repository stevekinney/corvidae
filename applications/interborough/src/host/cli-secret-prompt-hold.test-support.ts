/**
 * Preloaded into the command: once it asks for the secret, this holds the event loop until the test
 * says its typing is done, and leaves the prompt before the loop goes on, so nothing typed meanwhile
 * can have been read.
 *
 * `LEAVE_BY` names the way out, and `TYPED_PATH` the file the test creates once it has typed.
 */
import { existsSync, writeSync } from 'node:fs';

const { LEAVE_BY, TYPED_PATH } = process.env as { LEAVE_BY: string; TYPED_PATH: string };

const ways: Readonly<Record<string, () => void>> = {
  'an answer': () => void process.stdin.emit('data', Buffer.from('answer\r')),
  'Ctrl-C': () => void process.stdin.emit('data', Buffer.from('\u0003')),
  'an abort': () => void process.emit('SIGINT', 'SIGINT'),
};

const write = process.stderr.write.bind(process.stderr);
process.stderr.write = ((text: string) => {
  const written = write(text);
  if (text === 'Secret: ')
    queueMicrotask(() => {
      writeSync(2, 'Type now.');
      while (!existsSync(TYPED_PATH)) Bun.sleepSync(1);
      ways[LEAVE_BY]!();
    });
  return written;
}) as typeof process.stderr.write;
