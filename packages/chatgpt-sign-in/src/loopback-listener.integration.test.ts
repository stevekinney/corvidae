import { describe, expect, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing';

import type { ChatgptSignInError } from './errors.ts';
import { createHarness, rejection } from './harness.test-support.ts';
import { startLoopbackListener } from './loopback-listener.ts';

test('completes a sign-in through the loopback listener on an ephemeral port', async () => {
  const harness = await createHarness();
  const listener = await startLoopbackListener();
  try {
    expect(listener.port).toBeGreaterThan(0);
    const { authorizationUrl, attempt } = await harness.signIn.begin({
      redirectPort: listener.port,
    });
    listener.expectState(attempt.state);
    expect(attempt.redirectUri).toBe(`http://127.0.0.1:${listener.port}/auth/callback`);

    const other = await fetch(`http://127.0.0.1:${listener.port}/callback?code=x`);
    expect(other.status).toBe(404);

    const query = harness.issuer.authorize(authorizationUrl);
    const response = await fetch(`${attempt.redirectUri}?${query.toString()}`);
    expect(response.status).toBe(200);
    const session = await harness.signIn.complete(await listener.callback);
    expect(session.signedIn).toBe(true);
    const awaited1 = await harness.readRecord(session.clientId);
    expect(awaited1.tokens).not.toBeNull();

    const repeated = await fetch(`${attempt.redirectUri}?${query.toString()}`);
    expect(repeated.status).toBe(404);
  } finally {
    await listener.close();
  }
});

describe('the expected state', () => {
  test('a request without it, or with another, is refused and the listener keeps waiting', async () => {
    const harness = await createHarness();
    const listener = await startLoopbackListener();
    try {
      const { authorizationUrl, attempt } = await harness.signIn.begin({
        redirectPort: listener.port,
      });
      const base = `http://127.0.0.1:${listener.port}/auth/callback`;
      const statusOf = async (query: string) => {
        const response = await fetch(`${base}?${query}`);
        return response.status;
      };
      // Before the state is named, nothing is accepted.
      expect(await statusOf(`state=${attempt.state}&code=x`)).toBe(400);
      listener.expectState(attempt.state);
      expect(await statusOf('code=x')).toBe(400);
      expect(await statusOf('state=another&code=x')).toBe(400);

      const query = harness.issuer.authorize(authorizationUrl);
      expect(await statusOf(query.toString())).toBe(200);
      const session = await harness.signIn.complete(await listener.callback);
      expect(session.signedIn).toBe(true);
    } finally {
      await listener.close();
    }
  });
});

describe('an error callback', () => {
  test('shows a failure page and is reported by complete', async () => {
    const harness = await createHarness();
    const listener = await startLoopbackListener();
    try {
      const { attempt } = await harness.signIn.begin({ redirectPort: listener.port });
      listener.expectState(attempt.state);
      const response = await fetch(
        `${attempt.redirectUri}?state=${attempt.state}&error=access_denied`,
      );
      const page = await response.text();
      expect(response.status).toBe(400);
      expect(page).toContain('Sign-in failed');
      expect(page).not.toContain('Signed in');
      const query = await listener.callback;
      expect(query.get('error')).toBe('access_denied');
      const error = (await rejection(harness.signIn.complete(query))) as ChatgptSignInError;
      expect(error.code).toBe('authorization_denied');
    } finally {
      await listener.close();
    }
  });
});

describe('the listener ends and releases its port', () => {
  async function released(port: number): Promise<boolean> {
    try {
      await fetch(`http://127.0.0.1:${port}/auth/callback`);
      return false;
    } catch {
      return true;
    }
  }

  test('an abort rejects the callback', async () => {
    const controller = new AbortController();
    const listener = await startLoopbackListener({ signal: controller.signal });
    controller.abort();
    const error = (await rejection(listener.callback)) as ChatgptSignInError;
    expect(error.code).toBe('listener_aborted');
    await waitUntil(() => released(listener.port));
  });

  test('the lifetime running out rejects the callback', async () => {
    let elapse: () => void = () => undefined;
    const lifetime = new Promise<void>((resolve) => {
      elapse = resolve;
    });
    const waited: number[] = [];
    const listener = await startLoopbackListener({
      wait: (milliseconds) => {
        waited.push(milliseconds);
        return lifetime;
      },
    });
    expect(waited).toEqual([10 * 60_000]);
    elapse();
    const error = (await rejection(listener.callback)) as ChatgptSignInError;
    expect(error.code).toBe('listener_timeout');
    await waitUntil(() => released(listener.port));
  });

  test('close() rejects a callback nobody has delivered', async () => {
    const listener = await startLoopbackListener();
    await listener.close();
    const error = (await rejection(listener.callback)) as ChatgptSignInError;
    expect(error.code).toBe('listener_closed');
    expect(await released(listener.port)).toBe(true);
  });
});
