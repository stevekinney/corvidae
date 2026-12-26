/**
 * The host's routes for the ChatGPT plan (`chatgpt-plan.ts`, COR-3127):
 *
 * - `GET /host/chatgpt` answers `{ available, reason?, accountUnknown?, pending, signedIn, email?, planUse?,
 *   models: [{ slug, displayName }] }`. On a remote home `available` is false and `reason` is
 *   `"deployment"`.
 * - `POST /host/chatgpt/sign-in` starts a listener on 127.0.0.1 and answers `{ authorizationUrl }`.
 *   The URL can carry an ID token hint and is never logged.
 * - `DELETE /host/chatgpt` signs out and answers `{ revocation, clearedLocally }`. A
 *   `clearedLocally` of false is still a 200: the person is still signed in and signs out again.
 *
 * All three are `administrator-shared` (`host-route-policy.ts`), and a write needs
 * `settings:write` like every other settings route. A start or sign-out on a remote home answers
 * 403 with `reason: "deployment"`, starts no listener and writes nothing. No answer, error or log
 * line holds a token, an authorization code or a verifier.
 *
 * @module chatgpt-routes
 */

import { SecretProviderError } from '@lostgradient/bungalow';
import { ChatgptAccountError, ChatgptSignInError } from '@lostgradient/chatgpt-sign-in';

import {
  ChatgptOlderRecordError,
  ChatgptUnavailableError,
  type ChatgptPlan,
  type ChatgptStatus,
} from './chatgpt-plan.ts';
import { ConnectionRefusedError } from './connection-access.ts';
import { refusal } from './connection-routes.ts';
import { unexpectedJsonRouteFailure } from './json-route-failure.ts';

/** The route that reports the plan and signs out of it. */
const HOST_CHATGPT_ROUTE = '/host/chatgpt';

/** The route that starts a sign-in. */
const HOST_CHATGPT_SIGN_IN_ROUTE = '/host/chatgpt/sign-in';

type Refuse = (request: Request) => Response | undefined;

/** Run `work` and answer with its result, or with the refusal its error stands for. */
async function respond(
  work: () => Promise<unknown>,
  method: string,
  route: string,
  log?: (message: string) => void,
): Promise<Response> {
  try {
    return Response.json(await work(), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    // The connection gate judges a sign-out again as it writes (`connection-access.ts`).
    if (error instanceof ConnectionRefusedError) return refusal(error.code);
    if (error instanceof ChatgptUnavailableError) {
      return Response.json(
        { error: 'locked', reason: error.reason, message: error.message },
        { status: 403 },
      );
    }
    // A package error names its step and holds no token, code or response body.
    if (error instanceof ChatgptSignInError) {
      return Response.json(
        { error: 'failed', code: error.code, message: error.message },
        { status: error.retryable ? 503 : 500 },
      );
    }
    // The account workflow's refusal: its message is fixed by the reason and holds no cause.
    if (error instanceof ChatgptAccountError) {
      return Response.json(
        { error: 'failed', code: error.reason, message: error.message },
        { status: error.retryable ? 503 : 500 },
      );
    }
    // The sign-out itself took: only the removal of an older record is left to try again.
    if (error instanceof ChatgptOlderRecordError) {
      return Response.json(
        { error: 'failed', code: 'older-record', message: error.message },
        { status: 503 },
      );
    }
    if (error instanceof SecretProviderError) {
      return Response.json(
        {
          error: 'failed',
          reason: error.code,
          message: 'The secret provider could not complete the operation.',
        },
        { status: error.code === 'read-only' ? 403 : error.code === 'conflict' ? 409 : 503 },
      );
    }
    // Nothing from the failure is repeated: it may hold a path or a value.
    return unexpectedJsonRouteFailure({
      log,
      method,
      route,
      message: 'The ChatGPT sign-in could not be changed.',
    });
  }
}

/** The routes to merge into the host's `routes`. Each runs the guard first. */
export function chatgptRoutes(
  plan: Pick<ChatgptPlan, 'status' | 'startSignIn' | 'signInPage' | 'cancelSignIn'> & {
    /** Told which request asked, for a host that judges its caller. */
    readonly signOut: (request: Request) => ReturnType<ChatgptPlan['signOut']>;
  },
  refuse: Refuse,
  log?: (message: string) => void,
) {
  return {
    [HOST_CHATGPT_ROUTE]: {
      GET: (request: Request) =>
        refuse(request) ??
        respond((): Promise<ChatgptStatus> => plan.status(), 'GET', HOST_CHATGPT_ROUTE, log),
      DELETE: (request: Request) =>
        refuse(request) ?? respond(() => plan.signOut(request), 'DELETE', HOST_CHATGPT_ROUTE, log),
    },
    [HOST_CHATGPT_SIGN_IN_ROUTE]: {
      GET: (request: Request) =>
        refuse(request) ??
        respond(
          async () => {
            const attempt = new URL(request.url).searchParams.get('attempt');
            return attempt === null ? null : plan.signInPage(attempt);
          },
          'GET',
          HOST_CHATGPT_SIGN_IN_ROUTE,
          log,
        ),
      DELETE: (request: Request) =>
        refuse(request) ??
        respond(
          async () => {
            const attempt = new URL(request.url).searchParams.get('attempt');
            if (attempt !== null) await plan.cancelSignIn(attempt);
            return {};
          },
          'DELETE',
          HOST_CHATGPT_SIGN_IN_ROUTE,
          log,
        ),
      POST: (request: Request) =>
        refuse(request) ??
        respond(() => plan.startSignIn(), 'POST', HOST_CHATGPT_SIGN_IN_ROUTE, log),
    },
  };
}
