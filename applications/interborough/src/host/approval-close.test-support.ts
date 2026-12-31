/**
 * COR-3680: a host that stops at a chosen write of a run that asks for an approval.
 *
 * {@link holdAt} wraps a host's storage and stops at one write, before it or after it. The test
 * closes the host there. Run as a program, this file is the host that is killed there instead.
 */
import { createAgent, stopWhen } from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import { startHost, type Host, type HostOptions } from './host.ts';
import { TEST_APPROVAL_SECRET } from './remote-backends.test-support.ts';

/** What the agent runs for. */
export type RunKind = 'chat run' | 'A2A task' | 'schedule fire';

/**
 * The writes a run makes from its question on, in their order. `next model call` is no write: it is
 * the call an agent that goes on after the question makes, once the step is saved. `second step` is
 * the step after it, which asks again when the agent has two questions.
 */
type StopPoint =
  | 'approval'
  | 'step'
  | 'next model call'
  | 'second step'
  | 'workflow end'
  | 'settlement'
  | 'session end';

/** Where a host stops. */
export type Stop = {
  readonly kind: RunKind;
  readonly point: StopPoint;
  readonly moment: 'before' | 'after';
};

const AGENT = 'payer';

type Write = { readonly type: string; readonly key: string; readonly value?: unknown };

/** The writes one storage call makes; the batches are the first and second argument of theirs. */
function writesOf(method: string, parameters: readonly unknown[]): readonly Write[] {
  if (method === 'put') {
    return [{ type: 'put', key: parameters[0] as string, value: parameters[1] }];
  }
  if (method === 'batch') return parameters[0] as Write[];
  if (method === 'conditionalBatch') return parameters[1] as Write[];
  return [];
}

function pointOf({ type, key, value }: Write): StopPoint | undefined {
  if (type !== 'put') return undefined;
  const text = () => new TextDecoder().decode(value as Uint8Array);
  if (key.startsWith('agent-session-v2:body:')) {
    const session = text();
    if (!session.includes('"approval:')) return undefined;
    return /"lastRunStatus":"(completed|error|aborted)"/.test(session) ? 'session end' : 'approval';
  }
  if (/^durable-run:.+:step:0+$/.test(key)) return 'step';
  if (/^durable-run:.+:step:0*1$/.test(key)) return 'second step';
  if (key.startsWith('wf-terminal:') && !key.includes('schedule-tick')) return 'workflow end';
  if (key.startsWith('bureau-task:v1:') && text().includes('"settled":{')) return 'settlement';
  return undefined;
}

/** `storage`, waiting on `reached` at the one write `stop` names. */
function holdAt(storage: Storage, stop: Stop, reached: () => Promise<void>): Storage {
  let armed = true;
  return new Proxy(storage, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') return member;
      const method = String(property);
      if (method !== 'put' && method !== 'batch' && method !== 'conditionalBatch') {
        return member.bind(target);
      }
      return async (...parameters: unknown[]) => {
        const held =
          armed && writesOf(method, parameters).some((write) => pointOf(write) === stop.point);
        if (held) armed = false;
        if (held && stop.moment === 'before') await reached();
        const answer: unknown = await member.apply(target, parameters);
        if (held && stop.moment === 'after') await reached();
        return answer;
      };
    },
  });
}

/** What a host of these tests is started with. `name` marks the calls its agent makes. */
export type ApprovalHostOptions = {
  readonly environment: Record<string, string>;
  readonly name: string;
  /** Whether the agent makes another model call after its question. */
  readonly goesOn: boolean;
  /** How many steps ask, one question each. More than one needs an agent that goes on. */
  readonly questions?: number;
  readonly charge?: () => void;
  readonly stop?: { readonly at: Stop; readonly reached: () => Promise<void> };
  readonly runtime?: HostOptions['runtime'];
};

/** Starts a host whose agent asks before it charges a card, and says so when that is done. */
export function startApprovalHost(options: ApprovalHostOptions): Promise<Host> {
  const { name, goesOn, questions = 1, stop } = options;
  let calls = 0;
  const charge = createTool({
    name: 'charge',
    version: '1.0.0',
    description: 'Charges the card.',
    input: z.object({}),
    execute: async () => {
      options.charge?.();
      return 'charged';
    },
  });
  const agent = createAgent({
    name: AGENT,
    description: 'Charges a card once a person approves.',
    generate: async ({ conversation }) => {
      const asked = conversation
        .getMessages()
        .filter((message) => message.toolResult !== undefined);
      if (asked.length < questions) {
        calls += 1;
        // A call of its own each time, as a provider makes: a step that runs again asks anew.
        const id = `call-${name}-${calls}`;
        return { content: '', toolCalls: [{ id, name: 'charge', arguments: {} }] };
      }
      if (stop?.at.point === 'next model call') await stop.reached();
      return { content: 'Done.', toolCalls: [] };
    },
    toolbox: createToolbox([charge], {
      approvalSecret: TEST_APPROVAL_SECRET,
      policy: {
        beforeExecute: () => ({
          allow: false,
          status: 'needs_approval',
          reason: 'A charge needs a person.',
          action: { message: 'Charge the card?' },
        }),
      },
    }),
    stopWhen: goesOn
      ? stopWhen.noToolCalls()
      : [stopWhen.pendingApproval(), stopWhen.noToolCalls()],
  });
  return startHost({
    environment: options.environment,
    port: 0,
    extraAgents: { agents: { [AGENT]: agent } },
    a2aAgents: [AGENT],
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
    ...(stop === undefined
      ? {}
      : {
          decorateStorageForTesting: (storage: Storage) => holdAt(storage, stop.at, stop.reached),
        }),
  });
}

/** Asks the agent for a charge, as `kind` does. */
export async function requestCharge(host: Host, kind: RunKind): Promise<void> {
  const input = 'Charge the card.';
  if (kind === 'chat run') {
    await host.bureau.tasks.start(AGENT, input);
    return;
  }
  if (kind === 'schedule fire') {
    const schedule = await host.bureau.schedules.create({ agentName: AGENT, input, spec: '30d' });
    await host.bureau.schedules.runNow(schedule?.id ?? '');
    return;
  }
  const response = await fetch(new URL(`/bureau/a2a/${AGENT}`, host.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'A2A-Version': '1.0', origin: host.url.origin },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'SendMessage',
      params: {
        message: { messageId: 'charge-1', role: 'ROLE_USER', parts: [{ text: input }] },
        configuration: { returnImmediately: true },
      },
    }),
  });
  const answer = (await response.json()) as { error?: unknown };
  if (answer.error !== undefined) throw new Error(JSON.stringify(answer.error));
}

// The host that is killed: it ends itself inside the write, so nothing after it runs.
if (import.meta.main) {
  const { at, environment, goesOn, questions } = JSON.parse(process.argv[2] ?? '') as {
    at: Stop;
    environment: Record<string, string>;
    goesOn: boolean;
    questions: number;
  };
  const host = await startApprovalHost({
    environment,
    name: 'first',
    goesOn,
    questions,
    stop: {
      at,
      reached: () => {
        process.kill(process.pid, 'SIGKILL');
        return new Promise<void>(() => {});
      },
    },
  });
  await requestCharge(host, at.kind);
}
