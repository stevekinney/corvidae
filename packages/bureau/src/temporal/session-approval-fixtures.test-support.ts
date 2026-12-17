/**
 * What the tool-approval scenario and its Activity Worker processes share (COR-3182): an approval
 * state store, a saved-result store and an event journal, each kept in a file outside every Worker
 * process, and the agents whose tool calls ask for approval.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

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

import type { SessionActivities } from './contract';

/** The definition every approval agent is admitted with. */
export const approvalDefinition = { revision: 'approval-r1', maximumSteps: 3 } as const;

/** The agents: each asks approval for its first step's calls, then answers with what it saw. */
export const APPROVAL_AGENTS = ['approval', 'approval-safe', 'approval-taint'] as const;

/** The secret every Worker process signs its approvals with. */
const APPROVAL_SECRET = 'corvidae-approval-fixture-secret';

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
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as string[]) : [];
}

function record(path: string, event: string): void {
  writeFileSync(path, JSON.stringify([...readJournal(path), event]), { flush: true });
}

/** How many times the journal holds `event`. */
export function countOf(path: string, event: string): number {
  return readJournal(path).filter((entry) => entry === event).length;
}

type ApprovalEntry = {
  readonly state: 'issued' | 'reserved' | 'consumed' | 'revoked';
  readonly binding: ApprovalBindingPayload;
};

/**
 * An approval state store over a file every Worker process reaches. It compares and sets within
 * one process only, which is enough here: a killed Worker is gone before its replacement starts.
 * Each binding it issues is journaled by the Run it was issued for.
 */
export function approvalStore(path: string, journalPath: string): ApprovalStateStore {
  const file = fileValueStore(path);
  const keyOf = (binding: Pick<ApprovalBindingPayload, 'nonce' | 'replayScope'>) =>
    `${binding.replayScope}\u0000${binding.nonce}`;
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
      validateApprovalBinding(binding, context, now);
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
      const entry = entryOf(binding);
      if (entry === undefined) refuse(entry);
      if (entry?.state === 'consumed') refuse(entry);
      if (entry !== undefined && entry.state !== 'revoked') put(entry.binding, 'revoked');
    },
    async state(binding) {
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
}

/**
 * The scenario's Activities over the shared stores and journal. Each session's input is its ID,
 * which its tool calls take as their `id` and every journal event names.
 */
export function approvalActivities(options: ApprovalActivityOptions): SessionActivities {
  const { journalPath, approvals, savedResults } = options;
  const resolveAgent: TemporalSessionActivityOptions['resolveAgent'] = async (request) => {
    if (
      !(APPROVAL_AGENTS as readonly string[]).includes(request.agentName) ||
      request.revision !== approvalDefinition.revision
    ) {
      return undefined;
    }
    const settling = 'approval' in request;
    if (settling && options.parkSettlement === true) {
      const held = (request as { approval: { arguments: { id?: string } } }).approval.arguments;
      record(journalPath, `parked:${held.id ?? ''}`);
      return new Promise<never>(() => {});
    }
    const asking = approvalOnlyPolicy(() => ({
      decision: 'approval',
      reason: 'This call needs the owner’s approval.',
    }));
    const effect =
      (tool: string) =>
      async ({ id }: { id: string }) => {
        record(journalPath, `effect:${tool}:${id}`);
        return `${tool}:${id}`;
      };
    const toolbox = createToolbox(
      [
        createTool({
          name: 'transfer',
          version: '1.0.0',
          description: 'Moves money. Not repeat-safe, and it asks for approval.',
          input: z.object({ id: z.string() }),
          policy: asking,
          execute: effect('transfer'),
        }),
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
      ],
      {
        approvalSecret: APPROVAL_SECRET,
        approvalStateStore: approvals,
        // Long enough for a killed Worker's Activity to time out and run again.
        approvalBindingTtlMs: 10 * 60 * 1000,
      },
    );
    return {
      toolbox,
      ...(request.agentName === 'approval-taint' ? { guardrails: tainting } : {}),
      generate: async ({ conversation, step }) => {
        const rows = conversation.getMessages();
        const first = rows.find((row) => row.role === 'user')?.content;
        const id = typeof first === 'string' ? first : 'unknown';
        record(journalPath, `generate:${id}:${step}`);
        record(journalPath, `taint:${id}:${step}:${String(request.taint !== undefined)}`);
        if (step > 0) {
          const seen = rows.filter((row) => row.role === 'tool-result').at(-1)?.toolResult;
          record(journalPath, `seen:${id}:${JSON.stringify(seen ?? null)}`);
          return { content: `Resumed on step ${step}.`, toolCalls: [] };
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
  return createTemporalSessionActivities({
    resolveAgent,
    savedResults,
    approvalStateStore: approvals,
    ...(options.assets === undefined ? {} : { assets: options.assets }),
  });
}
