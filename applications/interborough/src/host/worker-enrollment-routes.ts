/**
 * The four machine paths a Worker calls (COR-3247, COR-3663), as `personal-worker`'s controller client speaks
 * them. No workspace credential is read here: the listener's loopback guard admits the request
 * (`host-route-policy.ts`), and then a one-use code or the record's own key is the authority.
 *
 * A temporary condition is 503 and never `refused`, which would make the client drop its attempt.
 * Nothing a caller sent is repeated back.
 *
 * @module worker-enrollment-routes
 */

import {
  parseWorkerPairingCommand,
  parseWorkerPairingCommandText,
  WorkerPositionRequestSchema,
  type WorkerPairingCommand,
} from '@lostgradient/backchannel/worker-contracts';
import { z } from 'zod';

import { installationOfQueue, personalQueue } from '~/src/lib/personal-queue.ts';
import { workerSocketRelayData, type WebSocketRelayData } from './engine-proxy.ts';
import type { Destination, MachineKey, WorkerEnrollment } from './worker-enrollment.ts';
import type { WorkerPresence } from './worker-presence.ts';

const MAXIMUM_BODY_BYTES = 16 * 1024;
const MAXIMUM_CODE_LENGTH = 512;

const identifier = z.uuid();
/** What a key secret may be: one a `Bearer` header can carry afterwards. */
const KEY_SECRET = /^\S{1,4096}$/;
const destinationShape = {
  origin: z.string().max(255),
  scopeId: identifier,
  installationId: identifier,
};
const generationBody = z.strictObject(destinationShape);
const observeBody = z.strictObject({ ...destinationShape, attemptId: identifier });
const commandBody = z.strictObject({
  command: z.unknown(),
  replacement: z
    .strictObject({ keyId: identifier, secret: z.string().regex(KEY_SECRET) })
    .optional(),
});

const headers = { 'cache-control': 'no-store' };
const empty = (status: number): Response => new Response(null, { status, headers });
const answer = (body: unknown): Response => Response.json(body, { headers });
const malformed = (): Response => empty(400);

async function boundedText(request: Request): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAXIMUM_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** The body as `schema` reads it, refusing one that repeats a key. */
async function parsedBody<Value>(
  request: Request,
  schema: z.ZodType<Value>,
): Promise<Value | undefined> {
  const text = await boundedText(request);
  if (text === undefined) return undefined;
  // The contract's text parser is where duplicate keys are found; its schema is not these bodies'.
  const scanned = parseWorkerPairingCommandText(text);
  if (
    !scanned.ok &&
    scanned.issues.some(({ code }) => code === 'duplicate_key' || code === 'malformed_json')
  )
    return undefined;
  const parsed = schema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : undefined;
}

/** Whether the contract would accept this destination at all. */
function contractual({ origin, scopeId, installationId }: Destination): boolean {
  return parseWorkerPairingCommand({
    version: 1,
    origin,
    scopeId,
    installationId,
    kind: 'revoke',
    generation: 1,
  }).ok;
}

/** The body names the origin the request was admitted on. */
const reachedAs = (request: Request, origin: string): boolean =>
  origin === `http://${request.headers.get('host')}`;

function machineKey(request: Request): MachineKey | undefined {
  const secret = /^Bearer (.*)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  const keyId = identifier.safeParse(request.headers.get('x-corvidae-key-id'));
  return secret === undefined || !KEY_SECRET.test(secret) || !keyId.success
    ? undefined
    : { keyId: keyId.data, secret };
}

/** The path of a Worker's stream, by either of the engine's prefixes. */
const WORKER_STREAM = /^(?:\/api)?\/v1\/tasks\/([^/]+)\/stream$/;

type Upgrader = {
  upgrade(request: Request, options: { data: WebSocketRelayData }): boolean;
};

/**
 * A paired Worker's own socket (COR-3273). `undefined` from the outer call is a request for something
 * else, which the engine relay answers. Every refusal is the same one, so none says which check
 * failed; the Worker keeps trying, which is how one refused while the directory was away gets in.
 */
export function workerConnection(
  enrollment: Pick<WorkerEnrollment, 'connecting'>,
  presence: Pick<WorkerPresence, 'attempt'>,
) {
  const connect = async (
    request: Request,
    installationId: string,
    listener: Upgrader,
    upstream: string,
  ): Promise<Response | undefined> => {
    const { admit, watch } = presence.attempt(installationId);
    try {
      const key = machineKey(request);
      const origin = `http://${request.headers.get('host')}`;
      const admission =
        key === undefined ? undefined : await enrollment.connecting(installationId, origin, key);
      const relayKey = admission === undefined ? undefined : admit(admission);
      if (relayKey !== undefined) {
        const data = workerSocketRelayData(
          upstream,
          personalQueue(installationId),
          relayKey,
          watch,
        );
        if (listener.upgrade(request, { data })) return undefined;
      }
    } catch {
      // Storage or the directory did not answer.
    }
    watch.closed();
    return new Response('This Worker cannot connect.', { status: 403, headers });
  };

  return (
    request: Request,
    listener: Upgrader,
    upstream: string,
  ): Promise<Response | undefined> | undefined => {
    const queue = WORKER_STREAM.exec(new URL(request.url).pathname)?.[1];
    const installationId = queue === undefined ? undefined : installationOfQueue(queue);
    return installationId === undefined
      ? undefined
      : connect(request, installationId, listener, upstream);
  };
}

/** The four routes over `enrollment`, keyed as `Bun.serve` takes them. */
export function workerEnrollmentRoutes(enrollment: WorkerEnrollment) {
  const route = (handle: (request: Request) => Promise<Response>) => ({
    POST: async (request: Request): Promise<Response> => {
      try {
        return await handle(request);
      } catch {
        return empty(503);
      }
    },
  });

  async function generation(request: Request): Promise<Response> {
    const sent = await parsedBody(request, generationBody);
    if (sent === undefined || !contractual(sent)) return malformed();
    if (!reachedAs(request, sent.origin)) return answer({ generation: 0 });
    return answer({ generation: await enrollment.storedGeneration(sent) });
  }

  async function observe(request: Request): Promise<Response> {
    const sent = await parsedBody(request, observeBody);
    const key = machineKey(request);
    if (sent === undefined || key === undefined || !contractual(sent)) return malformed();
    if (!reachedAs(request, sent.origin)) return empty(404);
    const { attemptId, ...destination } = sent;
    const view = await enrollment.observe(destination, attemptId, key);
    return view === undefined ? empty(404) : answer(view);
  }

  async function position(request: Request): Promise<Response> {
    const sent = await parsedBody(request, WorkerPositionRequestSchema);
    const key = machineKey(request);
    if (sent === undefined || key === undefined || !contractual(sent)) return malformed();
    if (!reachedAs(request, sent.origin)) return empty(404);
    const { origin, scopeId, installationId, attemptId, mode, ...presented } = sent;
    const destination = { origin, scopeId, installationId };
    const judged = await enrollment.position(destination, attemptId, key, presented, mode);
    return judged === undefined ? empty(404) : answer(judged);
  }

  async function exchange(
    request: Request,
    command: Exclude<WorkerPairingCommand, { kind: 'revoke' | 'confirm' }>,
    replacement: MachineKey | undefined,
  ): Promise<Response> {
    const key = machineKey(request);
    if (key === undefined) return malformed();
    const code =
      command.kind === 'start'
        ? (request.headers.get('x-corvidae-owner-code') ?? undefined) || undefined
        : undefined;
    if (code !== undefined && (code.length > MAXIMUM_CODE_LENGTH || /\s/.test(code)))
      return malformed();
    if (!reachedAs(request, command.origin)) return answer({ ok: false, reason: 'refused' });
    return answer(
      command.kind === 'start'
        ? await enrollment.start(command, code, key)
        : await enrollment.exchange(command, key, replacement),
    );
  }

  async function commanded(request: Request): Promise<Response> {
    const sent = await parsedBody(request, commandBody);
    if (sent === undefined) return malformed();
    const parsed = parseWorkerPairingCommand(sent.command);
    if (!parsed.ok) return malformed();
    const { value } = parsed;
    if ((value.kind === 'rotate') !== (sent.replacement !== undefined)) return malformed();
    // Only an owner confirms or revokes, and no machine is one.
    if (value.kind === 'revoke' || value.kind === 'confirm')
      return answer({ ok: false, reason: 'refused' });
    return exchange(request, value, sent.replacement);
  }

  return {
    '/worker-pairing/v1/generation': route(generation),
    '/worker-pairing/v1/observe': route(observe),
    '/worker-pairing/v1/command': route(commanded),
    '/worker-pairing/v1/position': route(position),
  };
}
