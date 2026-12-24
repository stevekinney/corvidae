// ---------------------------------------------------------------------------
// The long-poll registration request and what counts as an acceptance
// ---------------------------------------------------------------------------

import type { LongPollWorkerOptions } from './long-poll-options.ts';
import { buildWorkerManifest } from './options.ts';

type WorkerSession = { sessionId: string; sessionToken: string };

function sessionRegistrationBody(options: LongPollWorkerOptions): Record<string, unknown> {
  return {
    manifest: buildWorkerManifest({
      serverUrl: options.serverUrl,
      workflows: options.workflows,
      deploymentName: options.deploymentName,
      buildId: options.buildId,
      ...(options.artifactDigest !== undefined ? { artifactDigest: options.artifactDigest } : {}),
      ...(options.manifest !== undefined ? { manifest: options.manifest } : {}),
      ...(options.runtimeName !== undefined ? { runtimeName: options.runtimeName } : {}),
      ...(options.runtimeVersion !== undefined ? { runtimeVersion: options.runtimeVersion } : {}),
      ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
      ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}),
    }),
    concurrency: options.concurrency,
    queue: options.queue,
    ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Why there is no session. A permanent refusal answers the same however often it is asked. */
type Refusal = { refusal: string; permanent: boolean };

/** A bad request, a refused credential, and a deployment the server holds differently. */
const PERMANENT_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 409]);

/** The session a server's answer grants, or why the answer is not an acceptance. */
function readAnswer(response: Response, body: unknown): WorkerSession | Refusal {
  const answer = (body ?? {}) as { sessionId?: unknown; sessionToken?: unknown; error?: unknown };
  if (!response.ok) {
    const detail = typeof answer.error === 'string' ? ` ${answer.error}` : '';
    return {
      refusal: `HTTP ${String(response.status)}${detail}`,
      permanent: PERMANENT_STATUSES.has(response.status),
    };
  }
  const { sessionId, sessionToken } = answer;
  if (!isNonEmptyString(sessionId) || !isNonEmptyString(sessionToken)) {
    return { refusal: 'the server answered without a session', permanent: false };
  }
  return { sessionId, sessionToken };
}

/**
 * Build the request, or say what cannot be built. The runtime's own errors quote the header or URL
 * they reject, so none of their text is repeated: either can carry a credential.
 */
function buildRequest(url: string, options: LongPollWorkerOptions): RequestInit | Refusal {
  let body: string;
  try {
    body = JSON.stringify(sessionRegistrationBody(options));
  } catch (error) {
    return { refusal: error instanceof Error ? error.message : String(error), permanent: true };
  }
  let headers: Headers;
  try {
    headers = new Headers({ ...options.headers, 'Content-Type': 'application/json' });
  } catch {
    return { refusal: 'a header name or value is not valid', permanent: true };
  }
  if (!URL.canParse(url)) return { refusal: 'serverUrl is not a valid URL', permanent: true };
  return { method: 'POST', headers, body };
}

/** The error's code or name, which say what went wrong without quoting the request. */
function describeFailure(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return `the request to the server failed (${String(typeof code === 'string' ? code : name)})`;
}

/** Ask for a worker session, resolving with it or with why there is none. It never rejects. */
export async function requestWorkerSession(
  url: string,
  options: LongPollWorkerOptions,
  signal: AbortSignal,
): Promise<WorkerSession | Refusal> {
  const request = buildRequest(url, options);
  if ('refusal' in request) return request;
  try {
    const response = await fetch(url, { ...request, signal });
    return readAnswer(response, await response.json().catch(() => null));
  } catch (error) {
    return { refusal: describeFailure(error), permanent: false };
  }
}
