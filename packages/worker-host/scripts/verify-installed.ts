import { $ } from 'bun';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Runs the installed root entry on Node and Bun with no Weft installed: one installation pairs with
 * a control plane built on the shared pairing contract, works under it and is refused once the owner
 * revokes it. Then installs the optional peer the manifest names and loads the Weft entry.
 */
export async function verifyInstalledWorkerHost(consumer: string): Promise<void> {
  const weft = join(consumer, 'node_modules/@lostgradient/weft');
  if (existsSync(weft)) throw new Error('The Worker host installed its optional Weft peer');

  const runtime = join(consumer, 'verify-worker-host.mjs');
  await Bun.write(
    runtime,
    `
    import assert from 'node:assert/strict';
    import {
      applyWorkerPairing, decideWorkerPosition, observeWorkerPairing,
    } from '@lostgradient/backchannel/worker-contracts';
    import { MemoryStorage } from '@lostgradient/storage';
    import {
      ENROLLMENT_STORAGE_KEY, createWorkerBinding, createWorkerConnectionActivities, createWorkerHost,
    } from '@lostgradient/worker-host';

    await assert.rejects(import('@lostgradient/worker-host/weft'), /@lostgradient\\/weft/);
    assert.equal(typeof createWorkerHost, 'function');
    assert.equal(typeof createWorkerConnectionActivities, 'function');

    const origin = 'https://control.example.test';
    const scopeId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const now = () => 1_700_000_000_000;
    let stored;
    let position;
    const keys = new Map();
    const pairings = {
      load: async () => stored,
      commit: async (_key, expected, record) => {
        if (stored?.revision !== expected) return false;
        stored = { revision: String(Number(expected ?? 0) + 1), record };
        return true;
      },
    };
    const destination = (installationId) => ({ origin, scopeId, installationId });
    const apply = (command, authority) =>
      applyWorkerPairing(
        pairings, command, { ...destination(command.installationId), ownerId, ...authority }, now(),
      );
    const proves = ({ keyId, secret }) => keys.get(keyId) === secret;
    const controller = {
      readGeneration: async () => stored?.record.generation ?? 0,
      async send(command, { credential }) {
        if (command.kind === 'start') keys.set(credential.keyId, credential.secret);
        if (!proves(credential)) return { ok: false };
        const { attemptId = stored?.record.attemptId } = command;
        const { ok } = await apply(command, { kind: 'machine', keyId: credential.keyId, attemptId });
        if (ok && command.kind === 'start') {
          const { generation } = stored.record;
          await apply(
            { ...destination(command.installationId), version: 1, kind: 'confirm', attemptId, generation },
            { kind: 'owner', attemptId },
          );
        }
        return { ok };
      },
      async observe({ installationId, attemptId }, credential) {
        if (stored === undefined || !proves(credential)) return undefined;
        const { keyId } = credential;
        const status = observeWorkerPairing(stored.record, {
          ...destination(installationId), kind: 'machine', ownerId, keyId, attemptId,
        });
        return status && { status, principalId: ownerId, grantExpiresAt: now() + 3_600_000 };
      },
      async position(request, credential) {
        if (!proves(credential)) return undefined;
        const decision = decideWorkerPosition(position, request);
        if (decision === 'moved' && request.mode === 'take') {
          const { attemptId, count, marker } = request;
          position = { attemptId, count, marker };
        }
        return { accepted: decision !== 'refused' };
      },
    };

    const storage = new MemoryStorage();
    const secrets = new Map();
    const issued = [];
    const binding = createWorkerBinding({ origin, scopeId }, {
      storage,
      controller,
      now,
      secrets: {
        put: async (reference, secret) => void secrets.set(reference, secret),
        get: async (reference) => secrets.get(reference),
        delete: async (reference) => void secrets.delete(reference),
      },
      createCredential: async () => {
        const secret = 'planted-' + crypto.randomUUID();
        issued.push(secret);
        return { keyId: crypto.randomUUID(), secret };
      },
    });
    const enrolled = await binding.enroll({ confirm: async ({ principalId }) => principalId === ownerId });
    assert.equal(enrolled.ok, true, JSON.stringify(enrolled));
    const opened = await binding.open();
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.session.currentAuthority().ok, true);
    assert.equal(issued.length, 1);
    const written = new TextDecoder().decode(await storage.get(ENROLLMENT_STORAGE_KEY));
    for (const text of [written, JSON.stringify(await binding.status())]) {
      assert.equal(text.includes(issued[0]), false);
    }

    const { installationId, generation } = stored.record;
    await apply(
      { ...destination(installationId), version: 1, kind: 'revoke', generation }, { kind: 'owner' },
    );
    await opened.session.revalidate();
    assert.equal(opened.session.currentAuthority().ok, false);
    assert.equal((await binding.open()).ok, false);
  `,
  );
  await $`node ${runtime}`.cwd(consumer);
  await $`bun ${runtime}`.cwd(consumer);

  const manifest = (await Bun.file(
    join(consumer, 'node_modules/@lostgradient/worker-host/package.json'),
  ).json()) as { peerDependencies: Record<string, string> };
  // The oldest Weft the range accepts, which is the one the package was built against.
  const oldest = /^>=(\S+)/.exec(manifest.peerDependencies['@lostgradient/weft'] ?? '')?.[1];
  if (oldest === undefined) throw new Error('The Worker host names no Weft range');
  await $`npm install --ignore-scripts --no-audit --no-fund ${`@lostgradient/weft@${oldest}`}`.cwd(
    consumer,
  );
  const engine = join(consumer, 'verify-worker-host-weft.mjs');
  await Bun.write(
    engine,
    `
    import assert from 'node:assert/strict';
    import { createWeftWorker } from '@lostgradient/worker-host/weft';
    assert.equal(typeof createWeftWorker, 'function');
  `,
  );
  await $`node ${engine}`.cwd(consumer);
  await $`bun ${engine}`.cwd(consumer);
}
