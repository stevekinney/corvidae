import { outcomeOf } from '@lostgradient/testing/module-scope-scenario';

/**
 * Runs one real-process scenario off the test clock and releases its resources on a hang. Every
 * refund case keeps the repository's default hang guard; only `refund-scenario.test.ts` passes a
 * short one, to exercise the cleanup without waiting out the default.
 */
export async function refundScenario(
  run: (onHang: (release: () => void | Promise<void>) => void) => Promise<void>,
  hangGuardMilliseconds?: number,
): Promise<unknown> {
  const releases: Array<() => void | Promise<void>> = [];
  return outcomeOf(
    () => run((release) => releases.push(release)),
    hangGuardMilliseconds,
    async () => {
      const failures: unknown[] = [];
      for (const release of releases.toReversed()) {
        try {
          await release();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Refund scenario cleanup failed');
    },
  );
}

export function releaseRefundOnHang(
  onHang: (release: () => void | Promise<void>) => void,
  fixture: { abort(): Promise<void> },
): void {
  onHang(() => fixture.abort());
}
