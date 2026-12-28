/**
 * The position of a Worker's home: its row, what `open` and a paid call do with it, and what is left
 * when a step fails. The controller here judges positions by the shared contract's own rule.
 */
import type { MemoryStorage } from '@lostgradient/storage';
import { quietFor } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';

import { ENROLLMENT_STORAGE_KEY } from './enrollment-store.ts';
import type { WorkerCallRecorder, WorkerController } from './types.ts';
import {
  createEnrolledMachine,
  modelCall,
  recordOf,
  type EnrolledMachine,
} from './weft-worker.test-support.ts';
import {
  admit,
  approving,
  closed,
  createInstallation,
  identifier,
  installationIdOf,
  type Fault,
  type Installation,
} from './worker-host.test-support.ts';
import { decodeWorkerPosition, WORKER_POSITION_STORAGE_KEY } from './worker-position.ts';

const bytesOf = (text: string) => new TextEncoder().encode(text);

async function positionText(base: MemoryStorage): Promise<string | undefined> {
  const bytes = await base.get(WORKER_POSITION_STORAGE_KEY);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

async function countOf(base: MemoryStorage): Promise<number | undefined> {
  const text = await positionText(base);
  return text === undefined ? undefined : (JSON.parse(text) as { count: number }).count;
}

/** Everything in a home's storage at one instant, and how to put it back. */
async function copyOf(base: MemoryStorage) {
  const entries = await Array.fromAsync(base.scan(''));
  return async () => {
    for await (const [key] of base.scan('')) await base.delete(key);
    for (const [key, value] of entries) await base.put(key, value);
  };
}

async function enrolled(): Promise<Installation> {
  const installation = createInstallation();
  expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
  return installation;
}

/** One machine whose calls are recorded by its own binding, and the host that process has open. */
async function working() {
  let host: ReturnType<Installation['host']>;
  const machine = await createEnrolledMachine({
    record: (): WorkerCallRecorder => (conditions, operations) =>
      host.recordCall(conditions, operations),
  });
  const { installation } = machine;
  host = installation.host();
  let session = await admit(host);
  return {
    machine,
    base: installation.base,
    control: installation.control,
    faults: installation.faults,
    call: (operationId: string) => modelCall(machine, { operationId }),
    get session() {
      return session;
    },
    /** The process ends and another starts over the same home. */
    async restart() {
      machine.restart();
      host = installation.host();
      const opened = await host.open();
      if (opened.ok) session = opened.session;
      return opened;
    },
  };
}

const step = (operationId: string) => `worker-host:model-step:${operationId}`;

async function expectNothingLeft(machine: EnrolledMachine, operationId: string): Promise<void> {
  expect(await recordOf(machine, operationId)).toBeUndefined();
  expect(await machine.records.get(step(operationId))).toBeNull();
  expect(machine.state.events).toEqual([]);
}

describe('the stored row', () => {
  const marker = identifier(7);

  test('is made by the first open, with exactly its three fields', async () => {
    const installation = await enrolled();
    expect(await positionText(installation.base)).toBeUndefined();
    await admit(installation.host());
    const text = await positionText(installation.base);
    const { marker: made } = JSON.parse(text!) as { marker: string };
    const { binding } = await installation.record();
    if (binding.state !== 'active') throw new Error(binding.state);
    expect(text).toBe(`{"version":1,"count":1,"marker":"${made}"}`);
    expect(installation.control.presented).toEqual([
      {
        origin: 'https://control.example.test',
        scopeId: '10000000-0000-4000-8000-000000000001',
        installationId: await installationIdOf(installation),
        attemptId: binding.attemptId,
        count: 1,
        marker: made,
        mode: 'take',
      },
    ]);
  });

  test.each([
    ['damaged text', '{'],
    ['no version', `{"count":1,"marker":"${marker}"}`],
    ['an older version', `{"version":0,"count":1,"marker":"${marker}"}`],
    ['a count of zero', `{"version":1,"count":0,"marker":"${marker}"}`],
    ['a fraction', `{"version":1,"count":1.5,"marker":"${marker}"}`],
    ['an unsafe count', `{"version":1,"count":9007199254740992,"marker":"${marker}"}`],
    ['a marker that is no UUID', '{"version":1,"count":1,"marker":"one"}'],
    ['another field', `{"version":1,"count":1,"marker":"${marker}","x":1}`],
    ['other spacing', `{"version":1, "count":1,"marker":"${marker}"}`],
  ])('%s is refused as damaged', (_name, text) => {
    expect(decodeWorkerPosition(bytesOf(text))).toEqual({ ok: false, code: 'invalid_record' });
  });

  test('a newer version is refused as newer, whatever it holds', () => {
    expect(decodeWorkerPosition(bytesOf('{"version":2,"place":{}}'))).toEqual({
      ok: false,
      code: 'unsupported_version',
    });
  });

  test('reads what is written', () => {
    const position = { version: 1, count: 3, marker } as const;
    expect(decodeWorkerPosition(bytesOf(JSON.stringify(position)))).toEqual({ ok: true, position });
  });

  test('goes with the binding, damaged or not, and the next binding starts again', async () => {
    const installation = await enrolled();
    await admit(installation.host());
    await installation.base.put(WORKER_POSITION_STORAGE_KEY, bytesOf('{'));
    expect(await installation.host().unpair()).toMatchObject({ ok: true });
    expect(await positionText(installation.base)).toBeUndefined();
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    await admit(installation.host());
    expect(await countOf(installation.base)).toBe(1);
  });

  test('goes with a binding the owner revoked first', async () => {
    const installation = await enrolled();
    const session = await admit(installation.host());
    await installation.control.ownerRevokes(await installationIdOf(installation));
    await session.revalidate();
    expect(await positionText(installation.base)).toBeDefined();
    expect(await installation.host().unpair()).toMatchObject({ ok: true });
    expect(await positionText(installation.base)).toBeUndefined();
  });

  test('stays when the last write of an unpair fails, and the next unpair removes it', async () => {
    const installation = await enrolled();
    await admit(installation.host());
    installation.faults.plan({ kind: 'write', at: 2, mode: 'fail' });
    expect(await installation.host().unpair()).toEqual({ ok: false, code: 'storage_unavailable' });
    expect(await positionText(installation.base)).toBeDefined();
    installation.faults.plan(undefined);
    expect(await installation.host().unpair()).toMatchObject({ ok: true });
    expect(await positionText(installation.base)).toBeUndefined();
  });
});

describe('open', () => {
  test('presents the position after the controller says active and before it admits', async () => {
    const installation = await enrolled();
    const asking = installation.control.faults.hold('position');
    const opening = installation.host().open();
    await asking.entered;
    expect(installation.control.faults.counts.get('observe')).toBeGreaterThan(0);
    expect(await installation.record()).toMatchObject({ session: 0 });
    asking.release();
    expect(await opening).toMatchObject({ ok: true });
    expect(await installation.record()).toMatchObject({ session: 1 });
  });

  test('presents nothing for a binding the controller does not call active', async () => {
    const installation = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await installation.host().open()).toEqual({ ok: false, code: 'revoked' });
    expect(installation.control.presented).toEqual([]);
    expect(await positionText(installation.base)).toBeUndefined();
  });

  test('an older copy is refused, once for each open, and nothing is written', async () => {
    const { machine, base, control, call } = await working();
    const restore = await copyOf(base);
    expect(await call('operation-1').run()).toMatchObject({ status: 'completed' });
    await restore();
    const before = await Array.fromAsync(base.scan(''));
    const host = machine.installation.host();
    const asked = control.presented.length;
    expect(await host.open()).toEqual({ ok: false, code: 'old_copy' });
    expect(control.presented).toHaveLength(asked + 1);
    expect(await host.open()).toEqual({ ok: false, code: 'old_copy' });
    expect(await Array.fromAsync(base.scan(''))).toEqual(before);
  });

  test.each([
    ['a damaged row', '{', 'invalid_record'],
    ['a newer row', '{"version":2}', 'unsupported_version'],
  ] as const)('%s is refused, unasked and untouched', async (_name, text, code) => {
    const installation = await enrolled();
    await installation.base.put(WORKER_POSITION_STORAGE_KEY, bytesOf(text));
    expect(await installation.host().open()).toEqual({ ok: false, code });
    expect(installation.control.presented).toEqual([]);
    expect(await positionText(installation.base)).toBe(text);
  });

  test.each([
    ['no such path', async () => undefined],
    ['an answer of another shape', async () => ({ accepted: 'yes' })],
    ['an answer with another field', async () => ({ accepted: true, count: 1 })],
    [
      'no answer',
      async () => {
        throw new Error('gone');
      },
    ],
  ])('%s is no refusal: the next open may be admitted', async (_name, position) => {
    const installation = await enrolled();
    const { controller } = installation.control;
    const answering = controller.position;
    Object.assign(controller, { position });
    const host = installation.host();
    expect(await host.open()).toEqual({ ok: false, code: 'controller_unavailable' });
    Object.assign(controller, { position: answering });
    expect(await host.open()).toMatchObject({ ok: true });
  });

  /** Where `open` can stop: at the row it makes, at the answer, and at the session it writes. */
  test.each<[string, 'home' | 'controller', Fault]>([
    ['before its row is made', 'home', { kind: 'positionWrite', at: 1, mode: 'fail' }],
    ['after its row is made', 'home', { kind: 'positionWrite', at: 1, mode: 'lost' }],
    ['before the controller is asked', 'controller', { kind: 'position', at: 1, mode: 'fail' }],
    ['when the answer is lost', 'controller', { kind: 'position', at: 1, mode: 'lost' }],
    ['before the session is written', 'home', { kind: 'write', at: 1, mode: 'fail' }],
  ])('a home that stops %s is admitted at its next start', async (_name, side, fault) => {
    const installation = await enrolled();
    const faults = side === 'home' ? installation.faults : installation.control.faults;
    faults.plan(fault);
    expect(await installation.host().open()).toMatchObject({ ok: false });
    faults.plan(undefined);
    expect(await installation.host().open()).toMatchObject({ ok: true });
    expect(await countOf(installation.base)).toBe(1);
  });

  test('a binding replaced while the first row is made leaves no row behind', async () => {
    const installation = await enrolled();
    const reading = installation.faults.hold('positionRead');
    const opening = installation.host().open();
    await reading.entered;
    await installation.host().unpair();
    reading.release();
    expect(await opening).toEqual({ ok: false, code: 'conflict' });
    expect(await positionText(installation.base)).toBeUndefined();
  });

  test('two that make the first row present one marker', async () => {
    const installation = await enrolled();
    const reading = installation.faults.hold('positionRead');
    const slower = installation.host().open();
    await reading.entered;
    await admit(installation.host());
    const made = await positionText(installation.base);
    reading.release();
    expect(await slower).toEqual({ ok: false, code: 'conflict' });
    expect(await positionText(installation.base)).toBe(made);
    expect(installation.control.presented).toHaveLength(1);
  });
});

describe('a paid call', () => {
  test('is recorded with the next position, which is accepted before anything is sent', async () => {
    const { machine, base, control, call } = await working();
    const asking = control.faults.hold('position');
    const running = call('operation-1').run();
    await asking.entered;
    // Both are down, in one batch, and the provider has heard nothing.
    expect(await countOf(base)).toBe(2);
    expect(await recordOf(machine, 'operation-1')).toMatchObject({ state: 'sending' });
    expect(await base.get(step('operation-1'))).not.toBeNull();
    expect(machine.state.providerCalls).toEqual([]);
    asking.release();
    expect(await running).toMatchObject({ status: 'completed' });
    expect(control.presented.map(({ count }) => count)).toEqual([1, 2]);
    expect(new Set(control.presented.map(({ marker }) => marker)).size).toBe(2);
  });

  test('writes neither its record nor a position when the batch fails', async () => {
    const { machine, base, faults, call, control } = await working();
    faults.plan({ kind: 'positionWrite', at: 1, mode: 'fail' });
    expect(await call('operation-1').run()).toMatchObject({ status: 'disconnected' });
    expect(await countOf(base)).toBe(1);
    await expectNothingLeft(machine, 'operation-1');
    expect(control.presented).toHaveLength(1);
  });

  test('refused as an older copy ends denied, unsent, and closes the session', async () => {
    const running = await working();
    const { machine, base, control, call } = running;
    // The copy has made a call of its own, so it is ahead of this home.
    const [installationId] = control.positions.keys();
    const stands = control.positions.get(installationId!)!;
    control.positions.set(installationId!, { ...stands, count: 9, marker: identifier(99) });
    expect(await call('operation-1').run()).toMatchObject({ status: 'denied' });
    expect(machine.state.providerCalls).toEqual([]);
    await expectNothingLeft(machine, 'operation-1');
    expect(await countOf(base)).toBe(2);
    expect(running.session.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
    // The closed session records and presents nothing more.
    const asked = control.presented.length;
    expect(await call('operation-2').run()).toMatchObject({ status: 'denied' });
    expect(control.presented).toHaveLength(asked);
    expect(await countOf(base)).toBe(2);
  });

  test.each([
    ['a damaged row', '{'],
    ['a newer row', '{"version":2}'],
  ])('%s ends it denied, unsent, and closes the session', async (_name, text) => {
    const running = await working();
    await running.base.put(WORKER_POSITION_STORAGE_KEY, bytesOf(text));
    expect(await running.call('operation-1').run()).toMatchObject({ status: 'denied' });
    expect(running.machine.state.providerCalls).toEqual([]);
    await expectNothingLeft(running.machine, 'operation-1');
    expect(await positionText(running.base)).toBe(text);
    expect(running.session.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
  });

  test.each(['fail', 'lost'] as const)(
    'without an answer (%s) ends disconnected, unsent, and the next presents that position first',
    async (mode) => {
      const running = await working();
      const { machine, base, control, call } = running;
      control.faults.plan({ kind: 'position', at: 1, mode });
      expect(await call('operation-1').run()).toMatchObject({ status: 'disconnected' });
      expect(machine.state.providerCalls).toEqual([]);
      await expectNothingLeft(machine, 'operation-1');
      expect(await countOf(base)).toBe(2);
      expect(running.session.currentAuthority()).toEqual({ ok: true });

      // Still unanswered: the home does not move on.
      control.faults.plan({ kind: 'position', at: 1, mode });
      expect(await call('operation-2').run()).toMatchObject({ status: 'disconnected' });
      expect(await countOf(base)).toBe(2);
      await expectNothingLeft(machine, 'operation-2');

      control.faults.plan(undefined);
      expect(await call('operation-1').run()).toMatchObject({ status: 'completed' });
      const counts = control.presented.map(({ count }) => count);
      expect(counts.slice(-2)).toEqual([2, 3]);
      expect(machine.state.providerCalls).toHaveLength(1);
    },
  );

  test.each([
    ['before the controller has its position', 'fail'],
    ['after the controller has taken it', 'lost'],
  ] as const)('a process that stops %s is admitted again', async (_name, mode) => {
    const running = await working();
    const { machine, control, call } = running;
    control.faults.plan({ kind: 'position', at: 1, mode });
    // It is gone before it can remove the record it wrote.
    machine.callFaults.plan({ kind: 'write', at: 1, mode: 'fail' });
    await call('operation-1').run();
    expect(await recordOf(machine, 'operation-1')).toMatchObject({ state: 'sending' });
    control.faults.plan(undefined);
    machine.callFaults.plan(undefined);
    expect(await running.restart()).toMatchObject({ ok: true });
    expect(await call('operation-1').run()).toMatchObject({ status: 'ambiguous' });
    expect(await call('operation-2').run()).toMatchObject({ status: 'completed' });
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  test('two at once are recorded and presented one after the other', async () => {
    const { machine, base, control, call } = await working();
    const asking = control.faults.hold('position');
    const first = call('operation-1').run();
    await asking.entered;
    const second = call('operation-2').run();
    await quietFor(20);
    expect(await recordOf(machine, 'operation-2')).toBeUndefined();
    expect(await countOf(base)).toBe(2);
    asking.release();
    expect(await first).toMatchObject({ status: 'completed' });
    expect(await second).toMatchObject({ status: 'completed' });
    expect(control.presented.map(({ count }) => count)).toEqual([1, 2, 3]);
  });

  test('a heartbeat under way while the position moves leaves the session open', async () => {
    const running = await working();
    const { control, call } = running;
    const heard = control.faults.hold('observe');
    const heartbeat = running.session.revalidate();
    await heard.entered;
    const asked = control.presented.length;
    expect(await call('operation-1').run()).toMatchObject({ status: 'completed' });
    heard.release();
    expect(await heartbeat).toEqual({ ok: true });
    expect(control.presented).toHaveLength(asked + 1);
  });

  test('is told of a record that is already there, and the position stays', async () => {
    const { machine, base, call } = await working();
    await base.put(step('operation-1'), bytesOf('{"version":1,"operationId":"another"}'));
    expect(await call('operation-1').run()).toMatchObject({ status: 'ambiguous' });
    expect(await countOf(base)).toBe(1);
    expect(machine.state.providerCalls).toEqual([]);
  });

  test('is not recorded once the binding has been replaced under the session', async () => {
    const { machine, base, call } = await working();
    await base.delete(ENROLLMENT_STORAGE_KEY);
    expect(await call('operation-1').run()).toMatchObject({ status: 'denied' });
    await expectNothingLeft(machine, 'operation-1');
    expect(await countOf(base)).toBe(1);
  });
});

describe('check', () => {
  test('makes no row and does not ask about one that is missing', async () => {
    const installation = await enrolled();
    expect(await installation.host().check()).toEqual({ ok: true, controller: 'current' });
    expect(installation.control.presented).toEqual([]);
    expect(await positionText(installation.base)).toBeUndefined();
  });

  test('compares the stored position and changes nothing on either side', async () => {
    const { machine, base, control, call } = await working();
    const restore = await copyOf(base);
    await call('operation-1').run();
    const host = machine.installation.host();
    expect(await host.check()).toEqual({ ok: true, controller: 'current' });
    await restore();
    const before = await Array.fromAsync(base.scan(''));
    const stands = structuredClone([...control.positions]);
    expect(await host.check()).toEqual({ ok: true, controller: 'old_copy' });
    expect(control.presented.at(-1)).toMatchObject({ mode: 'compare', count: 1 });
    expect(await Array.fromAsync(base.scan(''))).toEqual(before);
    expect([...control.positions]).toEqual(stands);
  });

  /** A Worker that has moved its position by the time each refusal is read. */
  async function moving(moves: number) {
    const installation = await enrolled();
    await admit(installation.host());
    let asked = 0;
    const position: WorkerController['position'] = async () => {
      asked += 1;
      if (asked > moves) return { accepted: true };
      const text = JSON.stringify({ version: 1, count: 1 + asked, marker: identifier(asked) });
      await installation.base.put(WORKER_POSITION_STORAGE_KEY, bytesOf(text));
      return { accepted: false };
    };
    Object.assign(installation.control.controller, { position });
    return { answer: await installation.host().check(), asked: () => asked };
  }

  test.each([
    [1, 'current', 2],
    [2, 'current', 3],
    [3, 'inconclusive', 3],
  ] as const)('refused %i times while the row moved is %s', async (moves, controller, asked) => {
    const checked = await moving(moves);
    expect(checked.answer).toEqual({ ok: true, controller });
    expect(checked.asked()).toBe(asked);
  });

  test.each([
    ['no such path', async (): Promise<undefined> => undefined, 'inconclusive'],
    ['no answer', (): Promise<never> => Promise.reject(new Error('gone')), 'unreachable'],
  ] as const)('%s is no refusal', async (_name, position, controller) => {
    const installation = await enrolled();
    await admit(installation.host());
    Object.assign(installation.control.controller, { position });
    expect(await installation.host().check()).toEqual({ ok: true, controller });
  });
});
