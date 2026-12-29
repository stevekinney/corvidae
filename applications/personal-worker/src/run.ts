/**
 * `run`: the paired Worker in the foreground. It registers with the Interborough it is paired with,
 * using its pairing key, or with the one engine `--engine` names, using a key it asks for. It runs
 * the one approved model Activity over this installation's own connection, and stops on a signal or
 * a revocation. An engine key and the approval of one provider and one model live in this process
 * alone. Nothing here prints a key, a prompt or an answer.
 */
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

import type { SemanticEventV2 } from '@lostgradient/backchannel/semantic-events-v2';
import { ChatgptAccountError } from '@lostgradient/chatgpt-sign-in';
import { sha256HexSync } from '@lostgradient/cryptography';
import { createDefaultRuntimeServices, type RuntimeTimers } from '@lostgradient/lifecycle';
import {
  createWorkerConnectionActivities,
  createWorkerHost,
  type createWorkerBinding,
  type EnrollmentRecord,
  type LocalConnectionGrant,
  type WorkerBindingCode,
  type WorkerCallRecorder,
  type WorkerHostAuthority,
  type WorkerHostPorts,
  type WorkerHostSession,
} from '@lostgradient/worker-host';
import { createWeftWorker } from '@lostgradient/worker-host/weft';

import manifest from '../package.json' with { type: 'json' };
import type { ParsedArguments } from './arguments.ts';
import {
  accountReason,
  openExisting,
  providerOf,
  readKey,
  removing,
  storedCredential,
  usable,
} from './connection-commands.ts';
import { finishRemoval, type ConnectionHome } from './connection-home.ts';
import { connectionIdOfProvider, eligibilityOf } from './connection-policy.ts';
import type { ConnectionEntry, ProviderName } from './connection-records.ts';
import { ConnectionRefusal } from './connection-refusal.ts';
import {
  chatgptAccount,
  guardedFetch,
  isPermitted,
  requirePermitted,
  type ConnectionPorts,
} from './connection-session.ts';
import { isSendableSecret } from './controller-client.ts';
import type { CredentialInput, StartDeadline } from './credential-input.ts';
import { CommandFailure, exitCodes, type ExitCode } from './failure.ts';
import type { Installation } from './installation.ts';
import { createIssuerExchanges } from './issuer-exchanges.ts';
import { createLiveRecorder } from './live-state.ts';
import {
  bindingRefusals,
  pairingStates,
  positionDamaged,
  readEnrollment,
  withBinding,
  type PairingPorts,
} from './pairing-commands.ts';
import { modelActivity, modelActivityName, withPromptInput } from './run-model-activity.ts';
import { createSecretStore } from './secret-store.ts';
import { inputFailureText, protectedSource, timeoutSeconds } from './secure-input.ts';

/** The Activities this Worker hosts. */
const activityNames = [modelActivityName];

const deploymentName = 'corvidae-personal-worker';

/**
 * How the Worker names itself to the Interborough it is paired with. An engine holds every Worker of
 * one deployment and build to the same Activities for good, so each installation has a deployment of
 * its own, and a build that hosts other Activities has another name. The period is part of the name:
 * the Worker contract takes 40 unbroken letters, digits and hyphens for a secret, and refuses them.
 */
function ownDeployment(installationId: string) {
  const shape = sha256HexSync(activityNames.toSorted().join(','));
  return {
    deploymentName: `${deploymentName}.${installationId}`,
    buildId: `${manifest.version}-${shape.slice(0, 12)}`,
    // The engine's tag for a digest of what a Worker hosts, and not of its files.
    artifactDigest: `declared-shape:${shape}`,
  };
}

const receiptsFileName = 'receipts.jsonl';

/** How often the host is asked whether it is ready: it announces no change of its own. */
const statusMilliseconds = 250;

/** How long the first stop lets a running call finish. */
const drainMilliseconds = 30_000;

/** The signals that ask a foreground Worker to stop. */
const stopSignals = ['SIGINT', 'SIGTERM'] as const;

export type SignalSource = {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
};

/** What the arguments ask for, checked before anything is read. */
export type WorkerSettings = {
  /** The Weft server to connect to, or `undefined` for the Interborough this Worker is paired with. */
  readonly engine: string | undefined;
  readonly provider: ProviderName;
  readonly model: string;
  readonly keySource: 'stdin' | number | undefined;
  readonly seconds: number;
};

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

const loopbackHosts: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The engine's worker-stream address, or a refusal that does not repeat what was given. */
function engineFrom(text: string): string {
  const url = URL.parse(text);
  const permitted =
    url !== null &&
    (url.protocol === 'wss:' || (url.protocol === 'ws:' && loopbackHosts.has(url.hostname))) &&
    /^\/v1\/tasks\/[\w-]+\/stream$/.test(url.pathname) &&
    url.username === '' &&
    url.password === '' &&
    // An empty query or fragment parses to nothing, and `@` alone to no credentials.
    !/[?#@\s\\]/.test(text);
  if (!permitted)
    throw usage(
      '--engine must be a worker stream address, such as wss://engine.example.com/v1/tasks/default/stream: wss (ws only for localhost, 127.0.0.1 and [::1]), with no credentials, query or fragment.',
    );
  return url.href;
}

export function workerSettings(parsed: ParsedArguments, input: CredentialInput): WorkerSettings {
  const engine = parsed.engine === undefined ? undefined : engineFrom(parsed.engine);
  const provider = providerOf(parsed);
  const { model } = parsed;
  if (model === undefined) throw usage('run needs --model <model-id>.');
  // The identifier is printed and goes into every receipt, whose schema allows 128 characters.
  if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(model))
    throw usage('--model must be one model identifier, as models lists it.');
  const seconds = timeoutSeconds(parsed);
  const keySource = protectedSource(parsed.keyStdin, parsed.keyDescriptor, '--key-fd');
  // A key given for nothing was meant for an engine that is not named.
  if (engine === undefined && (keySource !== undefined || parsed.timeout !== undefined))
    throw usage(
      '--key-stdin, --key-fd and --timeout are for the engine key, which only --engine needs.',
    );
  // Refused now rather than waiting for someone who is not there.
  if (engine !== undefined && !input.isTerminal && keySource === undefined)
    throw usage(
      'There is no terminal to ask for the engine key. Supply it with --key-stdin or --key-fd.',
    );
  return { engine, provider, model, keySource, seconds };
}

/** The stops asked for so far. */
export type Stops = {
  readonly requested: boolean;
  /** Aborts with the first request. */
  readonly signal: AbortSignal;
  /** Handles each later request too. Those already made are not repeated. */
  onRequest(listener: () => void): void;
};

/**
 * Listens before the instance guard is taken, so no signal can leave it behind. The listeners stay
 * until the process ends, which is as soon as the command returns.
 */
export function listenForStops(source: SignalSource): Stops {
  const first = new AbortController();
  let listener: (() => void) | undefined;
  for (const name of stopSignals)
    source.on(name, () => {
      first.abort();
      listener?.();
    });
  return {
    get requested() {
      return first.signal.aborted;
    },
    signal: first.signal,
    onRequest: (next) => {
      listener = next;
    },
  };
}

/** Text the engine or a provider chose, with nothing in it that a terminal would act on. */
function printable(text: string): string {
  return text.replaceAll(/[^\u0020-\u007e]/gu, (character) => {
    return `\\u{${character.codePointAt(0)!.toString(16)}}`;
  });
}

/**
 * Runs `work` with the process's warnings written through {@link printable}. Weft's client puts the
 * engine's own text in them and takes no logger.
 */
async function withPrintableWarnings<Value>(
  writeError: (text: string) => void,
  work: () => Promise<Value>,
): Promise<Value> {
  const { warn } = console;
  console.warn = (...parts: unknown[]) => writeError(`${printable(format(...parts))}\n`);
  try {
    return await work();
  } finally {
    console.warn = warn;
  }
}

/** Appends one event as one line, on disk when this returns. */
function appendReceipt(path: string, event: SemanticEventV2): void {
  const { O_APPEND, O_CREAT, O_NOFOLLOW, O_RDWR } = constants;
  const file = openSync(path, O_APPEND | O_CREAT | O_NOFOLLOW | O_RDWR, 0o600);
  try {
    fchmodSync(file, 0o600);
    const { size } = fstatSync(file);
    const last = Buffer.alloc(1);
    // A process that died while it appended left half a line, which this one must not join.
    const torn = size > 0 && readSync(file, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    const line = Buffer.from(`${torn ? '\n' : ''}${JSON.stringify(event)}\n`, 'utf8');
    for (let written = 0; written < line.length;) written += writeSync(file, line, written);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

function receiptLine(event: SemanticEventV2): string {
  if (event.kind !== 'model') return '';
  const { outcome, provider, model, billing } = event.observation;
  return `Receipt ${printable(event.observationId)}: ${outcome}, ${provider}, ${model}, billed to ${billing}\n`;
}

/** Whether the failure to read a credential can only be cleared by `connect`. */
function needsConnect(error: unknown): boolean {
  if (error instanceof ChatgptAccountError)
    return accountReason(error.reason) === 'reauthorize_required';
  return error instanceof ConnectionRefusal && error.reason === 'reauthorize_required';
}

/** A line of standard error that is written once until what it says has changed. */
function onceUntilChanged(write: (text: string) => void, text: string) {
  let said = false;
  return {
    say(): void {
      if (!said) write(text);
      said = true;
    },
    changed(): void {
      said = false;
    },
  };
}

export type WorkerContext = {
  readonly home: string;
  readonly installation: Installation;
  readonly settings: WorkerSettings;
  readonly stops: Stops;
  /** The token of the instance guard this process holds, which names it in `live.json`. */
  readonly holder: string;
  readonly pairing: PairingPorts;
  readonly connections: ConnectionPorts;
  /** The process's own, unless a test supplies them. */
  readonly timers?: RuntimeTimers;
};

/** The paired and connected installation this process serves. */
type Ready = {
  readonly record: EnrollmentRecord & { readonly binding: { readonly state: 'active' } };
  readonly opened: ConnectionHome;
  readonly entry: ConnectionEntry;
  readonly server: Server;
};

/** Where the Worker connects, and what proves who it is there. */
type Server = {
  /** What the messages call it. */
  readonly name: 'the engine' | 'Interborough';
  readonly serverUrl: string;
  readonly headers: Readonly<Record<string, string>>;
};

type Active = Ready['record'];

function requireActive(record: EnrollmentRecord | undefined): Active {
  const state = record?.binding.state ?? 'unpaired';
  if (state !== 'active')
    throw new CommandFailure(`The Worker cannot start. Pairing: ${pairingStates[state]}.`);
  return record as Active;
}

async function readEngineKey(context: WorkerContext): Promise<string> {
  const { settings, stops, pairing } = context;
  const consequence = 'The Worker did not start.';
  // A stop ends the read as the deadline does: a signal alone would leave it waiting.
  const startDeadline: StartDeadline = (milliseconds) => {
    const deadline = pairing.startDeadline(milliseconds);
    return { ...deadline, signal: AbortSignal.any([deadline.signal, stops.signal]) };
  };
  try {
    return await readKey(
      { input: pairing.input, startDeadline },
      settings.keySource,
      settings.seconds,
      { name: 'engine key', prompt: 'Engine key: ', consequence },
    );
  } catch (error) {
    if (!stops.requested) throw error;
    throw new CommandFailure(
      `No engine key was read: ${inputFailureText('interrupted', settings.seconds)}. ${consequence}`,
    );
  } finally {
    // From here an interrupt key is a signal again.
    pairing.input.end();
  }
}

/**
 * The Interborough this installation is paired with: this Worker's own queue there, and the pairing
 * key as its proof, sent as the pairing calls send it.
 */
async function pairedServer(home: string, record: Active): Promise<Server> {
  const { binding, controlPlane, installationId } = record;
  const secret = await createSecretStore(home).get(binding.secretReference);
  if (secret === undefined || !isSendableSecret(secret))
    throw new CommandFailure(
      'The Worker cannot start: its pairing key is missing or damaged. Run doctor.',
    );
  const address = new URL(`/v1/tasks/worker-${installationId}/stream`, controlPlane.origin);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    name: 'Interborough',
    serverUrl: address.href,
    headers: { Authorization: `Bearer ${secret}`, 'X-Corvidae-Key-Id': binding.keyId },
  };
}

/** Checks the pairing and the connection, finds the server, and serves until it is stopped. */
export async function startWorker(context: WorkerContext): Promise<ExitCode> {
  const { home, installation, settings, stops, pairing, connections } = context;
  const { provider } = settings;
  if (stops.requested) return exitCodes.ok;
  const record = requireActive(await readEnrollment(home, pairing));
  if (stops.requested) return exitCodes.ok;
  requirePermitted(connections, provider);
  // A removal that was interrupted is finished before anything is read, as every writer does.
  removing(installation, () => finishRemoval(installation, connections));
  const opened = await openExisting({ installation, ports: connections }, provider);
  try {
    const entry = await usable(opened, connections, provider);
    if (stops.requested) return exitCodes.ok;
    const { engine } = settings;
    const server: Server =
      engine === undefined
        ? await pairedServer(home, record)
        : {
            name: 'the engine',
            serverUrl: engine,
            headers: { Authorization: `Bearer ${await readEngineKey(context)}` },
          };
    if (stops.requested) return exitCodes.ok;
    return await withPrintableWarnings(pairing.writeError, () =>
      serve(context, { record, opened, entry, server }),
    );
  } finally {
    opened.close();
  }
}

/** What the approval of `--provider` and `--model` admits, for this process alone. */
async function approve(
  context: WorkerContext,
  { record, opened }: Ready,
  eligibility: () => ReturnType<typeof eligibilityOf>,
): Promise<LocalConnectionGrant> {
  const { provider, model } = context.settings;
  const { binding, controlPlane } = record;
  const connectionId = connectionIdOfProvider(opened, provider);
  const bound = await eligibility().bind(connectionId, 'delegated');
  if (!bound.ok) throw new ConnectionRefusal(provider, 'ineligible');
  return {
    // The registry's own identifier is long enough to be refused as a secret.
    reference: { scope: controlPlane.scopeId, id: provider },
    connectionId,
    origin: controlPlane.origin,
    principal: binding.principalId,
    scope: controlPlane.scopeId,
    revision: bound.connection.revision,
    billing: bound.connection.billing,
    activities: [modelActivityName],
    models: [model],
    tools: [],
  };
}

/** The approved connection and model as Interborough reads them: no key, account or address in it. */
function announced(provider: ProviderName, grant: LocalConnectionGrant) {
  const { reference, revision, billing, models } = grant;
  return {
    interborough: {
      version: 1,
      connections: [
        {
          scope: reference.scope,
          id: reference.id,
          revision,
          provider,
          billing,
          models: [...models],
        },
      ],
    },
  };
}

async function serve(context: WorkerContext, ready: Ready): Promise<ExitCode> {
  const { home, settings, stops, pairing, connections } = context;
  const timers = context.timers ?? createDefaultRuntimeServices().timers;
  const { provider, model } = settings;
  const { record, opened, entry, server } = ready;
  const { installationId, generation, controlPlane, binding: paired } = record;
  const { writeOutput, writeError } = pairing;

  const blocked = onceUntilChanged(
    writeError,
    'Connection blocked. Stop, run connect, then run again.\n',
  );
  const unregistered = onceUntilChanged(
    writeError,
    `Cannot register with ${server.name}; retrying.\n`,
  );

  const unwritten = onceUntilChanged(
    writeError,
    `Cannot write ${receiptsFileName}; the next run writes the missing receipts.\n`,
  );

  const recordLive = createLiveRecorder({
    home,
    holder: context.holder,
    now: pairing.now ?? Date.now,
    report: onceUntilChanged(
      writeError,
      'Cannot write live.json; doctor cannot report this Worker.\n',
    ),
  });

  const exchanges = createIssuerExchanges(opened);
  const account = chatgptAccount(opened, connections, { exchanges });
  const eligibility = () =>
    eligibilityOf(opened, provider, {
      permitted: isPermitted(connections),
      account: entry.account,
      revision: entry.revision,
      readCredential: async () => {
        try {
          return await storedCredential(opened, provider, entry, account);
        } catch (error) {
          if (needsConnect(error)) blocked.say();
          throw error;
        }
      },
    });
  const grant = await approve(context, ready, eligibility);
  if (stops.requested) return exitCodes.ok;

  /** Ends every controller request once the Worker has stopped, so none outlives the storage. */
  const closing = new AbortController();
  const ports: PairingPorts = {
    ...pairing,
    startDeadline: (milliseconds) => {
      const deadline = pairing.startDeadline(milliseconds);
      return { ...deadline, signal: AbortSignal.any([deadline.signal, closing.signal]) };
    },
  };

  return withBinding(
    home,
    ports,
    controlPlane,
    () => Promise.resolve(undefined),
    async (binding, report, storage) => {
      const tooOld = onceUntilChanged(
        writeError,
        'Interborough is too old to check this Worker. Update Interborough; this Worker will keep trying.\n',
      );
      const requests = followed(
        binding,
        () => report.unknownPositions ?? 0,
        () => tooOld.say(),
      );
      const enrolled = {
        origin: controlPlane.origin,
        principal: paired.principalId,
        scope: controlPlane.scopeId,
        generation,
      };
      const activities = createWorkerConnectionActivities({
        activities: [
          modelActivity({ fetch: guardedFetch(connections), onRejected: () => blocked.say() }),
        ],
        enrollment: () => enrolled,
        grants: () => [grant],
        connections: () => opened.registry.list(),
        eligibility,
        calls: {
          storage,
          record: requests.recordCall,
          identity: (operationId) => ({
            run: { kind: 'agent-run', scope: controlPlane.scopeId, id: operationId },
          }),
          publish(event) {
            try {
              appendReceipt(join(home, receiptsFileName), event);
            } catch (error) {
              unwritten.say();
              // Thrown on, so the call's record keeps the event for the next process.
              throw error;
            }
            unwritten.changed();
            writeOutput(receiptLine(event));
          },
        },
      });
      const worker = createWeftWorker({
        transport: 'websocket',
        client: {
          serverUrl: server.serverUrl,
          headers: server.headers,
          // Interborough's Workers page shows the capabilities. Any other engine is told what it
          // always was.
          ...(settings.engine === undefined
            ? { ...ownDeployment(installationId), capabilities: announced(provider, grant) }
            : { deploymentName, buildId: manifest.version }),
        },
        host: { slots: 1, activities: activityNames },
        activities: {},
        connections: {
          activities: withPromptInput(activities, (completed) => {
            if (completed) blocked.changed();
          }),
          grants: () => [grant],
        },
        enrollment: () => enrolled,
        registration: {
          installationId,
          bindingId: paired.attemptId,
          workerId: installationId,
        },
        // Its message is the transport's own and names the address, so it is not repeated.
        // A stop ends a registration too, and nothing is retried after one.
        onRegistrationFailed: () => {
          if (!stops.requested) unregistered.say();
        },
        timers,
      });
      const host = createWorkerHost(
        { slots: 1, activities: activityNames },
        { binding: requests.binding, adapter: worker.adapter, link: worker.link, timers },
      );
      worker.attach(host);

      writeOutput(
        [
          `Installation: ${installationId}`,
          `Owner: ${paired.principalId}`,
          `Scope: ${controlPlane.scopeId}`,
          `Generation: ${generation}`,
          `Connection: ${grant.reference.scope}/${grant.reference.id}`,
          `Revision: ${grant.revision}`,
          `Billing: ${grant.billing}`,
          `Model: ${model}`,
          '',
        ].join('\n'),
      );

      const ending = await served(host, stops, timers, recordLive, (isReady) => {
        if (isReady) unregistered.changed();
        writeOutput(isReady ? 'Ready.\n' : 'Not ready.\n');
      });
      // The host has stopped, so nothing from here waits for another computer: a renewal and a
      // question to the controller end here, a call was ended by the host, and the client closes
      // without an answer. A renewal cut off leaves the note that its token may still be live.
      exchanges.abandon();
      closing.abort();
      // The host can stop before a result is sent, a call has returned or its receipt is written,
      // and all three need what is closed next.
      await worker.adapter.drain({
        signal: AbortSignal.abort(),
        currentAuthority: () => ({
          ok: false,
          outcome: 'unavailable',
          reason: 'worker_not_active',
        }),
      });
      await activities.settled();
      await requests.settled();
      if (ending === 'requested') return exitCodes.ok;
      throw new CommandFailure(await whyStopped(binding, requests.positionRefusal()));
    },
  );
}

/** What each refusal of the home's position says. */
const positionRefusals = {
  old_copy: bindingRefusals.old_copy,
  invalid_record: positionDamaged,
  unsupported_version: bindingRefusals.unsupported_version,
} as const;
type PositionRefusal = keyof typeof positionRefusals;

const isPositionRefusal = (code: WorkerBindingCode): code is PositionRefusal =>
  Object.hasOwn(positionRefusals, code);

/**
 * What ended the Worker when nobody asked it to stop: what the stored pairing now says, or, while
 * that still reads as active, the refusal of the home's position.
 */
async function whyStopped(
  binding: WorkerHostPorts['binding'],
  refused: PositionRefusal | undefined,
): Promise<string> {
  const status = await binding.status();
  if (status.ok && status.state === 'revoked')
    return `The Worker stopped. ${bindingRefusals.revoked}`;
  // An enrollment that cannot be read gives two of these codes itself.
  if (status.ok && refused !== undefined) return positionRefusals[refused];
  return 'The Worker stopped: the controller no longer accepts this pairing, or another process took it over. Run pairing status.';
}

/**
 * The binding the host and its calls ask, what it last said of the home's position, and a wait for
 * every question asked.
 *
 * The controller answers 404 to a position both when it is too old to have the path and when the
 * pairing has just ended. `unknown` counts those answers, and `onTooOld` is called only once the
 * controller has said again that the pairing is active: a second opening in a row got as far as
 * the same answer, or the heartbeat after a call that got it.
 */
function followed(
  binding: ReturnType<typeof createWorkerBinding>,
  unknown: () => number,
  onTooOld: () => void,
) {
  let refused: PositionRefusal | undefined;
  let openings = 0;
  let calledUnknown = false;
  async function revalidated(session: WorkerHostSession): Promise<WorkerHostAuthority> {
    const wasUnknown = calledUnknown;
    calledUnknown = false;
    const authority = await session.revalidate();
    if (wasUnknown && authority.ok) onTooOld();
    return authority;
  }
  const underWay = new Set<Promise<unknown>>();
  function follow<Value>(work: Promise<Value>): Promise<Value> {
    const settled: Promise<unknown> = work.then(
      () => underWay.delete(settled),
      () => underWay.delete(settled),
    );
    underWay.add(settled);
    return work;
  }
  const watched: WorkerHostPorts['binding'] = {
    status: () => follow(binding.status()),
    open: () => {
      const before = unknown();
      return follow(
        binding.open().then((opened) => {
          openings = unknown() > before ? openings + 1 : 0;
          if (openings > 1) onTooOld();
          if (!opened.ok) {
            if (isPositionRefusal(opened.code)) refused = opened.code;
            return opened;
          }
          const { session } = opened;
          return {
            ...opened,
            session: { ...session, revalidate: () => follow(revalidated(session)) },
          };
        }),
      );
    },
  };
  const recordCall: WorkerCallRecorder = (conditions, operations) => {
    const before = unknown();
    return follow(
      binding.recordCall(conditions, operations).then((recorded) => {
        if (unknown() > before) calledUnknown = true;
        if (!recorded.ok && isPositionRefusal(recorded.code)) refused = recorded.code;
        return recorded;
      }),
    );
  };
  return {
    binding: watched,
    recordCall,
    positionRefusal: () => refused,
    async settled(): Promise<void> {
      while (underWay.size > 0) await Promise.all(underWay);
    },
  };
}

/**
 * Runs the host until it has stopped. The first stop lets a running call finish within the drain
 * deadline, the second aborts it. Whichever came first, a stop or the host's own end, is the answer.
 * Each look is recorded before it is announced, and the last once the host has stopped.
 */
async function served(
  host: ReturnType<typeof createWorkerHost>,
  stops: Stops,
  timers: RuntimeTimers,
  recordLive: ReturnType<typeof createLiveRecorder>,
  onReadiness: (isReady: boolean) => void,
): Promise<'requested' | 'revoked'> {
  const { promise, resolve } = Promise.withResolvers<'requested' | 'revoked'>();
  let ending: 'requested' | 'revoked' | undefined;
  let shown: boolean | undefined;
  /** Set by the first look, which runs before anything can end the wait. */
  let timer: unknown;

  function request(): void {
    // The host's own end came first if it had already stopped, whether or not it was looked at.
    if (ending === undefined && host.status().state === 'stopped') ending = 'revoked';
    if (ending === undefined) {
      ending = 'requested';
      void host.drain(drainMilliseconds).then(() => resolve('requested'));
    } else host.stop();
  }

  function look(): void {
    const status = host.status();
    const { state, ready } = status;
    if (state === 'stopped') {
      ending ??= 'revoked';
      return resolve(ending);
    }
    recordLive(status);
    if (ending === undefined && ready !== shown) {
      shown = ready;
      onReadiness(ready);
    }
    timer = timers.setTimeout(look, statusMilliseconds);
  }

  host.start();
  stops.onRequest(request);
  if (stops.requested) request();
  look();
  try {
    const ended = await promise;
    recordLive(host.status());
    return ended;
  } finally {
    if (timer !== undefined) timers.clearTimeout(timer);
  }
}
