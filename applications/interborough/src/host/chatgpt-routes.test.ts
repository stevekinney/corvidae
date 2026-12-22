/**
 * COR-3127 AC7 and the route half of AC8: the three routes, their authorization, the answer a
 * remote home gets, and that no answer or log line repeats what a failure carried.
 */
import { resolveProviderGenerate } from '@lostgradient/bureau';
import { ChatgptAccountError, ChatgptSignInError } from '@lostgradient/chatgpt-sign-in';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { describe, expect, test } from 'bun:test';

import { chatgptEligibility } from './chatgpt-eligibility.ts';
import {
  CHATGPT_CONNECTION_ID,
  ChatgptOlderRecordError,
  createChatgptPlan,
  type ChatgptPlan,
} from './chatgpt-plan.ts';
import { chatgptRoutes } from './chatgpt-routes.ts';
import { homeCredentialsOver } from './home-credentials.test-support.ts';
import { createCredentialEligibilityStore } from './host-eligibility.ts';
import { authorizeHostRoutes, inventoryHostRoutes } from './host-route-policy.ts';
import { createProviderManager } from './provider-manager.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';

const SIGNED_IN: Awaited<ReturnType<ChatgptPlan['status']>> = {
  available: true,
  pending: false,
  signedIn: true,
  email: 'person@example.test',
  planUse: 'granted',
  models: [{ slug: 'gpt-5', displayName: 'GPT-5' }],
};

type Plan = Pick<ChatgptPlan, 'status' | 'startSignIn' | 'signInPage' | 'cancelSignIn' | 'signOut'>;

function scriptedPlan(overrides: Partial<Plan> = {}): Plan & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    status: async () => {
      calls.push('status');
      return SIGNED_IN;
    },
    startSignIn: async () => {
      calls.push('startSignIn');
      return {
        authorizationUrl: 'https://auth.example.test/authorize?state=s',
        attemptId: 'attempt',
      };
    },
    signInPage: () => null,
    cancelSignIn: async (attemptId) => {
      calls.push(`cancelSignIn:${attemptId}`);
    },
    signOut: async () => {
      calls.push('signOut');
      return { revocation: 'confirmed', clearedLocally: true };
    },
    ...overrides,
  };
}

const allow = () => undefined;

type RouteHandler = (request: Request) => Promise<Response> | Response;
function handlerOf(
  routes: ReturnType<typeof chatgptRoutes>,
  path: string,
  method: string,
): RouteHandler {
  const methods = (routes as unknown as Record<string, Record<string, RouteHandler>>)[path];
  const handler = methods?.[method];
  if (handler === undefined) throw new Error(`no ${method} ${path}`);
  return handler;
}

describe('the routes of the ChatGPT plan', () => {
  test('say that a sign-out left an older record, and to sign out again', async () => {
    const routes = chatgptRoutes(
      scriptedPlan({
        signOut: async () => {
          throw new ChatgptOlderRecordError(new Error('/home/secrets/chatgpt-sign-in-0'));
        },
      }),
      allow,
    );

    const answer = await handlerOf(
      routes,
      '/host/chatgpt',
      'DELETE',
    )(new Request('http://host/', { method: 'DELETE' }));

    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({
      error: 'failed',
      code: 'older-record',
      message: 'You are signed out, but an older copy of the sign-in remains. Sign out again.',
    });
  });

  test('answer the status, the authorization URL and the sign-out result', async () => {
    const plan = scriptedPlan();
    const routes = chatgptRoutes(plan, allow);

    const status = await handlerOf(routes, '/host/chatgpt', 'GET')(new Request('http://host/'));
    const started = await handlerOf(
      routes,
      '/host/chatgpt/sign-in',
      'POST',
    )(new Request('http://host/', { method: 'POST' }));
    const out = await handlerOf(
      routes,
      '/host/chatgpt',
      'DELETE',
    )(new Request('http://host/', { method: 'DELETE' }));

    expect(status.status).toBe(200);
    expect(await status.json()).toEqual(SIGNED_IN);
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual({
      authorizationUrl: 'https://auth.example.test/authorize?state=s',
      attemptId: 'attempt',
    });
    expect(out.status).toBe(200);
    expect(await out.json()).toEqual({ revocation: 'confirmed', clearedLocally: true });
  });

  test('a sign-out that cannot clear locally is a 200 that says so', async () => {
    const routes = chatgptRoutes(
      scriptedPlan({
        signOut: async () => ({ revocation: 'not_confirmed', clearedLocally: false }),
      }),
      allow,
    );

    const answer = await handlerOf(
      routes,
      '/host/chatgpt',
      'DELETE',
    )(new Request('http://host/', { method: 'DELETE' }));

    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ revocation: 'not_confirmed', clearedLocally: false });
  });

  test('the guard answers first and nothing runs behind a refusal', async () => {
    const plan = scriptedPlan();
    const routes = chatgptRoutes(plan, () => new Response('refused', { status: 403 }));

    for (const [path, method] of [
      ['/host/chatgpt', 'GET'],
      ['/host/chatgpt', 'DELETE'],
      ['/host/chatgpt/sign-in', 'POST'],
      ['/host/chatgpt/sign-in', 'DELETE'],
      ['/host/chatgpt/sign-in', 'GET'],
    ] as const) {
      const answer = await handlerOf(routes, path, method)(new Request('http://host/', { method }));
      expect(answer.status).toBe(403);
    }
    expect(plan.calls).toEqual([]);
  });

  test('every route is administrator-shared, and the workspace refuses before the handler runs', async () => {
    const plan = scriptedPlan();
    const routes = chatgptRoutes(plan, allow);
    const inventory = inventoryHostRoutes(routes);
    const classified: string[] = [];
    const refusing = {
      authenticateCredential: () => {
        throw new Error('not called');
      },
      authenticate: () => {
        throw new Error('not called');
      },
      mutation: () => {
        throw new Error('not called');
      },
      authorize: async (_request: Request, classification: string) => {
        classified.push(classification);
        return new Response('not an administrator', { status: 403 });
      },
      release: async (_request: Request, _classification: string, response: Response) => response,
    };
    const guarded = authorizeHostRoutes(routes, refusing, allow);

    expect(inventory.map((entry) => [entry.key, entry.resourceClass])).toEqual([
      ['DELETE /host/chatgpt', 'administrator-shared'],
      ['DELETE /host/chatgpt/sign-in', 'administrator-shared'],
      ['GET /host/chatgpt', 'administrator-shared'],
      ['GET /host/chatgpt/sign-in', 'administrator-shared'],
      ['POST /host/chatgpt/sign-in', 'administrator-shared'],
    ]);
    for (const [path, method] of [
      ['/host/chatgpt', 'GET'],
      ['/host/chatgpt', 'DELETE'],
      ['/host/chatgpt/sign-in', 'POST'],
      ['/host/chatgpt/sign-in', 'DELETE'],
      ['/host/chatgpt/sign-in', 'GET'],
    ] as const) {
      const handler = (guarded[path] as Record<string, RouteHandler>)[method];
      const answer = await handler?.(new Request('http://host/', { method }));
      expect(answer?.status).toBe(403);
    }
    expect(classified).toEqual([
      'administrator-shared',
      'administrator-shared',
      'administrator-shared',
      'administrator-shared',
      'administrator-shared',
    ]);
    expect(plan.calls).toEqual([]);
  });

  test('a failure answers without repeating what it carried, and logs no value', async () => {
    const logged: string[] = [];
    const secret = 'tok-SECRET-0f3a';
    const routes = chatgptRoutes(
      scriptedPlan({
        startSignIn: async () => {
          throw new ChatgptSignInError('store_failed', 'The credential store failed.', true, {
            cause: new Error(`the store said ${secret}`),
          });
        },
        signOut: async () => {
          throw new Error(`unexpected ${secret}`);
        },
      }),
      allow,
      (message) => logged.push(message),
    );

    const typed = await handlerOf(
      routes,
      '/host/chatgpt/sign-in',
      'POST',
    )(new Request('http://host/', { method: 'POST' }));
    const unexpected = await handlerOf(
      routes,
      '/host/chatgpt',
      'DELETE',
    )(new Request('http://host/', { method: 'DELETE' }));

    expect(typed.status).toBe(503);
    const typedText = await typed.text();
    expect(JSON.parse(typedText)).toMatchObject({ error: 'failed', code: 'store_failed' });
    expect(unexpected.status).toBe(500);
    const bodies = [typedText, await unexpected.text()];
    for (const text of [...bodies, ...logged]) expect(text).not.toContain(secret);
  });

  test('answers a refusal of the account workflow with its reason, 503 only when it can be retried', async () => {
    for (const [retryable, status] of [
      [true, 503],
      [false, 500],
    ] as const) {
      const routes = chatgptRoutes(
        scriptedPlan({
          signOut: async () => {
            throw new ChatgptAccountError('store_failed', retryable);
          },
        }),
        allow,
        () => undefined,
      );

      const answer = await handlerOf(
        routes,
        '/host/chatgpt',
        'DELETE',
      )(new Request('http://host/', { method: 'DELETE' }));

      expect(answer.status).toBe(status);
      expect(await answer.json()).toMatchObject({ error: 'failed', code: 'store_failed' });
    }
  });
});

describe('a remote home (AC7)', () => {
  test('reports it unavailable, refuses start and sign-out with 403 and the reason, and writes and loads nothing', async () => {
    const home = memoryHome('remote');
    let listenersStarted = 0;
    const store = homeCredentialsOver(home, { current: await generateEncryptionKey() }).signInStore;
    const plan = createChatgptPlan({
      available: false,
      store,
      eligibility: (binding) =>
        chatgptEligibility(
          {
            environment: undefined,
            localCredentialStorage: false,
            principal: 'host-owner',
            workspace: 'deployment-1',
            deployment: 'deployment-1',
            state: createCredentialEligibilityStore(store),
          },
          binding,
          CHATGPT_CONNECTION_ID,
        ),
      issuerFetch: () => {
        throw new Error('the issuer must not be reached');
      },
      planFetch: () => {
        throw new Error('the plan must not be reached');
      },
      startListener: () => {
        listenersStarted += 1;
        throw new Error('no listener may start');
      },
    });
    const routes = chatgptRoutes(plan, allow);
    const manager = createProviderManager({
      bungalow: home.bungalow,
      warn: () => undefined,
      resolveProviderGenerate,
      hostProviders: () => plan.hostProviders(),
    });
    manager.attach(async () => 1);

    const status = await handlerOf(routes, '/host/chatgpt', 'GET')(new Request('http://host/'));
    const started = await handlerOf(
      routes,
      '/host/chatgpt/sign-in',
      'POST',
    )(new Request('http://host/', { method: 'POST' }));
    const out = await handlerOf(
      routes,
      '/host/chatgpt',
      'DELETE',
    )(new Request('http://host/', { method: 'DELETE' }));
    await plan.refresh();
    await manager.adopt([]);
    await manager.reload();

    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      available: false,
      reason: 'deployment',
      signedIn: false,
      pending: false,
      models: [],
    });
    for (const refused of [started, out]) {
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: 'locked', reason: 'deployment' });
    }
    expect(listenersStarted).toBe(0);
    expect(home.state.configuration).toBeUndefined();
    expect(home.state.versions.size).toBe(0);
    expect(home.state.secretWrites).toBe(0);
    expect(manager.current().providers.map((provider) => provider.name)).not.toContain('chatgpt');
    expect(manager.current().rows).toEqual([]);
  });
});

describe('both hosted modes under the eligibility policy (COR-3221 AC1)', () => {
  // The policy alone decides here: the home claims it can store a credential, so only the host's
  // confirmed environment stands between the person and the local flow.
  for (const environment of ['customer-worker', 'saas'] as const) {
    test(`${environment}: 403 with reason deployment, no listener, no account detail, no secret written`, async () => {
      const home = memoryHome('remote');
      const store = homeCredentialsOver(home, {
        current: await generateEncryptionKey(),
      }).signInStore;
      let listenersStarted = 0;
      const plan = createChatgptPlan({
        available: true,
        store,
        eligibility: (binding) =>
          chatgptEligibility(
            {
              environment,
              localCredentialStorage: true,
              principal: 'host-owner',
              workspace: 'deployment-1',
              deployment: 'deployment-1',
              state: createCredentialEligibilityStore(store),
            },
            binding,
            CHATGPT_CONNECTION_ID,
          ),
        issuerFetch: () => {
          throw new Error('the issuer must not be reached');
        },
        startListener: () => {
          listenersStarted += 1;
          throw new Error('no listener may start');
        },
      });
      const routes = chatgptRoutes(plan, allow);
      // A browser that says it is local, in every place a request can say so.
      const claim = (method: string) =>
        new Request('http://127.0.0.1/host/chatgpt?mode=local&environment=user-installation', {
          method,
          headers: { 'x-interborough-mode': 'local', origin: 'http://localhost' },
        });

      const status = await handlerOf(routes, '/host/chatgpt', 'GET')(claim('GET'));
      const started = await handlerOf(routes, '/host/chatgpt/sign-in', 'POST')(claim('POST'));
      const out = await handlerOf(routes, '/host/chatgpt', 'DELETE')(claim('DELETE'));
      await plan.refresh();

      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({
        available: false,
        reason: 'deployment',
        pending: false,
        signedIn: false,
        models: [],
      });
      for (const refused of [started, out]) {
        expect(refused.status).toBe(403);
        const body = await refused.text();
        expect(JSON.parse(body)).toMatchObject({ error: 'locked', reason: 'deployment' });
        expect(body).not.toContain('account-1');
      }
      expect(plan.hostProviders()).toEqual([]);
      expect(listenersStarted).toBe(0);
      expect(home.state.secretWrites).toBe(0);
      expect(home.state.versions.size).toBe(0);
    });
  }
});
