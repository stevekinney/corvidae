import { createS3TestServer } from '@lostgradient/testing/s3-server';
import { afterAll, describe, expect, test } from 'bun:test';

import { createConformanceSuite } from './conformance.test-support.ts';

// The same cases `scripts/conformance.ts` runs against a live endpoint, here against the
// in-process server with signature verification on and a clock the suite advances. The server is
// a `Bun.serve` listener inside this process, as in `s3-server.test.ts`. An in-process listener is
// not a started process, so by AGENTS.md's definition this file belongs to the fast lane, not the
// `*.integration.test.ts` lane, and the suite runs in the quick tier (this is why AC7 holds).
describe('conformance suite against the in-process S3 server', () => {
  let clock = Date.now();
  const server = createS3TestServer({ verifySignatures: true, now: () => new Date(clock) });
  const suite = createConformanceSuite({
    ...server.clientOptions(),
    advanceClock: async () => {
      clock += 5_000;
    },
  });
  afterAll(async () => {
    await suite.cleanup();
    expect(server.objects().size).toBe(0);
    expect(server.incompleteUploads()).toEqual([]);
    await server.stop();
  });
  for (const { name, run } of suite.cases) {
    test(name, async () => {
      await run();
    });
  }
});
