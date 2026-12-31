/**
 * Preloaded into the command: says on the terminal, which shows nothing of what is typed, when the
 * command has read some of it, and when it has handled being continued after a stop.
 */
import { writeSync } from 'node:fs';

const emit = process.stdin.emit.bind(process.stdin);
process.stdin.emit = (event: string, ...values: unknown[]) => {
  const heard = emit(event, ...values);
  if (event === 'data') writeSync(2, 'Read.');
  return heard;
};
// Every listener of the signal runs before the immediate does.
process.on('SIGCONT', () => setImmediate(() => writeSync(2, 'Continued.')));
