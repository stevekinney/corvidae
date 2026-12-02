import { runSuiteInWorkerd } from '../runner.ts';

await runSuiteInWorkerd({
  suite: new URL('./coverage.workerd-suite.ts', import.meta.url).pathname,
});
