import { writeFileSync } from 'node:fs';

import { runSuiteInWorkerd } from '../runner.ts';
import { workerdProcessRecordFile } from './environment-configuration.ts';

await runSuiteInWorkerd({ suite: new URL('./hung.workerd-suite.ts', import.meta.url).pathname });

/** Record the workerd child of this process, so the parent can check it is gone afterwards. */
const processes = Bun.spawnSync(['ps', '-Ao', 'pid=,ppid=,command=']).stdout.toString();
const workerdIdentifiers = processes.split('\n').flatMap((line) => {
  const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
  return match !== null && Number(match[2]) === process.pid && /workerd/.test(match[3]!)
    ? [match[1]!]
    : [];
});
const pidFile = workerdProcessRecordFile();
if (workerdIdentifiers.length !== 1 || pidFile === undefined) {
  throw new Error('The fixture could not find its one workerd process or its record file');
}
writeFileSync(pidFile, workerdIdentifiers[0]!);
