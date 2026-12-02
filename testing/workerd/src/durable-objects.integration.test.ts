import { describe, expect, test } from 'bun:test';

import { RUNTIME_NO_FETCH_MESSAGE } from './fixtures/runtime-messages.ts';
import { loadSuite, type RunSuiteOptions } from './load-suite.ts';
import { runSuiteInWorkerd } from './runner.ts';
import { withWorker } from './workerd.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

// The cases of the Durable Object suite register as this file's own cases: AC1 to AC6.
await runSuiteInWorkerd({
  suite: fixture('durable-objects.workerd-suite.ts'),
  durableObjects: {
    COUNTER: 'Counter',
    LEDGER: { className: 'Ledger', useSQLite: true },
    ROSTER: 'Roster',
    SILENT: 'Silent',
  },
  durableObjectClasses: {
    Counter: fixture('counter-durable-object.ts'),
    Ledger: fixture('durable-object-fixtures.ts'),
    Roster: fixture('durable-object-fixtures.ts'),
    Silent: fixture('durable-object-fixtures.ts'),
  },
});

async function rejection(options: RunSuiteOptions): Promise<Error> {
  try {
    await loadSuite(options);
  } catch (failure) {
    return failure as Error;
  }
  throw new Error('Expected loadSuite to reject');
}

describe('a plain request to a class with no fetch', () => {
  test('gets the same answer instrumented and not', async () => {
    const plain = await withWorker(
      { entry: fixture('uninstrumented-worker.ts'), durableObjects: { SILENT: 'Silent' } },
      async ({ dispatchFetch }) => {
        const response = await dispatchFetch('https://silent.test/');
        return { status: response.status, body: await response.text() };
      },
    );
    // The suite asserts the instrumented class gives this exact message.
    expect(plain.status).toBe(500);
    expect(plain.body).toBe(RUNTIME_NO_FETCH_MESSAGE);
  });
});

describe('reserved names', () => {
  for (const reserved of ['__WORKERD_TESTING_RUNNER', 'x-workerd-testing-callback']) {
    test(`a binding named ${reserved} fails and names it`, async () => {
      const failure = await rejection({
        suite: fixture('nested.workerd-suite.ts'),
        bindings: { [reserved]: 'taken' },
      });
      expect(failure.message).toContain(reserved);
    });
  }
});
