import { afterAll, test } from 'bun:test';

import { coverageDirectory } from './coverage.ts';
import { coverageVariable } from './environment-configuration.ts';
import { loadSuite, type RunSuiteOptions } from './load-suite.ts';

export type { RunSuiteOptions } from './load-suite.ts';

const callers = new Set<string>();

function callerFile(): string {
  const own = import.meta.path;
  for (const line of new Error().stack?.split('\n').slice(1) ?? []) {
    const match = /\(?((?:file:\/\/)?\/[^():]+?):\d+:\d+\)?$/.exec(line.trim());
    const file = match?.[1]?.replace(/^file:\/\//, '');
    if (file !== undefined && file !== own) return file;
  }
  return '<unknown>';
}

/**
 * Run a suite inside workerd and register one `bun:test` case for each case in it. Call it once,
 * at the top level of a `*.integration.test.ts` file, with top-level `await`.
 */
export async function runSuiteInWorkerd(options: RunSuiteOptions): Promise<void> {
  const caller = callerFile();
  if (callers.has(caller)) {
    throw new Error(
      `runSuiteInWorkerd allows one call per test file, and ${caller} has already made one`,
    );
  }
  callers.add(caller);
  const directory = coverageDirectory(coverageVariable(), process.cwd());
  const loaded = await loadSuite(
    options,
    directory === undefined ? undefined : { directory, hostFile: caller },
  );
  let inFlight = 0;
  afterAll(async () => {
    // A case that never settled leaves the runner busy: dispose without waiting on it.
    await (inFlight === 0 ? loaded.finish() : loaded.dispose());
  });
  for (const { id, name } of loaded.cases) {
    test(name, async () => {
      inFlight += 1;
      try {
        await loaded.run(id);
      } finally {
        inFlight -= 1;
      }
    });
  }
}
