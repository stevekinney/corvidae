/**
 * `bureau.audit.query`: the audit trail of a Bureau (COR-1482), always redacted to metadata.
 *
 * A caller reads the records about the resources it owns without any scope, and a caller holding
 * `bureau.audit:read` reads every record. A record belongs to the owner of the run, session, or
 * schedule it is about (`Bureau.ownerOf({ kind: 'audit' })`); a record about a resource with no
 * owner, such as a run that has been deleted, is read only through the scope. The actor a record
 * names (`principal`) is never what decides: a service principal such as `system:scheduler`
 * acts on resources it does not own.
 *
 * The operation owns who the caller is (the scope, and the owner a principal owns as) and
 * delegates the read to `bureau.audit.query` (`src/audit/create-audit.ts`), which redacts every
 * record to metadata and pages by cursor. The caller's owner crosses that boundary as
 * `options.owner`; a caller holding `bureau.audit:read` passes none.
 *
 * The JSON answer also says beside each record who its actor is (`actedBy`, COR-3681), which the
 * stored record, the JSON Lines export and `bureau.audit.query` in process do not carry. A person's
 * name is personal data: only a reader who may see other people's records (`workspace:manage`) is
 * answered one, and no other reader's answer asks the directory anything. An agent's name goes only
 * to a caller who may name that agent.
 *
 * @module audit-operations
 */

import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import { z } from 'zod';

import {
  auditRecordsToJsonLines,
  decodeAuditCursor,
  MAXIMUM_AUDIT_TYPES,
} from '../../audit/create-audit.ts';
import type { AuditQueryPage, AuditQueryRecord, BureauAudit } from '../../bureau-types/audit.ts';
import type { BureauAgentVisibilityHost } from './deployment-operations.ts';
import type { WorkspaceOwnerStanding } from '../workspace-principal.ts';
import {
  mayUseCrossOwnerScope,
  type BureauOwnershipHost,
  ownerOfPrincipal,
} from '../owner-predicate.ts';
import { unaryTransports as transports, unknownKeyPolicy } from './management-schemas.ts';
import { authorizeWorkspaceOperation } from '../workspace-authorization.ts';

/** What the audit operation reads from the handler's `host`. */
export type BureauAuditOperationHost = BureauOwnershipHost &
  BureauAgentVisibilityHost & {
    readonly audit: {
      /** The agent a run is of, when the run can still be read. */
      readonly agentOfRun?: (runId: string) => Promise<string | undefined>;
      /** Whether the Bureau keeps an audit trail; a Bureau that keeps none answers `UnsupportedCapability`. */
      readonly keepsTrail: () => boolean;
      /** {@link BureauAudit.query}, which redacts and scopes to the owner it is given. */
      readonly query: BureauAudit['query'];
      /**
       * What the workspace directory says of an owner; it never rejects. Absent on a Bureau with no
       * workspace, which names nobody.
       */
      readonly lookUpOwner?: (owner: string) => Promise<WorkspaceOwnerStanding>;
    };
  };

/** A string on the wire, never a closed set: a later Bureau may answer a kind this one does not. */
const actedBySchema = z.object({
  kind: z
    .string()
    .describe(
      'Who the actor is to the caller: `self` the caller; `person` another member; `service` a service credential; `agent` an agent’s run; `host` the Bureau, its host or a plugin; `former` an owner the directory no longer has; `unknown` anyone else, a failed lookup included. More kinds may be added, so a reader has to expect one it does not know, and never take it for the caller.',
    ),
  name: z
    .string()
    .optional()
    .describe(
      'For `person` and `service`, the directory’s display name, only to a caller with `workspace:manage`; for `agent`, the agent’s identifier, only to a caller who may name that agent.',
    ),
});

type ActedBy = {
  kind: 'self' | 'person' | 'service' | 'agent' | 'host' | 'former' | 'unknown';
  name?: string;
};

/** How an actor string names a run: a tool's write, or what a run remembered. */
const RUN_ACTOR_PREFIXES = ['agent-run:', 'run:'] as const;

/** Actors that are the Bureau's own, its host's or a plugin's, which are no one in a directory. */
const HOST_ACTOR_PREFIXES = ['system:', 'plugin:', 'governance:'] as const;

async function actedByOwner(
  owner: string,
  lookUp: (owner: string) => Promise<WorkspaceOwnerStanding>,
): Promise<ActedBy> {
  // The local owner is no member of another directory, so an absent answer is not a departure.
  if (owner.startsWith('anonymous:')) return { kind: 'unknown' };
  const found = await lookUp(owner);
  if (found.standing !== 'member') {
    return { kind: found.standing === 'gone' ? 'former' : 'unknown' };
  }
  const name = found.member.displayName?.trim();
  return {
    kind: found.member.actorKind === 'service' ? 'service' : 'person',
    ...(name === undefined || name === '' ? {} : { name }),
  };
}

/** An agent, named only to a caller who may name it. */
async function actedByRun(
  runId: string,
  principal: Principal,
  host: BureauAuditOperationHost,
): Promise<ActedBy> {
  try {
    const name = await host.audit.agentOfRun?.(runId);
    if (name !== undefined && host.agentVisibility.mayName(principal, name)) {
      return { kind: 'agent', name };
    }
  } catch {
    // A run that cannot be read is an agent's all the same.
  }
  return { kind: 'agent' };
}

/**
 * Who `actor` is to the caller, or `undefined` for the one person of a home, and on a Bureau with
 * no workspace for any actor that is neither a run nor the host's.
 */
async function actedByActor(
  actor: string,
  principal: Principal,
  host: BureauAuditOperationHost,
): Promise<ActedBy | undefined> {
  const run = RUN_ACTOR_PREFIXES.find((prefix) => actor.startsWith(prefix));
  if (run !== undefined) return actedByRun(actor.slice(run.length), principal, host);
  if (HOST_ACTOR_PREFIXES.some((prefix) => actor.startsWith(prefix))) return { kind: 'host' };
  const reader = principal.method === 'unauthenticated' ? undefined : principal.workspace;
  const lookUp = host.audit.lookUpOwner;
  if (reader === undefined || lookUp === undefined) return undefined;
  if (reader.actorKind === 'local') {
    // A home with one person has no directory to ask: a key that is not theirs is a service.
    if (actor === reader.owner) return undefined;
    return { kind: actor.startsWith('api-key:') ? 'service' : 'unknown' };
  }
  if (actor === reader.owner) return { kind: 'self' };
  return reader.capabilities.includes('workspace:manage')
    ? actedByOwner(actor, lookUp)
    : { kind: 'unknown' };
}

/** The page's records with who acted beside each that names an actor, asked once per actor. */
async function withActors(
  records: readonly AuditQueryRecord[],
  principal: Principal,
  host: BureauAuditOperationHost,
): Promise<Array<AuditQueryRecord & { actedBy?: ActedBy }>> {
  const actors = new Set(
    records.flatMap(({ principal: actor }) => (actor === null ? [] : [actor])),
  );
  const answers = new Map(
    await Promise.all(
      [...actors].map(async (actor): Promise<[string, ActedBy | undefined]> => [
        actor,
        await actedByActor(actor, principal, host),
      ]),
    ),
  );
  return records.map((record) => {
    const actedBy = record.principal === null ? undefined : answers.get(record.principal);
    return actedBy === undefined ? record : { ...record, actedBy };
  });
}

const recordSchema = z.object({
  /** The trail's own order among records of one millisecond; `null` for a record written before it existed. */
  sequence: z.number().int().nullable(),
  timestamp: z.string(),
  type: z.string(),
  /** What the record is about: a run id, or `schedule:<id>`, `session:<id>`, `agent:<id>`, `workflow:<id>`, `skill-source:<id>`, `tool-source:<id>`. */
  resource: z.string(),
  /** The actor, when the record names one. Never the owner. */
  principal: z.string().nullable(),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).nullable(),
});

const queryInput = z.object({
  runId: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe(
      'Only records about this resource: a run id, or `schedule:<id>`, `session:<id>`, and so on.',
    ),
  type: z.string().min(1).max(128).optional().describe('Only records of this type.'),
  types: z
    .array(z.string().min(1).max(128))
    .max(MAXIMUM_AUDIT_TYPES)
    .optional()
    .describe(
      'Only records of one of these types, up to 64. It combines with `type`; an empty list matches nothing.',
    ),
  since: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Only records at or after this time, in epoch milliseconds.'),
  until: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Only records at or before this time, in epoch milliseconds.'),
  principal: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe('Only records whose actor (`principal`) is exactly this string.'),
  format: z
    .enum(['json', 'jsonl'])
    .optional()
    .describe(
      'How the page is returned. `json` (the default) returns `records`; `jsonl` returns `body`, one record per line as JSON Lines, with the same redaction.',
    ),
  cursor: z
    .string()
    .refine((cursor) => decodeAuditCursor(cursor) !== undefined, { message: 'Invalid cursor' })
    .optional()
    .describe('The `nextCursor` of the previous page, to continue after it.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('The most records to return in one page, from 1 to 100. Defaults to 50.'),
  order: z
    .enum(['oldest', 'newest'])
    .optional()
    .describe(
      'Which end of the trail the page starts from. `oldest` (the default) reads forward in time; `newest` returns the most recent records, newest first, and `nextCursor` continues into older ones.',
    ),
  includeTotal: z
    .boolean()
    .optional()
    .describe(
      'Also return `total`, how many records match the filter and the caller may see. It reads the whole matching trail, so ask for it once and not on every page.',
    ),
});

const queryOutput = z.union([
  z.object({
    records: z.array(recordSchema.extend({ actedBy: actedBySchema.optional() })),
    /** Pass it as `cursor` for the next page; `null` on the last. */
    nextCursor: z.string().nullable(),
    /** How many records match the filter and the caller may see; present only when `includeTotal` was `true`. */
    total: z.number().int().nonnegative().optional(),
  }),
  z.object({
    format: z.literal('jsonl'),
    /** The page as JSON Lines: one record per line, each `{ sequence, timestamp, type, resource, principal, detail }`, each ended by a newline. */
    body: z.string(),
    /** Pass it as `cursor` for the next page; `null` on the last. */
    nextCursor: z.string().nullable(),
    /** How many records match the filter and the caller may see; present only when `includeTotal` was `true`. */
    total: z.number().int().nonnegative().optional(),
  }),
]);

function unsupported(): OperationFault {
  return {
    code: 'UnsupportedCapability',
    message: 'This Bureau keeps no audit trail',
    data: { capability: 'audit-trail' },
  };
}

export const auditQueryOperation = defineOperation<
  typeof queryInput,
  typeof queryOutput,
  BureauAuditOperationHost
>({
  name: 'bureau.audit.query',
  authorize: authorizeWorkspaceOperation('bureau.audit.query'),
  mcpExposable: false,
  summary: 'Query the audit trail',
  description:
    "Returns audit records, oldest first (or newest first with `order: 'newest'`), as metadata only: `timestamp`, `type`, `resource` (what the record is about), `principal` (the actor), and a few scalar fields in `detail`. No record carries a secret, transcript, tool argument, tool result, or memory content. A record that names an actor also carries `actedBy`, who that actor is to the caller; `jsonl` does not. Its `kind` is `self` (the caller), `person` (another member), `service` (a service credential), `agent` (an agent’s run), `host` (the Bureau, its host or a plugin), `former` (an owner the directory no longer has) or `unknown` (anyone else, a failed lookup included). More kinds may be added: a reader has to expect a kind it does not know, and never take it for the caller. A `person` or `service` has a `name` only for a caller with `workspace:manage`, and an `agent` only for a caller who may name that agent. A home with one person, and a Bureau with no workspace, send no `actedBy` for the person’s own records. `actedBy` says who `principal` is: a host that records its own act under the responsible person, as Interborough does for `worker.refused` and `worker.rotated`, gets that person there, and a reader words such a record by its type. A caller sees the records about the resources it owns; a caller holding `bureau.audit:read` sees every record, and a record about a resource with no owner is read only through that scope. `runId` narrows to one resource, `type` to one kind, `types` to any of several kinds, `principal` to one actor, and `since` and `until` to a time range (both ends inclusive). `format: 'jsonl'` returns the page as JSON Lines in `body` (one record per line, with the same redaction) instead of `records`, for export. `includeTotal: true` also returns `total`, how many records match and the caller may see. Pages with `limit` (1 to 100, default 50) and `cursor`; `nextCursor` is `null` on the last page, and a page is filled from the records the caller may see, so a cursor advances across any number of records it may not.",
  destructive: false,
  tags: ['Audit'],
  inputSchema: queryInput,
  outputSchema: queryOutput,
  producibleFaults: ['InvalidParams', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    if (!host.audit.keepsTrail()) throw unsupported();
    const { format, ...filter } = input;
    const everyOwner = mayUseCrossOwnerScope(principal, 'bureau.audit:read');
    const caller = ownerOfPrincipal(principal);
    // A caller without the scope is read as its owner; with it, as every owner.
    const page: AuditQueryPage =
      !everyOwner && caller === undefined
        ? { records: [], nextCursor: null, ...(filter.includeTotal === true ? { total: 0 } : {}) }
        : await host.audit.query(
            filter,
            everyOwner
              ? {}
              : {
                  owner: caller,
                  includeSharedConfiguration:
                    principal.method !== 'unauthenticated' &&
                    principal.workspace?.capabilities.includes('workspace:manage') === true,
                },
          );
    // Both formats render the one redacted page, so an export can never carry more than the read.
    if (format === 'jsonl') {
      return {
        format: 'jsonl' as const,
        body: auditRecordsToJsonLines(page.records),
        nextCursor: page.nextCursor,
        ...(page.total === undefined ? {} : { total: page.total }),
      };
    }
    return {
      records: await withActors(page.records, principal, host),
      nextCursor: page.nextCursor,
      ...(page.total === undefined ? {} : { total: page.total }),
    };
  },
});
