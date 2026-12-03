/**
 * The partial output of the step an instance is on (row 54m): the stream the step writes to, the
 * text the chunks add up to, and the block under the step that grows with a cursor and is never a
 * live region.
 */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import {
  STREAM_POLL_INTERVAL_MS,
  type StreamChunksClient,
} from '../detail/streams/stream-chunks-data.ts';
import RunInstanceHappened from './run-instance-happened.svelte';
import { partialOutputOf, streamKeyOfStep, textOfChunk } from './run-instance-partial.ts';

describe('the step’s stream and the text its chunks add up to', () => {
  const entries = [
    { documentStep: 0, operationType: 'activity', operationLabel: 'agent' },
    { documentStep: 1, operationType: 'stream', operationLabel: 'merged-changes' },
  ];

  test('the key is the label of the stream entry of the step, counted from one', () => {
    expect(streamKeyOfStep(entries, 2)).toBe('merged-changes');
    expect(streamKeyOfStep(entries, 1)).toBeUndefined();
    expect(streamKeyOfStep(entries, null)).toBeUndefined();
    expect(streamKeyOfStep(undefined, 2)).toBeUndefined();
  });

  test('a chunk adds its text, a record’s text or delta, and nothing else', () => {
    expect(textOfChunk('Reading ')).toBe('Reading ');
    expect(textOfChunk({ text: 'pull ' })).toBe('pull ');
    expect(textOfChunk({ delta: 'requests' })).toBe('requests');
    expect(textOfChunk({ other: 1 })).toBe('');
    expect(textOfChunk(7)).toBe('');
    expect(textOfChunk(null)).toBe('');
  });

  test('the chunks read in the order they were written', () => {
    expect(
      partialOutputOf([
        { sequence: 2, value: 'c' },
        { sequence: 0, value: 'a' },
        { sequence: 1, value: { text: 'b' } },
      ]),
    ).toBe('abc');
  });
});

describe('the output so far under the current step', () => {
  let stored: Array<{ sequence: number; value: unknown }>;
  let requests: Array<{ after?: unknown }>;

  const client: StreamChunksClient = {
    operations: {
      'weft.workflows.streams.chunks': async (input) => {
        requests.push(input);
        const after = typeof input.after === 'number' ? input.after : -1;
        return { chunks: stored.filter((chunk) => chunk.sequence > after) };
      },
    },
  };

  const ENTRIES = [
    {
      key: 'step-1',
      title: 'Step 1, Find the last release',
      offsetMilliseconds: 1_200,
      state: 'done',
    },
    {
      key: 'step-2',
      title: 'Step 2, Collect merged changes',
      offsetMilliseconds: 4_000,
      state: 'current',
    },
  ] as const;

  beforeEach(() => {
    jest.useFakeTimers();
    stored = [{ sequence: 0, value: 'Reading merged pull requests' }];
    requests = [];
  });
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  function open() {
    return render(RunInstanceHappened, {
      props: {
        runId: 'run-1',
        entries: ENTRIES,
        startedAt: Date.parse('2026-11-02T09:50:02-06:00'),
        progress: undefined,
        streamed: { client, streamKey: 'merged-changes' },
      },
    });
  }

  test('the current step shows what it has written, with a cursor, and it grows', async () => {
    const { container } = open();
    await until(() => {
      expect(container.querySelector('[data-partial-output]')).not.toBeNull();
    });

    const block = container.querySelector('[data-partial-output]');
    expect(block?.closest('li')?.textContent).toContain('Step 2, Collect merged changes');
    expect(block?.textContent).toContain('Output so far');
    expect(block?.textContent).toContain('Reading merged pull requests');
    expect(block?.querySelector('[data-partial-cursor]')?.getAttribute('aria-hidden')).toBe('true');

    stored.push({ sequence: 1, value: ' from GitHub' });
    jest.advanceTimersByTime(STREAM_POLL_INTERVAL_MS);
    await settle();
    await until(() => {
      expect(container.querySelector('.ib-run-happened__partial-text')?.textContent).toBe(
        'Reading merged pull requests from GitHub',
      );
    });
    // Only the chunk after the last one held is asked for.
    expect(requests.at(-1)).toMatchObject({ after: 0 });
  });

  test('the block is not a live region, so the text is not read again for every chunk', async () => {
    const { container } = open();
    await until(() => {
      expect(container.querySelector('[data-partial-output]')).not.toBeNull();
    });

    const block = container.querySelector('[data-partial-output]');
    expect(block?.closest('[aria-live], [role="status"], [role="log"]')).toBeNull();
    expect(block?.querySelector('[aria-live], [role="status"], [role="log"]')).toBeNull();
  });

  test('a step that is not the current one shows no output', async () => {
    const { container } = render(RunInstanceHappened, {
      props: {
        runId: 'run-1',
        entries: ENTRIES.map((entry) => ({ ...entry, state: 'done' as const })),
        startedAt: Date.parse('2026-11-02T09:50:02-06:00'),
        progress: undefined,
        streamed: { client, streamKey: 'merged-changes' },
      },
    });
    await settle();
    expect(container.querySelector('[data-partial-output]')).toBeNull();
    expect(requests).toHaveLength(0);
  });
});
