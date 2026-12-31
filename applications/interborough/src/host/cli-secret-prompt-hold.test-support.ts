/**
 * Preloaded into the command: once it asks for the secret, this holds the event loop until the test
 * says its typing is done, and leaves the prompt before the loop goes on, so nothing typed meanwhile
 * can have been read.
 *
 * The test names the way out in the file `leave-by` in the working directory, and creates the file
 * `typed` there once it has typed. Two ways hold nothing: `SIGINT before the question` and `a stop`.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';

const way = readFileSync('leave-by', 'utf8');

const ways: Readonly<Record<string, () => void>> = {
  'an answer': () => void process.stdin.emit('data', Buffer.from('answer\r')),
  'Ctrl-C': () => void process.stdin.emit('data', Buffer.from('\u0003')),
  'an abort': () => void process.emit('SIGINT', 'SIGINT'),
};

// Before the question is shown, while the prompt waits for what was typed ahead.
if (way === 'SIGINT before the question') {
  const setRawMode = process.stdin.setRawMode.bind(process.stdin);
  process.stdin.setRawMode = (raw) => {
    const terminal = setRawMode(raw);
    if (raw) process.kill(process.pid, 'SIGINT');
    return terminal;
  };
}

// The terminal shows nothing of what is typed, so the command says when it has read some of it, and
// when it has handled being continued.
if (way === 'a stop') {
  const emit = process.stdin.emit.bind(process.stdin);
  process.stdin.emit = (event: string, ...values: unknown[]) => {
    const heard = emit(event, ...values);
    if (event === 'data') writeSync(2, 'Read.');
    return heard;
  };
  // Every listener of the signal runs before the immediate does.
  process.on('SIGCONT', () => setImmediate(() => writeSync(2, 'Continued.')));
}

const write = process.stderr.write.bind(process.stderr);
process.stderr.write = (text: string | Uint8Array) => {
  const written = write(text);
  if (text === 'Secret: ' && Object.hasOwn(ways, way))
    queueMicrotask(() => {
      writeSync(2, 'Type now.');
      while (!existsSync('typed')) Bun.sleepSync(1);
      ways[way]!();
    });
  return written;
};
