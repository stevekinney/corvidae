/**
 * A fake issuer, a fake provider and a browser for the connection commands. No test reaches a real
 * account: `fetch` is the only way out, and it answers from memory.
 */
import { readFileSync } from 'node:fs';

import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';

export type ProviderAnswer = (credential: string) => Response | Promise<Response>;

export type WorldOptions = { readonly now?: () => number };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** The model list each kind of credential is offered. */
export const offeredModels: ProviderAnswer = (credential) =>
  credential.startsWith('access-token-')
    ? json(200, {
        models: [{ slug: 'plan-model', display_name: 'Plan model', visibility: 'list' }],
      })
    : json(200, { data: [{ id: 'key-model' }] });

export const quotaExhausted: ProviderAnswer = () =>
  json(429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } });

export const unauthorized: ProviderAnswer = () => json(401, { error: { code: 'unauthorized' } });

/** The address the redirect page at `path` sends a browser to. */
export function authorizationUrlIn(path: string): URL {
  const address = /url=([^"]*)"/.exec(readFileSync(path, 'utf8'))![1]!;
  return new URL(
    address.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&amp;', '&'),
  );
}

export async function createProviderWorld(options: WorldOptions = {}) {
  const issuer = await createFakeIssuer({ now: options.now ?? Date.now });
  /** The credential of every call that reached the provider, in order. */
  const providerCalls: string[] = [];
  const provider = { answer: offeredModels };
  /** Every authorization address a browser was sent to. */
  const authorizations: URL[] = [];
  const browser = { subject: 'SYNTHETIC-SUBJECT-ALPHA' };

  async function fetchImplementation(input: string, init?: RequestInit): Promise<Response> {
    if (input.startsWith('https://auth.openai.com/')) return issuer.fetch(input, init);
    if (input !== 'https://api.openai.com/v1/models') return new Response('', { status: 404 });
    const credential =
      new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    providerCalls.push(credential);
    return provider.answer(credential);
  }

  /** The callback the browser would be redirected to after the person approves. */
  function approve(page: string, answer: Record<string, string> = {}): string {
    const address = authorizationUrlIn(page);
    authorizations.push(address);
    const query = issuer.authorize(address, { subject: browser.subject });
    for (const [name, value] of Object.entries(answer)) query.set(name, value);
    return `${address.searchParams.get('redirect_uri')}?${query}`;
  }

  return {
    issuer,
    provider,
    providerCalls,
    authorizations,
    browser,
    fetch: fetchImplementation,
    approve,
    /** A person who approves at once. */
    async openPage(page: string): Promise<void> {
      await fetch(approve(page));
    },
  };
}

export type ProviderWorld = Awaited<ReturnType<typeof createProviderWorld>>;

/** Every value that must never appear in output or in a record that is not sealed. */
export function secretsOf(world: ProviderWorld): string[] {
  const fromAddresses = world.authorizations.flatMap((address) =>
    ['state', 'nonce', 'id_token_hint']
      .map((name) => address.searchParams.get(name))
      .filter((value) => value !== null),
  );
  const fromForms = world.issuer.requests.flatMap(({ form }) =>
    ['code', 'code_verifier'].map((name) => form.get(name)).filter((value) => value !== null),
  );
  return [
    ...world.issuer.issuedTokens,
    ...fromAddresses,
    ...fromForms,
    world.browser.subject,
    `${world.browser.subject}@example.test`,
  ];
}
