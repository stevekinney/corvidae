import { describe, expect, test } from 'bun:test';

import {
  bunTestCommand,
  defaultWorkerCount,
  isBunTestCommand,
  withDefaultWorkers,
} from './run-bun-test.ts';
import { TEST_TIMEOUT_ARGUMENT } from './test-deadlines.ts';

const gibibyte = 1024 ** 3;

describe('defaultWorkerCount', () => {
  test('is the available parallelism when memory allows one worker per 1.5 GiB', () => {
    expect(defaultWorkerCount({ processors: 8, totalMemoryBytes: 32 * gibibyte })).toBe(8);
  });

  test('is capped by memory at one worker per 1.5 GiB, rounded down', () => {
    expect(defaultWorkerCount({ processors: 16, totalMemoryBytes: 16 * gibibyte })).toBe(10);
    expect(defaultWorkerCount({ processors: 16, totalMemoryBytes: 4 * gibibyte })).toBe(2);
  });

  test('is at least one worker on a small machine', () => {
    expect(defaultWorkerCount({ processors: 1, totalMemoryBytes: gibibyte })).toBe(1);
    expect(defaultWorkerCount({ processors: 4, totalMemoryBytes: 0 })).toBe(1);
  });
});

describe('withDefaultWorkers', () => {
  test('duration measurement keeps isolated workers but runs only one at a time', () => {
    for (const flag of ['--parallel', '--parallel=4']) {
      expect(withDefaultWorkers([flag, '--reporter=junit', './a.test.ts'], 6, true)).toEqual([
        '--parallel=1',
        '--isolate',
        '--reporter=junit',
        './a.test.ts',
      ]);
    }
    expect(withDefaultWorkers(['./a.test.ts'], 6, true)).toEqual(['./a.test.ts']);
  });

  test('gives a bare --parallel the machine default', () => {
    expect(withDefaultWorkers(['--parallel', './a.test.ts'], 6)).toEqual([
      '--parallel=6',
      './a.test.ts',
    ]);
  });

  test('leaves a count the caller passed, and arguments without --parallel, as written', () => {
    expect(withDefaultWorkers(['--parallel=4', './a.test.ts'], 6)).toEqual([
      '--parallel=4',
      './a.test.ts',
    ]);
    expect(withDefaultWorkers(['--coverage', './a.test.ts'], 6)).toEqual([
      '--coverage',
      './a.test.ts',
    ]);
  });
});

describe('isBunTestCommand', () => {
  test('recognises the default command and a runner’s own, and not a stand-in', () => {
    expect(isBunTestCommand(bunTestCommand)).toBe(true);
    expect(
      isBunTestCommand(['bun', '--config=./bunfig.ui.toml', 'test', TEST_TIMEOUT_ARGUMENT]),
    ).toBe(true);
    expect(isBunTestCommand(['sh', '-c', 'true'])).toBe(false);
  });
});
