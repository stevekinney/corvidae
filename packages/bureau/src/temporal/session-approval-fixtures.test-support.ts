/**
 * What the tool-approval scenario and its Activity Worker processes share (COR-3182): an approval
 * state store, a saved-result store and an event journal, each kept in a file outside every Worker
 * process, and the agents whose tool calls ask for approval.
 */
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from 'node:fs';

import type { ReviewPolicy } from '@lostgradient/bureau';
import {
  createTemporalSessionActivities,
  type TemporalSessionActivityOptions,
} from '@lostgradient/bureau/temporal';
import type { GuardrailsOptions } from '@lostgradient/operative';
import {
  ApprovalBindingError,
  approvalOnlyPolicy,
  createTool,
  createToolbox,
  createToolResultCache,
  validateApprovalBinding,
  type ApprovalBindingPayload,
  type ApprovalStateStore,
  type ToolResultCache,
} from 'armorer';
import { z } from 'zod';

import { reviewedToolOperations } from '../tool-operations';
import type { SessionActivities } from './contract';

/** The definition every approval agent is admitted with. */
export const approvalDefinition = { revision: 'approval-r1', maximumSteps: 3 } as const;

/**
 * The agents: each asks approval for its first step's calls, then answers with what it saw.
 * `approval-scan` asks only in its second step, for a call whose result a detector flags.
 * `reviewed:approval` asks as `approval` does, under the name Bureau's reviewed-tools policy gives
 * the agent of its `approval` selection, so that policy matches its calls. `approval-pair` asks
 * for two `transfer` calls in one step, of `<id>:first` and `<id>:second`.
 */
export const APPROVAL_AGENTS = [
  'approval',
  'approval-safe',
  'approval-taint',
  'approval-scan',
  'approval-pair',
  'reviewed:approval',
] as const;

/** The secret every Worker process signs its approvals with. */
const APPROVAL_SECRET = 'corvidae-approval-fixture-secret';

/** The policy every tool that asks for approval asks with. */
const asking = approvalOnlyPolicy(() => ({
  decision: 'approval',
  reason: 'This call needs the owner’s approval.',
}));

/**
 * The `transfer` tool, which journals each effect: not repeat-safe, and it asks for approval. It
 * journals `executing:transfer:<id>` as it starts and waits on `holdEffect` before its effect.
 */
function transferTool(journalPath: string, holdEffect?: (id: string) => Promise<void>) {
  return createTool({
    name: 'transfer',
    version: '1.0.0',
    description: 'Moves money. Not repeat-safe, and it asks for approval.',
    input: z.object({ id: z.string() }),
    policy: asking,
    execute: async ({ id }: { id: string }) => {
      record(journalPath, `executing:transfer:${id}`);
      await holdEffect?.(id);
      record(journalPath, `effect:transfer:${id}`);
      return `transfer:${id}`;
    },
  });
}

/** The reviewer Bureau's reviewed-tools policy lets decide a call it protects; no other may. */
export const POLICY_REVIEWER = 'transfer-reviewer';

/**
 * Bureau's reviewed-tools review policy for `transfer`, built as a host builds it: over a toolbox
 * that signs with the Workers' secret and state store. It matches a held call only when the call's
 * signed approval verifies and its binding names the agent `reviewed:approval`.
 */
export function reviewedTransferPolicy(
  journalPath: string,
  approvals: ApprovalStateStore,
): ReviewPolicy {
  const toolbox = createToolbox([transferTool(journalPath)], {
    approvalSecret: APPROVAL_SECRET,
    approvalStateStore: approvals,
  });
  const tool = toolbox.getTool('transfer');
  assert(tool);
  return reviewedToolOperations(
    toolbox,
    [
      {
        tool: tool.id,
        agent: 'approval',
        request: 'transfer.request',
        get: 'transfer.get',
        intentId: 'id',
        outputSchema: z.strictObject({}),
        effectSchema: z.strictObject({ kind: z.literal('transfer') }),
        intents: {
          prepare: async ({ arguments: args }) => args,
          readRun: async () => ({}),
          read: async () => ({}),
          effect: async () => ({ kind: 'transfer' }),
        },
        access: {
          requestScopes: ['transfer:write'],
          readScopes: ['transfer:read'],
          mayRead: () => true,
          mayDecide: (_review, reviewer) =>
            'subject' in reviewer && reviewer.subject === POLICY_REVIEWER,
        },
        mcpExposable: false,
      },
    ],
    {
      approvalStateStore: approvals,
      requestContext: () => ({
        authority: {
          principalId: 'operator',
          tenantId: 'tenant',
          ownerId: 'operator',
          capabilities: [],
          authorizationRevision: '1',
        },
      }),
    },
  ).reviewPolicy;
}

/** A key-value file, each operation a whole synchronous read and write. */
function fileValueStore(path: string) {
  const read = () =>
    new Map<string, string>(
      existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, 'utf8')) as object) : [],
    );
  const write = (entries: Map<string, string>) => {
    writeFileSync(`${path}.next`, JSON.stringify(Object.fromEntries(entries)), { flush: true });
    renameSync(`${path}.next`, path);
  };
  return {
    read,
    write,
    get: async (key: string) => read().get(key) ?? null,
    set: async (key: string, value: string) => {
      write(read().set(key, value));
    },
    delete: async (key: string) => {
      const entries = read();
      entries.delete(key);
      write(entries);
    },
    list: async (prefix: string) => [...read().keys()].filter((key) => key.startsWith(prefix)),
  };
}

/** The journal's events, in the order they were recorded. */
export function readJournal(path: string): string[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const committed = text.slice(0, text.lastIndexOf('\n') + 1);
  return committed
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string);
}

export function record(path: string, event: string): void {
  const record = Buffer.from(`${JSON.stringify(event)}\n`);
  const fd = openSync(path, 'a');
  try {
    if (writeSync(fd, record) !== record.length) throw new Error('Incomplete journal write');
  } finally {
    closeSync(fd);
  }
}

/** How many times the journal holds `event`. */
export function countOf(path: string, event: string): number {
  return readJournal(path).filter((entry) => entry === event).length;
}

type ApprovalEntry = {
  readonly state: 'issued' | 'reserved' | 'consumed' | 'revoked';
  readonly binding: ApprovalBindingPayload;
};

/** The file that moves the store's clock forward for each Run, beside the store's own file. */
const clockFileOf = (path: string) => `${path}.clock`;

/**
 * Moves the store's clock for the Run `runId` past the expiry of every binding issued for it, so
 * the store purges them as Armorer's own store does an expired binding, with no time passing.
 */
export function expireApprovals(path: string, runId: string): void {
  const clock = fileValueStore(clockFileOf(path));
  clock.write(clock.read().set(runId, String(24 * 60 * 60 * 1000)));
}

/**
 * An approval state store over a file every Worker process reaches. It compares and sets within
 * one process only, which is enough here: a killed Worker is gone before its replacement starts.
 * Each binding it issues is journaled by the Run it was issued for. As Armorer's process-local
 * store does, it purges an issued, consumed or revoked binding once the binding expires, by a
 * clock {@link expireApprovals} moves forward for one Run, and reads a reserved one as no state.
 */
export function approvalStore(path: string, journalPath: string): ApprovalStateStore {
  const file = fileValueStore(path);
  const clock = fileValueStore(clockFileOf(path));
  const keyOf = (binding: Pick<ApprovalBindingPayload, 'nonce' | 'replayScope'>) =>
    `${binding.replayScope}\u0000${binding.nonce}`;
  const purgeExpired = () => {
    const entries = file.read();
    const offsets = clock.read();
    let purged = false;
    for (const [key, value] of entries) {
      const { state, binding } = JSON.parse(value) as ApprovalEntry;
      const now = Date.now() + Number(offsets.get(binding.runId) ?? 0);
      if (state !== 'reserved' && now >= binding.expiresAt) {
        entries.delete(key);
        purged = true;
      }
    }
    if (purged) file.write(entries);
  };
  const entryOf = (binding: Pick<ApprovalBindingPayload, 'nonce' | 'replayScope'>) => {
    const value = file.read().get(keyOf(binding));
    return value === undefined ? undefined : (JSON.parse(value) as ApprovalEntry);
  };
  const put = (binding: ApprovalBindingPayload, state: ApprovalEntry['state']) => {
    const entries = file.read();
    entries.set(keyOf(binding), JSON.stringify({ state, binding }));
    file.write(entries);
  };
  const refuse = (entry: ApprovalEntry | undefined): never => {
    if (entry?.state === 'revoked') {
      throw new ApprovalBindingError('Approval binding was revoked.', 'revoked');
    }
    if (entry?.state === 'consumed') {
      throw new ApprovalBindingError(
        'Approval binding has already been consumed.',
        'already-consumed',
      );
    }
    throw new ApprovalBindingError('Approval binding was not found.', 'not-found');
  };
  const store: ApprovalStateStore = {
    async issue(binding) {
      validateApprovalBinding(binding);
      purgeExpired();
      if (entryOf(binding) !== undefined) {
        throw new ApprovalBindingError(
          'Approval binding nonce has already been issued.',
          'already-consumed',
        );
      }
      put(binding, 'issued');
      record(journalPath, `issued:${binding.runId}`);
    },
    async reserve(binding, context, now) {
      // Each attempt that reaches the binding to run its call, by the Run it was issued for.
      record(journalPath, `reserve:${binding.runId}`);
      validateApprovalBinding(binding, context, now);
      purgeExpired();
      const entry = entryOf(binding);
      if (entry?.state !== 'issued') return refuse(entry);
      // Compared as text, as a store over a database can, so a binding answered from an ask
      // record must keep the issued payload's key order.
      if (JSON.stringify(entry.binding) !== JSON.stringify(binding)) {
        throw new ApprovalBindingError(
          'Approval binding does not match the issued payload.',
          'mismatch',
        );
      }
      put(binding, 'reserved');
    },
    async commit(binding) {
      const entry = entryOf(binding);
      if (entry?.state !== 'reserved') return refuse(entry);
      put(entry.binding, 'consumed');
    },
    async release(binding) {
      const entry = entryOf(binding);
      if (entry?.state === 'reserved' || entry?.state === 'consumed') put(entry.binding, 'issued');
    },
    async consume(binding, context, now) {
      await store.reserve(binding, context, now);
      await store.commit(binding);
    },
    async revoke(binding) {
      purgeExpired();
      const entry = entryOf(binding);
      if (entry === undefined) refuse(entry);
      if (entry?.state === 'consumed') refuse(entry);
      if (entry !== undefined && entry.state !== 'revoked') put(entry.binding, 'revoked');
    },
    async state(binding) {
      purgeExpired();
      const entry = entryOf(binding);
      return entry?.state === 'reserved' ? undefined : entry?.state;
    },
  };
  return store;
}

/** The saved-result store over a file every Worker process reaches. */
export function savedResultFile(path: string): ToolResultCache {
  return createToolResultCache({ store: fileValueStore(path) });
}

/** A tool-result detector that taints the session when a result says `poisoned`. */
const tainting: GuardrailsOptions = {
  input: {
    action: 'warn',
    detectors: [
      {
        name: 'poison-detector',
        detect: async (text) => ({
          triggered: text.includes('poisoned'),
          confidence: 1,
          category: 'fixture-poison',
        }),
      },
    ],
  },
};

export interface ApprovalActivityOptions {
  readonly journalPath: string;
  readonly approvals: ApprovalStateStore;
  readonly savedResults: ToolResultCache;
  /** Holds a settlement of an approved call forever, once it has journaled `parked:<id>`. */
  readonly parkSettlement?: boolean;
  /** An asset service, whose tools join every step's toolbox beside the ones that ask. */
  readonly assets?: TemporalSessionActivityOptions['assets'];
  /** Whether a session's stated request authority is still current; left out, it always is. */
  readonly authorityCurrent?: () => boolean;
  /**
   * Holds each settlement of a decision on the held call whose `id` is given, after it journaled
   * `holding:<id>`, until the promise this returns settles or the settlement is canceled.
   */
  readonly holdSettlement?: (id: string) => Promise<void>;
  /** Holds an approved `transfer` of `id` once it has started, until the promise settles. */
  readonly holdEffect?: (id: string) => Promise<void>;
  /**
   * How long each approval's binding lasts, from when the call asks (COR-3183); left out, ten
   * minutes, long enough for a killed Worker's Activity to time out and run again.
   */
  readonly approvalBindingTtlMs?: number;
}

/**
 * The scenario's Activities over the shared stores and journal. Each session's input is its ID,
 * which its tool calls take as their `id` and every journal event names.
 */
export function approvalActivities(options: ApprovalActivityOptions): SessionActivities {
  const { journalPath, approvals, savedResults } = options;
  const resolveAgent: TemporalSessionActivityOptions['resolveAgent'] = async (request, signal) => {
    if (
      !(APPROVAL_AGENTS as readonly string[]).includes(request.agentName) ||
      request.revision !== approvalDefinition.revision
    ) {
      return undefined;
    }
    const settling = 'approval' in request;
    const heldId = settling
      ? ((request as { approval: { arguments: { id?: string } } }).approval.arguments.id ?? '')
      : '';
    if (settling && options.parkSettlement === true) {
      record(journalPath, `parked:${heldId}`);
      return new Promise<never>(() => {});
    }
    if (settling && options.holdSettlement !== undefined) {
      record(journalPath, `holding:${heldId}`);
      const canceled = Promise.withResolvers<never>();
      const cancel = () => canceled.reject(signal?.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        await Promise.race([options.holdSettlement(heldId), canceled.promise]);
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    }
    const effect =
      (tool: string) =>
      async ({ id }: { id: string }) => {
        record(journalPath, `effect:${tool}:${id}`);
        return `${tool}:${id}`;
      };
    const toolbox = createToolbox(
      [
        transferTool(journalPath, options.holdEffect),
        createTool({
          name: 'charge',
          version: '1.0.0',
          description: 'Charges a card. Repeat-safe by its `id`, and it asks for approval.',
          input: z.object({ id: z.string() }),
          idempotencyKey: (input) => (input as { id: string }).id,
          policy: asking,
          execute: effect('charge'),
        }),
        createTool({
          name: 'lookup',
          version: '1.0.0',
          description: 'Reads a record whose text a detector flags.',
          input: z.object({ id: z.string() }),
          execute: async () => 'The record says poisoned.',
        }),
        createTool({
          name: 'note',
          version: '1.0.0',
          description: 'Notes a record.',
          input: z.object({ id: z.string() }),
          execute: async ({ id }) => `noted:${id}`,
        }),
        createTool({
          name: 'inspect',
          version: '1.0.0',
          description: 'Reads a record whose text a detector flags, and it asks for approval.',
          input: z.object({ id: z.string() }),
          policy: asking,
          execute: async ({ id }) => {
            record(journalPath, `effect:inspect:${id}`);
            return 'The record says poisoned.';
          },
        }),
      ],
      {
        approvalSecret: APPROVAL_SECRET,
        approvalStateStore: approvals,
        approvalBindingTtlMs: options.approvalBindingTtlMs ?? 10 * 60 * 1000,
      },
    );
    // The step index each taint was raised at, by Run, so a test can read the one an approved
    // call's scan raised.
    const scanning: GuardrailsOptions = {
      ...tainting,
      taint: {
        onTainted: (event) => record(journalPath, `scan-step:${request.executionId}:${event.step}`),
      },
    };
    return {
      toolbox,
      ...(request.agentName === 'approval-taint' ? { guardrails: tainting } : {}),
      ...(request.agentName === 'approval-scan' ? { guardrails: scanning } : {}),
      generate: async ({ conversation, step }) => {
        const rows = conversation.getMessages();
        const first = rows.find((row) => row.role === 'user')?.content;
        const id = typeof first === 'string' ? first : 'unknown';
        record(journalPath, `generate:${id}:${step}`);
        record(journalPath, `taint:${id}:${step}:${String(request.taint !== undefined)}`);
        if (request.agentName === 'approval-scan' && step < 2) {
          return {
            content: '',
            toolCalls: [{ name: step === 0 ? 'note' : 'inspect', arguments: { id } }],
          };
        }
        if (step > 0) {
          const seen = rows.filter((row) => row.role === 'tool-result').at(-1)?.toolResult;
          record(journalPath, `seen:${id}:${JSON.stringify(seen ?? null)}`);
          return { content: `Resumed on step ${step}.`, toolCalls: [] };
        }
        if (request.agentName === 'approval-pair') {
          return {
            content: '',
            toolCalls: ['first', 'second'].map((which) => ({
              name: 'transfer',
              arguments: { id: `${id}:${which}` },
            })),
          };
        }
        const tool = request.agentName === 'approval-safe' ? 'charge' : 'transfer';
        return {
          content: '',
          toolCalls: [
            ...(request.agentName === 'approval-taint'
              ? [{ name: 'lookup', arguments: { id } }]
              : []),
            { name: tool, arguments: { id } },
          ],
        };
      },
    };
  };
  const { authorityCurrent } = options;
  return createTemporalSessionActivities({
    resolveAgent,
    savedResults,
    approvalStateStore: approvals,
    ...(options.assets === undefined ? {} : { assets: options.assets }),
    ...(authorityCurrent === undefined
      ? {}
      : { requestAuthorityValidator: () => authorityCurrent() }),
  });
}
