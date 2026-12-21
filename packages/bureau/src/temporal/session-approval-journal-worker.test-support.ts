import { workerData } from 'node:worker_threads';

import { record } from './session-approval-fixtures.test-support';

const { path, writer, gate } = workerData as {
  path: string;
  writer: number;
  gate: SharedArrayBuffer;
};
const signal = new Int32Array(gate);
Atomics.add(signal, 0, 1);
Atomics.notify(signal, 0);
Atomics.wait(signal, 1, 0);
for (let index = 0; index < 50; index++) {
  record(path, `${index % 2 === 0 ? 'issued' : 'effect:transfer'}:${writer}:${index}`);
}
