import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { readJournal } from './session-approval-fixtures.test-support';

test('a reader sees only complete journal records while a write is in progress', () => {
  const directory = mkdtempSync(join(tmpdir(), 'approval-journal-'));
  const path = join(directory, 'journal');
  try {
    appendFileSync(path, '"issued:run"\n');
    appendFileSync(path, '"effect:transfer:');
    expect(readJournal(path)).toEqual(['issued:run']);
    appendFileSync(path, 'run"\n');
    expect(readJournal(path)).toEqual(['issued:run', 'effect:transfer:run']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('overlapping writers preserve every approval and effect in each writer’s order', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'approval-journal-'));
  const path = join(directory, 'journal');
  const gate = new SharedArrayBuffer(8);
  const signal = new Int32Array(gate);
  const workers = Array.from(
    { length: 2 },
    (_, writer) =>
      new Worker(new URL('./session-approval-journal-worker.test-support.ts', import.meta.url), {
        workerData: { path, writer, gate },
      }),
  );
  const completed = workers.map(
    (worker) =>
      new Promise<void>((resolve, reject) => {
        worker.once('error', reject);
        worker.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`Worker exited ${code}`)),
        );
      }),
  );
  try {
    let ready = Atomics.load(signal, 0);
    while (ready < workers.length) {
      await Atomics.waitAsync(signal, 0, ready).value;
      ready = Atomics.load(signal, 0);
    }
    Atomics.store(signal, 1, 1);
    Atomics.notify(signal, 1, workers.length);
    await Promise.all(completed);
    const events = readJournal(path);
    expect(events).toHaveLength(100);
    for (let writer = 0; writer < workers.length; writer++) {
      expect(events.filter((event) => event.includes(`:${writer}:`))).toEqual(
        Array.from(
          { length: 50 },
          (_, index) => `${index % 2 === 0 ? 'issued' : 'effect:transfer'}:${writer}:${index}`,
        ),
      );
    }
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    rmSync(directory, { recursive: true, force: true });
  }
});
