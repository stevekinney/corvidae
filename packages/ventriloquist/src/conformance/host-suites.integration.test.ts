import { describe, expect, test } from 'bun:test';

import { shellProfile } from '../bun/fixtures/bun-pipe-stdin.ts';
import { heldProfile } from '../bun/held-profile.ts';
import { createPipeProcess } from '../bun/pipe-process.ts';
import type { ProcessProfile } from '../bun/process-types.ts';
import { createPtyProcess } from '../bun/pty-process.ts';
import type { ConformanceScenario, ProcessBackendSubject } from '../conformance.ts';
import { checkProcessBackend, describeProcessBackend } from '../conformance.ts';

const SECRET_NAME = 'CONFORMANCE_SECRET';

/**
 * A profile that writes the launch's line and then exits, or keeps running until it is stopped. A
 * PTY turns a newline into a carriage return and a newline unless post-processing is off.
 */
function profileFor(
  mode: 'pipe' | 'pty',
  scenario: ConformanceScenario,
  line: string,
  environment: Readonly<Record<string, string>>,
): ProcessProfile {
  const keepRunning = scenario === 'run-until-stopped' ? '; exec sleep 7919' : '';
  const body = `printf '%s\\n' "$CONFORMANCE_LINE"${keepRunning}`;
  return shellProfile(mode === 'pty' ? `stty -opost; ${body}` : body, [], {
    TERM: 'xterm',
    ...environment,
    CONFORMANCE_LINE: line,
  });
}

/** The real Bun helper for `mode`, with a short termination grace so a stop does not wait for TERM. */
function bunSubject(mode: 'pipe' | 'pty'): ProcessBackendSubject {
  return {
    create: (scenario, launch) => {
      const profile = profileFor(mode, scenario, launch.line, launch.environment);
      return mode === 'pipe'
        ? createPipeProcess({ profile, terminationGraceMilliseconds: 100 })
        : createPtyProcess({
            profile,
            dimensions: launch.dimensions,
            terminationGraceMilliseconds: 100,
          });
    },
    heldEnvironment: (backend) => heldProfile(backend)?.environment[SECRET_NAME] !== undefined,
  };
}

describe('the Bun pipe backend passes the exported process backend suite', () => {
  describeProcessBackend({ describe, test }, bunSubject('pipe'));
});

describe('the Bun PTY backend passes the exported process backend suite', () => {
  describeProcessBackend({ describe, test }, bunSubject('pty'));
});

// The checks start real processes, so they run at module scope, where no per-test clock applies,
// and the tests assert on what they recorded.
const { heldEnvironment: _held, ...withoutHeld } = bunSubject('pipe');
const reports = {
  pipe: await checkProcessBackend(bunSubject('pipe')),
  pty: await checkProcessBackend(bunSubject('pty')),
  withoutHeld: await checkProcessBackend(withoutHeld),
};

describe('the Bun backends against the suite checks', () => {
  test('state support for no mount, so PB-3 applies, and report no identity, so PB-4 does not', () => {
    for (const mode of ['pipe', 'pty'] as const) {
      expect(reports[mode].map(({ id, status }) => `${id}:${status}`)).toEqual([
        'PB-1:passed',
        'PB-2:passed',
        'PB-3:passed',
        'PB-4:not-applicable',
        'PB-5:passed',
      ]);
    }
  });

  test('without heldEnvironment the profile-drop rule is not applicable', () => {
    expect(reports.withoutHeld.find(({ id }) => id === 'PB-5')).toMatchObject({
      status: 'not-applicable',
    });
  });
});
