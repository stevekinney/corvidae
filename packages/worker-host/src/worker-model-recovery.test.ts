/**
 * The criteria of COR-3260 that wait for no lease or drain deadline: one local record per model
 * call, written before the send, and one event for each call. Those that do wait are in
 * `worker-model-recovery.slow.test.ts`, and the real killed process is in the integration test.
 */
import { describe, expect, test } from 'bun:test';

import { SemanticEventV2Schema } from '@lostgradient/backchannel/semantic-events-v2';
import { ProviderFailure } from '@lostgradient/model-connections';
import { waitUntil } from '@lostgradient/testing';

import {
  connected,
  createEnrolledMachine,
  failureOf,
  logs,
  modelCall,
  PROVIDER_CREDENTIAL,
  recordOf,
  recordText,
  SERVER_KEY,
  TRANSPORTS,
  useRigCleanup,
  world,
  type EnrolledMachine,
} from './weft-worker.test-support.ts';
import type { WorkerProviderCall } from './worker-connection.ts';
import { barrier, OWNER, SCOPE } from './worker-host.test-support.ts';

useRigCleanup();

const completed = { status: 'completed', dispatched: true, output: { text: 'generated' } } as const;
const ambiguous = { status: 'ambiguous', dispatched: true } as const;
const unknown = { source: 'unknown' } as const;
const unknownUsage = {
  inputTokens: unknown,
  outputTokens: unknown,
  cachedInputTokens: unknown,
  reasoningTokens: unknown,
};
const KEY = 'worker-host:model-call:operation-1';

async function published(machine: EnrolledMachine, count = 1) {
  await waitUntil(() => machine.state.events.length >= count, { message: `${count} events` });
  return machine.state.events;
}

/** The record once the event is marked published. */
async function marked(machine: EnrolledMachine, operationId?: string) {
  await waitUntil(async () => {
    const record = await recordOf(machine, operationId);
    return record?.['published'] === true;
  });
  return recordOf(machine, operationId);
}

/** A provider that never answers, whatever its signal does. */
const silent = () => new Promise<never>(() => {});

/** A call whose provider has it and has not answered. */
async function sending(machine: EnrolledMachine) {
  const gate = barrier();
  machine.state.provider = async () => {
    await gate.pause();
    return { text: 'generated' };
  };
  const call = modelCall(machine);
  const result = call.run();
  await gate.entered;
  return { ...call, gate, result };
}

describe('AC1', () => {
  test('identity is asked, then a sending record is written, then send', async () => {
    const machine = await createEnrolledMachine();
    const order: string[] = [];
    machine.state.identity = (operationId) => {
      order.push('identity');
      return { run: { kind: 'agent-run', scope: SCOPE, id: operationId } };
    };
    let seen: Record<string, unknown> | undefined;
    machine.state.provider = async () => {
      order.push('send');
      seen = await recordOf(machine);
      return { text: 'generated' };
    };

    expect(await modelCall(machine).run()).toEqual(completed);
    expect(order).toEqual(['identity', 'send']);
    expect(seen).toMatchObject({
      version: 1,
      operationId: 'operation-1',
      activity: 'model.generate',
      principal: OWNER,
      scope: SCOPE,
      installationId: machine.installationId,
      connection: { scope: 'work', id: 'plan' },
      provider: 'unknown',
      model: 'model-one',
      billing: 'plan',
      purpose: 'model-inference',
      published: false,
      state: 'sending',
    });
  });

  for (const [name, identity] of [
    [
      'throws',
      () => {
        throw new Error('a private detail');
      },
    ],
    ['names neither a Run nor an execution', () => ({})],
  ] as const) {
    test(`an identity that ${name} gives no call and no record`, async () => {
      const machine = await createEnrolledMachine();
      machine.state.identity = identity;
      expect(await modelCall(machine).run()).toMatchObject({ dispatched: false });
      expect(machine.state.providerCalls).toHaveLength(0);
      expect(await recordText(machine)).toBeUndefined();
    });
  }

  test('a started event the schema refuses gives no call and no record', async () => {
    const machine = await createEnrolledMachine();
    const model = 'm'.repeat(129);
    machine.state.grants = [{ ...machine.state.grants[0]!, models: [model] }];
    expect(await modelCall(machine, { model }).run()).toEqual({
      status: 'denied',
      dispatched: false,
    });
    expect(machine.state.providerCalls).toHaveLength(0);
    expect(await recordText(machine)).toBeUndefined();
  });

  test('a write that throws gives no call, and spends no billing selection', async () => {
    const machine = await createEnrolledMachine();
    machine.callFaults.plan({ kind: 'write', at: 1, mode: 'fail' });
    expect(await modelCall(machine).run()).toMatchObject({ dispatched: false });
    expect(machine.state.providerCalls).toHaveLength(0);

    machine.callFaults.plan(undefined);
    expect(await modelCall(machine).run()).toEqual(completed);
  });

  test('a write that landed and then threw is found as sending, so ambiguous', async () => {
    const machine = await createEnrolledMachine();
    machine.callFaults.plan({ kind: 'write', at: 1, mode: 'lost' });
    expect(await modelCall(machine).run()).toMatchObject({ dispatched: false });
    machine.callFaults.plan(undefined);
    expect(await modelCall(machine).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(0);
  });

  type Call = ReturnType<typeof modelCall>;
  const stops: [string, (machine: EnrolledMachine, call: Call) => void, string][] = [
    ['a cancellation', (_machine, call) => call.abort.abort(), 'disconnected'],
    [
      'a revocation',
      (_machine, call) => {
        call.authority.current = { ok: false, outcome: 'revoked', reason: 'grant_revoked' };
      },
      'denied',
    ],
    ['a withdrawn approval', (machine) => (machine.state.grants = []), 'denied'],
  ];

  for (const [name, stop, status] of stops) {
    test(`${name} during the write gives no call and removes the record`, async () => {
      const machine = await createEnrolledMachine();
      const write = machine.callFaults.hold('write');
      const call = modelCall(machine);
      const result = call.run();
      await write.entered;
      expect(await recordOf(machine)).toMatchObject({ state: 'sending' });
      stop(machine, call);
      write.release();

      expect(await result).toEqual({ status, dispatched: false } as never);
      expect(machine.state.providerCalls).toHaveLength(0);
      expect(await recordText(machine)).toBeUndefined();
      expect(machine.state.events).toEqual([]);
    });
  }

  test('a removal that fails leaves the record, which reads as ambiguous', async () => {
    const machine = await createEnrolledMachine();
    const write = machine.callFaults.hold('write');
    machine.callFaults.plan({ kind: 'write', at: 2, mode: 'fail' });
    const call = modelCall(machine);
    const result = call.run();
    await write.entered;
    call.abort.abort();
    write.release();

    expect(await result).toEqual({ status: 'disconnected', dispatched: false });
    expect(await modelCall(machine).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(0);
  });
});

describe('AC2', () => {
  test('a sending record that is not live gives no call', async () => {
    const machine = await createEnrolledMachine();
    machine.state.provider = silent;
    void modelCall(machine).run();
    await waitUntil(() => machine.state.providerCalls.length === 1);
    machine.restart();

    expect(await modelCall(machine).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  for (const transport of TRANSPORTS) {
    test(`${transport}: an ambiguous answer is a completed value, which no retry repeats`, async () => {
      const { rig, machine } = await world();
      machine.state.provider = async () => {
        throw new Error('the connection was reset');
      };
      await connected(transport, rig, machine);
      rig.claims.header = machine.connectionClaim();
      const handle = await rig.start('model', { model: 'model-one', tools: [], input: {} }, true);

      expect(await handle.result()).toEqual(ambiguous);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await rig.operations()).toHaveLength(1);
    });
  }
});

describe('AC3', () => {
  test('a completed call answers again from the instance that holds its output', async () => {
    const machine = await createEnrolledMachine();
    expect(await modelCall(machine).run()).toEqual(completed);
    expect(await modelCall(machine).run()).toEqual(completed);
    expect(machine.state.providerCalls).toHaveLength(1);
    expect(await recordOf(machine)).toMatchObject({ state: 'answered', status: 'completed' });
  });

  test('after a restart the output is gone, so a completed call is ambiguous', async () => {
    const machine = await createEnrolledMachine();
    await modelCall(machine).run();
    machine.restart();
    expect(await modelCall(machine).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  for (const [code, status] of [
    ['reauthorize', 'reauthentication'],
    ['quota-exhausted', 'quota'],
    ['uncertain-completion', 'ambiguous'],
  ] as const) {
    test(`a recorded ${status} is returned as recorded, after a restart too`, async () => {
      const machine = await createEnrolledMachine();
      machine.state.provider = async () => {
        throw new ProviderFailure(code);
      };
      const answer = { status, dispatched: true } as const;
      expect(await modelCall(machine).run()).toEqual(answer);
      expect(await modelCall(machine).run()).toEqual(answer);
      machine.restart();
      expect(await modelCall(machine).run()).toEqual(answer);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await recordOf(machine)).toMatchObject({ state: 'answered', status });
    });
  }

  test('the output of the newest 64 calls is held, and no older one', async () => {
    const machine = await createEnrolledMachine();
    const run = (index: number) => modelCall(machine, { operationId: `operation-${index}` }).run();
    for (let index = 0; index <= 64; index += 1) await run(index);
    expect(await run(1)).toEqual(completed);
    expect(await run(64)).toEqual(completed);
    expect(await run(0)).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(65);
  });
});

describe('AC4', () => {
  /** An answered record, and the Activities that did not make it. */
  async function recorded() {
    const machine = await createEnrolledMachine();
    await modelCall(machine).run();
    await marked(machine);
    const text = (await recordText(machine))!;
    machine.restart();
    machine.state.events.length = 0;
    return { machine, text };
  }

  const store = (machine: EnrolledMachine, text: string) =>
    machine.records.put(KEY, new TextEncoder().encode(text));

  test('a record that cannot be read gives no call', async () => {
    const { machine } = await recorded();
    machine.callFaults.plan({ kind: 'read', at: 1, mode: 'fail' });
    expect(await modelCall(machine).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  for (const [name, change] of [
    ['is not JSON', () => 'not a record'],
    ['has another field', (text: string) => `${text.slice(0, -1)},"extra":1}`],
    ['is another operation', (text: string) => text.replace('operation-1', 'operation-2')],
    ['is of a newer version', (text: string) => text.replace('"version":1', '"version":2')],
  ] as const) {
    test(`a record that ${name} gives no call and is left as it is`, async () => {
      const { machine, text } = await recorded();
      const changed = change(text).replace('"published":true', '"published":false');
      await store(machine, changed);

      expect(await modelCall(machine).run()).toEqual(ambiguous);
      await machine.connections.publishUnpublished();
      expect(await recordText(machine)).toBe(changed);
      expect(machine.state.events).toEqual([]);
      expect(machine.state.providerCalls).toHaveLength(1);
    });
  }

  for (const owner of [
    { principal: 'another', scope: SCOPE },
    { principal: OWNER, scope: 'another' },
  ]) {
    test(`a claim of ${JSON.stringify(owner)} does not match the record`, async () => {
      const machine = await createEnrolledMachine();
      await modelCall(machine).run();
      expect(await modelCall(machine, { owner }).run()).toEqual(ambiguous);
      expect(machine.state.providerCalls).toHaveLength(1);
    });
  }
});

describe('AC5', () => {
  test('concurrent runs of one operation make one call, and every one gets its answer', async () => {
    const machine = await createEnrolledMachine();
    const results = await Promise.all([modelCall(machine).run(), modelCall(machine).run()]);
    expect(results).toEqual([completed, completed]);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  test('a run that would be refused while another is live joins it', async () => {
    const machine = await createEnrolledMachine();
    const winner = await sending(machine);
    const loser = modelCall(machine);
    loser.abort.abort();
    const joined = loser.run();
    winner.gate.release();

    expect(await joined).toEqual(completed);
    expect(await winner.result).toEqual(completed);
  });

  test('a loser of another principal is not given the winner’s answer', async () => {
    const machine = await createEnrolledMachine();
    const winner = await sending(machine);
    const other = modelCall(machine, { owner: { principal: 'another', scope: SCOPE } }).run();
    winner.gate.release();

    expect(await other).toEqual(ambiguous);
    expect(await winner.result).toEqual(completed);
  });

  test('a loser in another instance is ambiguous and removes nothing', async () => {
    const machine = await createEnrolledMachine();
    const second = machine.another();
    const winner = await sending(machine);
    expect(await modelCall(machine, {}, () => second).run()).toEqual(ambiguous);
    expect(await recordOf(machine)).toMatchObject({ state: 'sending' });
    winner.gate.release();

    expect(await winner.result).toEqual(completed);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  test('two instances that both find no record make one call', async () => {
    const machine = await createEnrolledMachine();
    const second = machine.another();
    const asked = barrier();
    const identity = machine.state.identity;
    let waiting = 0;
    machine.state.identity = (async (operationId: string) => {
      if ((waiting += 1) === 2) asked.release();
      await asked.pause();
      return identity(operationId);
    }) as never;
    const results = await Promise.all([
      modelCall(machine).run(),
      modelCall(machine, {}, () => second).run(),
    ]);

    expect(machine.state.providerCalls).toHaveLength(1);
    expect(results).toContainEqual(completed);
    expect(await recordOf(machine)).toMatchObject({ state: 'answered', status: 'completed' });
  });
});

describe('AC6', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: another installation fails installation_changed at the first attempt`, async () => {
      const { rig, machine } = await world();
      await connected(transport, rig, machine);
      rig.claims.header = machine.connectionClaim({
        installationId: '30000000-0000-4000-8000-000000000001',
      });
      const handle = await rig.start('model', { model: 'model-one', tools: [], input: {} });

      expect(await failureOf(handle)).toContain('installation_changed');
      expect(machine.state.providerCalls).toHaveLength(0);
    });
  }
});

describe('AC8', () => {
  test('a completed call publishes one succeeded event with no charge', async () => {
    const machine = await createEnrolledMachine();
    machine.state.registry = [
      { id: 'connection-plan', provider: 'chatgpt', kind: 'plan', reference: 'plan-reference' },
    ];
    await modelCall(machine).run();
    const [event] = await published(machine);
    const record = await marked(machine);

    expect(SemanticEventV2Schema.parse(event)).toEqual({
      version: 2,
      kind: 'model',
      eventId: 'worker-model:operation-1:1',
      streamId: 'worker-model:operation-1',
      observationId: 'operation-1',
      sequence: 1,
      observedAt: record!['endedAt'] as string,
      phase: 'committed',
      identity: { run: { kind: 'agent-run', scope: SCOPE, id: 'operation-1' } },
      observation: {
        provider: 'chatgpt',
        model: 'model-one',
        outcome: 'succeeded',
        billing: 'plan',
        purpose: 'model-inference',
        connection: { scope: 'work', id: 'plan' },
        senderClaim: {
          runtime: 'local',
          enforcement: { boundary: 'host' },
          worker: { scope: SCOPE, id: machine.installationId },
        },
        usage: unknownUsage,
      },
    });
    await modelCall(machine).run();
    expect(machine.state.events).toHaveLength(1);
  });

  for (const [code, outcome] of [
    ['reauthorize', 'failed'],
    ['quota-exhausted', 'failed'],
    ['uncertain-completion', 'started'],
  ] as const) {
    test(`a ${code} failure publishes a ${outcome} event`, async () => {
      const machine = await createEnrolledMachine();
      machine.state.provider = async () => {
        throw new ProviderFailure(code);
      };
      await modelCall(machine).run();
      const [event] = await published(machine);
      const record = await marked(machine);
      expect(event).toMatchObject({ observation: { outcome } });
      expect(event!.observedAt).toBe(
        record![outcome === 'started' ? 'sentAt' : 'endedAt'] as string,
      );
    });
  }

  test('an answered write that fails publishes nothing, and the next process says started', async () => {
    const machine = await createEnrolledMachine();
    machine.callFaults.plan({ kind: 'write', at: 2, mode: 'fail' });
    expect(await modelCall(machine).run()).toEqual(completed);
    await machine.connections.publishUnpublished();
    expect(machine.state.events).toEqual([]);

    machine.callFaults.plan(undefined);
    machine.restart();
    await machine.connections.publishUnpublished();
    expect(machine.state.events).toMatchObject([
      { observation: { outcome: 'started', usage: unknownUsage } },
    ]);
    expect(machine.state.events[0]!.observedAt).toBe(
      (await recordOf(machine))!['sentAt'] as string,
    );
  });

  test('row Cancelled, Process: a cancelled send is published as unknown at the next start', async () => {
    const machine = await createEnrolledMachine();
    machine.state.provider = silent;
    const call = modelCall(machine);
    void call.run();
    await waitUntil(() => machine.state.providerCalls.length === 1);
    call.abort.abort();
    machine.restart();
    await machine.connections.publishUnpublished();

    expect(machine.state.events).toMatchObject([
      { observation: { outcome: 'started', usage: unknownUsage } },
    ]);
  });

  test('a second process that starts mid-call loses no outcome and repeats nothing', async () => {
    const machine = await createEnrolledMachine();
    const gate = barrier();
    machine.state.provider = async (_signal, provider) => {
      await gate.pause();
      provider.report({ usage: { inputTokens: 12, outputTokens: 3 } });
      return { text: 'generated' };
    };
    const call = modelCall(machine);
    const first = call.run();
    await waitUntil(() => machine.state.providerCalls.length === 1);
    const second = machine.another();
    await second.publishUnpublished();
    gate.release();

    expect(await first).toMatchObject({ status: 'completed' });
    expect(await recordOf(machine)).toMatchObject({
      state: 'answered',
      status: 'completed',
      published: true,
      usage: { inputTokens: 12 },
    });
    expect(await call.run()).toMatchObject({ output: { text: 'generated' } });
    expect(await modelCall(machine, {}, () => second).run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(1);
    // The one event is the one already published, which cannot change under its `eventId`.
    expect(machine.state.events).toMatchObject([{ observation: { outcome: 'started' } }]);
  });

  test('a call refused after a second process published its record keeps it, and is never sent', async () => {
    const machine = await createEnrolledMachine();
    const written = machine.callFaults.hold('write');
    const call = modelCall(machine);
    const first = call.run();
    await written.entered;
    await machine.another().publishUnpublished();
    call.authority.current = { ok: false, outcome: 'revoked', reason: 'grant_revoked' };
    written.release();

    expect(await first).toMatchObject({ dispatched: false });
    expect(await recordOf(machine)).toMatchObject({ state: 'sending', published: true });
    // Authority is back, and a send now could not publish anything but what already went out.
    call.authority.current = { ok: true };
    expect(await call.run()).toEqual(ambiguous);
    expect(machine.state.providerCalls).toHaveLength(0);
    expect(machine.state.events).toHaveLength(1);
  });

  test('a sink that throws changes nothing, and a republish is the same event', async () => {
    const machine = await createEnrolledMachine();
    const offered: unknown[] = [];
    machine.state.sink = async (event) => {
      offered.push(event);
      throw new Error('a private detail');
    };
    expect(await modelCall(machine).run()).toEqual(completed);
    expect(await modelCall(machine).run()).toEqual(completed);
    await waitUntil(() => offered.length === 1);
    expect(await recordOf(machine)).toMatchObject({ published: false });

    machine.state.sink = async (event) => void offered.push(event);
    machine.restart();
    await machine.connections.publishUnpublished();
    expect(offered).toHaveLength(2);
    expect(offered[1]).toEqual(offered[0]);
    expect(await recordOf(machine)).toMatchObject({ published: true });
    machine.restart();
    await machine.connections.publishUnpublished();
    expect(offered).toHaveLength(2);
    expect(machine.state.providerCalls).toHaveLength(1);
  });

  test('a live record is not published by the sweep', async () => {
    const machine = await createEnrolledMachine();
    const call = await sending(machine);
    await machine.connections.publishUnpublished();
    expect(machine.state.events).toEqual([]);
    call.gate.release();
    await call.result;
    expect(await published(machine)).toHaveLength(1);
  });

  test('the sweep runs once in a process', async () => {
    const machine = await createEnrolledMachine();
    await machine.connections.publishUnpublished();
    machine.callFaults.plan({ kind: 'write', at: 2, mode: 'fail' });
    await modelCall(machine).run();
    await machine.connections.publishUnpublished();
    expect(machine.state.events).toEqual([]);
  });

  for (const transport of TRANSPORTS) {
    test(`${transport}: the first registration publishes what an earlier process left`, async () => {
      const { rig, machine } = await world();
      machine.state.provider = silent;
      void modelCall(machine).run();
      await waitUntil(() => machine.state.providerCalls.length === 1);
      machine.restart();
      await connected(transport, rig, machine);

      expect(await published(machine)).toMatchObject([
        { observationId: 'operation-1', observation: { outcome: 'started' } },
      ]);
    });
  }
});

describe('AC10', () => {
  const reported = {
    inputTokens: { source: 'provider-reported', tokens: 12 },
    outputTokens: { source: 'provider-reported', tokens: 3 },
    cachedInputTokens: unknown,
    reasoningTokens: unknown,
  };

  async function reporting(
    report: (call: WorkerProviderCall) => void,
    end: (call: ReturnType<typeof modelCall>) => unknown = () => ({ text: 'generated' }),
  ) {
    const machine = await createEnrolledMachine();
    const call = modelCall(machine);
    machine.state.provider = async (_signal, provider) => {
      report(provider);
      return end(call);
    };
    await call.run();
    const [event] = await published(machine);
    return { machine, event: event!, record: (await marked(machine))! };
  }

  test('reported usage and a reference survive a later abort and appear in the event', async () => {
    const { event, record } = await reporting(
      (call) => call.report({ usage: { inputTokens: 12, outputTokens: 3 }, reference: 'req-1' }),
      (call) => {
        call.abort.abort();
        throw new Error('aborted');
      },
    );
    expect(record).toMatchObject({ status: 'ambiguous', reference: 'req-1' });
    expect(event.kind === 'model' && event.observation).toMatchObject({
      outcome: 'started',
      usage: reported,
      evidence: [{ kind: 'provider-response', reference: { scope: 'unknown', id: 'req-1' } }],
    });
  });

  test('without a report, usage is unknown', async () => {
    const { event, record } = await reporting(() => {});
    expect(record['usage']).toBeUndefined();
    expect(event).toMatchObject({ observation: { usage: unknownUsage } });
  });

  for (const [name, reference] of [
    ['of 40 characters in a run', 'r'.repeat(40)],
    ['with a space', 'request one'],
    ['that is the credential', PROVIDER_CREDENTIAL],
  ] as const) {
    test(`a reference ${name} is left out and the event kept`, async () => {
      const { event, record } = await reporting((call) =>
        call.report({ usage: { inputTokens: 12, outputTokens: 3 }, reference }),
      );
      expect(record['reference']).toBeUndefined();
      expect(event).toMatchObject({ observation: { usage: reported } });
      expect(event.kind === 'model' && event.observation.evidence).toBeUndefined();
    });
  }

  for (const [name, usage] of [
    ['a negative count', { inputTokens: -1 }],
    ['a fraction', { outputTokens: 1.5 }],
    ['more cached than input', { inputTokens: 1, cachedInputTokens: 2 }],
  ] as const) {
    test(`usage with ${name} is left out and the event kept`, async () => {
      const { event, record } = await reporting((call) => call.report({ usage }));
      expect(record['usage']).toBeUndefined();
      expect(event).toMatchObject({ observation: { outcome: 'succeeded', usage: unknownUsage } });
    });
  }
});

/** An error shows every field it has when it is searched. */
function readable(_key: string, value: unknown): unknown {
  return value instanceof Error
    ? [value.message, value.stack, value.cause, Object.entries(value)]
    : value;
}

describe('AC11', () => {
  test('no canary reaches a record or an event', async () => {
    const canaries = {
      prompt: 'canary-prompt-7a1c',
      output: 'canary-output-2b9d',
      argument: 'canary-argument-5e3f',
      credential: PROVIDER_CREDENTIAL,
      serverKey: SERVER_KEY,
    };
    const machine = await createEnrolledMachine();
    const input = {
      prompt: canaries.prompt,
      toolArguments: { path: canaries.argument, key: canaries.serverKey },
    };
    machine.state.provider = async (_signal, call) => {
      call.report({ usage: { inputTokens: 1 }, reference: call.credential! });
      return { text: canaries.output };
    };
    const first = await modelCall(machine).run(input);
    machine.state.provider = async () => {
      throw new Error(`${PROVIDER_CREDENTIAL} ${canaries.prompt} ${SERVER_KEY}`);
    };
    const second = await modelCall(machine, { operationId: 'operation-2' }).run(input);
    machine.state.sink = async () => {
      throw new Error(`${PROVIDER_CREDENTIAL} ${SERVER_KEY}`);
    };
    const third = await modelCall(machine, { operationId: 'operation-3' }).run(input);
    const events = await published(machine, 2);

    const seen: string[] = [JSON.stringify([events, second, third, logs], readable)];
    for await (const [key, value] of machine.records.scan('')) {
      seen.push(key, new TextDecoder().decode(value));
    }
    for (const canary of Object.values(canaries)) expect(seen.join('\n')).not.toContain(canary);
    // The first answer is the output itself, which is what the caller asked for.
    expect(first).toMatchObject({ output: { text: canaries.output } });
  });
});

describe('AC14', () => {
  for (const [name, answer] of [
    ['fails its schema', { other: true }],
    ['carries the credential', { text: `the key is ${PROVIDER_CREDENTIAL}` }],
  ] as const) {
    test(`output that ${name} is recorded completed, ambiguous and never held`, async () => {
      const machine = await createEnrolledMachine();
      machine.state.provider = async (_signal, call) => {
        call.report({ usage: { inputTokens: 4 } });
        return answer;
      };
      expect(await modelCall(machine).run()).toEqual(ambiguous);
      expect(await modelCall(machine).run()).toEqual(ambiguous);
      expect(await published(machine)).toMatchObject([
        {
          observation: {
            outcome: 'succeeded',
            usage: { inputTokens: { source: 'provider-reported', tokens: 4 } },
          },
        },
      ]);
      expect(await recordOf(machine)).toMatchObject({ status: 'completed' });
      expect(machine.state.providerCalls).toHaveLength(1);
    });
  }
});
