/**
 * COR-3247: the real host on a disposable home with a member directory, and the machine side of a
 * Worker over HTTP. Time is a clock a test moves forward, and a race is paused at a barrier on the
 * host's own storage or directory. No credential here is real: codes and keys are made per run and
 * live in variables only.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES, type WorkspaceMembership } from '@lostgradient/bureau';
import { createDefaultRuntimeServices, type RuntimeServices } from '@lostgradient/lifecycle';
import { MemoryStorage, type Storage, type StorageCapabilities } from '@lostgradient/storage';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { createWorkerBinding, type WorkerController } from '@lostgradient/worker-host';
import { expect } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ApiPrincipal } from './api-routes.ts';
import { startHost, type Host, type HostOptions } from './host.ts';
import type { WorkerPresenceView } from './worker-presence.ts';

/** Every stored enrollment row starts with this. */
export const ROWS = 'interborough:worker-enrollment:';
/** Planted in every key secret a test makes, so a leak is found by one search. */
export const SECRET_MARKER = 'sk-planted-worker-key';
export const PROVIDER_MARKER = 'sk-planted-provider-credential';
/** Begins with the marker above, so the same search finds it. */
const DELEGATION_MARKER = `${SECRET_MARKER}-that-signs-for-the-host-0123456789`;

type Family = 'scope' | 'principal:' | 'code:' | 'pairing:' | 'position:' | 'presence:';

/** One storage that several hosts share and none of them closes. It lasts longer than they do. */
export class SharedStorage extends MemoryStorage {
  override capabilities(): StorageCapabilities {
    return { ...super.capabilities(), persistence: 'local' };
  }

  override [Symbol.dispose](): void {
    // The test's own reference is the last one.
  }
}

/** One property of what `pending` settles to. */
export async function pluck<Value, Key extends keyof NonNullable<Value>>(
  pending: Promise<Value>,
  key: Key,
): Promise<NonNullable<Value>[Key]> {
  return ((await pending) as NonNullable<Value>)[key];
}

/** A pause a test releases. `entered` settles when the host reaches it. */
export function barrier() {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    async pause(): Promise<void> {
      entered.resolve();
      await released.promise;
    },
  };
}

/** `guarded` is a write of anything else on the condition that an enrollment row has not changed. */
type Operation = 'read' | 'commit' | 'guarded';

/** What a test does to the host's enrollment rows: pause, fail, lose a write, and count. */
function createSeams() {
  const holds: { operation: Operation; family: Family; pause: () => Promise<void> }[] = [];
  const seams = {
    failReads: false,
    failWrites: false,
    /** The leases of the Bureaus' processes can't be read. */
    failLeases: false,
    /** This many conditional writes answer `false` without writing, as a lost race does. */
    loseWrites: 0,
    reads: 0,
    writes: 0,
    /** Pauses the next read, or the next commit before it runs, that touches `family`. */
    hold(operation: Operation, family: Family) {
      const gate = barrier();
      holds.push({ operation, family, pause: gate.pause });
      return gate;
    },
    async passed(operation: Operation, keys: readonly string[]): Promise<void> {
      const index = holds.findIndex(
        (held) =>
          held.operation === operation &&
          keys.some((key) => key.startsWith(`${ROWS}${held.family}`)),
      );
      if (index === -1) return;
      const [held] = holds.splice(index, 1);
      await held!.pause();
    },
  };
  return seams;
}

type Seams = ReturnType<typeof createSeams>;

const ours = (key: unknown): boolean => typeof key === 'string' && key.startsWith(ROWS);

/**
 * The host's storage with the seams on the enrollment rows. With `shared`, those rows live there
 * instead, which is two hosts over one storage for this feature and nothing else.
 */
function instrument(real: Storage, shared: Storage | undefined, seams: Seams): Storage {
  const rows = shared ?? real;
  return new Proxy(real, {
    get(target, property) {
      if (property === 'get') {
        return async (key: string) => {
          if (seams.failLeases && key.startsWith('bureau-process:v1:'))
            throw new Error('The planted lease failure.');
          if (!ours(key)) return target.get(key);
          seams.reads += 1;
          if (seams.failReads) throw new Error('The planted read failure.');
          const value = await rows.get(key);
          await seams.passed('read', [key]);
          return value;
        };
      }
      if (property === 'scan') {
        return (prefix: string, options?: Parameters<Storage['scan']>[1]) => {
          if (!ours(prefix)) return target.scan(prefix, options);
          seams.reads += 1;
          if (seams.failReads) throw new Error('The planted read failure.');
          return (async function* () {
            yield* rows.scan(prefix, options);
            await seams.passed('read', [prefix]);
          })();
        };
      }
      if (property === 'conditionalBatch') {
        return async (...parameters: Parameters<NonNullable<Storage['conditionalBatch']>>) => {
          const keys = parameters[1].map((operation) => operation.key);
          if (!keys.some(ours)) {
            await seams.passed(
              'guarded',
              parameters[0].map((condition) => condition.key),
            );
            return target.conditionalBatch!(...parameters);
          }
          await seams.passed('commit', keys);
          if (seams.failWrites) throw new Error('The planted write failure.');
          if (seams.loseWrites > 0) {
            seams.loseWrites -= 1;
            return false;
          }
          const written = await rows.conditionalBatch!(...parameters);
          if (written) seams.writes += 1;
          return written;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const MEMBERS = [
  ['admin', 'user', ['workspace:use', 'workspace:manage']],
  ['other-admin', 'user', ['workspace:use', 'workspace:manage']],
  ['bob', 'user', ['workspace:use']],
  ['robot', 'service', ['workspace:use', 'workspace:manage']],
  ['operator', 'user', ['workspace:use', 'workspace:manage', 'deployment:operate']],
] as const;

function members(workspaceId: string): Map<string, WorkspaceMembership> {
  return new Map(
    MEMBERS.map(([actorId, actorKind, capabilities]) => [
      actorId,
      {
        version: 1,
        workspaceId,
        actorId,
        actorKind,
        owner: `team:${actorId}`,
        membershipRevision: 'revision-1',
        capabilities: [...capabilities],
      },
    ]),
  );
}

export type Answer = {
  readonly status: number;
  readonly text: string;
  readonly json: Record<string, unknown> | undefined;
};

export type Code = {
  readonly code: string;
  readonly codeId: string;
  readonly expiresAt: number;
  readonly scopeId: string;
  readonly origin: string;
};

export type Listed = {
  readonly installationId: string;
  readonly label: string;
  readonly state: 'confirmed' | 'active' | 'expired' | 'revoked';
  readonly generation: number;
  readonly origin: string;
  readonly responsibleActorId: string;
  readonly presence?: WorkerPresenceView;
};

export type WorldOptions = {
  /** Enrollment rows held here rather than in the home's own storage. */
  readonly rows?: Storage;
  /** Everything the host stores is held here, which is two real hosts over one storage. */
  readonly storage?: Storage;
  /** The workspace of another host, whose runs this one may then take over. */
  readonly workspaceId?: string;
  readonly apiPrincipal?: () => ApiPrincipal;
  readonly environment?: Readonly<Record<string, string>>;
  readonly host?: Partial<HostOptions>;
  /** A home with one person and no member directory: its operations send no credential. */
  readonly solo?: boolean;
  /** The timers of the host's runtime, in place of real ones. */
  readonly timers?: RuntimeServices['timers'];
  /** Runs on the new home before the host opens. */
  readonly prepare?: (home: string) => Promise<void>;
};

/** One host on a disposable home with a shared workspace: two administrators, a member, a service. */
export async function createWorld(options: WorldOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), 'interborough-enrollment-'));
  if (options.workspaceId !== undefined)
    await writeFile(join(home, 'deployment-id'), `${options.workspaceId}\n`, { mode: 0o600 });
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const workspaceId = bungalow.workspaceId;
  await bungalow.deploymentSecrets.write('planted-provider-api-key', PROVIDER_MARKER);
  // Hosts on one storage sign with one secret, as a remote deployment's do.
  await bungalow.deploymentSecrets.write('delegation-secret', DELEGATION_MARKER);
  bungalow.close();
  // After the home has its identity, which a home holding anything else is refused.
  const buildDirectory = join(home, 'build');
  await mkdir(join(buildDirectory, 'assets'), { recursive: true });
  await writeFile(join(buildDirectory, 'index.html'), '<!doctype html><div id="app"></div>');
  await options.prepare?.(home);

  const directory = members(workspaceId);
  /** What the member directory does while the host asks it about an owner. */
  const standing: { failing: boolean; before: ((owner: string) => Promise<void>) | undefined } = {
    failing: false,
    before: undefined,
  };
  const clock = {
    offset: 0,
    now: () => Date.now() + clock.offset,
    advance(milliseconds: number) {
      clock.offset += milliseconds;
    },
  };
  const seams = createSeams();
  const logged: string[] = [];
  let storage: Storage | undefined;
  let running: Host | undefined;
  const workspaceAuthentication = {
    authentication: {
      // A member's key is the member's own name. Any other key is a stranger's, and is not repeated.
      resolveApiKeyPrincipal: async (key: string) =>
        principalFromApiKey({
          subject: MEMBERS.some(([actorId]) => actorId === key) ? key : 'a-stranger',
          scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
        }),
    },
    workspace: {
      workspaceId,
      resolveMembership: async ({ subject }: { subject: string | undefined }) =>
        directory.get(subject ?? '') ?? null,
      resolveOwnerMembership: async (owner: string) => {
        await standing.before?.(owner);
        if (standing.failing) throw new Error('The planted directory failure.');
        return [...directory.values()].find((entry) => entry.owner === owner) ?? null;
      },
    },
  };

  async function start(port: number): Promise<Host> {
    const services = createDefaultRuntimeServices();
    running = await startHost({
      environment: { INTERBOROUGH_HOME: home, ...options.environment },
      // A host on a shared database and bucket reads its workspace from there, not from this home.
      ...(options.environment?.['INTERBOROUGH_DATABASE_URL'] === undefined ? { workspaceId } : {}),
      port,
      plugins: [],
      buildDirectory,
      log: (message) => logged.push(message),
      warn: (message) => logged.push(message),
      runtime: {
        ...services,
        ...(options.timers === undefined ? {} : { timers: options.timers }),
        clock: { now: clock.now, nowISO: () => new Date(clock.now()).toISOString() },
      },
      ...(options.apiPrincipal === undefined ? {} : { apiPrincipal: options.apiPrincipal }),
      decorateStorageForTesting: (real) => {
        const whole = options.storage ?? real;
        storage = options.rows ?? whole;
        return instrument(whole, options.rows, seams);
      },
      ...(options.solo === true ? {} : { workspaceAuthentication }),
      ...options.host,
    });
    return running;
  }

  await start(0);
  const host = () => running!;
  const port = () => Number(host().url.port);
  const origin = () => `http://127.0.0.1:${port()}`;

  /** One `interborough.workers.*` operation, as its caller's JSON-RPC request. */
  async function operation(
    actor: string,
    name: string,
    params: object = {},
    headers: Record<string, string> = {},
  ) {
    const response = await fetch(new URL('/bureau/jsonrpc', host().url), {
      method: 'POST',
      headers: {
        ...(actor === 'local' ? {} : { 'x-api-key': actor }),
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: `interborough.workers.${name}`,
        params,
      }),
    });
    const text = await response.text();
    // A fault an operation raises over JSON-RPC carries its HTTP status as well.
    if (response.status !== 200) {
      const fault = response.status === 403 ? 'Forbidden' : String(response.status);
      return { result: undefined, fault, reason: undefined, text };
    }
    const body = JSON.parse(text) as {
      result?: unknown;
      error?: { data?: { weftCode?: string; reason?: string } };
    };
    return {
      result: body.result,
      fault: body.error === undefined ? undefined : body.error.data?.weftCode,
      reason: body.error?.data?.reason,
      text,
    };
  }

  /** A new code, issued by `actor`. */
  async function code(actor = 'admin', label = 'laptop'): Promise<Code> {
    const answered = await operation(actor, 'pairing.create', { label });
    expect(answered.fault).toBeUndefined();
    return answered.result as Code;
  }

  async function list(actor = 'admin'): Promise<Listed[]> {
    const answered = await operation(actor, 'list');
    expect(answered.fault).toBeUndefined();
    return (answered.result as { workers: Listed[] }).workers;
  }

  async function revoke(installationId: string, actor = 'admin') {
    return operation(actor, 'revoke', { installationId });
  }

  /** Every stored enrollment row, as text, by key. */
  async function rows(prefix: string = ''): Promise<[string, string][]> {
    const found: [string, string][] = [];
    for await (const [key, value] of storage!.scan(`${ROWS}${prefix}`)) {
      found.push([key, new TextDecoder().decode(value)]);
    }
    return found;
  }

  async function pairingRow(installationId: string): Promise<string | undefined> {
    const bytes = await storage!.get(`${ROWS}pairing:${installationId}`);
    return bytes === null ? undefined : new TextDecoder().decode(bytes);
  }

  async function record(installationId: string) {
    const text = await pairingRow(installationId);
    if (text === undefined) return undefined;
    return JSON.parse(text) as {
      record: {
        state: string;
        generation: number;
        keyId: string;
        ownerId: string;
        scopeId: string;
        origin: string;
        attemptId: string;
      };
      keyDigest: string;
      responsible: { owner: string; actorId: string };
    };
  }

  /** How many pairing records are granted: state `active`. */
  async function grants(): Promise<number> {
    const found = await rows('pairing:');
    return found.filter(
      ([, text]) => (JSON.parse(text) as { record: { state: string } }).record.state === 'active',
    ).length;
  }

  const audit = async () => (await host().bureau.internals.auditTrail?.query()) ?? [];

  async function close(): Promise<void> {
    await running?.close();
    running = undefined;
    await rm(home, { recursive: true, force: true });
  }

  return {
    home,
    workspaceId,
    directory,
    standing,
    clock,
    seams,
    logged,
    host,
    port,
    origin,
    operation,
    code,
    list,
    revoke,
    rows,
    record,
    grants,
    audit,
    storage: () => storage!,
    /**
     * Closes the host, runs `whileClosed`, and opens it again on the same home, on the same port
     * unless told.
     */
    async restart(on: number = port(), whileClosed?: () => Promise<void>): Promise<void> {
      await running!.close();
      await whileClosed?.();
      await start(on);
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

/** A demotion, a removal or a failing directory, undone by the function it returns. */
export function loseStanding(
  world: World,
  how: 'demoted' | 'removed' | 'failing',
  actorId = 'admin',
): () => void {
  const before = world.directory.get(actorId)!;
  if (how === 'demoted') {
    world.directory.set(actorId, {
      ...before,
      membershipRevision: 'revision-2',
      capabilities: ['workspace:use'],
    });
  } else if (how === 'removed') world.directory.delete(actorId);
  else world.standing.failing = true;
  return () => {
    world.standing.failing = false;
    world.directory.set(actorId, before);
  };
}

/** One machine request, with whatever headers a test chooses. */
export async function machine(
  world: World,
  route: 'generation' | 'observe' | 'command' | 'position',
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const response = await fetch(`${world.origin()}/worker-pairing/v1/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}

export type Key = { keyId: string; secret: string };

export const newKey = (): Key => ({
  keyId: crypto.randomUUID(),
  secret: `${SECRET_MARKER}-${crypto.randomUUID()}`,
});

export const proof = (key: Key): Record<string, string> => ({
  authorization: `Bearer ${key.secret}`,
  'x-corvidae-key-id': key.keyId,
});

/**
 * The machine side spoken by hand, for what the shipped client never sends: one installation, one
 * attempt and one key, which a test changes at will.
 */
export function peer(world: World, scopeId: string): Peer {
  const self: Peer = {
    installationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    key: newKey(),
    origin: world.origin(),
    destination: (): { origin: string; scopeId: string; installationId: string } => ({
      origin: self.origin,
      scopeId,
      installationId: self.installationId,
    }),
    command(
      fields: object,
      headers: Record<string, string> = {},
      replacement?: Key,
    ): Promise<Answer> {
      return machine(
        world,
        'command',
        {
          command: { version: 1, ...self.destination(), ...fields },
          ...(replacement === undefined ? {} : { replacement }),
        },
        { ...proof(self.key), ...headers },
      );
    },
    start(code: string | undefined, previousGeneration = 0): Promise<Answer> {
      return self.command(
        { kind: 'start', attemptId: self.attemptId, previousGeneration },
        code === undefined ? {} : { 'x-corvidae-owner-code': code },
      );
    },
    claim(generation = 1): Promise<Answer> {
      return self.command({ kind: 'claim', attemptId: self.attemptId, generation });
    },
    rotate(replacement: Key, generation = 1): Promise<Answer> {
      return self.command({ kind: 'rotate', generation }, {}, replacement);
    },
    observe(key: Key = self.key, attemptId: string = self.attemptId): Promise<Answer> {
      return machine(world, 'observe', { ...self.destination(), attemptId }, proof(key));
    },
    position(stands, mode = 'take', key = self.key): Promise<Answer> {
      const body = { ...self.destination(), attemptId: self.attemptId, ...stands, mode };
      return machine(world, 'position', body, proof(key));
    },
    generation(): Promise<Answer> {
      return machine(world, 'generation', self.destination());
    },
    /** Starts with a new code and claims: one grant. */
    async pair(code: string): Promise<void> {
      expect(await pluck(self.start(code), 'json')).toEqual({ ok: true });
      expect(await pluck(self.claim(), 'json')).toEqual({ ok: true });
    },
  };
  return self;
}

export type Peer = {
  installationId: string;
  attemptId: string;
  key: Key;
  origin: string;
  destination(): { origin: string; scopeId: string; installationId: string };
  command(fields: object, headers?: Record<string, string>, replacement?: Key): Promise<Answer>;
  start(code: string | undefined, previousGeneration?: number): Promise<Answer>;
  claim(generation?: number): Promise<Answer>;
  rotate(replacement: Key, generation?: number): Promise<Answer>;
  observe(key?: Key, attemptId?: string): Promise<Answer>;
  /** Presents where the home stands (COR-3663). */
  position(
    stands: { count: number; marker: string },
    mode?: 'take' | 'compare',
    key?: Key,
  ): Promise<Answer>;
  generation(): Promise<Answer>;
  /** Starts with a new code and claims: one grant. */
  pair(code: string): Promise<void>;
};

/** The status a machine answer carries, if it carries one. */
export const stateOf = (answer: Answer): unknown =>
  (answer.json?.['status'] as { state?: unknown } | undefined)?.state;

export const REFUSED = { ok: false, reason: 'refused' };

/**
 * The host side of one Worker installation: the real binding, over the same four paths and
 * headers as the shipped command's client, with its own storage and secret store.
 */
export function installation(
  world: World,
  scopeId: string,
  options: { origin?: string; now?: () => number } = {},
) {
  const origin = options.origin ?? world.origin();
  const storage = new MemoryStorage();
  const secrets = new Map<string, string>();
  const issued: { keyId: string; secret: string }[] = [];
  const held: { code: string | undefined } = { code: undefined };
  /** Every answer to the binding, for scans. */
  const answers: string[] = [];
  /** The answer to the next command of this kind is lost after the host has answered. */
  const lose: { command: string | undefined } = { command: undefined };

  async function post(path: string, body: object, headers: Record<string, string> = {}) {
    const response = await fetch(`${world.origin()}/worker-pairing/v1/${path}`, {
      method: 'POST',
      // The listener is on 127.0.0.1; `Host` carries the spelling the Worker pinned.
      headers: { 'content-type': 'application/json', host: new URL(origin).host, ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    answers.push(text);
    const sent = (body as { command?: { kind?: unknown } }).command?.kind;
    if (lose.command !== undefined && sent === lose.command) {
      lose.command = undefined;
      throw new Error('The answer was lost.');
    }
    if (response.status === 404) return undefined;
    if (response.status !== 200) throw new Error(`The host answered ${response.status}.`);
    return JSON.parse(text) as Record<string, unknown>;
  }

  const controller: WorkerController = {
    async readGeneration(destination) {
      const answer = await post('generation', destination);
      return answer?.['generation'] as number;
    },
    async observe(query, credential) {
      return (await post('observe', query, proof(credential))) as never;
    },
    async send(command, sent) {
      const owner = command.kind === 'start' || command.kind === 'revoke';
      const answer = await post(
        'command',
        {
          command,
          ...(sent.replacement === undefined ? {} : { replacement: sent.replacement }),
        },
        {
          ...(sent.credential === undefined ? {} : proof(sent.credential)),
          ...(owner && held.code !== undefined ? { 'x-corvidae-owner-code': held.code } : {}),
        },
      );
      return { ok: answer?.['ok'] === true };
    },
    async position(request, credential) {
      return (await post('position', request, proof(credential))) as never;
    },
  };

  const binding = createWorkerBinding(
    { origin, scopeId },
    {
      storage,
      secrets: {
        put: async (reference, secret) => void secrets.set(reference, secret),
        get: async (reference) => secrets.get(reference),
        delete: async (reference) => void secrets.delete(reference),
      },
      controller,
      now: options.now ?? world.clock.now,
      createCredential: async () => {
        const key = newKey();
        issued.push(key);
        return key;
      },
    },
  );

  return {
    binding,
    issued,
    held,
    answers,
    lose,
    async pair(code: string) {
      held.code = code;
      return binding.enroll({ confirm: async () => true });
    },
    async installationId(): Promise<string> {
      const status = await binding.status();
      return status.ok ? status.installationId! : '';
    },
  };
}

/** A code and an installation paired with it. */
export async function paired(world: World, actor = 'admin', label = 'laptop') {
  const issued = await world.code(actor, label);
  const worker = installation(world, issued.scopeId);
  expect(await worker.pair(issued.code)).toMatchObject({ ok: true, generation: 1 });
  return { ...issued, worker, installationId: await worker.installationId() };
}
