import { runSuiteInWorkerd } from '../runner.ts';

await runSuiteInWorkerd({
  suite: new URL('./coverage-auxiliary.workerd-suite.ts', import.meta.url).pathname,
  serviceBindings: { AUX: 'auxiliary' },
  auxiliaryWorkers: {
    auxiliary: { entry: new URL('./coverage-auxiliary-worker.ts', import.meta.url).pathname },
  },
});
