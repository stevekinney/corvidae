import { describe, expect, it, spyOn } from 'bun:test';

import { terminateProcessGroup } from './process-group.ts';

function refuseWith(code: string) {
  return spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(`kill() failed: ${code}`), { code });
  });
}

describe('terminateProcessGroup', () => {
  it('returns when the signal is refused with EPERM instead of throwing', async () => {
    const refused = refuseWith('EPERM');
    try {
      expect(await terminateProcessGroup(2_000_000_000)).toBeUndefined();
    } finally {
      refused.mockRestore();
    }
  });

  it('still throws an unexpected failure', async () => {
    const failed = refuseWith('EINVAL');
    try {
      let thrown: unknown;
      try {
        await terminateProcessGroup(2_000_000_000);
      } catch (error) {
        thrown = error;
      }
      expect(String(thrown)).toContain('EINVAL');
    } finally {
      failed.mockRestore();
    }
  });
});
