import { describe, expect, test } from 'bun:test';

import { acceptsInput, isErrorState, mountsEngine, ownsGrid } from './terminal-state.ts';
import {
  TERMINAL_FRAME_STATUS,
  TERMINAL_STATE_MESSAGE,
  type TerminalState,
} from './terminal.types.ts';

const STATES = Object.keys(TERMINAL_FRAME_STATUS) as TerminalState[];

describe('state policy', () => {
  test('covers exactly the twelve specified states', () => {
    const specified: TerminalState[] = [
      'backpressured',
      'cleanup-incomplete',
      'connecting',
      'denied',
      'disconnected',
      'empty',
      'engine-load-failed',
      'exited',
      'failed',
      'loading',
      'read-only',
      'writable',
    ];
    expect(STATES.toSorted()).toEqual(specified.toSorted());
  });

  test('mounts the engine in every state except empty, denied, and engine-load-failed', () => {
    expect(STATES.filter((state) => !mountsEngine(state)).toSorted()).toEqual([
      'denied',
      'empty',
      'engine-load-failed',
    ]);
  });

  test('owns the grid only while loading, connecting, writable, or backpressured', () => {
    expect(STATES.filter(ownsGrid).toSorted()).toEqual([
      'backpressured',
      'connecting',
      'loading',
      'writable',
    ]);
  });

  test('accepts input only when writable', () => {
    expect(STATES.filter(acceptsInput)).toEqual(['writable']);
  });

  test('knows the four error states', () => {
    expect(STATES.filter(isErrorState).toSorted()).toEqual([
      'cleanup-incomplete',
      'denied',
      'engine-load-failed',
      'failed',
    ]);
  });

  test('every error state renders inside the frame error status', () => {
    for (const state of STATES) {
      expect(TERMINAL_FRAME_STATUS[state] === 'error').toBe(isErrorState(state));
    }
  });
});

describe('experience copy', () => {
  test('every message appears in the experience document', async () => {
    const document = await Bun.file(
      new URL('../../../../../../documentation/terminal/experience.md', import.meta.url),
    ).text();
    for (const message of Object.values(TERMINAL_STATE_MESSAGE)) {
      // The document writes "Process exited" with an optional exit code, and the rest verbatim.
      expect(document).toContain(`\`${message}\``);
    }
  });
});
