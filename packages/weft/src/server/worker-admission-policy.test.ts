import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { bunServerHost } from '@lostgradient/weft/bun';
import { describe, expect, it } from 'bun:test';

import { Engine } from '../core/engine.ts';
import { RemoteWorker } from '../worker/index.ts';
import { manifestForActivities } from '../worker/registry-fixtures.test-support.ts';
import { serve } from './index.ts';
import type { WorkerAdmissionPolicy, WorkerAdmissionRequest } from './worker-admission-policy.ts';

function request(overrides: Partial<WorkerAdmissionRequest> = {}): WorkerAdmissionRequest {
  return {
    principal: undefined,
    workerId: 'worker-1',
    queue: 'default',
    manifest: {
      manifestVersion: 1,
      protocolVersion: 6,
      sdkVersion: '0.18.0',
      runtime: { name: 'bun', version: '1.3.14' },
      deployment: { name: 'billing', buildId: 'b3', artifactDigest: 'sha256:41d0' },
      workflows: {},
      capabilities: {},
    },
    transport: 'websocket',
    ...overrides,
  };
}

describe('WorkerAdmissionPolicy', () => {
  it('can accept a request based on the manifest', () => {
    const onlyBilling: WorkerAdmissionPolicy = ({ manifest }) =>
      manifest.deployment.name === 'billing'
        ? { status: 'accepted' }
        : { status: 'rejected', reason: 'only the billing deployment may register' };

    expect(onlyBilling(request())).toEqual({ status: 'accepted' });
  });

  it('can reject a request with a reason', () => {
    const onlyBilling: WorkerAdmissionPolicy = ({ manifest }) =>
      manifest.deployment.name === 'billing'
        ? { status: 'accepted' }
        : { status: 'rejected', reason: 'only the billing deployment may register' };

    const shipping = request({
      manifest: {
        ...request().manifest,
        deployment: { name: 'shipping', buildId: 'b1', artifactDigest: 'sha256:aa' },
      },
    });

    expect(onlyBilling(shipping)).toEqual({
      status: 'rejected',
      reason: 'only the billing deployment may register',
    });
  });

  it('decides each transport’s registration, before the deployment is recorded', async () => {
    const asked: Omit<WorkerAdmissionRequest, 'principal' | 'manifest'>[] = [];
    let admits = false;
    const engine = new Engine({ storage: new MemoryStorage() });
    const server = serve({
      host: bunServerHost,
      engine,
      port: 0,
      hostname: '127.0.0.1',
      unauthenticatedAccess: 'allow',
      workerAdmissionPolicy: ({ workerId, queue, transport }) => {
        asked.push({ workerId, queue, transport });
        return admits ? { status: 'accepted' } : { status: 'rejected', reason: 'not on the list' };
      },
    });
    const openSession = async () => {
      const response = await fetch(new URL('/v1/worker-sessions', server.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          queue: 'reports',
          manifest: manifestForActivities(['checkout.charge']),
        }),
      });
      const json = (await response.json()) as Record<string, unknown>;
      return { status: response.status, json };
    };
    const connect = async () => {
      const worker = new RemoteWorker({
        serverUrl: server.url,
        queue: 'reports',
        workerId: 'w-1',
        deploymentName: 'billing',
        buildId: 'b1',
        workflows: { checkout: { name: 'checkout', activities: { charge: async () => 1 } } },
      });
      try {
        await worker.connect();
      } finally {
        worker[Symbol.dispose]();
      }
    };
    try {
      expect(await openSession()).toEqual({
        status: 403,
        json: {
          error: 'Worker registration rejected',
          code: 'registration_rejected',
          reason: 'not on the list',
        },
      });
      expect(await rejectionOf(connect())).toMatchObject({
        message: expect.stringContaining('not on the list'),
      });
      expect(server.registry.getAll()).toEqual([]);
      const recorded: string[] = [];
      for await (const [key] of engine.storage.scan('')) recorded.push(key);
      expect(recorded.filter((key) => key.includes('deployment'))).toEqual([]);

      admits = true;
      const opened = await openSession();
      await connect();
      expect(asked).toEqual([
        { workerId: expect.any(String), queue: 'reports', transport: 'long-poll' },
        { workerId: 'w-1', queue: 'reports', transport: 'websocket' },
        {
          workerId: opened.json['sessionId'] as string,
          queue: 'reports',
          transport: 'long-poll',
        },
        { workerId: 'w-1', queue: 'reports', transport: 'websocket' },
      ]);
    } finally {
      await server.stop();
      engine[Symbol.dispose]();
    }
  });
});
