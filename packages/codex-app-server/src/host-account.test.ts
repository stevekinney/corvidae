import { expect, test } from 'bun:test';

import { CodexClientClosedError, CodexRequestError } from './errors.ts';
import { readCodexAccount, readCodexRateLimits } from './host-account.ts';

const asResponse = <Value>(value: unknown): Value => value as Value;

test('a null account is unknown, never a signed-out account', async () => {
  expect(
    await readCodexAccount({
      readAccount: async () =>
        asResponse({ account: null, userId: null, requiresOpenaiAuth: false }),
    }),
  ).toEqual({ status: 'unknown', reason: 'no-account' });
});

test('a reported account is known', async () => {
  const reading = await readCodexAccount({
    readAccount: async () =>
      asResponse({
        account: { type: 'chatgpt', email: 'person@example.test', planType: 'plus' },
        requiresOpenaiAuth: false,
      }),
  });
  expect(reading).toMatchObject({ status: 'known', value: { email: 'person@example.test' } });
});

test('malformed account answers are unknown', async () => {
  for (const answer of [null, 'text', [], {}, { account: 'x' }, { account: {} }]) {
    expect(await readCodexAccount({ readAccount: async () => asResponse(answer) })).toEqual({
      status: 'unknown',
      reason: 'malformed',
    });
  }
});

test('the refused rate limit read (-32600) is unknown, and any other failure is the caller to handle', async () => {
  const refused = new CodexRequestError('account/rateLimits/read', -32600, 'authentication');
  expect(
    await readCodexRateLimits({
      readRateLimits: async () => {
        throw refused;
      },
    }),
  ).toEqual({ status: 'unknown', reason: 'unsupported' });

  const other = new CodexRequestError('account/rateLimits/read', -32603, 'internal');
  const closed = new CodexClientClosedError();
  for (const failure of [other, closed]) {
    const thrown = await readCodexRateLimits({
      readRateLimits: async () => {
        throw failure;
      },
    }).catch((error: unknown) => error);
    expect(thrown).toBe(failure);
  }
});

test('rate limits are known only when a rate limit snapshot is present', async () => {
  const snapshot = { rateLimits: { primary: null }, accountId: 'acct-1' };
  expect(await readCodexRateLimits({ readRateLimits: async () => asResponse(snapshot) })).toEqual({
    status: 'known',
    value: snapshot as never,
  });
  for (const answer of [null, {}, { rateLimits: null }, { rateLimits: 'x' }]) {
    expect(await readCodexRateLimits({ readRateLimits: async () => asResponse(answer) })).toEqual({
      status: 'unknown',
      reason: 'malformed',
    });
  }
});
