/**
 * The Worker host's controller port over HTTP. The host binding decides what every answer means and
 * reads it strictly; this adapter only carries it. Secrets and the one-use code travel in headers
 * and bodies, never in a URL, and nothing the controller says is kept as text.
 */
import type { WorkerController, WorkerCredential } from '@lostgradient/worker-host';

import type { StartDeadline } from './credential-input.ts';

/** How a command reaches another service. */
export type WorkerTransport = (request: Request) => Promise<Response>;

/**
 * The paths, under the controller's origin.
 *
 * @internal Exported so the test controller serves the same ones.
 */
export const controllerPaths = {
  generation: '/worker-pairing/v1/generation',
  observe: '/worker-pairing/v1/observe',
  command: '/worker-pairing/v1/command',
  position: '/worker-pairing/v1/position',
} as const;

/** @internal Exported so the test controller reads the same header. */
export const keyIdentifierHeader = 'x-corvidae-key-id';
/** @internal Exported so the test controller reads the same header. */
export const ownerCodeHeader = 'x-corvidae-owner-code';

/** Why a controller may refuse a command. Any other word is read as `refused`. */
const refusalReasons = [
  'code_expired',
  'code_used',
  'code_unknown',
  'attempt_in_progress',
  'already_paired',
  'refused',
] as const;
export type ControllerRefusal = (typeof refusalReasons)[number];

const requestMilliseconds = 15_000;
const maximumBytes = 64 * 1024;

/** What the commands need to say and the port cannot carry. */
export type ControllerReport = {
  /** Why the last refused command was refused. */
  refusal?: ControllerRefusal;
  /** A `claim` was sent, and whether the controller said it accepted it. */
  claim?: 'sent' | 'accepted' | 'refused';
  /** When the attempt the controller last described stops, in epoch milliseconds. */
  attemptExpiresAt?: number;
  /**
   * How many questions about the home's position the controller answered as one it does not know: it
   * is too old to have the path, or the pairing is no longer active.
   */
  unknownPositions?: number;
};

export type ControllerClientOptions = {
  /** An exact origin the pairing contract accepts. */
  readonly origin: string;
  readonly transport: WorkerTransport;
  readonly startDeadline: StartDeadline;
  /**
   * The owner's one-use code, asked for only when a command an owner authorizes (`start` or
   * `revoke`) is about to be sent. `undefined` sends none.
   */
  readonly ownerCode?: (() => Promise<string | undefined>) | undefined;
  /** The stored attempt is confirmed, so an earlier run may have sent its `claim`. */
  readonly claimMayHaveBeenSent?: boolean | undefined;
};

/** Whether the secret can travel in the proof header. One that cannot is never sent. */
export function isSendableSecret(secret: string): boolean {
  try {
    return new Headers({ authorization: `Bearer ${secret}` }).has('authorization');
  } catch {
    return false;
  }
}

/** A response body as JSON, refusing one too large to be an answer of this protocol. */
async function readAnswer(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > maximumBytes) throw new Error('The answer is too large.');
  return JSON.parse(text) as unknown;
}

function ownValue(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object'
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

export function createControllerClient(options: ControllerClientOptions): {
  readonly controller: WorkerController;
  readonly report: ControllerReport;
} {
  const { origin, transport, ownerCode } = options;
  const report: ControllerReport = {};

  /** One exchange. `undefined` is a 404; a redirect or any other failure throws. */
  async function post(
    path: string,
    body: object,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    const deadline = options.startDeadline(requestMilliseconds);
    try {
      const response = await transport(
        new Request(`${origin}${path}`, {
          method: 'POST',
          // A redirect would send the body, and the code, somewhere the operator did not approve.
          redirect: 'manual',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
          signal: deadline.signal,
        }),
      );
      if (response.status === 404) return undefined;
      if (response.status !== 200) throw new Error(`The controller answered ${response.status}.`);
      return await readAnswer(response);
    } finally {
      deadline.cancel();
    }
  }

  const proofHeaders = (credential: WorkerCredential | undefined): Record<string, string> =>
    credential === undefined
      ? {}
      : {
          authorization: `Bearer ${credential.secret}`,
          [keyIdentifierHeader]: credential.keyId,
        };

  const controller: WorkerController = {
    async readGeneration(destination) {
      // The binding checks the number.
      return ownValue(await post(controllerPaths.generation, destination), 'generation') as number;
    },
    async observe(query, credential) {
      const view = await post(controllerPaths.observe, query, proofHeaders(credential));
      // After a claim, "no such attempt" does not say the claim was not taken. The binding drops an
      // attempt the controller does not know, and keeps it when the read fails.
      if (view === undefined && (options.claimMayHaveBeenSent || report.claim !== undefined))
        throw new Error('The claimed attempt is unknown to the controller.');
      const expiresAt = ownValue(ownValue(view, 'status'), 'expiresAt');
      if (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt))
        report.attemptExpiresAt = expiresAt;
      // The binding reads the view strictly.
      return view as Awaited<ReturnType<WorkerController['observe']>>;
    },
    async send(command, proof) {
      const owner = command.kind === 'start' || command.kind === 'revoke';
      const code = owner ? await ownerCode?.() : undefined;
      if (command.kind === 'claim') report.claim = 'sent';
      const answer = await post(
        controllerPaths.command,
        {
          command,
          ...(proof.replacement === undefined ? {} : { replacement: proof.replacement }),
        },
        {
          ...proofHeaders(proof.credential),
          ...(code === undefined ? {} : { [ownerCodeHeader]: code }),
        },
      );
      const ok = ownValue(answer, 'ok') === true;
      if (command.kind === 'claim') report.claim = ok ? 'accepted' : 'refused';
      if (!ok) {
        const reason = ownValue(answer, 'reason');
        report.refusal = refusalReasons.find((known) => known === reason) ?? 'refused';
      }
      return { ok };
    },
    async position(request, credential) {
      const answer = await post(controllerPaths.position, request, proofHeaders(credential));
      if (answer === undefined) report.unknownPositions = (report.unknownPositions ?? 0) + 1;
      // The binding reads the answer strictly.
      return answer as Awaited<ReturnType<WorkerController['position']>>;
    },
  };

  return { controller, report };
}
