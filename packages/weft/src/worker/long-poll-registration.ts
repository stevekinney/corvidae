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

/** The session a server's answer grants, or why the answer is not an acceptance. */
function readAnswer(response: Response, body: unknown): WorkerSession | string {
  const answer = (body ?? {}) as { sessionId?: unknown; sessionToken?: unknown; error?: unknown };
  if (!response.ok) {
    const detail = typeof answer.error === 'string' ? ` ${answer.error}` : '';
    return `HTTP ${String(response.status)}${detail}`;
  }
  const { sessionId, sessionToken } = answer;
  if (!isNonEmptyString(sessionId) || !isNonEmptyString(sessionToken)) {
    return 'the server answered without a session';
  }
  return { sessionId, sessionToken };
}

/** Ask for a worker session, resolving with it or with why there is none. It never rejects. */
export async function requestWorkerSession(
  url: string,
  options: LongPollWorkerOptions,
  signal: AbortSignal,
): Promise<WorkerSession | string> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionRegistrationBody(options)),
      signal,
    });
    return readAnswer(response, await response.json().catch(() => null));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
