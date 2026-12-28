import { type Principal } from '@lostgradient/backchannel';
import { readRestJsonBody, type RestBodyReadOptions } from '@lostgradient/backchannel/internals';

import type { ServeOptions } from '../index.ts';
import { refuseTaskQueue } from '../task-queue-authorization.ts';

export async function parseTaskResultBody(
  request: Request,
  options?: RestBodyReadOptions,
): Promise<Record<string, unknown> | null | Response> {
  try {
    return (await readRestJsonBody(request, options)) as Record<string, unknown>;
  } catch (error) {
    if (isPayloadTooLargeFault(error)) {
      return Response.json({ error: error.message }, { status: 413 });
    }
    return null;
  }
}

/**
 * The body of a heartbeat or a result, once `authorizeTaskQueue` admits its caller to the queue. The
 * check needs the body's own `workerId`, and comes before anything reads the task the body names.
 */
export async function readAuthorizedTaskBody(
  options: ServeOptions,
  request: Request,
  principal: Principal | undefined,
  queue: string,
): Promise<Record<string, unknown> | Response> {
  const body = await parseTaskResultBody(
    request,
    options.maxRequestBodyBytes !== undefined ? { maxBodyBytes: options.maxRequestBodyBytes } : {},
  );
  if (body instanceof Response) return body;
  if (body === null) return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  const workerId = body['workerId'];
  return refuseTaskQueue(options, { principal, queue, workerId, transport: 'long-poll' }) ?? body;
}

function isPayloadTooLargeFault(value: unknown): value is { message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['code'] === 'PayloadTooLarge' &&
    typeof (value as Record<string, unknown>)['message'] === 'string'
  );
}
