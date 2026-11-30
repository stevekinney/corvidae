import { describe, expect, test } from 'bun:test';

import type { CaseDefinition } from './conformance-cases.test-support.ts';
import { PROMPT, SESSION_CASES } from './conformance-session-cases.test-support.ts';

/** Stops the case at its first typed line, once the order of what came before is recorded. */
class FirstInput extends Error {}

describe('the PTY background and stopped jobs case', () => {
  // The parity cell compares the two paths' message order. The interactive shell's first prompt
  // raced the first line's acknowledgement, so a path whose prompt landed first opened its story
  // with output and the cell failed with both paths correct. Typing only after the prompt makes the
  // prompt precede the first acknowledgement on every path.
  test('types its first line only after the shell has prompted', async () => {
    const definition = SESSION_CASES.find(
      (candidate) => candidate.id === 'pty-background-and-stopped-jobs',
    ) as CaseDefinition;
    const calls: string[] = [];
    const client = {
      handshake: async () => {
        calls.push('handshake');
      },
      waitForOutput: async (needle: string | RegExp) => {
        calls.push(`wait for ${String(needle)}`);
        return '';
      },
      sendResult: () => {},
      endpoint: {
        input: () => {
          calls.push('input');
          throw new FirstInput();
        },
      },
    };

    const run = definition.run({ rig: { client } } as never);

    expect(
      await run.then(
        () => undefined,
        (error: unknown) => error,
      ),
    ).toBeInstanceOf(FirstInput);
    expect(calls).toEqual(['handshake', `wait for ${PROMPT}`, 'input']);
  });
});
