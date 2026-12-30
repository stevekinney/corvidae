/**
 * COR-3669 — what the Worker's one Activity takes and gives back: the messages of one model step in,
 * the text and the counts the provider stated out. Anything else is denied before the module that
 * records and sends a call hears of it.
 */
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import type { WorkerConnectionActivities, WorkerProviderCall } from '@lostgradient/worker-host';
import { describe, expect, test } from 'bun:test';

import { MAXIMUM_RESULT_BYTES, modelActivity, withModelInput } from './run-model-activity.ts';

const ASKED = {
  messages: [
    { role: 'system', content: 'Answer briefly.' },
    { role: 'user', content: 'What is a corvid?' },
    { role: 'assistant', content: 'A bird.' },
    { role: 'user', content: 'Name one.' },
  ],
};

type Body = { instructions?: unknown; input: unknown };

/** Sends `input` through the real provider client, over a `fetch` that answers with `usage`. */
async function send(input: unknown, usage: unknown, text = 'A raven.', reports: unknown[] = []) {
  const bodies: Body[] = [];
  const activity = modelActivity({
    onRejected: () => undefined,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Body);
      return Response.json({
        id: 'resp_test',
        object: 'response',
        created_at: 1,
        model: 'key-model',
        status: 'completed',
        error: null,
        incomplete_details: null,
        output: [
          {
            type: 'message',
            id: 'msg_test',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text, annotations: [] }],
          },
        ],
        usage,
      });
    },
  });
  const handle = { reveal: () => 'sk-synthetic' };
  const call = {
    model: 'key-model',
    tools: [],
    input,
    signal: new AbortController().signal,
    connection: {
      id: 'connection',
      revision: 1,
      auth: 'api-key',
      billing: 'api-key',
      purpose: 'model-inference',
    },
    request: { principal: 'principal', workspace: 'workspace', deployment: 'deployment' },
    admission: {
      admit: async () => ({ ok: true, handle }),
      dispatch: async (
        _connection: unknown,
        _request: unknown,
        run: (admitted: typeof handle) => Promise<unknown>,
      ) => ({ ok: true, value: await run(handle) }),
    },
    report: (report: unknown) => void reports.push(report),
  } as unknown as WorkerProviderCall;
  const answer = activity.output.parse(await activity.send(call));
  return { answer, bodies, reports };
}

describe('the model Activity', () => {
  test('sends every message, in order, in one request, and returns the counts it was told', async () => {
    const { answer, bodies, reports } = await send(ASKED, {
      input_tokens: 11,
      input_tokens_details: { cached_tokens: 4 },
      output_tokens: 7,
      total_tokens: 18,
    });

    const usage = { inputTokens: 11, outputTokens: 7, cachedInputTokens: 4 };
    expect(answer).toEqual({ text: 'A raven.', usage });
    expect(reports).toEqual([{ usage }]);
    expect(bodies).toHaveLength(1);
    const sent = JSON.stringify([bodies[0]?.instructions, bodies[0]?.input]);
    const places = ASKED.messages.map(({ content }) => sent.indexOf(content));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect(places).toEqual(places.toSorted((left, right) => left - right));
  });

  test.each([
    ['no usage at all', undefined, {}],
    ['no output count', { input_tokens: 11 }, { inputTokens: 11 }],
    [
      'a zero it stated',
      { input_tokens: 11, output_tokens: 0 },
      { inputTokens: 11, outputTokens: 0 },
    ],
  ])('leaves a count the provider did not state out: %s', async (_name, usage, counts) => {
    const { answer } = await send(ASKED, usage);
    expect(answer).toEqual({ text: 'A raven.', usage: counts });
  });

  // What a message holds besides the letters: `{"text":"…","usage":{…}}` in the result around it.
  const usage = { inputTokens: 11, outputTokens: 7 };
  const around = JSON.stringify({
    status: 'completed',
    dispatched: true,
    output: { text: '', usage },
  });
  const room = MAXIMUM_RESULT_BYTES - around.length;
  test.each([
    ['letters', 'a', 1],
    ['letters of three bytes', '\u20ac', 3],
    ['quotes, which JSON escapes', '"', 2],
  ])('gives back %s that just fit in a message, and not one more', async (_name, letter, bytes) => {
    const stated = { input_tokens: 11, output_tokens: 7 };
    const text = letter.repeat(Math.floor(room / bytes));
    const { answer } = await send(ASKED, stated, text);
    expect((answer as { text: string }).text === text).toBe(true);
    const reports: unknown[] = [];
    const oneMore = send(ASKED, stated, text + letter, reports);
    expect(await throwingRejectionOf(oneMore)).toThrow('too large');
    // It was paid for, so its counts are still told.
    expect(reports).toEqual([{ usage }]);
  });
});

describe('the input', () => {
  function hosted() {
    const taken: unknown[] = [];
    const ends: boolean[] = [];
    const inner = {
      run: async (_request: unknown, input: unknown) => {
        taken.push(input);
        return { status: 'completed', dispatched: true, output: {} };
      },
    } as unknown as WorkerConnectionActivities;
    const activities = withModelInput(inner, (completed) => void ends.push(completed));
    const run = (input: unknown) =>
      activities.run(...([{}, input, {}] as unknown as Parameters<typeof activities.run>));
    return { taken, ends, run };
  }

  test('of messages reaches the module that records and sends', async () => {
    const { taken, ends, run } = hosted();
    expect(await run(ASKED)).toMatchObject({ status: 'completed' });
    expect(taken).toEqual([ASKED]);
    expect(ends).toEqual([true]);
  });

  test.each([
    ['the earlier shape', { prompt: 'hello' }],
    ['no messages', { messages: [] }],
    ['a field beside them', { ...ASKED, stream: true }],
    ['a field in a message', { messages: [{ role: 'user', content: 'x', name: 'y' }] }],
    ['a role it has no place for', { messages: [{ role: 'tool', content: 'x' }] }],
    ['content that is not text', { messages: [{ role: 'user', content: [{ type: 'image' }] }] }],
    ['no object', 'hello'],
    ['nothing', null],
  ])('is denied before anything is recorded: %s', async (_name, input) => {
    const { taken, ends, run } = hosted();
    expect(await run(input)).toEqual({ status: 'denied', dispatched: false });
    expect(taken).toEqual([]);
    expect(ends).toEqual([]);
  });
});
