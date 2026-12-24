/**
 * COR-3235: a chat whose shaping is not fully known, through the real host. What a schedule fires is
 * in `connection-shaped-runs.slow.test.ts`.
 */
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

/** What a refusal says when it is about who shaped the run, not the sign-in or the plan's limit. */
const NOT_FOR_THIS_RUN = /can’t be used for this run/u;

describe('a run someone else shaped', () => {
  test('tells its owner in the chat, and what to do', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    // Only the record is stood in for: no request of the owner's own leaves a chat not known.
    workspace.host.bureau.contributorsOf = async () => ({ known: false });

    const answer = await workspace.run('admin');

    expect(workspace.responses(), answer).toBe(0);
    expect(answer).toContain('RUN_ERROR');
    expect(answer).toMatch(NOT_FOR_THIS_RUN);
  });
});
