/**
 * `pair`, `pairing status` and `unpair`: the operator's side of `@lostgradient/worker-host`, which
 * owns enrollment, the stored binding and its removal. This module supplies the binding's ports,
 * reads the one-use code and asks for confirmation, and says what happened.
 */
import { closeSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { parseWorkerPairingCommand } from '@lostgradient/backchannel/worker-contracts';
import type { Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import {
  createWorkerBinding,
  decodeEnrollmentRecord,
  ENROLLMENT_STORAGE_KEY,
  type EnrollmentRecord,
  type WorkerBindingCode,
  type WorkerCredential,
  type WorkerEnrollmentConfirmation,
} from '@lostgradient/worker-host';

import type { ParsedArguments } from './arguments.ts';
import {
  createControllerClient,
  type ControllerRefusal,
  type ControllerReport,
  type WorkerTransport,
} from './controller-client.ts';
import { InputFailure, type CredentialInput, type StartDeadline } from './credential-input.ts';
import { CommandFailure, errorCode, exitCodes, type ExitCode } from './failure.ts';
import { createSecretStore, removeStagedSecrets } from './secret-store.ts';

const enrollmentDatabaseName = 'enrollment.sqlite';
const defaultTimeoutSeconds = 120;
const maximumTimeoutSeconds = 600;

export type PairingPorts = {
  readonly transport: WorkerTransport;
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  readonly writeOutput: (text: string) => void;
  readonly writeError: (text: string) => void;
  /** Opens the durable storage the binding lives in. For tests. */
  readonly openStorage?: (path: string) => Storage & Disposable;
  /** Makes a machine credential. For tests. */
  readonly createCredential?: () => Promise<WorkerCredential>;
  /** Epoch milliseconds, which an attempt's expiry is judged by. For tests. */
  readonly now?: () => number;
};

/**
 * `pairing status --json`. `version` is the format of this object.
 *
 * @internal Exported so tests take the shape from here.
 */
export type PairingStatusReport = {
  readonly version: 1;
  readonly state: EnrollmentRecord['binding']['state'];
  readonly generation: number;
  readonly installationId?: string;
  readonly origin?: string;
  readonly scopeId?: string;
  readonly principalId?: string;
  /** What the last unpair learned from the controller. */
  readonly remoteRevocation?: 'confirmed' | 'unconfirmed';
};

/**
 * `unpair --json`. `version` is the format of this object.
 *
 * @internal Exported so tests take the shape from here.
 */
export type UnpairReport = {
  readonly version: 1;
  readonly local: 'removed' | 'not_bound';
  readonly remoteRevocation: 'confirmed' | 'unconfirmed' | 'not_applicable';
  readonly secrets: 'removed' | 'retained';
};

function refuse(message: string): CommandFailure {
  return new CommandFailure(message);
}

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

/**
 * Checks the origin and scope by the pairing contract's own rule, before anything is read or
 * written. Neither is repeated back: an origin can carry credentials.
 */
function destinationFrom(parsed: ParsedArguments): { origin: string; scopeId: string } {
  const { origin, scope } = parsed;
  if (origin === undefined) throw usage('pair needs --origin <origin>.');
  if (scope === undefined) throw usage('pair needs --scope <scope-id>.');
  const probeIdentifier = '00000000-0000-4000-8000-000000000000';
  const accepts = (candidateOrigin: string, scopeId: string) =>
    parseWorkerPairingCommand({
      version: 1,
      kind: 'start',
      origin: candidateOrigin,
      scopeId,
      installationId: probeIdentifier,
      attemptId: probeIdentifier,
      previousGeneration: 0,
    }).ok;
  if (!accepts(origin, probeIdentifier))
    throw usage(
      '--origin must be an exact origin, such as https://control.example.com: HTTPS (HTTP only for localhost, 127.0.0.1 and [::1]), with no credentials, path, query or trailing slash.',
    );
  if (!accepts(origin, scope)) throw usage('--scope must be a scope identifier (a UUID).');
  return { origin, scopeId: scope };
}

function timeoutSeconds(parsed: ParsedArguments): number {
  if (parsed.timeout === undefined) return defaultTimeoutSeconds;
  const seconds = /^\d{1,3}$/.test(parsed.timeout) ? Number(parsed.timeout) : 0;
  if (seconds < 1 || seconds > maximumTimeoutSeconds)
    throw usage(`--timeout needs a whole number of seconds from 1 to ${maximumTimeoutSeconds}.`);
  return seconds;
}

/** Where the code comes from without a terminal, or `undefined` for the prompt. */
function protectedSource(parsed: ParsedArguments): 'stdin' | number | undefined {
  if (parsed.codeStdin) return 'stdin';
  if (parsed.codeDescriptor === undefined) return undefined;
  const descriptor = /^\d{1,4}$/.test(parsed.codeDescriptor) ? Number(parsed.codeDescriptor) : 0;
  if (descriptor < 3) throw usage('--code-fd needs an inherited file descriptor, 3 or higher.');
  return descriptor;
}

/** Runs one read under the deadline. */
async function withinDeadline<Value>(
  ports: PairingPorts,
  seconds: number,
  read: (signal: AbortSignal) => Promise<Value>,
): Promise<Value> {
  const deadline = ports.startDeadline(seconds * 1000);
  try {
    return await read(deadline.signal);
  } finally {
    deadline.cancel();
  }
}

function inputFailureText(reason: InputFailure['reason'], seconds: number): string {
  if (reason === 'timed_out') return `nothing arrived within ${seconds} seconds`;
  if (reason === 'interrupted') return 'it was interrupted';
  if (reason === 'too_long') return 'the input is too long';
  return 'the input could not be read, or is a terminal that would show it';
}

/**
 * The one-use code, or `''` when the operator entered none. It is never repeated back.
 * `consequence` says what a failed read leaves behind.
 */
async function readCode(
  ports: PairingPorts,
  source: 'stdin' | number | undefined,
  prompt: string,
  seconds: number,
  consequence: string,
): Promise<string> {
  let text: string;
  try {
    text = await withinDeadline(ports, seconds, (signal) =>
      source === undefined
        ? ports.input.readTerminal(prompt, false, signal)
        : ports.input.readProtected(source, signal),
    );
  } catch (error) {
    if (!(error instanceof InputFailure)) throw error;
    throw refuse(`No code was read: ${inputFailureText(error.reason, seconds)}. ${consequence}`);
  }
  const code = text.trim();
  // The code travels in a header, where any other character would fail with the code in the error.
  if (code !== '' && !/^[!-~]{1,512}$/.test(code))
    throw refuse('That is not a code: it has spaces or characters a code never has.');
  return code;
}

function databaseExists(path: string): boolean {
  try {
    if (lstatSync(path).isFile()) return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
  throw refuse(`${path} is not a regular file.`);
}

function openDatabase(path: string): Storage & Disposable {
  // Created first with the owner's mode, which SQLite's companion files then copy.
  if (!databaseExists(path)) closeSync(openSync(path, 'a', 0o600));
  return new BunSQLiteStorage(path);
}

/** An empty file holds no record, and opening it would write a database into it. */
function isEmptyDatabase(path: string): boolean {
  return databaseExists(path) && lstatSync(path).size === 0;
}

/** The stored record, read without changing it and without creating the database. */
async function readEnrollment(
  home: string,
  ports: PairingPorts,
): Promise<EnrollmentRecord | undefined> {
  const path = join(home, enrollmentDatabaseName);
  if (!databaseExists(path) || isEmptyDatabase(path)) return undefined;
  using storage = (ports.openStorage ?? openDatabase)(path);
  const bytes = await storage.get(ENROLLMENT_STORAGE_KEY);
  if (bytes === null) return undefined;
  const decoded = decodeEnrollmentRecord(bytes);
  if (decoded.ok) return decoded.record;
  throw refuse(
    decoded.code === 'unsupported_version'
      ? `${path} was written by a newer version of corvidae-worker. It was left as it is.`
      : `${path} holds an enrollment record that is not valid. It was left as it is.`,
  );
}

function newCredential(): Promise<WorkerCredential> {
  return Promise.resolve({
    keyId: crypto.randomUUID(),
    secret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
  });
}

/** Runs one operation of the host binding over this home's storage and secrets. */
async function withBinding<Value>(
  home: string,
  ports: PairingPorts,
  controlPlane: { origin: string; scopeId: string },
  ownerCode: () => Promise<string | undefined>,
  work: (
    binding: ReturnType<typeof createWorkerBinding>,
    report: ControllerReport,
  ) => Promise<Value>,
  claimMayHaveBeenSent?: boolean,
): Promise<Value> {
  using storage = (ports.openStorage ?? openDatabase)(join(home, enrollmentDatabaseName));
  const { controller, report } = createControllerClient({
    origin: controlPlane.origin,
    transport: ports.transport,
    startDeadline: ports.startDeadline,
    ownerCode,
    claimMayHaveBeenSent,
  });
  const binding = createWorkerBinding(controlPlane, {
    storage,
    secrets: createSecretStore(home),
    controller,
    createCredential: ports.createCredential ?? newCredential,
    now: ports.now ?? Date.now,
  });
  return await work(binding, report);
}

const controllerRefusals: Record<ControllerRefusal, string> = {
  code_expired: 'The code has expired.',
  code_used: 'The code was already used. A code works once.',
  code_unknown: 'The controller does not know this code.',
  attempt_in_progress:
    'The controller still holds an earlier attempt for this installation. It expires within five minutes of its start; run pair again after that.',
  already_paired:
    'The controller still holds an active pairing for this installation. Revoke it there, then run pair again.',
  refused: 'The controller refused the request.',
};

const bindingRefusals: Record<WorkerBindingCode, string> = {
  already_bound: 'This installation is already paired.',
  awaiting_confirmation:
    'The controller is waiting for the owner to confirm. Confirm there, then run pair again.',
  bound_elsewhere:
    'This installation is paired with another controller or scope; pairing status names it. Run unpair first.',
  confirmation_declined: 'Pairing was not confirmed. Nothing was claimed.',
  confirmation_unavailable: 'The confirmation could not be asked.',
  conflict: 'The enrollment changed while it was being worked on. Run the command again.',
  controller_refused: 'The controller refused the request.',
  controller_unavailable: 'The controller could not be reached or gave no usable answer.',
  expired: 'The pairing attempt expired. Get a new code and run pair again.',
  invalid_record: 'The stored enrollment record is not valid. It was left as it is.',
  not_bound: 'This installation is not paired.',
  principal_changed: 'The controller now reports a different owner. Run unpair, then pair again.',
  revoked: 'The controller revoked this installation. Run unpair, then pair again.',
  secret_unavailable: 'The local secret store could not be read or written.',
  stale_generation:
    'The controller reports an older generation than this installation has seen. Nothing was claimed.',
  storage_unavailable: 'The enrollment could not be saved on this computer.',
  unpair_required: 'An earlier removal is unfinished or the binding was revoked. Run unpair first.',
  unsupported_version: 'The enrollment was written by a newer version of corvidae-worker.',
};

function confirmationText(request: WorkerEnrollmentConfirmation): string {
  return `Pair this Worker:
  Controller:   ${request.origin}
  Scope:        ${request.scopeId}
  Installation: ${request.installationId}
  Owner:        ${request.principalId}
`;
}

type ConfirmationOutcome = 'approved' | 'declined' | InputFailure['reason'];

export async function pair(
  home: string,
  parsed: ParsedArguments,
  ports: PairingPorts,
): Promise<ExitCode> {
  const destination = destinationFrom(parsed);
  const seconds = timeoutSeconds(parsed);
  const source = protectedSource(parsed);
  // Refused now rather than waiting for someone who is not there.
  if (!ports.input.isTerminal && source === undefined)
    throw usage(
      'There is no terminal to ask for the pairing code. Supply it with --code-stdin or --code-fd.',
    );
  if (!ports.input.isTerminal && !parsed.yes)
    throw usage('There is no terminal to confirm at. Pass --yes to approve what is printed.');

  removeStagedSecrets(home);
  const existing = await readEnrollment(home, ports);
  leaveUnrevoked(existing, destination, parsed.forgetUnrevoked, ports);

  async function readPairingCode(consequence: string): Promise<string> {
    const code = await readCode(ports, source, 'Pairing code: ', seconds, consequence);
    if (code === '') throw refuse(`No pairing code was entered. ${consequence}`);
    return code;
  }

  // A new attempt needs a code, read before anything is written. A kept attempt needs one only if
  // the controller never received it, so it is asked for at that point. A binding the host will
  // refuse to enroll over asks for none, because nothing is sent.
  const kept = existing !== undefined && existing.binding.state !== 'unpaired';
  let code = kept ? undefined : await readPairingCode('Nothing was changed.');
  let unread: CommandFailure | undefined;
  async function ownerCode(): Promise<string> {
    try {
      code ??= await readPairingCode('The attempt is kept; run pair again.');
      return code;
    } catch (error) {
      // The binding discards what a port throws, so the reason is kept here.
      if (error instanceof CommandFailure) unread = error;
      throw error;
    }
  }

  const claimMayHaveBeenSent = existing?.binding.state === 'confirmed';
  const enroll = async (
    binding: ReturnType<typeof createWorkerBinding>,
    report: ControllerReport,
  ) => {
    let confirmation: ConfirmationOutcome | undefined;
    const result = await binding.enroll({
      async confirm(request) {
        ports.writeError(confirmationText(request));
        if (parsed.yes) {
          confirmation = 'approved';
          return true;
        }
        try {
          const answer = await withinDeadline(ports, seconds, (signal) =>
            ports.input.readTerminal('Type yes to pair: ', true, signal),
          );
          confirmation = answer.trim().toLowerCase() === 'yes' ? 'approved' : 'declined';
        } catch (error) {
          if (error instanceof InputFailure) confirmation = error.reason;
          // The binding keeps the attempt when the question could not be answered.
          throw error;
        }
        return confirmation === 'approved';
      },
    });
    if (result.ok) {
      const record = await readEnrollment(home, ports);
      const principal =
        record && 'principalId' in record.binding ? record.binding.principalId : 'unknown';
      ports.writeOutput(
        `Paired installation ${record?.installationId} with ${destination.origin}\nScope: ${destination.scopeId}\nOwner: ${principal}\nGeneration: ${result.generation}\n`,
      );
      return exitCodes.ok;
    }
    // What is stored now says whether anything is left to finish. A read that fails says nothing.
    const after = await readEnrollment(home, ports).catch(() => undefined);
    throw (
      unread ??
      refuse(pairingRefusal(result.code, report, confirmation, seconds, after?.binding.state))
    );
  };
  return withBinding(home, ports, destination, ownerCode, enroll, claimMayHaveBeenSent);
}

/**
 * While a revocation is unconfirmed, the record names the controller that may still accept this
 * installation. Pairing with another would replace that name, so it needs the operator's say-so.
 */
function leaveUnrevoked(
  record: EnrollmentRecord | undefined,
  destination: { origin: string; scopeId: string },
  forget: boolean,
  ports: PairingPorts,
): void {
  if (record?.binding.state !== 'unpaired' || record.unpairedRevocation !== 'unconfirmed') return;
  const { origin, scopeId } = record.controlPlane;
  if (origin === destination.origin && scopeId === destination.scopeId) return;
  const holds = `${origin} may still accept installation ${record.installationId}`;
  if (!forget)
    throw refuse(
      `The revocation at ${origin} (scope ${scopeId}) was never confirmed: ${holds}. Revoke it there, then pair elsewhere with --forget-unrevoked, or pair with ${origin} again.`,
    );
  ports.writeError(
    `corvidae-worker: forgetting an unconfirmed revocation. ${holds}. Revoke it there.\n`,
  );
}

/** What to say when `enroll` refused: what happened here and, after a claim, on the controller. */
function pairingRefusal(
  code: WorkerBindingCode,
  report: ControllerReport,
  confirmation: ConfirmationOutcome | undefined,
  seconds: number,
  stored: EnrollmentRecord['binding']['state'] | undefined,
): string {
  if (code === 'revoked' && stored === 'unpaired')
    return 'The controller revoked this attempt. Nothing is paired here. Get a new code and run pair again.';
  if (code === 'confirmation_declined') {
    const until =
      report.attemptExpiresAt === undefined
        ? ''
        : ` The controller keeps the declined attempt until ${new Date(report.attemptExpiresAt).toISOString()} and refuses another before then.`;
    return `${bindingRefusals.confirmation_declined}${until}`;
  }
  if (code === 'confirmation_unavailable' && confirmation !== undefined) {
    const reason =
      confirmation === 'approved' || confirmation === 'declined' ? undefined : confirmation;
    if (reason !== undefined)
      return `Not confirmed: ${inputFailureText(reason, seconds)}. Nothing was claimed. Run pair again to be asked about the same attempt.`;
  }
  let said = bindingRefusals[code];
  if (code === 'controller_refused' && report.refusal !== undefined) {
    said = controllerRefusals[report.refusal];
    if (report.refusal.startsWith('code_')) said += ' Get a new code and run pair again.';
  }
  // A dropped attempt was not claimed, so there is nothing to finish or remove.
  const unfinished =
    stored === 'confirmed' || (report.claim !== undefined && stored !== 'unpaired');
  if (!unfinished) return said;
  const accepted =
    report.claim === 'accepted'
      ? 'The controller accepted this installation'
      : 'The controller may have accepted this installation';
  return `${accepted}, but pairing did not finish here. ${said} Run pair again to finish it, or unpair to remove it.`;
}

export async function reportPairing(
  home: string,
  parsed: ParsedArguments,
  ports: PairingPorts,
): Promise<ExitCode> {
  const path = join(home, enrollmentDatabaseName);
  if (isEmptyDatabase(path))
    throw refuse(
      `${path} is empty, so it records no pairing. It was left as it is. Run pair to use it.`,
    );
  const record = await readEnrollment(home, ports);
  const report: PairingStatusReport =
    record === undefined
      ? { version: 1, state: 'unpaired', generation: 0 }
      : {
          version: 1,
          state: record.binding.state,
          generation: record.generation,
          installationId: record.installationId,
          origin: record.controlPlane.origin,
          scopeId: record.controlPlane.scopeId,
          ...('principalId' in record.binding ? { principalId: record.binding.principalId } : {}),
          ...(record.unpairedRevocation === undefined
            ? {}
            : { remoteRevocation: record.unpairedRevocation }),
        };
  const unconfirmed = report.state === 'unpaired' && report.remoteRevocation === 'unconfirmed';
  ports.writeOutput(parsed.json ? `${JSON.stringify(report)}\n` : pairingText(report));
  return unconfirmed ? exitCodes.revocationUnconfirmed : exitCodes.ok;
}

const pairingStates: Record<PairingStatusReport['state'], string> = {
  unpaired: 'not paired',
  pairing: 'started, not confirmed (run pair again)',
  confirmed: 'confirmed, not finished (run pair again)',
  active: 'paired',
  revoked: 'revoked by the controller (run unpair)',
  unpairing: 'removal unfinished (run unpair)',
};

function pairingText(report: PairingStatusReport): string {
  const lines = [`Pairing: ${pairingStates[report.state]}`];
  if (report.installationId !== undefined) {
    const label = report.state === 'unpaired' ? 'Last controller' : 'Controller';
    lines.push(
      `${label}: ${report.origin}`,
      `Scope: ${report.scopeId}`,
      `Installation: ${report.installationId}`,
    );
  }
  if (report.principalId !== undefined) lines.push(`Owner: ${report.principalId}`);
  if (report.state === 'unpaired' && report.remoteRevocation !== undefined)
    lines.push(
      report.remoteRevocation === 'confirmed'
        ? 'Last unpair: revocation confirmed'
        : 'Last unpair: REVOCATION NOT CONFIRMED. Revoke this installation on the controller.',
    );
  return `${lines.join('\n')}\n`;
}

function unpairText(report: UnpairReport, record: EnrollmentRecord | undefined): string {
  const lines: string[] = [];
  if (report.local === 'removed') lines.push('Removed the pairing from this installation.');
  else lines.push('Not paired. Nothing was removed.');
  if (report.remoteRevocation === 'confirmed')
    lines.push('The controller confirmed the revocation.');
  if (report.remoteRevocation === 'unconfirmed')
    lines.push(
      `REVOCATION NOT CONFIRMED: the controller may still accept installation ${record?.installationId}. Revoke it at ${record?.controlPlane.origin}.`,
    );
  if (report.secrets === 'retained')
    lines.push('A local credential could not be deleted. Run unpair again to delete it.');
  return `${lines.join('\n')}\n`;
}

export async function unpair(
  home: string,
  parsed: ParsedArguments,
  ports: PairingPorts,
): Promise<ExitCode> {
  const seconds = timeoutSeconds(parsed);
  const source = protectedSource(parsed);
  removeStagedSecrets(home);
  const record = await readEnrollment(home, ports);

  let report: UnpairReport = {
    version: 1,
    local: 'not_bound',
    remoteRevocation: 'not_applicable',
    secrets: 'removed',
  };
  if (record !== undefined) {
    // Asked for only when a `revoke` is about to be sent, which is after the binding has stopped
    // admitting work. None is required: without it, or without a controller, the local credentials
    // are removed all the same.
    let asked: Promise<string | undefined> | undefined;
    const readOwnerCode = async () => {
      if (source === undefined && !ports.input.isTerminal) return undefined;
      try {
        const code = await readCode(
          ports,
          source,
          'Owner revocation code (press Enter if you have none): ',
          seconds,
          'Removing the pairing without it.',
        );
        return code === '' ? undefined : code;
      } catch (error) {
        if (!(error instanceof CommandFailure)) throw error;
        ports.writeError(`corvidae-worker: ${error.message}\n`);
        return undefined;
      }
    };
    // Configured from the stored record, never from an argument, so revocation reaches the
    // controller that holds the binding.
    const result = await withBinding(
      home,
      ports,
      record.controlPlane,
      () => (asked ??= readOwnerCode()),
      async (binding, controllerReport) => {
        const outcome = await binding.unpair();
        const { refusal } = controllerReport;
        if (outcome.ok && outcome.remoteRevocation === 'unconfirmed' && (await asked) !== undefined)
          ports.writeError(
            `corvidae-worker: the revocation code did not confirm it. ${refusal === undefined ? '' : controllerRefusals[refusal]}\n`,
          );
        return outcome;
      },
    );
    if (!result.ok)
      throw refuse(`${bindingRefusals[result.code]} Run unpair again to finish removing it.`);
    const { ok: _ok, ...outcome } = result;
    report = { version: 1, ...outcome };
  }

  ports.writeOutput(parsed.json ? `${JSON.stringify(report)}\n` : unpairText(report, record));
  if (report.secrets === 'retained') return exitCodes.failure;
  return report.remoteRevocation === 'unconfirmed' ? exitCodes.revocationUnconfirmed : exitCodes.ok;
}
