/**
 * The installed-package check of `@lostgradient/credentials` (COR-3240): a Node consumer and a Bun
 * consumer outside the repository compile one allowed and one denied operation through the public
 * `./outbound` entry, and run them.
 */
import { $ } from 'bun';
import { deepStrictEqual } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog } from '../../../package.json';
import { addWithBun, compileConsumer } from '../../../scripts/agent-library-consumer.ts';

const fixture = `
import {
  createOutboundCredentials,
  type OutboundCredentialStore,
} from '@lostgradient/credentials/outbound';

const records = new Map<string, { value: unknown; revision: string }>();
const store: OutboundCredentialStore = {
  read: async (key) => records.get(key),
  write: async (key, value, expected) => {
    if (records.get(key)?.revision !== expected) return { ok: false, reason: 'conflict' };
    const revision = String(Number(expected ?? 0) + 1);
    records.set(key, { value, revision });
    return { ok: true, revision };
  },
};

const scope = {
  ownerId: 'user-1',
  workspaceId: 'workspace-1',
  provider: 'provider',
  connectionId: 'one',
};
let granted = true;
const credentials = createOutboundCredentials({
  store,
  resolveGrant: async (asked) => (granted ? asked : null),
});

let uses = 0;
const use = async (secret: string) => {
  uses += 1;
  return secret === 'throwaway';
};
const saved = await credentials.save(scope, { secret: 'throwaway' });
const allowed = await credentials.withCredential(scope, use);
granted = false;
const denied = await credentials.withCredential(scope, use);

console.log(
  JSON.stringify([
    saved.ok ? 'saved' : 'refused:' + saved.code,
    allowed.ok && allowed.value ? 'allowed' : 'refused',
    denied.ok ? 'admitted' : 'denied:' + denied.code,
    'uses: ' + uses,
  ]),
);
`;

const expected = ['saved', 'allowed', 'denied:forbidden', 'uses: 1'];

/** `consumer` already holds the archives, installed with npm. */
export async function verifyInstalledCredentials(
  consumer: string,
  tarballs: readonly string[],
): Promise<void> {
  const nodeTypes = '@types/node@' + catalog['@types/node'];
  await $`npm install --ignore-scripts --no-audit --no-fund ${nodeTypes}`.cwd(consumer);
  await Bun.write(join(consumer, 'outbound.ts'), fixture);
  await compileConsumer(consumer, ['outbound.ts']);
  deepStrictEqual(await $`node out/outbound.js`.cwd(consumer).json(), expected);

  const bunConsumer = await mkdtemp(join(tmpdir(), 'corvidae-credentials-bun-'));
  try {
    await Bun.write(join(bunConsumer, 'package.json'), '{"private":true,"type":"module"}');
    await addWithBun(bunConsumer, [...tarballs, nodeTypes]);
    await Bun.write(join(bunConsumer, 'outbound.ts'), fixture);
    await compileConsumer(bunConsumer, ['outbound.ts']);
    const source = 'outbound.ts';
    deepStrictEqual(await $`bun ${source}`.cwd(bunConsumer).json(), expected);
  } finally {
    await rm(bunConsumer, { recursive: true, force: true });
  }
}
