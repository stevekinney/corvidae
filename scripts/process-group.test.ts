import { describe, expect, it, spyOn } from 'bun:test';

import { terminateProcessGroup } from './process-group.ts';

describe('terminateProcessGroup', () => {
  it('returns when the signal is refused with EPERM instead of throwing', async () => {
    const refused = spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill() failed: EPERM'), { code: 'EPERM' });
    });
    try {
      await expect(terminateProcessGroup(2_000_000_000)).resolves.toBeUndefined();
    } finally {
      refused.mockRestore();
    }
  });

  it('still throws an unexpected failure', async () => {
    const failed = spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill() failed: EINVAL'), { code: 'EINVAL' });
    });
    try {
      await expect(terminateProcessGroup(2_000_000_000)).rejects.toThrow('EINVAL');
    } finally {
      failed.mockRestore();
    }
  });
});
