import { ScenarioHangError } from '@lostgradient/testing/module-scope-scenario';
import { expect, it } from 'bun:test';
import { refundScenario } from './refund-scenario.test-support.ts';

// `refundScenario` is the harness every refund case runs in. A scenario that never settles must
// fail as a hang and release what it registered, newest first, even when one release throws. The
// guard is injected short here; the refund cases themselves keep the default.
const SHORT_GUARD_MILLISECONDS = 50;

it('fails a scenario that never settles and runs every release, newest first', async () => {
  const released: string[] = [];
  const outcome = await refundScenario(async (onHang) => {
    onHang(() => {
      released.push('server');
    });
    onHang(() => {
      throw new Error('a release that fails');
    });
    onHang(async () => {
      released.push('proxy');
    });
    await new Promise<never>(() => {});
  }, SHORT_GUARD_MILLISECONDS);
  expect(outcome).toBeInstanceOf(ScenarioHangError);
  expect(released).toEqual(['proxy', 'server']);
});

it('runs no release when the scenario settles', async () => {
  let released = false;
  const outcome = await refundScenario(async (onHang) => {
    onHang(() => {
      released = true;
    });
  }, SHORT_GUARD_MILLISECONDS);
  expect(outcome).toBeUndefined();
  expect(released).toBe(false);
});

it('keeps the refund proxy cases on the default hang guard', async () => {
  const source = await Bun.file(
    new URL('./refund-https-proxy.integration.test.ts', import.meta.url),
  ).text();
  expect(source).not.toMatch(/\boutcomeOf\(/);
});
