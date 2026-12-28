/**
 * A ChatGPT plan for a Codex chat host to sign in to: a fake issuer, and a fake of the plan's
 * endpoint, which lists one model and answers a chat however the caller says.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

import type { CodexChatPlan } from './codex-chat-host.ts';

/** What the host at `url` says of its ChatGPT sign-in. */
export async function planStatus(url: URL) {
  const status = await fetch(new URL('/host/chatgpt', url));
  return (await status.json()) as { signedIn: boolean; attempt?: { outcome: string } };
}

/** Starts the fake plan. `respond` answers each request for a reply; left out, each is refused. */
export async function startFakePlan(
  respond: () => Response = () => new Response('Not found', { status: 404 }),
): Promise<{ readonly plan: CodexChatPlan; close(): Promise<void> }> {
  const endpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) =>
      new URL(request.url).pathname.endsWith('/models')
        ? Response.json({
            models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
          })
        : respond(),
  });
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  async function signIn(url: URL): Promise<void> {
    const started = await fetch(new URL('/host/chatgpt/sign-in', url), { method: 'POST' });
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const authorization = new URL(authorizationUrl);
    const redirect = new URL(authorization.searchParams.get('redirect_uri') ?? '');
    const query = issuer.authorize(authorization);
    await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    // Completed, not only signed in: by then the host has applied the change.
    await waitUntil(
      async () => {
        const status = await planStatus(url);
        return status.signedIn && status.attempt?.outcome === 'completed';
      },
      { message: 'the plan sign-in' },
    );
  }
  return {
    plan: {
      options: {
        issuerFetch: issuer.fetch,
        planBaseURL: `http://127.0.0.1:${endpoint.port}/v1`,
        now: () => Date.now(),
        wait: () => Promise.resolve(),
      },
      signIn,
    },
    close: () => endpoint.stop(true),
  };
}
