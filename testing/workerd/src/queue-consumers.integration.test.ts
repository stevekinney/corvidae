import { describe, expect, test } from 'bun:test';

import { loadSuite } from './load-suite.ts';
import { runSuiteInWorkerd } from './runner.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

const queues = {
  queueProducers: { JOBS: 'jobs' },
  queueConsumers: { jobs: { maxBatchSize: 1, maxBatchTimeout: 0 } },
};

// COR-2865 AC4 under runSuiteInWorkerd: the suite's queue handler receives what a producer sent.
await runSuiteInWorkerd({ suite: fixture('queue-consumer.workerd-suite.ts'), ...queues });

describe('queueConsumers without a queue handler', () => {
  test('fails the load and names the option', async () => {
    let failure: unknown;
    try {
      await loadSuite({ suite: fixture('nested.workerd-suite.ts'), ...queues });
    } catch (thrown) {
      failure = thrown;
    }
    expect((failure as Error).message).toContain('queueConsumers');
  });

  test('is fine as an empty list', async () => {
    const loaded = await loadSuite({
      suite: fixture('nested.workerd-suite.ts'),
      queueConsumers: [],
    });
    expect(loaded.cases.length).toBeGreaterThan(0);
    await loaded.dispose();
  });
});
