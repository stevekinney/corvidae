/**
 * Browser sign-in for the people of a host with members, through an issuer that runs in the test's
 * own process and signs in whomever the test names.
 */
import { expect } from 'bun:test';
import * as client from 'openid-client';

import type { HostOptions } from '../host.ts';
import { createSyntheticIssuer } from './synthetic-issuer.test-support.ts';

type SignInOptions = NonNullable<HostOptions['sharedBrowserSignIn']>;

/** The origin people sign in at. */
export const SHARED_ORIGIN = 'https://settings.example';

/** An issuer, the host options that trust it, and a sign-in whose sessions hold `scopes`. */
export async function createBrowserSignIn(scopes: Awaited<ReturnType<SignInOptions['scopes']>>) {
  const { issuer, provider, setSubject } = await createSyntheticIssuer();
  const options: SignInOptions = {
    origin: SHARED_ORIGIN,
    provider: client.discovery(
      new URL(issuer),
      'interborough',
      { client_secret: 'secret' },
      undefined,
      { execute: [client.allowInsecureRequests, client.enableNonRepudiationChecks] },
    ),
    resolveAccount: async (identity) => (identity.issuer === issuer ? identity.subject : null),
    scopes: async () => scopes,
    oauth: {
      resourcePath: '/bureau/mcp',
      scopes: ['reviews:read'],
      startingScopes: ['reviews:read'],
      scopeDescriptions: { 'reviews:read': 'Read reviews' },
      delegableScopes: async () => ['reviews:read'],
      operationScopes: { 'bureau.tasks.get': 'reviews:read' },
    },
  };
  return {
    options,
    /** Signs `subject` in at the host on `url`; answers the session's cookie. */
    async signIn(url: URL, subject: string): Promise<string> {
      setSubject(subject);
      const send = (path: string, headers: Record<string, string> = {}) =>
        fetch(new URL(path, url), {
          redirect: 'manual',
          headers: { ...headers, host: new URL(SHARED_ORIGIN).host },
        });
      const cookieOf = (response: Response) => response.headers.getSetCookie()[0]!.split(';')[0]!;
      const started = await send('/auth/sign-in');
      const authorized = await fetch(started.headers.get('location')!, { redirect: 'manual' });
      const callback = new URL(authorized.headers.get('location')!);
      const finished = await send(callback.pathname + callback.search, {
        cookie: cookieOf(started),
      });
      expect(finished.status).toBe(303);
      return cookieOf(finished);
    },
    stop: () => provider.stop(true),
  };
}
