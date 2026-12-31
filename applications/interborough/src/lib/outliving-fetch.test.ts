import { afterEach, describe, expect, test } from 'bun:test';

import { installFetchImplementation } from './live-source/fetch.test-support.ts';
import { outlivingFetch } from './outliving-fetch.ts';

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** A server that answers nothing until it is told to, and records how each request was sent. */
function server() {
  const keptAlive: boolean[] = [];
  const answers: (() => void)[] = [];
  restore = installFetchImplementation((_input, init) => {
    keptAlive.push(init?.keepalive === true);
    return new Promise<Response>((resolve) => {
      answers.push(() => resolve(new Response('{}')));
    });
  });
  return {
    keptAlive,
    answerAll: () => {
      for (const answer of answers.splice(0)) answer();
    },
  };
}

describe('outlivingFetch', () => {
  test('keeps the request alive, and sends it at once', async () => {
    const served = server();

    const sent = outlivingFetch('/jsonrpc', { method: 'POST', body: '{}' });

    expect(served.keptAlive).toEqual([true]);
    served.answerAll();
    const answer = await sent;
    expect(answer.status).toBe(200);
  });

  test('sends an ordinary request past 64 KiB in flight, and keeps alive again once answered', async () => {
    const served = server();
    const body = 'x'.repeat(40 * 1024);

    const first = outlivingFetch('/jsonrpc', { method: 'POST', body });
    const second = outlivingFetch('/jsonrpc', { method: 'POST', body });
    expect(served.keptAlive).toEqual([true, false]);
    served.answerAll();
    await Promise.all([first, second]);

    const third = outlivingFetch('/jsonrpc', { method: 'POST', body });

    expect(served.keptAlive).toEqual([true, false, true]);
    served.answerAll();
    await third;
  });

  test('counts the limit in bytes of the encoded body, not in characters', async () => {
    const served = server();
    // 30 000 characters, and three bytes each: past the limit alone, though half of it in length.
    const sent = outlivingFetch('/jsonrpc', { method: 'POST', body: '€'.repeat(30_000) });

    expect(served.keptAlive).toEqual([false]);
    served.answerAll();
    await sent;
  });

  test('sends an ordinary request past 256 in flight, though they carry no body', async () => {
    const served = server();

    const sent = Array.from({ length: 257 }, () =>
      outlivingFetch('/v1/tasks', { method: 'DELETE' }),
    );

    expect(served.keptAlive.filter(Boolean)).toHaveLength(256);
    expect(served.keptAlive.at(-1)).toBe(false);
    served.answerAll();
    await Promise.all(sent);
  });

  test('gives back its share of the limit when the request fails', async () => {
    const keptAlive: boolean[] = [];
    restore = installFetchImplementation((_input, init) => {
      keptAlive.push(init?.keepalive === true);
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    const body = 'x'.repeat(40 * 1024);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await outlivingFetch('/jsonrpc', { method: 'POST', body }).catch(() => undefined);
    }

    expect(keptAlive).toEqual([true, true]);
  });
});
