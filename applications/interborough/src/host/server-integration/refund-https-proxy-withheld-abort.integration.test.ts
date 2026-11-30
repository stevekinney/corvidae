import { ScenarioHangError } from '@lostgradient/testing/module-scope-scenario';
import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';
import { expect, it } from 'bun:test';
import { startRefundProxy } from '../../../tests/e2e/refund-https-proxy.test-support.ts';
import { refundScenario } from './refund-scenario.test-support.ts';

// The client never aborts, so ingress never observes an abort. `refundScenario` keeps the
// repository's default awake-time hang guard, so this file spends that whole guard waiting; it
// lives alone so the other refund cases do not wait behind it.
let cleaned = false;
let releaseUpstream: (() => void) | undefined;
const withheldAbort = await refundScenario(async (onHang) => {
  const directory = createTemporaryDirectory('refund-proxy-withheld-abort');
  onHang(() => removeTemporaryPath(directory));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  releaseUpstream = release.resolve;
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      entered.resolve();
      await release.promise;
      return Response.json({ reviews: [] });
    },
  });
  onHang(() => upstream.stop(true));
  const proxy = await startRefundProxy(directory);
  onHang(() => proxy.close());
  onHang(() => release.resolve());
  onHang(() => {
    cleaned = true;
  });
  proxy.setTargets([upstream.url.toString()]);
  void fetch(`${proxy.origin}/jsonrpc`, {
    method: 'POST',
    headers: { 'x-refund-fixture-host': '0', 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'bureau.reviews.list', params: {} }),
    tls: { rejectUnauthorized: false },
  }).catch(() => undefined);
  await entered.promise;
  await proxy.ingressAborted;
});

it('fails the scenario and runs its cleanup when the ingress abort is never observed', () => {
  expect(withheldAbort).toBeInstanceOf(ScenarioHangError);
  expect(cleaned).toBe(true);
  expect(releaseUpstream).toBeDefined();
});

it('keeps the refund proxy cases on the default hang guard', async () => {
  const source = await Bun.file(
    new URL('./refund-https-proxy.integration.test.ts', import.meta.url),
  ).text();
  expect(source).not.toMatch(/\boutcomeOf\(/);
});
