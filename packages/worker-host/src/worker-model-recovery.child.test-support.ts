/**
 * The Worker process of `worker-model-recovery.integration.test.ts`: one host of the rig's
 * enrolled machine whose model-call records are on disk. It appends a line to a file for every
 * provider request, and with `hang` never answers, so that the parent can kill it mid-call.
 *
 * Usage: `bun <this file> <server URL> <transport> <storage path> <log path> <hang|answer>`
 */
import { appendFileSync } from 'node:fs';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';

import {
  createEnrolledMachine,
  createHostRig,
  type Transport,
} from './weft-worker.test-support.ts';

const [url, transport, storagePath, logPath, mode] = process.argv.slice(2) as [
  string,
  Transport,
  string,
  string,
  'hang' | 'answer',
];

const machine = await createEnrolledMachine({ storage: new BunSQLiteStorage(storagePath) });
machine.state.provider = async () => {
  const line = { installationId: machine.installationId, generation: machine.generation };
  appendFileSync(logPath, `${JSON.stringify(line)}\n`);
  if (mode === 'hang') await new Promise(() => {});
  return { text: 'generated' };
};
createHostRig({ transport, rig: { server: { url } }, machine });
