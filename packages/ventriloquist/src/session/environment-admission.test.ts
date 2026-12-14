import { describe, expect, test } from 'bun:test';

import { admitEnvironment } from './environment-admission.ts';

const REF = 'environment/build@sha256:1';

describe('the environment admission decision', () => {
  test('admits a launch that names no environment without asking anyone', async () => {
    let asked = 0;
    const verify = (): boolean => {
      asked += 1;
      return true;
    };
    expect(await admitEnvironment({}, verify)).toEqual({ admitted: true });
    expect(await admitEnvironment({}, undefined)).toEqual({ admitted: true });
    expect(asked).toBe(0);
  });

  test('admits only an answer of exactly true', async () => {
    expect(await admitEnvironment({ environmentRef: REF }, () => true)).toEqual({ admitted: true });
    expect(await admitEnvironment({ environmentRef: REF }, () => Promise.resolve(true))).toEqual({
      admitted: true,
    });
    for (const answer of [false, 'true', 1, undefined, null]) {
      expect(
        await admitEnvironment({ environmentRef: REF }, () => answer as unknown as boolean),
      ).toEqual({ admitted: false, refusal: 'rejected' });
    }
  });

  test('refuses a throw or a rejection as unavailable, and a missing verifier as no-verifier', async () => {
    expect(
      await admitEnvironment({ environmentRef: REF }, () => {
        throw new Error('unavailable');
      }),
    ).toEqual({ admitted: false, refusal: 'unavailable' });
    expect(
      await admitEnvironment({ environmentRef: REF }, () => Promise.reject(new Error('down'))),
    ).toEqual({ admitted: false, refusal: 'unavailable' });
    expect(await admitEnvironment({ environmentRef: REF }, undefined)).toEqual({
      admitted: false,
      refusal: 'no-verifier',
    });
  });

  test('refuses a restore under a different or missing reference before the verifier is asked', async () => {
    let asked = 0;
    const verify = (): boolean => {
      asked += 1;
      return true;
    };
    const mismatched = { admitted: false, refusal: 'mismatched-restore' } as const;
    expect(
      await admitEnvironment(
        { environmentRef: REF, restoreFrom: { environmentRef: 'environment/other@sha256:2' } },
        verify,
      ),
    ).toEqual(mismatched);
    expect(await admitEnvironment({ restoreFrom: { environmentRef: REF } }, verify)).toEqual(
      mismatched,
    );
    expect(asked).toBe(0);
    expect(
      await admitEnvironment({ environmentRef: REF, restoreFrom: { environmentRef: REF } }, verify),
    ).toEqual({ admitted: true });
    expect(asked).toBe(1);
  });
});
