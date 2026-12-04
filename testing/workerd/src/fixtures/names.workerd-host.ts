import { runSuiteInWorkerd } from '../runner.ts';

await runSuiteInWorkerd({ suite: new URL('./nested.workerd-suite.ts', import.meta.url).pathname });
