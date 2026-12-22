import type {
  WorkerActivityRequest,
  WorkerAuthorityCheck,
  WorkerRefusalOutcome,
  WorkerRefusalReason,
} from '@lostgradient/backchannel/worker-contracts';
import { describe, expect, test } from 'bun:test';

import type { WorkerDeliveryResult } from './types.ts';
import { barrier, closed, OTHER_OWNER, START } from './worker-host.test-support.ts';
import {
  accepted,
  acceptedRegistration,
  claim,
  createEnrolled,
  createRig,
  flush,
  FRESHNESS,
  INTERVAL,
  rejected,
  WORKSPACE,
  type Rig,
} from './worker-lifecycle.test-support.ts';

function refused(outcome: WorkerRefusalOutcome, reason: WorkerRefusalReason): WorkerDeliveryResult {
  return { outcome: 'refused', refusal: { outcome, reason } };
}

/** The invocations the Activity ever saw: what the adapter was asked to admit and to start. */
function invocations(rig: Rig) {
  return { admit: rig.engine.calls.admit, start: rig.engine.calls.start };
}

const none = { admit: 0, start: 0 };
const completed: WorkerDeliveryResult = { outcome: 'completed' };
const unknown: WorkerDeliveryResult = { outcome: 'unknown' };
const notHeard = refused('offline', 'heartbeat_stale');

/** Nothing is left armed, the adapter was stopped once and every link was closed once. */
function expectReleased(rig: Rig) {
  expect(rig.timers()).toBe(0);
  expect(rig.engine.calls.drain).toBe(1);
  expect(rig.link.connections.map((connection) => connection.closed)).toEqual(
    rig.link.connections.map(() => 1),
  );
  expect(rig.host.status()).toMatchObject({
    state: 'stopped',
    inFlight: 0,
    healthy: false,
    ready: false,
  });
}

describe('AC1: nothing is invoked without an acknowledged registration and current authority', () => {
  test('a connected socket with no registration acknowledgement is unavailable', async () => {
    const rig = await createRig();
    const gate = barrier();
    rig.link.behaviour.register = async () => gate.pause();
    rig.host.start();
    await gate.entered;
    expect(rig.host.status()).toMatchObject({ state: 'connecting', ready: false, healthy: true });
    const result = rig.deliver();
    await flush();
    expect(invocations(rig)).toEqual(none);
    expect(await result).toEqual(notHeard);
  });

  test('an acknowledged registration takes work only once a heartbeat is accepted', async () => {
    const rig = await createRig();
    const gate = barrier();
    rig.link.behaviour.heartbeat = async (report) => {
      await gate.pause();
      return accepted(report);
    };
    rig.host.start();
    await gate.entered;
    expect(rig.host.status()).toMatchObject({ state: 'registered', ready: false, healthy: true });
    const result = rig.deliver();
    await flush();
    expect(invocations(rig)).toEqual(none);
    expect(await result).toEqual(notHeard);
    gate.release();
    await rig.reaches('admitting');
    expect(rig.host.status()).toMatchObject({ ready: true, healthy: true });
  });

  test('registers only installed and permitted Activities and publishes what is granted', async () => {
    const rig = await createRig();
    await rig.launch();
    expect(rig.connection(0).registrations[0]).toMatchObject({
      installationId: rig.installationId,
      activities: ['sendEmail', 'chargeCard'],
      concurrency: 2,
    });
    expect(rig.host.status()).toMatchObject({
      activities: ['sendEmail', 'chargeCard'],
      capabilities: ['model-access'],
      slots: 2,
    });
  });

  test('publishes only the Activities the control plane accepted', async () => {
    const rig = await createRig();
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, 1, { acceptedActivities: ['chargeCard'] });
    await rig.launch();
    expect(rig.host.status().activities).toEqual(['chargeCard']);
    expect(await rig.deliver()).toEqual(refused('unavailable', 'activity_not_accepted'));
    expect(invocations(rig)).toEqual(none);
  });

  test.each([
    [{ activity: 'deleteAll' }, 'unavailable', 'activity_not_accepted'],
    [{ activity: 'absent' }, 'unavailable', 'activity_not_accepted'],
    [{ requiredCapabilities: ['harness-access'] }, 'unavailable', 'capability_unavailable'],
    [{ requiredCapabilities: ['graceful-drain'] }, 'unavailable', 'capability_unavailable'],
    [{ requiredCapabilities: ['cancellation'] }, 'unavailable', 'capability_unavailable'],
    [{ principal: OTHER_OWNER }, 'revoked', 'grant_principal_mismatch'],
    [{ scope: 'scope-other' }, 'changed', 'scope_changed'],
    [{ installationId: 'installation-other' }, 'changed', 'installation_changed'],
    [{ expectedGeneration: 2 }, 'changed', 'generation_changed'],
    [{ runtimes: ['node'] }, 'unavailable', 'runtime_unsupported'],
    [
      { connection: { reference: { scope: WORKSPACE, id: 'model-2' }, revision: 1 } },
      'unavailable',
      'connection_not_verified',
    ],
    [{ activity: undefined as unknown as string }, 'unavailable', 'unsafe_request'],
  ] satisfies [Partial<WorkerActivityRequest>, WorkerRefusalOutcome, WorkerRefusalReason][])(
    'refuses %j without asking the adapter',
    async (overrides, outcome, reason) => {
      const rig = await createRig();
      await rig.launch();
      expect(await rig.deliver(overrides)).toEqual(refused(outcome, reason));
      expect(invocations(rig)).toEqual(none);
      expect(rig.host.status().inFlight).toBe(0);
    },
  );

  test('invokes a request naming a verified connection and an offered runtime', async () => {
    const rig = await createRig();
    await rig.launch();
    void rig.deliver({
      runtimes: ['bun'],
      connection: { reference: { scope: WORKSPACE, id: 'model-1' }, revision: 1 },
    });
    await flush();
    expect(invocations(rig)).toEqual({ admit: 1, start: 1 });
  });

  test('an expired grant invokes nothing', async () => {
    const installed = await createEnrolled();
    installed.installation.control.state.grantExpiresAt = START + 5000;
    const rig = await createRig({}, installed);
    await rig.launch();
    await rig.advance(5000);
    expect(await rig.deliver()).toEqual(refused('revoked', 'grant_revoked'));
    expect(invocations(rig)).toEqual(none);
    await rig.advance(INTERVAL);
    expectReleased(rig);
  });

  test('a revocation that lands during admission stops the invocation and the host', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.holdAdmission();
    const result = rig.deliver();
    await gate.entered;
    await rig.installation.control.ownerRevokes(rig.installationId);
    gate.release();
    expect(await result).toEqual(refused('revoked', 'grant_revoked'));
    expect(rig.engine.calls.start).toBe(0);
    await flush();
    expectReleased(rig);
  });

  test('a session another process replaced during admission is not invoked', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.holdAdmission();
    const result = rig.deliver();
    await gate.entered;
    const other = await rig.installation.host().open();
    expect(other.ok).toBe(true);
    gate.release();
    expect(await result).toEqual(refused('changed', 'generation_changed'));
    expect(rig.engine.calls.start).toBe(0);
    await flush();
    expectReleased(rig);
  });

  test('a link lost during the last authority read is seen before the invocation', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.installation.control.faults.hold('observe');
    const result = rig.deliver();
    await gate.entered;
    rig.connection(0).events.disconnected();
    gate.release();
    await flush();
    expect(invocations(rig)).toEqual({ admit: 1, start: 0 });
    expect(await result).toEqual(notHeard);
  });

  test("the adapter's own refusal and failure both free the slot without invoking", async () => {
    const rig = await createRig();
    await rig.launch();
    rig.engine.behaviour.admit = async () => ({
      admitted: false,
      outcome: 'capacity-limited',
      reason: 'no_capacity',
    });
    expect(await rig.deliver()).toEqual(refused('capacity-limited', 'no_capacity'));
    rig.engine.behaviour.admit = async () => Promise.reject(new Error('engine'));
    expect(await rig.deliver()).toEqual(refused('unavailable', 'worker_not_active'));
    expect(rig.engine.calls.start).toBe(0);
    expect(rig.host.status().inFlight).toBe(0);
  });
});

describe('AC2: slots', () => {
  test('admits N Activities and refuses the next one', async () => {
    const rig = await createRig();
    await rig.launch();
    void rig.deliver({ operationId: 'a' });
    void rig.deliver({ operationId: 'b' });
    const third = rig.deliver({ operationId: 'c' });
    await flush();
    expect(invocations(rig)).toEqual({ admit: 2, start: 2 });
    expect(await third).toEqual(refused('capacity-limited', 'no_capacity'));
    expect(rig.host.status()).toMatchObject({ inFlight: 2, ready: true });
  });

  test('the control plane can assign fewer slots than configured', async () => {
    const rig = await createRig();
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, 1, { concurrency: 1 });
    await rig.launch();
    void rig.deliver({ operationId: 'a' });
    const second = rig.deliver({ operationId: 'b' });
    await flush();
    expect(invocations(rig)).toEqual({ admit: 1, start: 1 });
    expect(await second).toEqual(refused('capacity-limited', 'no_capacity'));
    expect(rig.host.status().slots).toBe(1);
  });

  test('a duplicate delivery of one live attempt takes one slot and starts once', async () => {
    const rig = await createRig();
    await rig.launch();
    const first = rig.deliver();
    const duplicate = rig.deliver();
    expect(duplicate).toBe(first);
    expect(await rig.deliver({}, 2)).toEqual(refused('capacity-limited', 'no_capacity'));
    await flush();
    expect(invocations(rig)).toEqual({ admit: 1, start: 1 });
    expect(rig.host.status().inFlight).toBe(1);
  });

  test('a slot is released on success, failure and abort', async () => {
    const rig = await createRig();
    await rig.launch();
    const success = await rig.running('a');
    success.done.resolve();
    expect(await success.result).toEqual(completed);
    const failure = await rig.running('b');
    failure.done.reject(new Error('activity'));
    expect(await failure.result).toEqual({ outcome: 'failed' });
    const aborted = await rig.running('c');
    rig.host.cancel('c');
    expect(aborted.context.signal.aborted).toBe(true);
    // The Activity still runs, so it still holds its slot.
    expect(rig.host.status().inFlight).toBe(1);
    aborted.done.reject(new Error('aborted'));
    expect(await aborted.result).toEqual(unknown);
    expect(rig.host.status().inFlight).toBe(0);
    expect(rig.engine.calls.cancel).toBe(1);
  });

  test('a cancel that races a completion keeps the completion', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    rig.host.cancel('operation-1');
    rig.host.cancel('operation-1');
    running.done.resolve();
    expect(await running.result).toEqual(completed);
    expect(rig.engine.calls.cancel).toBe(1);
    rig.host.cancel('operation-1');
    expect(rig.engine.calls.cancel).toBe(1);
  });

  test('a cancelled admission never starts and cannot free its replacement', async () => {
    const rig = await createRig();
    await rig.launch();
    const first = barrier();
    const second = barrier();
    let admissions = 0;
    rig.engine.behaviour.admit = async () => {
      admissions += 1;
      await (admissions === 1 ? first : second).pause();
      return { admitted: true };
    };
    const cancelled = rig.deliver();
    await first.entered;
    rig.host.cancel('operation-1');
    expect(await cancelled).toEqual({ outcome: 'cancelled' });
    void rig.deliver();
    await second.entered;
    first.release();
    await flush();
    expect(rig.engine.calls.start).toBe(0);
    expect(rig.engine.calls.cancel).toBe(0);
    expect(rig.host.status().inFlight).toBe(1);
  });

  test('a cancelled admission that later fails cannot free its replacement', async () => {
    const rig = await createRig();
    await rig.launch();
    const first = barrier();
    let admissions = 0;
    rig.engine.behaviour.admit = async () => {
      admissions += 1;
      if (admissions > 1) return { admitted: true };
      await first.pause();
      throw new Error('engine');
    };
    void rig.deliver();
    await first.entered;
    rig.host.cancel('operation-1');
    void rig.deliver();
    await flush();
    first.release();
    await flush();
    expect(rig.host.status().inFlight).toBe(1);
  });

  test('cancel and duplicate delivery reach a live attempt while connecting and draining', async () => {
    const rig = await createRig();
    await rig.launch();
    const first = await rig.running('a');
    const second = await rig.running('b');
    rig.connection(0).events.disconnected();
    expect(rig.deliver({ operationId: 'a' })).toBe(first.result);
    rig.host.cancel('a');
    expect(first.context.signal.aborted).toBe(true);
    void rig.host.drain(5000);
    expect(rig.deliver({ operationId: 'b' })).toBe(second.result);
    rig.host.cancel('b');
    expect(second.context.signal.aborted).toBe(true);
    expect(rig.engine.calls).toMatchObject({ cancel: 2, admit: 2, start: 2 });
  });

  test('a drain before the first heartbeat answer stops an idle host', async () => {
    const rig = await createRig();
    const gate = barrier();
    rig.link.behaviour.heartbeat = async (report) => {
      await gate.pause();
      return accepted(report);
    };
    rig.host.start();
    await gate.entered;
    expect(rig.host.status().state).toBe('registered');
    await rig.host.drain(5000);
    gate.release();
    await flush();
    expectReleased(rig);
  });

  test('an admission abandoned by a stop reads no authority afterwards', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.holdAdmission();
    void rig.deliver();
    await gate.entered;
    rig.host.stop();
    const reads = rig.installation.control.faults.counts.get('observe');
    gate.release();
    await flush();
    expect(rig.installation.control.faults.counts.get('observe')).toBe(reads);
  });

  test('a cancel during the last authority read never starts', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.installation.control.faults.hold('observe');
    const result = rig.deliver();
    await gate.entered;
    rig.host.cancel('operation-1');
    gate.release();
    expect(await result).toEqual({ outcome: 'cancelled' });
    await flush();
    expect(rig.engine.calls.start).toBe(0);
  });

  test("reports the host's own sequence, state and count, not the adapter's", async () => {
    const rig = await createRig();
    await rig.launch();
    await rig.running();
    await rig.advance(INTERVAL);
    expect(rig.connection(0).heartbeats).toMatchObject([
      { sequence: 1, state: 'ready', inFlight: 0, generation: 1 },
      { sequence: 2, state: 'busy', inFlight: 1, generation: 1 },
    ]);
  });
});

describe('AC2: an old connection cannot disturb its replacement', () => {
  async function replace(rig: Rig): Promise<void> {
    rig.connection(rig.link.connections.length - 1).events.disconnected();
    await rig.advance(1000);
    await rig.reaches('admitting');
    await flush();
  }

  test.each([rejected('stale_generation'), rejected('wrong_registration')])(
    'a delayed heartbeat answer %j is ignored',
    async (late) => {
      const rig = await createRig();
      await rig.launch();
      const gate = barrier();
      rig.link.behaviour.heartbeat = async () => {
        await gate.pause();
        return late;
      };
      await rig.advance(INTERVAL);
      await gate.entered;
      rig.link.behaviour.heartbeat = async (report) => accepted(report);
      await replace(rig);
      const timers = rig.timers();
      gate.release();
      await flush();
      expect(rig.host.status().state).toBe('admitting');
      expect(rig.link.connections).toHaveLength(2);
      expect(rig.connection(1).closed).toBe(0);
      expect(rig.timers()).toBe(timers);
    },
  );

  test('a delayed heartbeat acknowledgement does not admit the replacement', async () => {
    const rig = await createRig();
    const gates = [barrier(), barrier()];
    rig.link.behaviour.heartbeat = async (report) => {
      await gates[rig.link.connections.length - 1]!.pause();
      return accepted(report);
    };
    rig.host.start();
    await gates[0]!.entered;
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await gates[1]!.entered;
    gates[0]!.release();
    await flush();
    expect(rig.host.status().state).toBe('registered');
  });

  test('a delayed disconnect is ignored', async () => {
    const rig = await createRig();
    await rig.launch();
    await replace(rig);
    rig.connection(0).events.disconnected();
    expect(rig.host.status().state).toBe('admitting');
    expect(rig.connection(1).closed).toBe(0);
  });

  test.each([
    { version: 1, kind: 'worker-registration-response', outcome: 'rejected', code: 'invalid' },
    {
      version: 1,
      kind: 'worker-registration-response',
      outcome: 'rejected',
      code: 'binding_not_permitted',
    },
  ])('a registration answer %j that arrives after the timeout is ignored', async (late) => {
    const rig = await createRig();
    const gate = barrier();
    const register = rig.link.behaviour.register;
    rig.link.behaviour.register = async () => {
      await gate.pause();
      return late;
    };
    rig.host.start();
    await gate.entered;
    rig.link.behaviour.register = register;
    await rig.advance(30_000);
    expect(rig.connection(0).closed).toBe(1);
    await rig.advance(1000);
    await rig.reaches('admitting');
    gate.release();
    await flush();
    expect(rig.host.status().state).toBe('admitting');
    expect(rig.connection(1).closed).toBe(0);
  });

  test('a late connection is closed and never used', async () => {
    const rig = await createRig();
    const gate = barrier();
    let connects = 0;
    rig.link.behaviour.connect = async () => {
      connects += 1;
      if (connects === 1) await gate.pause();
    };
    rig.host.start();
    await gate.entered;
    await rig.advance(30_000);
    await rig.advance(1000);
    await rig.reaches('admitting');
    gate.release();
    await flush();
    expect(rig.connection(0)).toMatchObject({ closed: 1, registrations: [] });
    expect(rig.connection(1).closed).toBe(0);
    expect(rig.engine.calls.advertise).toBe(1);
  });

  test('a claim the adapter answers late is not sent', async () => {
    const rig = await createRig();
    const gate = barrier();
    const advertise = rig.engine.behaviour.advertise;
    rig.engine.behaviour.advertise = async () => {
      rig.engine.behaviour.advertise = advertise;
      await gate.pause();
      return advertise();
    };
    rig.host.start();
    await gate.entered;
    rig.connection(0).events.disconnected();
    gate.release();
    await flush();
    expect(rig.connection(0).registrations).toEqual([]);
  });

  test('a late connection failure does not drop the replacement', async () => {
    const rig = await createRig();
    const gate = barrier();
    let connects = 0;
    rig.link.behaviour.connect = async () => {
      connects += 1;
      if (connects > 1) return;
      await gate.pause();
      throw new Error('late');
    };
    rig.host.start();
    await gate.entered;
    await rig.advance(30_000);
    await rig.advance(1000);
    await rig.reaches('admitting');
    gate.release();
    await flush();
    expect(rig.host.status().state).toBe('admitting');
  });

  test('a stale revalidation does not open another connection', async () => {
    const rig = await createRig();
    await rig.launch();
    const read = rig.installation.control.faults.hold('observe');
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await read.entered;
    await rig.advance(30_000);
    await rig.advance(2000);
    await rig.reaches('admitting');
    read.release();
    await flush();
    expect(rig.link.connections).toHaveLength(2);
    expect(rig.connection(1).closed).toBe(0);
  });

  test('an old heartbeat is neither built nor sent once its connection is gone', async () => {
    const rig = await createRig();
    await rig.launch();
    const read = rig.installation.control.faults.hold('observe');
    await rig.advance(INTERVAL);
    await read.entered;
    rig.connection(0).events.disconnected();
    read.release();
    await flush();
    expect(rig.engine.calls.heartbeat).toBe(1);

    const report = barrier();
    await rig.advance(1000);
    await rig.reaches('admitting');
    rig.engine.behaviour.heartbeat = () => report.pause();
    await rig.advance(INTERVAL);
    await report.entered;
    rig.connection(1).events.disconnected();
    report.release();
    await flush();
    expect(rig.connection(1).heartbeats).toHaveLength(1);
  });
});

describe('one enrollment session is opened at a time', () => {
  /** A real binding whose first storage read is held, before `open` has read or written. */
  async function stalledOpen() {
    const installed = await createEnrolled();
    const { base } = installed.installation;
    const get = base.get.bind(base);
    const gate = barrier();
    let reads = 0;
    base.get = async (key) => {
      if ((reads += 1) === 1) await gate.pause();
      return get(key);
    };
    let opens = 0;
    const rig = await createRig(
      {
        binding: (real) => ({
          status: real.status,
          open: () => {
            opens += 1;
            return real.open();
          },
        }),
      },
      installed,
    );
    rig.host.start();
    await gate.entered;
    return { rig, gate, opens: () => opens };
  }

  test.each([
    ['after the retry began', 1000],
    ['before the retry began', 0],
  ])('a late open released %s cannot fence the host', async (_name, backoff) => {
    const { rig, gate, opens } = await stalledOpen();
    await rig.advance(30_000);
    await rig.advance(backoff);
    gate.release();
    await flush();
    await rig.advance(1000);
    await rig.reaches('admitting');
    await flush();
    const running = await rig.running();
    await rig.advance(INTERVAL);
    expect(rig.host.status()).toMatchObject({ state: 'admitting', inFlight: 1 });
    expect(running.context.signal.aborted).toBe(false);
    expect(rig.connection(0).heartbeats).toHaveLength(2);
    expect(opens()).toBe(1);
  });

  test('an open that never settles is never joined by another', async () => {
    const { rig, opens } = await stalledOpen();
    for (let retries = 0; retries < 4; retries += 1) {
      await rig.advance(30_000);
      await rig.advance(30_000);
    }
    expect(opens()).toBe(1);
    expect(rig.host.status()).toMatchObject({ state: 'connecting', ready: false });
    rig.host.stop();
    expect(rig.timers()).toBe(0);
  });

  test.each([
    ['stop', (rig: Rig) => rig.host.stop()],
    ['drain', (rig: Rig) => void rig.host.drain(5000)],
  ])('a %s while the open is pending connects nothing', async (_name, end) => {
    const { rig, gate } = await stalledOpen();
    end(rig);
    await flush();
    gate.release();
    await flush();
    expect(rig.link.connections).toHaveLength(0);
    expectReleased(rig);
  });

  test('a revocation while the open is pending stops the retrying host', async () => {
    const { rig, gate } = await stalledOpen();
    await rig.advance(30_000);
    await rig.advance(1000);
    await rig.installation.control.ownerRevokes(rig.installationId);
    gate.release();
    await rig.reaches('stopped');
    expect(rig.link.connections).toHaveLength(0);
    expect(rig.timers()).toBe(0);
  });
});

describe('registration and heartbeats', () => {
  test('a control plane that rejects every heartbeat is backed off', async () => {
    const rig = await createRig();
    rig.link.behaviour.heartbeat = async () => rejected('wrong_registration');
    rig.host.start();
    await flush();
    for (let seconds = 0; seconds < 60; seconds += 1) await rig.advance(1000);
    // Delays of 1, 2, 4, 8 and 16 seconds fit in a minute; the next is 30.
    expect(rig.link.connections).toHaveLength(6);
  });

  test("an old connection's late adapter failure does not touch the replacement's health", async () => {
    const rig = await createRig();
    await rig.launch();
    const old = Promise.withResolvers<undefined>();
    rig.engine.behaviour.heartbeat = () => old.promise;
    await rig.advance(INTERVAL);
    rig.engine.behaviour.heartbeat = async () => undefined;
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await rig.reaches('admitting');
    old.reject(new Error('old'));
    await flush();
    expect(rig.host.status()).toMatchObject({ healthy: true, state: 'admitting' });
  });

  test('a failed cancel does not make the host unhealthy', async () => {
    const rig = await createRig();
    await rig.launch();
    await rig.running();
    rig.engine.behaviour.cancel = async () => Promise.reject(new Error('cancel'));
    rig.host.cancel('operation-1');
    await flush();
    expect(rig.host.status().healthy).toBe(true);
  });

  test('reconnect backoff doubles to its bound and resets after a registration', async () => {
    const rig = await createRig({
      configuration: { reconnectBaseMilliseconds: 100, reconnectMaximumMilliseconds: 400 },
    });
    rig.link.behaviour.connect = async () => Promise.reject(new Error('down'));
    rig.host.start();
    await flush();
    for (const [index, wait] of [100, 200, 400, 400].entries()) {
      await rig.advance(wait - 1);
      expect(rig.link.connections).toHaveLength(index + 1);
      await rig.advance(1);
      expect(rig.link.connections).toHaveLength(index + 2);
    }
    rig.link.behaviour.connect = async () => undefined;
    await rig.advance(400);
    await rig.reaches('admitting');
    rig.connection(rig.link.connections.length - 1).events.disconnected();
    const before = rig.link.connections.length;
    await rig.advance(100);
    expect(rig.link.connections).toHaveLength(before + 1);
  });

  test('a resumed registration keeps its generation and continues its sequence', async () => {
    const rig = await createRig();
    await rig.launch();
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await rig.reaches('admitting');
    expect(rig.connection(1).registrations[0]?.resumeGeneration).toBe(1);
    expect(rig.connection(1).heartbeats[0]).toMatchObject({ generation: 1, sequence: 2 });
  });

  test('a new generation restarts the sequence', async () => {
    const rig = await createRig();
    let generation = 0;
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, (generation += 1));
    await rig.launch();
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await rig.reaches('admitting');
    expect(rig.connection(1).heartbeats[0]).toMatchObject({ generation: 2, sequence: 1 });
  });

  test("the adapter's resume claim is never forwarded", async () => {
    const rig = await createRig();
    rig.engine.behaviour.advertise = async () => ({ ...claim, resumeGeneration: 7 });
    await rig.launch();
    expect(rig.connection(0).registrations[0]?.resumeGeneration).toBeUndefined();
  });

  test('a generation conflict registers again without resuming', async () => {
    const rig = await createRig();
    await rig.launch();
    const register = rig.link.behaviour.register;
    rig.link.behaviour.register = async () => ({
      version: 1,
      kind: 'worker-registration-response',
      outcome: 'rejected',
      code: 'generation_conflict',
    });
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    rig.link.behaviour.register = register;
    await rig.advance(2000);
    await rig.reaches('admitting');
    expect(rig.connection(2).registrations[0]?.resumeGeneration).toBeUndefined();
  });

  test.each(['binding_not_permitted', 'invalid_registration', 'unsupported_version'])(
    'a %s refusal stops the host for good',
    async (code) => {
      const rig = await createRig();
      rig.link.behaviour.register = async () => ({
        version: 1,
        kind: 'worker-registration-response',
        outcome: 'rejected',
        code,
      });
      rig.host.start();
      await rig.reaches('stopped');
      expectReleased(rig);
    },
  );

  test.each([
    [
      'an unreadable registration answer',
      (rig: Rig) => (rig.link.behaviour.register = async () => ({})),
    ],
    [
      'an empty Activity list',
      (rig: Rig) =>
        (rig.engine.behaviour.advertise = async () => ({ ...claim, activities: ['deleteAll'] })),
    ],
  ])('%s is retried', async (_name, break_) => {
    const rig = await createRig();
    break_(rig);
    rig.host.start();
    await flush();
    expect(rig.host.status().state).toBe('connecting');
    await rig.advance(1000);
    expect(rig.link.connections).toHaveLength(2);
  });

  test('a lost heartbeat is retried, and the freshness window drops the registration', async () => {
    const rig = await createRig();
    await rig.launch();
    rig.link.behaviour.heartbeat = async () => Promise.reject(new Error('lost'));
    await rig.advance(INTERVAL);
    await rig.advance(INTERVAL);
    expect(rig.connection(0).heartbeats).toHaveLength(3);
    expect(rig.host.status().state).toBe('admitting');
    await rig.advance(FRESHNESS - 2 * INTERVAL);
    expect(rig.host.status()).toMatchObject({ state: 'connecting', ready: false });
    expect(await rig.deliver()).toEqual(notHeard);
    expect(invocations(rig)).toEqual(none);
  });

  test('ticks within the freshness window whatever interval is assigned', async () => {
    const rig = await createRig();
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, 1, {
        heartbeat: { intervalMilliseconds: 60_000, freshnessMilliseconds: FRESHNESS },
      });
    await rig.launch();
    // Half a window at a time, so each heartbeat answers before the clock moves on.
    for (let halves = 0; halves < 6; halves += 1) await rig.advance(FRESHNESS / 2);
    expect(rig.host.status().state).toBe('admitting');
    expect(rig.link.connections).toHaveLength(1);
  });

  test('each accepted heartbeat renews the freshness window', async () => {
    const rig = await createRig();
    await rig.launch();
    for (let beats = 0; beats < 5; beats += 1) await rig.advance(INTERVAL);
    expect(rig.link.connections).toHaveLength(1);
    expect(rig.connection(0).heartbeats).toHaveLength(6);
  });

  test('a long assigned interval never outlives the session window', async () => {
    const rig = await createRig();
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, 1, {
        heartbeat: { intervalMilliseconds: 120_000, freshnessMilliseconds: 300_000 },
      });
    await rig.launch();
    await rig.advance(61_000);
    expect(rig.host.status()).toMatchObject({ state: 'admitting', ready: true });
    void rig.deliver();
    await flush();
    expect(invocations(rig)).toEqual({ admit: 1, start: 1 });
  });

  test('a stop cancels a pending reconnect', async () => {
    const rig = await createRig();
    await rig.launch();
    rig.connection(0).events.disconnected();
    expect(rig.timers()).toBe(1);
    rig.host.stop();
    expect(rig.timers()).toBe(0);
  });

  test.each([
    ['unreadable', () => ({})],
    [
      'for another sequence',
      () => ({
        ...rejected('stale_sequence'),
        outcome: 'accepted',
        code: undefined,
        sequence: 99,
        lastSeenAt: START,
      }),
    ],
    ['a replayed sequence', () => rejected('stale_sequence')],
  ])('a heartbeat answer that is %s does not count', async (_name, answer) => {
    const rig = await createRig();
    rig.link.behaviour.heartbeat = async () => JSON.parse(JSON.stringify(answer())) as unknown;
    rig.host.start();
    await rig.reaches('registered');
    await rig.advance(INTERVAL);
    expect(rig.host.status().state).toBe('registered');
    expect(rig.link.connections).toHaveLength(1);
  });

  test.each(['wrong_registration', 'unknown_generation'] as const)(
    'a %s rejection registers again',
    async (code) => {
      const rig = await createRig();
      await rig.launch();
      rig.link.behaviour.heartbeat = async () => rejected(code);
      await rig.advance(INTERVAL);
      expect(rig.host.status().state).toBe('connecting');
      expect(rig.connection(0).closed).toBe(1);
    },
  );

  test.each(['stale_generation', 'not_active'] as const)(
    'a %s rejection means a replacement: the host stops and running work is unknown',
    async (code) => {
      const rig = await createRig();
      await rig.launch();
      const running = await rig.running();
      rig.link.behaviour.heartbeat = async () => rejected(code);
      await rig.advance(INTERVAL);
      expect(await running.result).toEqual(unknown);
      expect(running.context.signal.aborted).toBe(true);
      expectReleased(rig);
    },
  );

  test('an unreachable controller stops admission until it is heard from again', async () => {
    const rig = await createRig();
    await rig.launch();
    const { controller } = rig.installation.control;
    const observe = controller.observe;
    Object.assign(controller, { observe: async () => Promise.reject(new Error('offline')) });
    await rig.advance(INTERVAL);
    expect(rig.host.status()).toMatchObject({ state: 'registered', ready: false });
    expect(rig.connection(0).heartbeats).toHaveLength(1);
    Object.assign(controller, { observe });
    await rig.advance(INTERVAL);
    expect(rig.host.status().state).toBe('admitting');
  });

  test.each([
    ['disconnected', 1],
    ['shut down', 0],
  ])('revocation while %s ends the reconnects', async (_name, disconnect) => {
    const rig = await createRig();
    await rig.launch();
    if (disconnect) rig.connection(0).events.disconnected();
    else rig.host.stop();
    await rig.installation.control.ownerRevokes(rig.installationId);
    await rig.advance(1000);
    await rig.advance(120_000);
    expect(rig.link.connections).toHaveLength(1);
    expectReleased(rig);
  });

  test('health and readiness differ when the adapter cannot report', async () => {
    const rig = await createRig();
    await rig.launch();
    rig.engine.behaviour.heartbeat = async () => Promise.reject(new Error('engine'));
    await rig.advance(INTERVAL);
    expect(rig.host.status()).toMatchObject({ healthy: false, ready: true });
    rig.engine.behaviour.heartbeat = async () => undefined;
    await rig.advance(INTERVAL);
    expect(rig.host.status()).toMatchObject({ healthy: true, ready: true });
  });

  test('a host with no enrollment stops, and a busy store is retried', async () => {
    const missing = await createRig({
      binding: (real) => ({
        status: real.status,
        open: async () => ({ ok: false, code: 'not_bound' }),
      }),
    });
    missing.host.start();
    await missing.reaches('stopped');
    expect(missing.timers()).toBe(0);

    let opens = 0;
    const busy = await createRig({
      binding: (real) => ({
        status: real.status,
        open: async () => ((opens += 1) === 1 ? { ok: false, code: 'conflict' } : real.open()),
      }),
    });
    busy.host.start();
    await flush();
    await busy.advance(1000);
    await busy.reaches('admitting');
  });

  test('a binding whose status cannot be read is opened again', async () => {
    let reads = 0;
    const rig = await createRig({
      binding: (real) => ({
        open: real.open,
        status: async () =>
          (reads += 1) === 1 ? { ok: false, code: 'storage_unavailable' } : real.status(),
      }),
    });
    rig.host.start();
    await flush();
    expect(rig.link.connections).toHaveLength(0);
    await rig.advance(1000);
    await rig.reaches('admitting');
  });
});

describe('AC3: drain, stop and restart', () => {
  test('refuses new work, keeps a known completion and aborts overdue work', async () => {
    const rig = await createRig();
    await rig.launch();
    const finishing = await rig.running('a');
    const overdue = await rig.running('b');
    const stopped = rig.host.drain(5000);
    expect(rig.host.status()).toMatchObject({ state: 'draining', ready: false, healthy: true });
    expect(await rig.deliver({ operationId: 'c' })).toEqual(
      refused('unavailable', 'worker_draining'),
    );
    // The adapter is told to stop taking work now, not at the deadline.
    expect(rig.engine.calls.drain).toBe(1);
    expect(overdue.context.signal.aborted).toBe(false);
    expect(overdue.context.currentAuthority()).toEqual({ ok: true });
    finishing.done.resolve();
    expect(await finishing.result).toEqual(completed);
    await rig.advance(5000);
    await stopped;
    expect(await overdue.result).toEqual(unknown);
    expect(overdue.context.signal.aborted).toBe(true);
    overdue.done.resolve();
    await flush();
    expect(await overdue.result).toEqual(unknown);
    expectReleased(rig);
  });

  test('stops as soon as the last Activity finishes', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    const stopped = rig.host.drain(5000);
    running.done.resolve();
    await stopped;
    expectReleased(rig);
  });

  describe('the adapter drain', () => {
    /** Starts a drain and records what its promise has resolved with so far. */
    async function draining(adapterDrain: () => Promise<void>) {
      const rig = await createRig();
      await rig.launch();
      const running = await rig.running();
      rig.engine.behaviour.drain = adapterDrain;
      const seen: unknown[] = [];
      const stopped = rig.host.drain(5000).then((result) => seen.push(result));
      return { rig, running, seen, stopped };
    }

    test('is waited for after the last Activity finishes', async () => {
      const gate = barrier();
      const { rig, running, seen, stopped } = await draining(() => gate.pause());
      running.done.resolve();
      await flush();
      expect(seen).toEqual([]);
      expect(rig.host.status()).toMatchObject({ state: 'draining', inFlight: 0 });
      gate.release();
      await stopped;
      expect(seen).toEqual([{ adapter: 'drained' }]);
      expectReleased(rig);
    });

    test('that fails is reported to the caller, after the running work', async () => {
      const { rig, running, seen, stopped } = await draining(async () =>
        Promise.reject(new Error('drain')),
      );
      await flush();
      expect(seen).toEqual([]);
      expect(rig.host.status()).toMatchObject({ state: 'draining', healthy: true });
      running.done.resolve();
      await stopped;
      expect(seen).toEqual([{ adapter: 'failed' }]);
      expectReleased(rig);
    });

    test('that fails after the last Activity finished stops the host at once', async () => {
      const gate = barrier();
      const { rig, running, seen, stopped } = await draining(async () => {
        await gate.pause();
        throw new Error('drain');
      });
      running.done.resolve();
      await flush();
      gate.release();
      await flush();
      expect(rig.host.status().state).toBe('stopped');
      await stopped;
      expect(seen).toEqual([{ adapter: 'failed' }]);
    });

    test.each([
      ['the deadline', (rig: Rig) => rig.advance(5000)],
      ['a stop', async (rig: Rig) => rig.host.stop()],
    ])('that is still pending at %s is reported unfinished', async (_name, end) => {
      const gate = barrier();
      const { rig, running, seen, stopped } = await draining(() => gate.pause());
      running.done.resolve();
      await flush();
      await end(rig);
      await stopped;
      expect(seen).toEqual([{ adapter: 'unfinished' }]);
      expect(rig.engine.contexts.at(-1)!.signal.aborted).toBe(true);
      expectReleased(rig);
    });
  });

  test('an adapter that throws instead of rejecting cannot break cancel or drain', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    const thrown = () => {
      throw new Error('synchronous');
    };
    rig.engine.adapter.cancel = thrown;
    rig.engine.adapter.drain = thrown;
    rig.host.cancel('operation-1');
    const stopped = rig.host.drain(5000);
    running.done.resolve();
    expect(await stopped).toEqual({ adapter: 'failed' });
    expect(rig.timers()).toBe(0);
    expect(rig.host.status()).toMatchObject({ state: 'stopped', inFlight: 0 });
  });

  test('a completion that races the deadline is preserved', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    void rig.host.drain(5000);
    await rig.advance(4999);
    running.done.resolve();
    // A settled promise's continuations always run before a timer callback; the manual clock
    // fires synchronously, so the test drains them first as a real event loop would.
    await flush();
    await rig.advance(1);
    expect(await running.result).toEqual(completed);
  });

  test('a repeated drain does not extend the deadline', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    const first = rig.host.drain(5000);
    await rig.advance(4000);
    expect(rig.host.drain(60_000)).toBe(first);
    await rig.advance(1000);
    expect(rig.host.status().state).toBe('stopped');
    expect(await running.result).toEqual(unknown);
    expect(rig.engine.calls.drain).toBe(1);
  });

  test('a delivery still in handoff is refused and never started', async () => {
    const rig = await createRig();
    await rig.launch();
    const gate = rig.holdAdmission();
    const result = rig.deliver();
    await gate.entered;
    await rig.host.drain(5000);
    expect(await result).toEqual(refused('unavailable', 'worker_draining'));
    gate.release();
    await flush();
    expect(rig.engine.calls.start).toBe(0);
    expectReleased(rig);
  });

  test('keeps reporting while draining, and reconnects no more', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    void rig.host.drain(FRESHNESS * 3);
    await rig.advance(INTERVAL);
    expect(rig.connection(0).heartbeats.at(-1)).toMatchObject({ state: 'draining', inFlight: 1 });
    expect(rig.host.status().state).toBe('draining');
    rig.connection(0).events.disconnected();
    await rig.advance(FRESHNESS);
    expect(rig.link.connections).toHaveLength(1);
    expect(rig.host.status().state).toBe('draining');
    expect(running.context.currentAuthority()).toEqual(closed('offline', 'heartbeat_stale'));
  });

  test('a connection still in progress is abandoned by a drain', async () => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    const gate = barrier();
    rig.link.behaviour.connect = () => gate.pause();
    rig.connection(0).events.disconnected();
    await rig.advance(1000);
    await gate.entered;
    void rig.host.drain(5000);
    gate.release();
    await flush();
    expect(rig.connection(1)).toMatchObject({ closed: 1, registrations: [] });
    expect(rig.host.status().state).toBe('draining');
    running.done.resolve();
    await flush();
    expectReleased(rig);
  });

  test('a pending reconnect is cancelled by a drain', async () => {
    const rig = await createRig();
    await rig.launch();
    await rig.running();
    rig.connection(0).events.disconnected();
    void rig.host.drain(5000);
    expect(rig.timers()).toBe(1);
  });

  test.each([
    ['twice', (rig: Rig) => rig.host.stop()],
    ['during a drain', (rig: Rig) => void rig.host.drain(5000)],
  ])('stop %s releases everything once', async (_name, first) => {
    const rig = await createRig();
    await rig.launch();
    const running = await rig.running();
    first(rig);
    rig.host.stop();
    rig.host.stop();
    await rig.host.drain(5000);
    expect(await running.result).toEqual(unknown);
    expect(running.context.signal.aborted).toBe(true);
    expect(running.context.currentAuthority()).toEqual(closed('unavailable', 'worker_not_active'));
    expect(rig.engine.contexts.at(-1)!.signal.aborted).toBe(true);
    expect(rig.engine.contexts.at(-1)!.currentAuthority()).toEqual(
      closed('unavailable', 'worker_not_active'),
    );
    expectReleased(rig);
  });

  test('a link and an adapter that fail to stop do not keep the host running', async () => {
    const rig = await createRig();
    await rig.launch();
    rig.link.behaviour.close = () => {
      throw new Error('close');
    };
    rig.engine.behaviour.drain = async () => Promise.reject(new Error('drain'));
    rig.host.stop();
    await flush();
    expectReleased(rig);
  });

  test('starts once, and never again after a stop', async () => {
    const rig = await createRig();
    rig.host.start();
    rig.host.start();
    await rig.reaches('admitting');
    expect(rig.link.connections).toHaveLength(1);
    rig.host.stop();
    rig.host.start();
    await flush();
    expect(rig.host.status().state).toBe('stopped');
    expect(await rig.deliver()).toEqual(refused('unavailable', 'worker_not_active'));
  });

  test('a host stopped before it started never connects', async () => {
    const rig = await createRig();
    rig.host.stop();
    rig.host.start();
    await flush();
    expect(rig.link.connections).toHaveLength(0);
    expect(rig.host.status().state).toBe('stopped');
  });

  test('a stop while connecting leaves nothing open', async () => {
    const rig = await createRig();
    const gate = barrier();
    rig.link.behaviour.connect = () => gate.pause();
    rig.host.start();
    await gate.entered;
    rig.host.stop();
    gate.release();
    await flush();
    expectReleased(rig);
  });

  test('a restart asks for fresh authority and reads no saved readiness', async () => {
    const installed = await createEnrolled();
    const first = await createRig({}, installed);
    await first.launch();
    first.host.stop();
    await installed.installation.control.ownerRevokes(installed.installationId);
    const second = await createRig({}, installed);
    expect(second.host.status()).toMatchObject({ state: 'stopped', ready: false, activities: [] });
    second.host.start();
    await flush();
    expect(await second.deliver()).toEqual(refused('unavailable', 'worker_not_active'));
    expect(second.link.connections).toHaveLength(0);
    expect(invocations(second)).toEqual(none);
  });
});

describe("a running attempt's authority", () => {
  test('follows the registration and ends with the attempt', async () => {
    const rig = await createRig();
    let generation = 0;
    rig.link.behaviour.register = async (request) =>
      acceptedRegistration(request, (generation += 1));
    await rig.launch();
    const running = await rig.running();
    const read = (): WorkerAuthorityCheck => running.context.currentAuthority();
    expect(read()).toEqual({ ok: true });
    rig.connection(0).events.disconnected();
    expect(read()).toEqual(closed('offline', 'heartbeat_stale'));
    await rig.advance(1000);
    await rig.reaches('admitting');
    expect(read()).toEqual(closed('changed', 'generation_changed'));
    running.done.resolve();
    await running.result;
    expect(read()).toEqual(closed('unavailable', 'worker_not_active'));
  });

  test('refuses at the grant expiry, before any heartbeat notices', async () => {
    const installed = await createEnrolled();
    installed.installation.control.state.grantExpiresAt = START + 5000;
    const rig = await createRig({}, installed);
    await rig.launch();
    const running = await rig.running();
    await rig.advance(5000);
    expect(running.context.currentAuthority()).toEqual(closed('revoked', 'grant_revoked'));
  });
});
