/** A browser sign-in through a GitHub that runs in the test's own memory. */
import { MemoryStorage } from '@lostgradient/storage';
import { expect } from 'bun:test';
import * as client from 'openid-client';

import { createBrowserSignIn, type BrowserSignInOptions } from '../browser-sign-in.ts';
import { github } from '../providers.ts';

export const githubOrigin = 'https://app.test';
export const accessToken = 'gho_upstream_access_token';

export type GithubFault = {
  tokenStatus?: number;
  tokenBody?: unknown;
  userStatus?: number;
  userBody?: unknown;
  scope?: string | null;
  emails?: () => Response | Promise<Response>;
};

export function githubSetup(
  options: {
    fault?: GithubFault;
    onRefused?: (request: Request, reason: 'account' | 'membership') => Response;
    email?: boolean;
    resolveAccount?: BrowserSignInOptions['resolveAccount'];
    resolveMembership?: (identity: {
      subjectId: string;
      workspaceId: string;
    }) => Promise<{ workspaceId: string } | null>;
  } = {},
) {
  const fault: GithubFault = options.fault ?? {};
  const calls: {
    url: string;
    method: string;
    redirect: string;
    headers: Record<string, string>;
    body: string;
  }[] = [];
  const codes = new Map<string, string>();
  const githubFetch: client.CustomFetch = async (url, init) => {
    const body =
      typeof init.body === 'string'
        ? init.body
        : init.body instanceof URLSearchParams
          ? init.body.toString()
          : '';
    calls.push({
      url,
      method: init.method,
      redirect: init.redirect,
      headers: Object.fromEntries(new Headers(init.headers as HeadersInit).entries()),
      body,
    });
    if (url === 'https://github.com/login/oauth/access_token') {
      const form = new URLSearchParams(body);
      const challenge = codes.get(form.get('code') ?? '');
      const digestOfVerifier = await client.calculatePKCECodeChallenge(
        form.get('code_verifier') ?? '',
      );
      if (fault.tokenBody !== undefined)
        return Response.json(fault.tokenBody, { status: fault.tokenStatus ?? 200 });
      if (challenge !== digestOfVerifier)
        return Response.json({ error: 'bad_verification_code' }, { status: 200 });
      return Response.json({
        access_token: accessToken,
        token_type: 'bearer',
        ...(fault.scope === null ? {} : { scope: fault.scope ?? '' }),
      });
    }
    if (url === 'https://api.github.com/user') {
      if (fault.userStatus !== undefined && fault.userStatus >= 300)
        return Response.json({ message: 'nope' }, { status: fault.userStatus });
      return Response.json('userBody' in fault ? fault.userBody : { id: 4242, login: 'octocat' });
    }
    if (url.startsWith('https://api.github.com/user/emails') && fault.emails) return fault.emails();
    return new Response('Not Found', { status: 404 });
  };
  const storage = new MemoryStorage();
  const service = createBrowserSignIn({
    publicOrigin: githubOrigin,
    storage,
    workspaceId: 'workspace',
    cookieName: 'session',
    provider: github({
      clientId: 'github-client',
      clientSecret: 'github-secret',
      ...(options.email === undefined ? {} : { email: options.email }),
      fetch: githubFetch,
    }),
    resolveAccount: options.resolveAccount ?? (async ({ subject }) => `account-${subject}`),
    resolveMembership: options.resolveMembership ?? (async ({ workspaceId }) => ({ workspaceId })),
    ...(options.onRefused ? { onRefused: options.onRefused } : {}),
  });
  const start = async () => {
    const response = await service.fetch(
      new Request(`${githubOrigin}/auth/sign-in?returnTo=/next`),
    );
    const authorization = new URL(response.headers.get('location')!);
    const state = authorization.searchParams.get('state')!;
    codes.set(`code-${state}`, authorization.searchParams.get('code_challenge')!);
    return {
      response,
      authorization,
      state,
      code: `code-${state}`,
      cookie: response.headers.getSetCookie()[0]!.split(';')[0]!,
    };
  };
  const finish = (
    attempt: Awaited<ReturnType<typeof start>>,
    overrides: { state?: string; cookie?: string | null; path?: string; iss?: string } = {},
  ) => {
    const cookieHeader = overrides.cookie === undefined ? attempt.cookie : overrides.cookie;
    const issuer = overrides.iss === undefined ? '' : `&iss=${encodeURIComponent(overrides.iss)}`;
    return service.fetch(
      new Request(
        `${githubOrigin}${overrides.path ?? '/auth/callback'}?code=${attempt.code}&state=${overrides.state ?? attempt.state}${issuer}`,
        { headers: cookieHeader === null ? {} : { cookie: cookieHeader } },
      ),
    );
  };
  const sessionKeys = async () => {
    const keys: string[] = [];
    for await (const [key] of storage.scan('browser-sign-in:session:session:')) keys.push(key);
    return keys;
  };
  return { service, storage, calls, start, finish, sessionKeys, codes };
}

export const rejected = async (response: Response) => {
  expect(response.status).toBe(400);
  expect(await response.text()).toBe('Invalid sign-in');
  return response.headers.getSetCookie();
};
