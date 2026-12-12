import { describe, expect } from 'bun:test';

import {
  channelOf,
  hostFor,
  runHosted,
  scenario,
  scenarioResult,
  settleScenarios,
} from './bun-process.test-support.ts';
import { outputProfile, type OutputMode } from './fixtures/terminal-output.ts';
import { heldProfile } from './held-profile.ts';

const CANARY = 'sk-canary-profile-lifetime-7c2e';

/** A process that prints a marker and then waits, so the session is still live when it is read. */
function profileFor(mode: OutputMode) {
  const profile = outputProfile(mode, "printf 'ready '; exec sleep 7919");
  return {
    ...profile,
    argumentList: [...profile.argumentList, '--token', CANARY],
    environment: { ...profile.environment, SECRET_TOKEN: CANARY },
  };
}

function lifetime(mode: OutputMode) {
  return scenario(`a ${mode} process drops its profile copy at cleanup`, async () => {
    const hosted = hostFor(mode, profileFor(mode));
    // Held from creation, so that the assertions after cleanup are not vacuous.
    expect(heldProfile(hosted.backend)?.environment['SECRET_TOKEN']).toBe(CANARY);
    const run = runHosted(hosted);
    await run.waitForOutput(channelOf(mode), 'ready ');
    expect(heldProfile(hosted.backend)?.environment['SECRET_TOKEN']).toBe(CANARY);
    expect(run.session.holdsBackend).toBe(true);

    const summary = await run.session.dispose();
    expect(summary).toMatchObject({ cleanup: 'complete', quarantined: false });
    expect(heldProfile(hosted.backend)).toBeUndefined();
    expect(run.session.holdsBackend).toBe(false);
    // Cleanup that runs again, as a host's own disposal may, finds nothing left to reach.
    expect(await hosted.backend.cleanup()).toBe('complete');
    expect(heldProfile(hosted.backend)).toBeUndefined();
  });
}

const pipeLifetime = lifetime('pipe');
const ptyLifetime = lifetime('pty');

describe('a Bun backend keeps no copy of the launch environment after cleanup (CLN-9)', () => {
  scenarioResult('a pipe process drops its profile copy at cleanup', pipeLifetime);
  scenarioResult('a pty process drops its profile copy at cleanup', ptyLifetime);
});

await settleScenarios();
