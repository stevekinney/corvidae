/**
 * The pairing commands in process, over real storage and secret files, with the controller, the
 * prompts, the deadlines and the controller's clock in the test's hands.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { InputFailure } from '@lostgradient/terminal-prompt';
import {
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  ENROLLMENT_STORAGE_KEY,
  type EnrollmentRecord,
} from '@lostgradient/worker-host';

import type { CredentialInput } from './credential-input.ts';
import type { PairingPorts, PairingStatusReport, UnpairReport } from './pairing-commands.ts';
import { createPairingController, scopeId } from './pairing-controller.test-support.ts';
import { freshDirectory, invoke, removeFreshDirectories, snapshot } from './worker.test-support.ts';

const origin = 'https://control.example.test';
const otherOrigin = 'https://other.example.test';
const marker = 'MARKER-stored-credential';
const escape = '\u001b';

afterEach(removeFreshDirectories);

type Prompt = { readonly prompt: string; readonly echo: boolean };
/** What the operator does at a prompt: types a line, or the read fails. */
type Answer = string | InputFailure | ((signal: AbortSignal) => Promise<string>);

async function createWorld() {
  let now = Date.now();
  const controller = createPairingController(() => now);
  const home = freshDirectory('pairing');
  await invoke(['init', '--home', home]);

  const prompts: Prompt[] = [];
  const answers: Answer[] = [];
  const deadlines: { milliseconds: number; expire: () => void }[] = [];
  const state = {
    isTerminal: true,
    /** What `--code-stdin` and `--code-fd` hold. */
    protectedText: '',
    protectedSources: [] as ('stdin' | number)[],
    offline: false,
    respond: controller.handle,
    /** How many times a command gave the terminal back. */
    ended: 0,
  };
  const input: CredentialInput = {
    get isTerminal() {
      return state.isTerminal;
    },
    async readTerminal(prompt, echo, signal) {
      prompts.push({ prompt, echo });
      const answer = answers.shift();
      if (answer === undefined) throw new Error(`Unexpected prompt: ${prompt}`);
      if (typeof answer === 'function') return answer(signal);
      if (answer instanceof InputFailure) throw answer;
      return answer;
    },
    async readProtected(source) {
      state.protectedSources.push(source);
      return state.protectedText;
    },
    end: () => {
      state.ended += 1;
    },
  };

  async function run(argumentList: readonly string[], pairing: Partial<PairingPorts> = {}) {
    return invoke([...argumentList, '--home', home], {
      input,
      startDeadline: (milliseconds) => {
        const abort = new AbortController();
        deadlines.push({ milliseconds, expire: () => abort.abort() });
        return { signal: abort.signal, cancel: () => undefined };
      },
      transport: (request) =>
        state.offline
          ? Promise.reject(new Error(`${escape}[2J unreachable`))
          : state.respond(request),
      pairing: {
        createCredential: async () => ({ keyId: crypto.randomUUID(), secret: marker }),
        now: () => now,
        ...pairing,
      },
    });
  }

  /** `pair` at a terminal, typing a fresh code and then each answer. */
  async function pair(
    then: readonly Answer[] = ['yes'],
    options: { to?: string; pairing?: Partial<PairingPorts>; code?: string } = {},
  ) {
    answers.push(options.code ?? controller.issue('pair'), ...then);
    return run(['pair', '--origin', options.to ?? origin, '--scope', scopeId], options.pairing);
  }

  /** `pair` again, answering only these prompts: a kept attempt needs no new code. */
  async function resume(...then: readonly Answer[]) {
    answers.push(...then);
    return run(['pair', '--origin', origin, '--scope', scopeId]);
  }

  async function record(): Promise<EnrollmentRecord | undefined> {
    const path = join(home, 'enrollment.sqlite');
    if (!existsSync(path)) return undefined;
    using storage = new BunSQLiteStorage(path);
    const bytes = await storage.get(ENROLLMENT_STORAGE_KEY);
    if (bytes === null) return undefined;
    const decoded = decodeEnrollmentRecord(bytes);
    if (!decoded.ok) throw new Error(decoded.code);
    return decoded.record;
  }

  async function bindingState() {
    const found = await record();
    return found?.binding.state;
  }

  const secrets = () =>
    existsSync(join(home, 'secrets')) ? readdirSync(join(home, 'secrets')) : [];

  const controllerStates = () =>
    [...controller.bindings.values()].map(({ record: found }) => found.state);

  return {
    controller,
    home,
    prompts,
    answers,
    deadlines,
    state,
    run,
    pair,
    resume,
    record,
    bindingState,
    secrets,
    controllerStates,
    advance(milliseconds: number) {
      now += milliseconds;
    },
  };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** Storage whose write of a record in `state` fails, as a full or read-only disk would. */
function failingStorage(state: EnrollmentRecord['binding']['state']): Partial<PairingPorts> {
  return {
    openStorage(path) {
      const storage = new BunSQLiteStorage(path);
      const write = storage.conditionalBatch.bind(storage);
      storage.conditionalBatch = async (conditions, operations) => {
        for (const operation of operations) {
          if (operation.type !== 'put') continue;
          const decoded = decodeEnrollmentRecord(operation.value);
          if (decoded.ok && decoded.record.binding.state === state)
            throw new Error(`disk full ${marker}`);
        }
        return write(conditions, operations);
      };
      return storage;
    },
  };
}

const kinds = (world: World) => world.controller.commands.map(({ kind }) => kind);

describe('before anything is paired', () => {
  test.each([
    [['pair', '--origin', origin, '--scope', scopeId]],
    [['pairing', 'status']],
    [['unpair']],
  ])('%j without an installation says to run init', async (argumentList) => {
    const result = await invoke([...argumentList, '--home', freshDirectory('empty')]);
    expect(result.code).toBe(1);
    expect(result.errors).toContain('corvidae-worker init');
  });

  test('status and unpair report nothing paired and create no database', async () => {
    const world = await createWorld();
    const status = await world.run(['pairing', 'status', '--json']);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.output)).toEqual({
      version: 1,
      state: 'unpaired',
      generation: 0,
    } satisfies PairingStatusReport);
    const removed = await world.run(['unpair', '--json']);
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.output)).toEqual({
      version: 1,
      local: 'not_bound',
      remoteRevocation: 'not_applicable',
      secrets: 'removed',
    } satisfies UnpairReport);
    expect(existsSync(join(world.home, 'enrollment.sqlite'))).toBe(false);
    expect(world.prompts).toEqual([]);
  });

  test.each([
    'http://control.example.test',
    'https://MARKER-user:MARKER-password@control.example.test',
    'https://control.example.test/path',
    'https://control.example.test?token=MARKER',
    'https://control.example.test/',
    'MARKER-nonsense',
  ])('refuses the origin %s without repeating it', async (bad) => {
    const world = await createWorld();
    const result = await world.run(['pair', '--origin', bad, '--scope', scopeId]);
    expect(result.code).toBe(64);
    expect(result.errors).toContain('exact origin');
    expect(result.errors).not.toContain('MARKER');
    expect(world.prompts).toEqual([]);
    expect(world.controller.requests).toEqual([]);
  });

  test.each(['http://127.0.0.1:4100', 'http://localhost:4100', 'http://[::1]:4100'])(
    'accepts the loopback origin %s',
    async (local) => {
      const world = await createWorld();
      world.controller.identity.origin = local;
      const paired = await world.pair(['yes'], { to: local });
      expect(paired.code).toBe(0);
    },
  );

  test.each([
    [['pair', '--scope', scopeId], 'needs --origin'],
    [['pair', '--origin', origin], 'needs --scope'],
    [['pair', '--origin', origin, '--scope', 'MARKER-scope'], 'scope identifier'],
    [['pair', '--origin', origin, '--scope', scopeId, '--timeout', '0'], '--timeout needs'],
    [['pair', '--origin', origin, '--scope', scopeId, '--timeout', 'MARKER'], '--timeout needs'],
    [['pair', '--origin', origin, '--scope', scopeId, '--code-fd', '1'], '--code-fd needs'],
    [['pair', '--origin', origin, '--scope', scopeId, '--code-fd', 'MARKER'], '--code-fd needs'],
    [['pair', '--code-stdin', '--code-fd', '3'], 'one of'],
    [['pair', '--code', 'MARKER'], 'never taken from an argument'],
    [['pair', '--json'], '--json applies only'],
    [['unpair', '--origin', origin], '--origin does not apply'],
    [['pairing', 'MARKER'], 'Unknown command'],
  ])('refuses %j as a usage error', async (argumentList, words) => {
    const world = await createWorld();
    const result = await world.run(argumentList);
    expect(result.code).toBe(64);
    expect(result.errors).toContain(words);
    expect(result.errors).not.toContain('MARKER');
    expect(world.prompts).toEqual([]);
  });

  test('without a terminal, needs both a protected code and --yes', async () => {
    const world = await createWorld();
    world.state.isTerminal = false;
    const pairArguments = ['pair', '--origin', origin, '--scope', scopeId];
    const noCode = await world.run([...pairArguments, '--yes']);
    expect([noCode.code, noCode.errors.includes('--code-stdin')]).toEqual([64, true]);
    world.state.protectedText = world.controller.issue('pair');
    const noApproval = await world.run([...pairArguments, '--code-stdin']);
    expect([noApproval.code, noApproval.errors.includes('--yes')]).toEqual([64, true]);
    expect(world.state.protectedSources).toEqual([]);
    const paired = await world.run([...pairArguments, '--code-fd', '7', '--yes']);
    expect(paired.code).toBe(0);
    expect(paired.errors).toContain(`Controller:   ${origin}`);
    expect(world.state.protectedSources).toEqual([7]);
    expect(world.prompts).toEqual([]);
  });

  test.each([
    ['', 'No pairing code'],
    ['two words', 'not a code'],
    ['MARKER\u001bcode', 'not a code'],
  ])('refuses the code %j before contacting anyone', async (code, words) => {
    const world = await createWorld();
    const result = await world.pair([], { code });
    expect(result.code).toBe(3);
    expect(result.errors).toContain(words);
    expect(result.errors).not.toContain('MARKER');
    expect(world.controller.requests).toEqual([]);
    expect(await world.record()).toBeUndefined();
  });

  test('a code prompt that times out changes nothing', async () => {
    const world = await createWorld();
    world.answers.push(new InputFailure('timed_out'));
    const result = await world.run([
      'pair',
      '--origin',
      origin,
      '--scope',
      scopeId,
      '--timeout',
      '30',
    ]);
    expect(result.code).toBe(3);
    expect(result.errors).toContain('within 30 seconds');
    expect(world.deadlines.map(({ milliseconds }) => milliseconds)).toEqual([30_000]);
    expect(await world.record()).toBeUndefined();
  });

  test('an unreachable controller leaves nothing, and a retry pairs', async () => {
    const world = await createWorld();
    world.state.offline = true;
    const offline = await world.pair([]);
    expect(offline.code).toBe(3);
    expect(offline.errors).toContain('could not be reached');
    expect(offline.errors).not.toContain(escape);
    expect(await world.record()).toBeUndefined();
    world.state.offline = false;
    const retried = await world.pair();
    expect(retried.code).toBe(0);
  });
});

describe('confirmation', () => {
  test('shows the origin, scope and installation that are used', async () => {
    const world = await createWorld();
    const paired = await world.pair();
    expect(paired.code).toBe(0);
    const installation = (await world.record())!.installationId;
    expect(paired.errors).toContain(`Controller:   ${origin}`);
    expect(paired.errors).toContain(`Scope:        ${scopeId}`);
    expect(paired.errors).toContain(`Installation: ${installation}`);
    expect([...world.controller.bindings.values()].map(({ record }) => record)).toMatchObject([
      { origin, scopeId, installationId: installation },
    ]);
    expect(world.prompts).toEqual([
      { prompt: 'Pairing code: ', echo: false },
      { prompt: 'Type yes to pair: ', echo: true },
    ]);
  });

  test.each(['no', '', 'y'])(
    'answering %j claims nothing, and pairing works once the attempt expires',
    async (answer) => {
      const world = await createWorld();
      const declined = await world.pair([answer]);
      expect(declined.code).toBe(3);
      expect(declined.errors).toContain('not confirmed');
      expect(declined.errors).toContain('keeps the declined attempt until');
      expect(kinds(world)).toEqual(['start']);
      expect(await world.bindingState()).toBe('unpaired');
      expect(world.secrets()).toEqual([]);

      const early = await world.pair([]);
      expect(early.code).toBe(3);
      expect(early.errors).toContain('earlier attempt');
      expect(await world.bindingState()).toBe('unpaired');

      world.advance(300_000);
      const retried = await world.pair();
      expect(retried.code).toBe(0);
      expect(world.controllerStates()).toEqual(['active']);
      expect(world.secrets()).toHaveLength(1);
    },
  );

  test.each(['timed_out', 'interrupted'] as const)(
    'a confirmation that %s keeps the attempt, and running pair again asks about it',
    async (reason) => {
      const world = await createWorld();
      const stopped = await world.pair([new InputFailure(reason)]);
      expect(stopped.code).toBe(3);
      expect(stopped.errors).toContain(
        reason === 'timed_out' ? 'within 120 seconds' : 'interrupted',
      );
      expect(await world.bindingState()).toBe('pairing');
      world.prompts.length = 0;
      const resumed = await world.resume('yes');
      expect(resumed.code).toBe(0);
      expect(world.prompts).toEqual([{ prompt: 'Type yes to pair: ', echo: true }]);
      expect(kinds(world)).toEqual(['start', 'claim']);
      expect(world.secrets()).toHaveLength(1);
    },
  );

  test('gives the confirmation its own deadline', async () => {
    const world = await createWorld();
    const result = await world.pair([
      (signal) => {
        const { promise, reject } = Promise.withResolvers<string>();
        signal.addEventListener('abort', () => reject(new InputFailure('timed_out')));
        world.deadlines.at(-1)!.expire();
        return promise;
      },
    ]);
    expect(result.code).toBe(3);
    expect(result.errors).toContain('Not confirmed');
  });

  test('a generation replaced while the operator decided is not claimed', async () => {
    const world = await createWorld();
    const result = await world.pair([
      async () => {
        for (const found of world.controller.bindings.values())
          found.record = { ...found.record, generation: found.record.generation + 1 };
        return 'yes';
      },
    ]);
    expect(result.code).toBe(3);
    expect(await world.bindingState()).not.toBe('active');
    expect(world.controllerStates()).toEqual(['confirmed']);
  });
});

describe('after the controller has been asked', () => {
  test('a controller reached under an origin that is not its own records nothing', async () => {
    const world = await createWorld();
    const result = await world.pair([], { to: otherOrigin });
    expect(result.code).toBe(3);
    expect(world.controller.bindings.size).toBe(0);
  });

  test('a kept attempt the controller never received asks for the code when it sends it', async () => {
    const world = await createWorld();
    world.state.respond = async (request) => {
      if (request.url.endsWith('/command')) throw new Error('lost before arrival');
      return world.controller.handle(request);
    };
    const lost = await world.pair([]);
    expect(lost.code).toBe(3);
    expect(await world.bindingState()).toBe('pairing');
    world.state.respond = world.controller.handle;

    const unanswered = await world.resume(new InputFailure('timed_out'));
    expect(unanswered.code).toBe(3);
    expect(unanswered.errors).toContain('The attempt is kept');
    expect(await world.bindingState()).toBe('pairing');

    const empty = await world.resume('');
    expect(empty.errors).toContain('No pairing code was entered. The attempt is kept');

    const sent = await world.resume(world.controller.issue('pair'), 'yes');
    expect(sent.code).toBe(0);
    expect(world.controllerStates()).toEqual(['active']);
  });
  test('an answer about another origin makes no binding', async () => {
    const world = await createWorld();
    world.state.respond = async (request) => {
      const response = await world.controller.handle(request);
      const text = await response.text();
      return new Response(text.replaceAll(origin, otherOrigin), { status: response.status });
    };
    const result = await world.pair([]);
    expect(result.code).toBe(3);
    expect(kinds(world)).toEqual(['start']);
    expect(await world.bindingState()).toBe('pairing');
  });

  test('a failed save after the claim says what happened there, and a retry finishes', async () => {
    const world = await createWorld();
    const failed = await world.pair(['yes'], { pairing: failingStorage('active') });
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain('The controller accepted this installation');
    expect(failed.errors).toContain('could not be saved');
    expect(failed.errors).not.toContain(marker);
    expect(world.controllerStates()).toEqual(['active']);
    expect(await world.bindingState()).toBe('confirmed');

    world.prompts.length = 0;
    const retried = await world.resume();
    expect(retried.code).toBe(0);
    expect(world.prompts).toEqual([]);
    expect(await world.bindingState()).toBe('active');
    expect(world.controller.bindings.size).toBe(1);
    expect(world.secrets()).toHaveLength(1);
  });

  test('a lost answer to the claim says the controller may have accepted it', async () => {
    const world = await createWorld();
    let claimed = false;
    world.state.respond = async (request) => {
      const body = await request.clone().text();
      const response = await world.controller.handle(request);
      claimed ||= body.includes('"kind":"claim"');
      if (claimed) throw new Error('lost');
      return response;
    };
    const result = await world.pair();
    expect(result.code).toBe(3);
    expect(result.errors).toContain('may have accepted');
  });

  test('a secret that cannot be stored says nothing about the controller', async () => {
    const world = await createWorld();
    writeFileSync(join(world.home, 'secrets'), 'not a directory');
    const failed = await world.pair([]);
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain('secret store');
    expect(failed.errors).not.toContain('controller');
    expect(world.controller.bindings.size).toBe(0);
    rmSync(join(world.home, 'secrets'));
    const retried = await world.pair();
    expect(retried.code).toBe(0);
  });

  test.each([origin, otherOrigin])(
    'a paired installation refuses to pair again with %s, before asking for a code',
    async (to) => {
      const world = await createWorld();
      await world.pair();
      const before = world.controller.requests.length;
      world.prompts.length = 0;
      const again = await world.run(['pair', '--origin', to, '--scope', scopeId]);
      expect(again.code).toBe(3);
      expect(again.errors).toContain(to === origin ? 'already paired' : 'Run unpair first');
      expect(world.prompts).toEqual([]);
      expect(world.controller.requests).toHaveLength(before);
    },
  );
});

describe('unpair', () => {
  async function paired() {
    const world = await createWorld();
    await world.pair();
    world.prompts.length = 0;
    return world;
  }

  test('stops admission before it asks the controller', async () => {
    const world = await paired();
    const held = world.controller.hold('revoke');
    world.answers.push(world.controller.issue('revoke'));
    const removing = world.run(['unpair']);
    await held.entered;
    expect(await world.bindingState()).toBe('unpairing');
    held.release();
    const removed = await removing;
    expect(removed.code).toBe(0);
    expect(removed.output).toContain('confirmed the revocation');
    expect(world.prompts).toEqual([
      { prompt: 'Owner revocation code (press Enter if you have none): ', echo: false },
    ]);
  });

  test.each([
    ['no owner code', false],
    ['no controller', true],
  ])('with %s removes the secret and does not claim revocation', async (_name, offline) => {
    const world = await paired();
    world.state.offline = offline;
    world.answers.push('');
    const removed = await world.run(['unpair', '--json']);
    expect(removed.code).toBe(4);
    expect(JSON.parse(removed.output)).toEqual({
      version: 1,
      local: 'removed',
      remoteRevocation: 'unconfirmed',
      secrets: 'removed',
    } satisfies UnpairReport);
    expect(world.secrets()).toEqual([]);
    const status = await world.run(['pairing', 'status', '--json']);
    expect(status.code).toBe(4);
    expect(JSON.parse(status.output)).toMatchObject({
      state: 'unpaired',
      origin,
      remoteRevocation: 'unconfirmed',
    });
  });

  test('confirms a revocation the owner already made, with no code', async () => {
    const world = await paired();
    await world.controller.ownerRevokes((await world.record())!.installationId);
    world.state.isTerminal = false;
    const removed = await world.run(['unpair']);
    expect(removed.code).toBe(0);
    expect(removed.output).toContain('confirmed the revocation');
    expect(world.prompts).toEqual([]);
  });

  test.each(['timed_out', 'interrupted'] as const)(
    'has stopped admission when its code prompt %s, and removes the binding all the same',
    async (reason) => {
      const world = await paired();
      let atPrompt: string | undefined;
      world.answers.push(async () => {
        atPrompt = await world.bindingState();
        throw new InputFailure(reason);
      });
      const result = await world.run(['unpair']);
      expect(atPrompt).toBe('unpairing');
      expect(result.code).toBe(4);
      expect(result.errors).toContain('Removing the pairing without it');
      expect(world.secrets()).toEqual([]);
    },
  );

  test.each([
    ['expired', 'has expired', (code: { expiresAt: number }) => (code.expiresAt = 0)],
    ['used', 'already used', (code: { used: boolean }) => (code.used = true)],
  ])('with an %s revocation code says why it is not confirmed', async (_name, words, spoil) => {
    const world = await paired();
    const code = world.controller.issue('revoke', 'MARKER-revocation');
    spoil(world.controller.codes.get(code)!);
    world.answers.push(code);
    const removed = await world.run(['unpair']);
    expect(removed.code).toBe(4);
    expect(removed.errors).toContain(words);
    expect(removed.errors).not.toContain('MARKER');
  });

  test('says to revoke on the controller when pairing again after an unconfirmed removal', async () => {
    const world = await paired();
    world.answers.push('');
    await world.run(['unpair']);
    const again = await world.pair([]);
    expect(again.code).toBe(3);
    expect(again.errors).toContain('active pairing');
    expect(again.errors).not.toContain('five minutes');
  });

  test('pairing status changes nothing in the home', async () => {
    const world = await paired();
    // `-shm` is SQLite's in-memory index of the write-ahead log, which every reader marks.
    const stored = () => {
      const { 'enrollment.sqlite-shm': _index, ...rest } = snapshot(world.home);
      return rest;
    };
    const before = stored();
    const asked = world.controller.requests.length;
    world.state.offline = true;
    const status = await world.run(['pairing', 'status']);
    await world.run(['pairing', 'status', '--json']);
    expect(status.code).toBe(0);
    expect(world.controller.requests).toHaveLength(asked);
    expect(stored()).toEqual(before);
  });

  test('a save that fails leaves the binding, and unpair works again', async () => {
    const world = await paired();
    world.answers.push('', '');
    const failed = await world.run(['unpair'], failingStorage('unpairing'));
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain('Run unpair again');
    expect(await world.bindingState()).toBe('active');
    const retried = await world.run(['unpair']);
    expect(retried.code).toBe(4);
  });

  test('says when a credential could not be deleted', async () => {
    const world = await paired();
    chmodSync(join(world.home, 'secrets'), 0o500);
    try {
      world.answers.push('');
      const result = await world.run(['unpair']);
      expect(result.code).toBe(3);
      expect(result.output).toContain('could not be deleted');
    } finally {
      chmodSync(join(world.home, 'secrets'), 0o700);
    }
    const again = await world.run(['unpair']);
    expect(world.secrets()).toEqual([]);
    expect(again.code).toBe(4);
  });

  test('an unfinished removal blocks pairing without a prompt, and unpair finishes it', async () => {
    const world = await paired();
    world.answers.push('', '');
    const stopped = await world.run(['unpair'], failingStorage('unpaired'));
    expect(stopped.code).toBe(3);
    expect(await world.bindingState()).toBe('unpairing');
    world.prompts.length = 0;
    const blocked = await world.run(['pair', '--origin', origin, '--scope', scopeId]);
    expect(blocked.code).toBe(3);
    expect(blocked.errors).toContain('Run unpair first');
    expect(world.prompts).toEqual([]);
    const finished = await world.run(['unpair']);
    expect(finished.code).toBe(4);
    expect(await world.bindingState()).toBe('unpaired');
  });

  test('a binding the host recorded as revoked is removed without asking for a code', async () => {
    const world = await paired();
    const record = (await world.record())!;
    if (record.binding.state !== 'active') throw new Error(record.binding.state);
    const { attemptId, principalId } = record.binding;
    {
      using storage = new BunSQLiteStorage(join(world.home, 'enrollment.sqlite'));
      await storage.put(
        ENROLLMENT_STORAGE_KEY,
        encodeEnrollmentRecord({
          ...record,
          binding: { state: 'revoked', attemptId, principalId },
        }),
      );
    }
    const blocked = await world.run(['pair', '--origin', origin, '--scope', scopeId]);
    expect(blocked.errors).toContain('Run unpair first');
    const removed = await world.run(['unpair']);
    expect(removed.code).toBe(0);
    expect(world.prompts).toEqual([]);
  });

  test('then allows another controller', async () => {
    const world = await paired();
    world.answers.push(world.controller.issue('revoke'));
    await world.run(['unpair']);
    // A second controller: this one holds the revoked binding for the first origin.
    const second = createPairingController();
    second.identity.origin = otherOrigin;
    world.state.respond = second.handle;
    const code = second.issue('pair');
    const moved = await world.pair(['yes'], { to: otherOrigin, code });
    expect(moved.code).toBe(0);
    expect((await world.record())!.controlPlane.origin).toBe(otherOrigin);
  });
});

describe('what is shown', () => {
  test('nothing a controller says reaches the terminal', async () => {
    const world = await createWorld();
    const hostile = `${escape}[2J${escape}]0;forged\u0007MARKER-exchange`;
    world.state.respond = async (request) => {
      const response = await world.controller.handle(request);
      if (!request.url.endsWith('/command')) return response;
      return Response.json(
        { ok: false, reason: hostile, message: hostile },
        { headers: { 'x-note': 'MARKER-exchange' } },
      );
    };
    const refused = await world.pair([]);
    expect(refused.code).toBe(3);
    world.state.respond = async () => new Response(hostile, { status: 500 });
    const broken = await world.pair([]);
    expect(broken.code).toBe(3);
    const shown = refused.output + refused.errors + broken.output + broken.errors;
    expect(shown).not.toContain(escape);
    expect(shown).not.toContain('MARKER');
  });

  test('no status or result carries the code, the credential or an exchange field', async () => {
    const world = await createWorld();
    world.state.respond = async (request) => {
      const response = await world.controller.handle(request);
      if (!request.url.endsWith('/command')) return response;
      const body = (await response.json()) as object;
      return Response.json({ ...body, token: 'MARKER-exchange' });
    };
    const code = world.controller.issue('pair', 'MARKER-code');
    const results = [await world.pair(['yes'], { code })];
    results.push(await world.run(['pairing', 'status']));
    results.push(await world.run(['pairing', 'status', '--json']));
    results.push(await world.run(['status']));
    results.push(await world.run(['status', '--json']));
    results.push(await world.run(['--help']));
    world.answers.push(world.controller.issue('revoke', 'MARKER-revocation'));
    results.push(await world.run(['unpair', '--json']));
    expect(results.map((result) => result.code)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(results.map((result) => result.output + result.errors).join('')).not.toContain('MARKER');
  });

  test.each([
    ['newer', '{"version":2}', 'newer version'],
    ['malformed', '{"version":1}', 'not valid'],
  ])('a %s record is refused and left as it is', async (_name, stored, words) => {
    const world = await createWorld();
    const path = join(world.home, 'enrollment.sqlite');
    {
      using storage = new BunSQLiteStorage(path);
      await storage.put(ENROLLMENT_STORAGE_KEY, new TextEncoder().encode(stored));
    }
    for (const argumentList of [['pairing', 'status'], ['unpair']]) {
      const result = await world.run(argumentList);
      expect(result.code).toBe(3);
      expect(result.errors).toContain(words);
    }
    using storage = new BunSQLiteStorage(path);
    expect(new TextDecoder().decode((await storage.get(ENROLLMENT_STORAGE_KEY))!)).toBe(stored);
  });

  test('refuses a database that is a link', async () => {
    const world = await createWorld();
    const elsewhere = join(freshDirectory('elsewhere'), 'database');
    writeFileSync(elsewhere, '');
    symlinkSync(elsewhere, join(world.home, 'enrollment.sqlite'));
    const result = await world.run(['pairing', 'status']);
    expect(result.code).toBe(3);
    expect(result.errors).toContain('not a regular file');
  });
});

describe('a revocation that was never confirmed', () => {
  async function unrevoked() {
    const world = await createWorld();
    await world.pair();
    world.answers.push('');
    await world.run(['unpair']);
    world.prompts.length = 0;
    return world;
  }

  /** A controller at `otherOrigin`, which every later request reaches. */
  function moveTo(world: World) {
    const second = createPairingController();
    second.identity.origin = otherOrigin;
    world.state.respond = second.handle;
    return second;
  }

  const elsewhere = ['pair', '--origin', otherOrigin, '--scope', scopeId];

  test.each([
    ['controller', otherOrigin, scopeId],
    ['scope', origin, '10000000-0000-4000-8000-000000000009'],
  ])('refuses another %s and keeps naming the first', async (_name, to, scope) => {
    const world = await unrevoked();
    const before = await world.record();
    const asked = world.controller.requests.length;
    const refused = await world.run(['pair', '--origin', to, '--scope', scope]);
    expect(refused.code).toBe(3);
    expect(refused.errors).toContain(origin);
    expect(refused.errors).toContain(before!.installationId);
    expect(refused.errors).toContain('--forget-unrevoked');
    expect(world.prompts).toEqual([]);
    expect(world.controller.requests).toHaveLength(asked);
    expect(await world.record()).toEqual(before);
  });

  test('pairing with the same controller again is allowed, and clears it', async () => {
    const world = await unrevoked();
    await world.controller.ownerRevokes((await world.record())!.installationId);
    const paired = await world.pair();
    expect(paired.code).toBe(0);
    expect((await world.record())!.unpairedRevocation).toBeUndefined();
  });

  test('a kept attempt at that controller is finished or unpaired before anything else', async () => {
    const world = await unrevoked();
    await world.controller.ownerRevokes((await world.record())!.installationId);
    await world.pair([new InputFailure('timed_out')]);
    expect(await world.bindingState()).toBe('pairing');
    const refused = await world.run(elsewhere);
    expect(refused.code).toBe(3);
    expect(refused.errors).toContain('Run unpair first');
    expect(refused.errors).not.toContain('--forget-unrevoked');
  });

  test('--forget-unrevoked says what is given up and never blames the new controller', async () => {
    const world = await unrevoked();
    const { installationId } = (await world.record())!;
    moveTo(world);
    world.answers.push('unknown-code');
    const failed = await world.run([...elsewhere, '--forget-unrevoked']);
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain(
      `${origin} may still accept installation ${installationId}. Revoke it there.`,
    );
    const status = await world.run(['pairing', 'status']);
    expect(status.code).toBe(0);
    expect(status.output).not.toContain('REVOCATION');
    const removed = await world.run(['unpair']);
    expect(removed.output).not.toContain('REVOCATION');
  });

  test('--forget-unrevoked forgets nothing when the new controller is unreachable', async () => {
    const world = await unrevoked();
    const before = await world.record();
    world.state.offline = true;
    world.answers.push('unused-code');
    const failed = await world.run([...elsewhere, '--forget-unrevoked']);
    expect(failed.code).toBe(3);
    const after = await world.record();
    expect([after!.controlPlane, after!.unpairedRevocation]).toEqual([
      before!.controlPlane,
      'unconfirmed',
    ]);
  });

  test('--forget-unrevoked then pairs with the other controller', async () => {
    const world = await unrevoked();
    const second = moveTo(world);
    world.answers.push(second.issue('pair'), 'yes');
    const moved = await world.run([...elsewhere, '--forget-unrevoked']);
    expect(moved.code).toBe(0);
    expect((await world.record())!.controlPlane.origin).toBe(otherOrigin);
  });
});

describe('a claim that did not finish', () => {
  /** After the claim is sent, every status read answers as `after` says. */
  function answerAfterClaim(
    world: World,
    after: (response: Response) => Response | Promise<Response>,
    claim?: () => Response,
  ): void {
    let claimed = false;
    world.state.respond = async (request) => {
      const sent = await request.clone().text();
      const isClaim = sent.includes('"kind":"claim"');
      if (isClaim && claim) {
        claimed = true;
        return claim();
      }
      const response = await world.controller.handle(request);
      claimed ||= isClaim;
      return claimed && request.url.endsWith('/observe') ? after(response) : response;
    };
  }

  test('confirmed after the attempt expired says so, and offers no removal', async () => {
    const world = await createWorld();
    const result = await world.pair([
      async () => {
        world.advance(300_000);
        return 'yes';
      },
    ]);
    expect(result.code).toBe(3);
    expect(result.errors).toContain('attempt expired');
    expect(result.errors).not.toContain('may have accepted');
    expect(result.errors).not.toContain('unpair');
    expect(await world.bindingState()).toBe('unpaired');
  });

  test.each([
    ['accepted', undefined],
    ['refused', () => Response.json({ ok: false, reason: 'refused' })],
  ])('a claim %s and then answered 404 is kept until unpair', async (_name, claim) => {
    const world = await createWorld();
    answerAfterClaim(world, () => new Response(null, { status: 404 }), claim);
    const failed = await world.pair();
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain('unpair to remove it');
    expect(await world.bindingState()).toBe('confirmed');

    const again = await world.resume();
    expect(again.code).toBe(3);
    // No claim was sent by this run, and the stored attempt still says one may have been.
    expect(again.errors).toContain('may have accepted');
    expect(await world.bindingState()).toBe('confirmed');

    world.answers.push('');
    const removed = await world.run(['unpair']);
    expect(removed.code).toBe(4);
    expect(removed.output).not.toContain('Nothing was removed');
    expect(removed.output).toContain('REVOCATION NOT CONFIRMED');
  });

  test('a controller that revoked the attempt leaves nothing to remove', async () => {
    const world = await createWorld();
    answerAfterClaim(world, async (response) => {
      const view = (await response.json()) as { status: object };
      return Response.json({ ...view, status: { ...view.status, state: 'revoked' } });
    });
    const failed = await world.pair();
    expect(failed.code).toBe(3);
    expect(failed.errors).toContain('revoked');
    expect(failed.errors).not.toContain('unpair');
    expect(await world.bindingState()).toBe('unpaired');
  });
});

describe('files left behind', () => {
  test('a command gives the terminal back, however it ends', async () => {
    const world = await createWorld();
    await world.pair([new InputFailure('interrupted')]);
    expect(world.state.ended).toBe(1);
    await world.resume('yes');
    expect(world.state.ended).toBe(2);
    world.answers.push('');
    await world.run(['unpair']);
    expect(world.state.ended).toBe(3);
  });

  test('a status read leaves an empty database as it is and says so', async () => {
    const world = await createWorld();
    const path = join(world.home, 'enrollment.sqlite');
    writeFileSync(path, '');
    const status = await world.run(['pairing', 'status']);
    expect(status.code).toBe(3);
    expect(status.errors).toContain('is empty');
    expect(statSync(path).size).toBe(0);
    expect(existsSync(`${path}-wal`)).toBe(false);
    const removed = await world.run(['unpair']);
    expect(removed.output).toContain('Not paired');
    expect(statSync(path).size).toBe(0);
    const paired = await world.pair();
    expect(paired.code).toBe(0);
  });

  const staged = '20000000-0000-4000-8000-000000000001.30000000-0000-4000-8000-000000000002.tmp';

  test.each(['pair', 'unpair'] as const)(
    '%s deletes a secret a crash left half written',
    async (command) => {
      const world = await createWorld();
      mkdirSync(join(world.home, 'secrets'), { mode: 0o700 });
      const path = join(world.home, 'secrets', staged);
      writeFileSync(path, marker);
      await world.run(['pairing', 'status']);
      expect(existsSync(path)).toBe(true);
      if (command === 'pair') await world.pair();
      else await world.run(['unpair']);
      expect(existsSync(path)).toBe(false);
    },
  );
});
