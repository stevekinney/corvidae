import {
  authorizeWorkspaceClass,
  authorizeWorkspaceOperation,
} from '../workspace-authorization.ts';

/**
 * `bureau.hooks.*` (COR-1939, COR-1940): user-defined hooks over the Bureau's published events,
 * through `Bureau.hooks`. A hook has one `action`: a `webhook` POSTs each matching event to its URL,
 * signed with a secret the caller chose (`X-Signature`, `hook-signature.ts`); `start-workflow`
 * starts a workflow as the hook's owner; `notify` writes the owner a notification. Every delivery
 * keeps its request or work, its attempts and the response excerpt on a record.
 *
 * A hook belongs to the principal that created it. A caller reads, changes, tests and deletes its
 * own hooks, and reads their deliveries, without any scope; `bureau.hooks:read` grants every
 * owner's to `list`, `get` and `deliveries`, and `bureau.hooks:write` grants every owner's to
 * `update`, `delete`, `test` and `deliveries.retry`. Neither implies the other. A caller who may not see a hook is
 * answered as for a missing one. The owner comes from the caller's credential and never from a
 * payload.
 *
 * A hook observes the whole Bureau's events, as `bureau.events` does, so anything that sets or
 * widens what it reaches also requires `bureau.events:observe-all`: creating one, and an update that
 * sets `url` (the events go wherever the URL points, so re-pointing a hook is reading them), sets
 * `events`, sets `scope` (clearing or moving one decides whose events it sees), or enables the hook.
 * `test` does not: it sends a fixed message, never an event.
 * The scope is checked against the caller on every such call, not against the hook's creator, so a
 * key holding only `bureau.hooks:write` (or an owner whose scope was withdrawn) cannot turn an
 * existing fleet-wide hook into a reader of its own. A `start-workflow` action also needs the
 * caller to be allowed to start workflows (it owns the deployment's, or holds
 * `bureau.workflows:write`), and the Bureau checks the hook's owner again, in v1 the deployment's
 * owner of record alone, when the hook is written and for every delivery. The caller's authority
 * is asked when an action is set, not when a hook that already has one is re-enabled or re-scoped:
 * that needs `bureau.events:observe-all`, as for any hook, and the workflow still runs as the
 * owner, whose authority is checked for each delivery.
 *
 * The signing secret is a write-only input of `create` and `update`: no operation, record, log or
 * audit entry returns it. A host that keeps secrets elsewhere (a remote home) refuses a write of
 * one with `Forbidden`, `data: { reason: 'deployment' }`.
 *
 * `draft.test` tests a webhook URL before its hook is saved and writes nothing; `deliveries.retry`
 * sends a recorded delivery again, never a rebuilt one, and a delivery carries `nextAttemptAt`
 * while it waits out its backoff (COR-2022).
 *
 * @module hooks-operations
 */

import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import { z } from 'zod';

import { isSharedWebhook } from '../../hooks/workspace-hook-events.ts';
import {
  assertHookDeletable,
  type BureauHooks,
  HOOK_EVENT_KIND_MAXIMUM_LENGTH,
  HOOK_SECRET_MAXIMUM_LENGTH,
  HOOK_SECRET_MINIMUM_LENGTH,
} from '../../hooks/create-hooks.ts';
import {
  type Hook,
  type HookDelivery,
  type HookDeliverySummary,
  HookError,
  HOOK_SCOPE_KINDS,
  type ListedHook,
} from '../../hooks/hook-types.ts';
import type { BureauScope } from '../bureau-scopes.ts';
import { ownerOrLocal } from '../../owner-of-record.ts';
import { type SaysHowRunsBegin, starterOf } from '../../run-starter.ts';
import { type BureauOwnershipHost, ownerOfPrincipal } from '../owner-predicate.ts';
import {
  resourceNotFound,
  unaryTransports as transports,
  unknownKeyPolicy,
} from './management-schemas.ts';
import { dryRunField, dryRunResult, effect, effectAtLeast, orDryRun } from './dry-run.ts';

/** What the hooks operations read from the handler's `host`. */
export type BureauHooksOperationHost = BureauOwnershipHost & {
  readonly hooks:
    SaysHowRunsBegin<BureauHooks, 'retryDelivery' | 'create' | 'update' | 'duplicate'> | undefined;
};

const hookId = z.string().min(1).max(256).describe('The identifier of the hook.');

const eventKinds = z
  .array(z.string().min(1).max(HOOK_EVENT_KIND_MAXIMUM_LENGTH))
  .min(1)
  .max(64)
  .describe(
    'The event kinds the hook fires on, the kinds `bureau.events.catalog` lists: a published Bureau kind, or a kind a running plugin declares (`<plugin>:<name>`), which the hook stores pinned to the declaration’s version (`<plugin>:<name>@<version>`) and which then fires only while that version is loaded. A pinned kind is accepted only at the version loaded now, or, on `bureau.hooks.update`, when the hook already lists it. A plugin action cannot list a kind its own plugin declares: a plugin’s reaction never runs on that plugin’s own events, so that is `InvalidParams` on `events` too. Any other kind is `InvalidParams` on `events`. A hook cannot list `hook.test`: only `bureau.hooks.test` sends it.',
  );

const urlField = z
  .string()
  .min(1)
  .max(2048)
  .describe(
    'Where each delivery is POSTed: http or https, with no user name, password or fragment. Link-local (including the cloud metadata address), unspecified and multicast addresses are always refused; loopback and private-network addresses are allowed unless the deployment refuses them. Redirects are never followed.',
  );

const signingSecret = z
  .string()
  .min(HOOK_SECRET_MINIMUM_LENGTH)
  .max(HOOK_SECRET_MAXIMUM_LENGTH)
  .describe(
    'The secret deliveries are signed with, 16 to 256 characters. Write-only: it is sealed on arrival and no operation returns it.',
  );

const scopeInput = z
  .strictObject({
    kind: z.enum(HOOK_SCOPE_KINDS).describe('What `id` names: `agent`, `workflow` or `schedule`.'),
    id: z
      .string()
      .min(1)
      .max(256)
      .describe('The agent’s name, the workflow’s identifier, or the schedule’s id.'),
  })
  .describe(
    'The one subject the hook fires for. What an event is about is read from the event and the Bureau’s records, never from a client. Every listed kind must allow this scope’s `kind` (`scopes` in `bureau.events.catalog`).',
  );

const webhookActionInput = z.strictObject({
  type: z.literal('webhook'),
  url: urlField,
});

const startWorkflowActionInput = z.strictObject({
  type: z.literal('start-workflow'),
  workflowId: z
    .string()
    .min(1)
    .max(256)
    .describe(
      'The workflow to start, as the hook’s owner. It must be ready and unpaused when the hook is written.',
    ),
  input: z
    .enum(['payload', 'event'])
    .optional()
    .describe(
      'What of the event is the workflow’s input. `payload` (the default) is the event’s payload object, the shape `bureau.events.catalog` gives for its kind; `event` is `{ kind, bureauId, emittedAtMs, payload }`, plus `source` when a plugin’s contribution emitted the event. Input the workflow’s `inputSchema` refuses fails the delivery without a retry.',
    ),
});

const notifyActionInput = z.strictObject({
  type: z.literal('notify'),
  title: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'The notification’s title, 1 to 200 characters; without one it names the event kind.',
    ),
});

const pluginActionInput = z.strictObject({
  type: z.literal('plugin'),
  plugin: z.string().min(1).max(64).describe('The plugin that contributes the action kind.'),
  kind: z.string().min(1).max(64).describe('The action kind’s name within the plugin.'),
  configuration: z
    .unknown()
    .optional()
    .describe('The kind’s configuration, checked against the schema the kind declares.'),
});

const actionInput = z.discriminatedUnion('type', [
  webhookActionInput,
  startWorkflowActionInput,
  notifyActionInput,
  pluginActionInput,
]);

const hookActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('webhook'), url: z.string() }),
  z.object({
    type: z.literal('start-workflow'),
    workflowId: z.string(),
    input: z.enum(['payload', 'event']),
  }),
  z.object({ type: z.literal('notify'), title: z.string().nullable() }),
  z.object({
    type: z.literal('plugin'),
    plugin: z.string(),
    kind: z.string(),
    configuration: z.unknown().nullable(),
  }),
]);

const hookSchema = z.object({
  id: z.string(),
  owner: z.string().describe('The principal that owns the hook.'),
  name: z.string().nullable(),
  action: hookActionSchema.describe(
    'What the hook does for each event. A hook stored before actions existed is a `webhook`.',
  ),
  events: z
    .array(z.string())
    .describe(
      'The event kinds the hook fires on: a published Bureau kind as it is, and a kind a plugin declares pinned to the version it was written at, `<plugin>:<name>@<version>`.',
    ),
  scope: z
    .object({ kind: z.string(), id: z.string() })
    .nullable()
    .describe(
      'The one subject the hook fires for; `null` for a hook that fires for the whole Bureau. `kind` is `agent`, `workflow` or `schedule`. A stored kind this release does not know is shown as stored, and a stored value it cannot read is shown with an empty `kind`; neither fires.',
    ),
  declaredBy: z
    .object({
      plugin: z.string().describe('The plugin that declared the hook.'),
      ownerDisabled: z
        .boolean()
        .describe('The owner turned the hook off; a reconcile keeps it off.'),
      withdrawn: z
        .boolean()
        .describe(
          'The plugin no longer declares the hook, so it is off and the owner cannot turn it on.',
        ),
    })
    .nullable()
    .describe(
      'Where a default hook comes from: the plugin that declared it (COR-2179). The owner can turn it on or off and copy it, and changes nothing else about it. `null` for a hook the owner made.',
    ),
  enabled: z.boolean(),
  createdAt: z.number().describe('Epoch milliseconds.'),
  updatedAt: z.number().describe('Epoch milliseconds.'),
  revision: z.number().int().describe('Pass it back as `expectedRevision`.'),
});

const attemptOutcome = z.enum([
  'sending',
  'response',
  'network-error',
  'interrupted',
  'refused',
  'completed',
  'rejected',
  'error',
]);

const deliveryStatus = z.enum([
  'pending',
  'delivered',
  'exhausted',
  'aborted',
  'failed-secret',
  'failed',
]);

const attemptSchema = z.object({
  number: z.number().int(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  outcome: attemptOutcome,
  status: z.number().int().nullable(),
  responseExcerpt: z.string().nullable(),
  responseTruncated: z.boolean().nullable(),
  error: z.string().nullable(),
  receipt: z
    .object({
      runId: z.string().nullable(),
      notificationId: z.string().nullable(),
      id: z
        .string()
        .nullable()
        .describe('What a plugin’s reaction made in the other service, as it named it.'),
      url: z
        .string()
        .nullable()
        .describe('Where to see it: an `https:` address; a reaction’s other value is dropped.'),
      summary: z
        .string()
        .nullable()
        .describe('What was made, at most 200 characters; a longer one is dropped.'),
    })
    .nullable()
    .describe(
      'What a `completed` attempt made: the run, the notification, or a plugin reaction’s receipt.',
    ),
});

const deliverySchema = z.object({
  id: z.string(),
  hookId: z.string(),
  owner: z.string(),
  actionType: z.enum(['webhook', 'start-workflow', 'notify', 'plugin']),
  kind: z.string(),
  test: z.boolean(),
  status: deliveryStatus,
  request: z
    .object({
      url: z.string(),
      headers: z.record(z.string(), z.string()),
      body: z.string(),
    })
    .nullable()
    .describe('The request of a `webhook` delivery; `null` for the other actions.'),
  work: z
    .object({
      type: z.enum(['start-workflow', 'notify', 'plugin']),
      workflowId: z.string().nullable(),
      input: z
        .unknown()
        .describe(
          'A `start-workflow` delivery’s workflow input; a `plugin` delivery’s event, `{ kind, bureauId, emittedAtMs, payload, source? }`.',
        ),
      plugin: z
        .string()
        .nullable()
        .describe('The plugin of a `plugin` delivery; `null` otherwise.'),
      pluginKind: z
        .string()
        .nullable()
        .describe('The action kind of a `plugin` delivery; `null` otherwise.'),
      configuration: z
        .unknown()
        .describe('The configuration of a `plugin` delivery; `null` otherwise.'),
      skip: z
        .string()
        .nullable()
        .describe(
          'Why a `start-workflow` delivery starts nothing: the event is about a run a hook started, or cannot be placed. `null` otherwise.',
        ),
      title: z.string().nullable(),
      body: z.string().nullable(),
    })
    .nullable()
    .describe(
      'What a `start-workflow`, `notify` or `plugin` delivery does, mapped from the event when it was created; `null` for a webhook.',
    ),
  attempts: z.array(attemptSchema),
  maxAttempts: z.number().int(),
  nextAttemptAt: z
    .number()
    .nullable()
    .describe(
      'Epoch milliseconds the next attempt is due, while a `pending` delivery waits out its backoff after a failed attempt; `null` otherwise.',
    ),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const deliverySummarySchema = z.object({
  id: z.string(),
  kind: z.string(),
  test: z.boolean(),
  status: deliveryStatus,
  lastAttempt: z
    .object({
      number: z.number().int(),
      startedAt: z.number(),
      finishedAt: z.number().nullable(),
      outcome: attemptOutcome,
      status: z.number().int().nullable(),
      error: z.string().nullable(),
    })
    .nullable()
    .describe('How the attempt made last ended; `null` before the first.'),
  nextAttemptAt: z
    .number()
    .nullable()
    .describe(
      'Epoch milliseconds the next attempt is due, while a `pending` delivery waits out its backoff after a failed attempt; `null` otherwise.',
    ),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const hookProblemSchema = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('workflow-unavailable'),
  }),
  z.object({
    code: z.literal('reaction-unavailable'),
  }),
  z.object({
    code: z.literal('configuration-invalid'),
    issues: z
      .array(
        z.object({
          path: z
            .array(z.string())
            .describe('The path to the field, from the configuration’s root.'),
          code: z.string().describe('Zod’s issue code, such as `invalid_type` or `too_small`.'),
        }),
      )
      .describe(
        'Every field the reaction’s schema refuses, by its path and Zod’s code, never a message.',
      ),
  }),
  z.object({
    code: z.literal('event-missing'),
    kind: z
      .string()
      .describe('The entry of `events` that is missing, pinned: `<plugin>:<name>@<version>`.'),
    loadedVersion: z
      .string()
      .nullable()
      .describe(
        'The version of the kind loaded now; `null` when no running plugin declares the kind.',
      ),
  }),
]);

const listedHookSchema = hookSchema.extend({
  lastDelivery: deliverySummarySchema
    .nullable()
    .describe(
      'The hook’s newest delivery, a test included, without its request, work or response: `bureau.hooks.deliveries` has those. `null` for a hook with none.',
    ),
  problems: z
    .array(hookProblemSchema)
    .describe(
      'Why a hook cannot do what it says, as codes. `workflow-unavailable`: a start-workflow hook’s target is not currently startable for its owner, without saying whether it was deleted, paused, invalid or otherwise unavailable. `reaction-unavailable`: its reaction is not registered (its plugin is disabled, removed or dropped the kind), or it is a default hook its plugin withdrew, so it writes no delivery. `configuration-invalid`: the reaction’s schema now refuses the configuration the hook stored. These two are a plugin hook’s only. `event-missing`, for a hook of any action: a plugin kind it lists is missing, because its plugin is not loaded (`loadedVersion: null`) or is loaded at another version, so that kind fires nothing while the others still fire. Empty when nothing is wrong.',
    ),
});

const shownSecret = z
  .string()
  .describe(
    'The signing secret the Bureau generated, `whsec_` and 24 hexadecimal digits. This is the only answer that carries it: no operation returns it again, so keep it now, or replace it later with `bureau.hooks.secret.replace`.',
  );

const createdHookSchema = hookSchema.extend({
  signingSecret: shownSecret
    .nullable()
    .describe(
      'The signing secret the Bureau generated for a webhook created without one, shown this once; `null` when the caller chose the secret or the action has none.',
    ),
});

const replacedSecretSchema = hookSchema.extend({ signingSecret: shownSecret });

function hookViewOf(hook: Hook): z.infer<typeof hookSchema> {
  return {
    id: hook.id,
    owner: hook.owner,
    name: hook.name ?? null,
    action:
      hook.action.type === 'notify'
        ? { type: 'notify', title: hook.action.title ?? null }
        : hook.action.type === 'plugin'
          ? {
              type: 'plugin',
              plugin: hook.action.plugin,
              kind: hook.action.kind,
              configuration: hook.action.configuration ?? null,
            }
          : { ...hook.action },
    events: [...hook.events],
    scope: hook.scope === undefined ? null : { kind: hook.scope.kind, id: hook.scope.id },
    declaredBy:
      hook.declaredBy === undefined
        ? null
        : {
            plugin: hook.declaredBy.plugin,
            ownerDisabled: hook.declaredBy.ownerDisabled === true,
            withdrawn: hook.declaredBy.withdrawn === true,
          },
    enabled: hook.enabled,
    createdAt: hook.createdAt,
    updatedAt: hook.updatedAt,
    revision: hook.revision,
  };
}

function deliverySummaryViewOf(
  delivery: HookDeliverySummary,
): z.infer<typeof deliverySummarySchema> {
  const last = delivery.lastAttempt;
  return {
    id: delivery.id,
    kind: delivery.kind,
    test: delivery.test,
    status: delivery.status,
    lastAttempt:
      last === undefined
        ? null
        : {
            number: last.number,
            startedAt: last.startedAt,
            finishedAt: last.finishedAt ?? null,
            outcome: last.outcome,
            status: last.status ?? null,
            error: last.error ?? null,
          },
    nextAttemptAt: delivery.nextAttemptAt ?? null,
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
  };
}

function listedHookViewOf(hook: ListedHook): z.infer<typeof listedHookSchema> {
  return {
    ...hookViewOf(hook),
    lastDelivery: hook.lastDelivery === null ? null : deliverySummaryViewOf(hook.lastDelivery),
    problems: hook.problems.map((problem): z.infer<typeof hookProblemSchema> => {
      switch (problem.code) {
        case 'workflow-unavailable':
          return { code: problem.code };
        case 'reaction-unavailable':
          return { code: problem.code };
        case 'configuration-invalid':
          return {
            code: problem.code,
            issues: problem.issues.map(({ path, code }) => ({ path: [...path], code })),
          };
        case 'event-missing':
          return {
            code: problem.code,
            kind: problem.kind,
            loadedVersion: problem.loadedVersion ?? null,
          };
      }
    }),
  };
}

function deliveryViewOf(delivery: HookDelivery): z.infer<typeof deliverySchema> {
  return {
    id: delivery.id,
    hookId: delivery.hookId,
    owner: delivery.owner,
    actionType: delivery.actionType,
    kind: delivery.kind,
    test: delivery.test,
    status: delivery.status,
    request:
      delivery.request === undefined
        ? null
        : {
            url: delivery.request.url,
            headers: { ...delivery.request.headers },
            body: delivery.request.body,
          },
    work:
      delivery.work === undefined
        ? null
        : delivery.work.type === 'start-workflow'
          ? {
              type: 'start-workflow',
              workflowId: delivery.work.workflowId,
              input: delivery.work.input,
              plugin: null,
              pluginKind: null,
              configuration: null,
              skip: delivery.work.skip ?? null,
              title: null,
              body: null,
            }
          : delivery.work.type === 'plugin'
            ? {
                type: 'plugin',
                workflowId: null,
                input: delivery.work.event,
                plugin: delivery.work.plugin,
                pluginKind: delivery.work.kind,
                configuration: delivery.work.configuration ?? null,
                skip: null,
                title: null,
                body: null,
              }
            : {
                type: 'notify',
                workflowId: null,
                input: null,
                plugin: null,
                pluginKind: null,
                configuration: null,
                skip: null,
                title: delivery.work.title,
                body: delivery.work.body,
              },
    attempts: delivery.attempts.map((attempt) => ({
      number: attempt.number,
      startedAt: attempt.startedAt,
      finishedAt: attempt.finishedAt ?? null,
      outcome: attempt.outcome,
      status: attempt.status ?? null,
      responseExcerpt: attempt.responseExcerpt ?? null,
      responseTruncated: attempt.responseTruncated ?? null,
      error: attempt.error ?? null,
      receipt:
        attempt.receipt === undefined
          ? null
          : {
              runId: attempt.receipt.runId ?? null,
              notificationId: attempt.receipt.notificationId ?? null,
              id: attempt.receipt.id ?? null,
              url: attempt.receipt.url ?? null,
              summary: attempt.receipt.summary ?? null,
            },
    })),
    maxAttempts: delivery.maxAttempts,
    nextAttemptAt: delivery.nextAttemptAt ?? null,
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
  };
}

function unsupported(): OperationFault {
  return {
    code: 'UnsupportedCapability',
    message: 'This Bureau has no hooks',
    data: { capability: 'hooks' },
  };
}

/** The fault a refused hooks call is answered with, or rethrows `error`. */
function faultOf(error: unknown): never {
  if (!(error instanceof HookError)) throw error;
  switch (error.code) {
    case 'not-found':
      throw resourceNotFound('hook', 'unknown');
    case 'invalid':
      throw {
        code: 'InvalidParams',
        message: error.message,
        data: {
          issues: error.issues.map((issue) => ({
            path: [...issue.path],
            message: issue.message,
            code: 'custom',
          })),
        },
      } satisfies OperationFault;
    case 'stale-revision':
      throw {
        code: 'StaleRevision',
        message: error.message,
        data: { currentRevision: error.currentRevision ?? 0 },
      } satisfies OperationFault;
    case 'locked':
      throw {
        code: 'Forbidden',
        message: error.message,
        data: { reason: error.lockReason ?? 'deployment' },
      } satisfies OperationFault;
    case 'no-encryption':
      throw {
        code: 'UnsupportedCapability',
        message: error.message,
        data: { capability: 'encryption' },
      } satisfies OperationFault;
    case 'forbidden':
      throw {
        code: 'Forbidden',
        message: error.message,
        data: { reason: 'workflow authority' },
      } satisfies OperationFault;
    case 'secret-unavailable':
      throw {
        code: 'Unprocessable',
        message: error.message,
        data: { reason: 'secret-unavailable' },
      } satisfies OperationFault;
  }
}

function holds(principal: Principal, scope: BureauScope): boolean {
  return principal.method !== 'unauthenticated' && principal.hasScope(scope);
}

/** The principal string recorded as the actor of an audit entry, or `undefined` when it names none. */
function actorOf(principal: Principal): string | undefined {
  return ownerOfPrincipal(principal);
}

/** The principal's owner string, or the fault for a credential that names none. */
function ownerFor(principal: Principal): string {
  const owner = ownerOfPrincipal(principal);
  if (owner === undefined) {
    throw {
      code: 'Forbidden',
      message: 'A hook needs an owner, and this credential names none',
      data: { reason: 'no owner of record' },
    } satisfies OperationFault;
  }
  return owner;
}

function requireObserveAll(principal: Principal): void {
  if (!holds(principal, 'bureau.events:observe-all')) {
    throw {
      code: 'Forbidden',
      message:
        'A hook observes the whole Bureau’s events, which requires bureau.events:observe-all',
      data: { reason: 'missing scope bureau.events:observe-all' },
    } satisfies OperationFault;
  }
}

/** The deployment's owner of record, whose workflows a hook starts (as `bureau.workflows.*` does). */
const DEPLOYMENT_OWNER = ownerOrLocal(undefined);

/**
 * A `start-workflow` action makes the Bureau start a workflow whenever its events happen, so the
 * caller who sets it must be someone who could start that workflow: it owns the deployment's
 * workflows or holds `bureau.workflows:write`. The hook's owner is checked separately, by the Bureau.
 */
function requireWorkflowAuthority(host: BureauHooksOperationHost, principal: Principal): void {
  if (isWorkspaceAdministrator(principal)) return;
  if (
    !host.ownership.mayAccess({
      principal,
      resourceOwner: DEPLOYMENT_OWNER,
      operatorScope: 'bureau.workflows:write',
    })
  ) {
    throw {
      code: 'Forbidden',
      message: 'A hook that starts a workflow needs the caller to be allowed to start workflows',
      data: { reason: 'workflow authority' },
    } satisfies OperationFault;
  }
}

/**
 * The hook `id` when `principal` may use `operatorScope` on it (it owns it, or holds the scope),
 * and `NotFound` otherwise.
 */
function isWorkspaceAdministrator(principal: Principal): boolean {
  return (
    principal.method !== 'unauthenticated' &&
    principal.workspace?.capabilities.includes('workspace:manage') === true
  );
}

async function hookFor(
  host: BureauHooksOperationHost,
  principal: Principal,
  id: string,
  operatorScope: BureauScope,
): Promise<{ readonly hooks: BureauHooks; readonly hook: Hook }> {
  if (host.hooks === undefined) throw unsupported();
  const hook = await host.hooks.get(id);
  if (
    hook === undefined ||
    (!isWorkspaceAdministrator(principal) &&
      !host.ownership.mayAccess({ principal, resourceOwner: hook.owner, operatorScope }))
  ) {
    throw resourceNotFound('hook', id);
  }
  return { hooks: host.hooks, hook };
}

const createInput = z.object({
  url: urlField
    .optional()
    .describe(
      'A webhook’s URL: shorthand for `action: { type: "webhook", url }`. Give this or `action`, not both.',
    ),
  action: actionInput
    .optional()
    .describe(
      'What the hook does for each event: `webhook` (a signed POST), `start-workflow` (starts a workflow as the owner) or `notify` (writes the owner a notification). Give this or `url`, not both.',
    ),
  events: eventKinds,
  scope: scopeInput.optional(),
  signingSecret: signingSecret
    .optional()
    .describe(
      'The secret webhook deliveries are signed with, 16 to 256 characters; refused for any other action. Write-only: it is sealed on arrival and no operation returns it. Omitted for a webhook, the Bureau generates one and returns it once, as `signingSecret` on the answer.',
    ),
  name: z.string().min(1).max(100).optional().describe('A label, 1 to 100 characters.'),
  enabled: z.boolean().optional().describe('Whether the hook fires. Defaults to `true`.'),
});

export const hooksCreateOperation = defineOperation<
  typeof createInput,
  typeof createdHookSchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.create',
  authorize: authorizeWorkspaceOperation('bureau.hooks.create'),
  mcpExposable: false,
  summary: 'Create a hook',
  description:
    'Creates a hook owned by the caller: when a published Bureau event of one of `events` happens, its `action` runs. `events` may list a kind a running plugin declares, which the hook stores pinned to the kind’s version (`plugin:name@version`, the `version` `bureau.events.catalog` gives) and which fires only while that version is loaded. `action` is `{ type: "webhook", url }` (or `url` alone, its shorthand), `{ type: "start-workflow", workflowId, input? }`, `{ type: "notify", title? }` or `{ type: "plugin", plugin, kind, configuration? }` (an action kind a plugin contributes; its configuration is checked against the kind’s schema, and an unknown kind is `InvalidParams` on `action.kind`). A webhook sends `url` a POST whose body is `{ id, hookId, kind, bureauId, emittedAtMs, test, payload, source? }`, `source` being the plugin whose contribution emitted the event and absent for an event from Bureau core, and whose `X-Signature` header (`t=<unix seconds>,v1=<hex>`, an HMAC-SHA256 of `<t>.<body>` under `signingSecret`) lets the receiver verify it; a delivery that fails is retried with backoff and resumed after a restart, and its request, response excerpt and attempts are kept (`bureau.hooks.deliveries`). `signingSecret` is refused for the other actions and is write-only; a webhook created without one gets a secret the Bureau generates (`whsec_` and 24 hexadecimal digits), returned as `signingSecret` on this answer and never again (`null` otherwise). `start-workflow` starts the workflow as the owner, with the event’s payload (or, with `input: "event"`, `{ kind, bureauId, emittedAtMs, payload, source? }`) as its input; input the workflow refuses fails that delivery without a retry, a delivery retried or resumed starts one run, and the events of a run a hook started start nothing (that delivery fails, `Skipped`), so hooks do not chain. A delivery is made for each publication of an event, and the `goal.*` events are at-least-once. It needs a caller allowed to start workflows, and an owner who may (in v1 the deployment’s owner of record), else `Forbidden` (`data.reason: "workflow authority"`); an unknown or paused workflow is `InvalidParams`. `notify` writes the owner a notification per event, once per delivery, and cannot list `notification.created` or a `hook.delivery.*` kind (`InvalidParams` on `events`). The caller needs no scope to own a hook, but needs `bureau.events:observe-all`, because a hook observes the whole Bureau’s events. `scope` makes the hook fire only for one agent, workflow or schedule, read from each event and the Bureau’s records; an event it cannot place is out of scope. A scope some listed kind cannot be told by (`scopes` in `bureau.events.catalog`) is `InvalidParams` on `scope`. An unacceptable URL, event list or secret is `InvalidParams`. A deployment that keeps secrets elsewhere refuses with `Forbidden` (`data.reason: "deployment"`). A Bureau without hooks, or without an encryption key, answers `UnsupportedCapability`.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: createInput,
  outputSchema: createdHookSchema,
  producibleFaults: ['InvalidParams', 'Forbidden', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const owner = ownerFor(principal);
    requireObserveAll(principal);
    if (input.action?.type === 'start-workflow') requireWorkflowAuthority(host, principal);
    if (host.hooks === undefined) throw unsupported();
    try {
      const created = await host.hooks.create({
        events: input.events,
        principal: owner,
        startedBy: starterOf(principal),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.url === undefined ? {} : { url: input.url }),
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.signingSecret === undefined ? {} : { signingSecret: input.signingSecret }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      });
      return {
        ...hookViewOf(created),
        signingSecret: authorizeWorkspaceClass('deployment-operator', principal).allowed
          ? (created.signingSecret ?? null)
          : null,
      };
    } catch (error) {
      return faultOf(error);
    }
  },
});

const updateInput = z.object({
  hookId,
  url: urlField.optional().describe('A new URL for a webhook hook; not allowed with `action`.'),
  action: actionInput
    .optional()
    .describe(
      'The hook’s action again, with new fields (a field left out takes its default). Its `type` must be the hook’s own: it is fixed at creation.',
    ),
  events: eventKinds.optional(),
  scope: scopeInput
    .nullable()
    .optional()
    .describe(
      'A new subject for the hook to fire for, or `null` so it fires for the whole Bureau again.',
    ),
  signingSecret: signingSecret.optional(),
  name: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .describe('A new label, or `null` to remove it.'),
  enabled: z.boolean().optional().describe('Enable or disable the hook.'),
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Apply the change only if the hook is still at this `revision`.'),
});

export const hooksUpdateOperation = defineOperation<
  typeof updateInput,
  typeof hookSchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.update',
  authorize: authorizeWorkspaceOperation('bureau.hooks.update'),
  mcpExposable: false,
  summary: 'Change a hook',
  description:
    'Changes the fields given and leaves the rest: `url` (a webhook’s) or `action` (the same `type`, new fields; the type is fixed at creation), `events` (replacing the list), `scope` (`null` removes it, and every listed kind must allow it), `signingSecret` (replacing the secret; write-only, never returned), `name` (`null` removes it) and `enabled`. A caller changes its own hooks without a scope; `bureau.hooks:write` changes any owner’s, and anyone else is answered `NotFound`. Setting `url`, `action`, `events` or `scope`, or setting `enabled: true`, also requires `bureau.events:observe-all` of the caller, because each decides where the whole Bureau’s events go (renaming, replacing the secret and disabling do not). `expectedRevision`, when given, is compared inside the write: a hook that has changed since is a `StaleRevision` fault whose `currentRevision` is the revision now current. Faults for the URL, events and secret are those of `bureau.hooks.create`.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: updateInput,
  outputSchema: hookSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks, hook } = await hookFor(host, principal, input.hookId, 'bureau.hooks:write');
    const workspace = principal.method !== 'unauthenticated' && principal.workspace !== undefined;
    const foreign = workspace && ownerFor(principal) !== hook.owner;
    if (
      workspace &&
      input.signingSecret !== undefined &&
      !authorizeWorkspaceClass('deployment-operator', principal).allowed
    )
      throw {
        code: 'Forbidden',
        message: 'Signing secrets require the deployment operation',
        data: { reason: 'deployment operation required' },
      } satisfies OperationFault;
    if (foreign && !isSharedWebhook(input.action ?? hook.action, input.events ?? hook.events))
      throw resourceNotFound('hook', input.hookId);
    // Where the whole Bureau's events go is decided by the url, the kinds, and whether the hook
    // fires at all, so the caller needs the scope for each of them, whoever created the hook.
    if (
      input.url !== undefined ||
      input.action !== undefined ||
      input.events !== undefined ||
      input.scope !== undefined ||
      input.enabled === true
    ) {
      requireObserveAll(principal);
    }
    if (input.action?.type === 'start-workflow') requireWorkflowAuthority(host, principal);
    const actor = actorOf(principal);
    try {
      const updated = await hooks.update(input.hookId, {
        ...(actor === undefined ? {} : { principal: actor }),
        startedBy: starterOf(principal),
        ...(input.url === undefined ? {} : { url: input.url }),
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.events === undefined ? {} : { events: input.events }),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.signingSecret === undefined ? {} : { signingSecret: input.signingSecret }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...((input.expectedRevision ?? (foreign ? hook.revision : undefined)) === undefined
          ? {}
          : { expectedRevision: input.expectedRevision ?? hook.revision }),
      });
      if (updated === undefined) throw resourceNotFound('hook', input.hookId);
      return hookViewOf(updated);
    } catch (error) {
      return faultOf(error);
    }
  },
});

const idInput = z.object({ hookId });

const replaceSecretInput = z.object({
  hookId,
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Replace the secret only if the hook is still at this `revision`.'),
});

export const hooksReplaceSigningSecretOperation = defineOperation<
  typeof replaceSecretInput,
  typeof replacedSecretSchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.secret.replace',
  authorize: authorizeWorkspaceOperation('bureau.hooks.secret.replace'),
  mcpExposable: false,
  summary: 'Replace a hook’s signing secret',
  description:
    'Replaces a webhook hook’s signing secret with a new one the Bureau generates (`whsec_` and 24 hexadecimal digits) and answers the hook with it as `signingSecret`, the only time it is shown. The old secret stops signing at once; deliveries made from then on are signed with the new one. A caller replaces its own hooks’ secrets without a scope; `bureau.hooks:write` replaces any owner’s, and anyone else is answered `NotFound`. A hook that is not a webhook is `InvalidParams` on `signingSecret`. `expectedRevision`, when given, is compared inside the write, as for `bureau.hooks.update`. A deployment that keeps secrets elsewhere refuses with `Forbidden` (`data.reason: "deployment"`).',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: replaceSecretInput,
  outputSchema: replacedSecretSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks } = await hookFor(host, principal, input.hookId, 'bureau.hooks:write');
    const actor = actorOf(principal);
    try {
      const replaced = await hooks.replaceSigningSecret(input.hookId, {
        ...(actor === undefined ? {} : { principal: actor }),
        ...(input.expectedRevision === undefined
          ? {}
          : { expectedRevision: input.expectedRevision }),
      });
      if (replaced === undefined) throw resourceNotFound('hook', input.hookId);
      return { ...hookViewOf(replaced), signingSecret: replaced.signingSecret };
    } catch (error) {
      return faultOf(error);
    }
  },
});

const deleteInput = idInput.extend({ dryRun: dryRunField });
const deleteAnswer = orDryRun(z.object({ hookId: z.string(), deleted: z.boolean() }));

/** The most delivery records one read of a hook's deliveries returns. */
const DELIVERY_PAGE = 200;

export const hooksDeleteOperation = defineOperation<
  typeof deleteInput,
  typeof deleteAnswer,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.delete',
  authorize: authorizeWorkspaceOperation('bureau.hooks.delete'),
  mcpExposable: false,
  supportsDryRun: true,
  summary: 'Delete a hook',
  description:
    'Deletes one of the caller’s hooks, its sealed signing secret and its delivery records; `bureau.hooks:write` deletes any owner’s, and anyone else is answered `NotFound`. A default hook, one a plugin declares (`declaredBy`), is refused with `InvalidParams` on `declaredBy`: turn it off instead. A delivery in flight stops at its next attempt. Answers `{ hookId, deleted: true }`. With `dryRun: true` nothing is deleted, no event is published and no audit entry is written: the answer is `{ dryRun: true, target, effects }`, whose `delivery-records` effect counts the delivery records the delete would remove and whose `deliveries-in-flight` effect counts the deliveries that would stop at their next attempt (each a floor, marked `atLeast`, when the hook has 200 or more delivery records, since one read holds no more), and a hook that is missing, not the caller’s or a default hook answers the fault the real call answers.',
  destructive: true,
  tags: ['Hooks'],
  inputSchema: deleteInput,
  outputSchema: deleteAnswer,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks, hook } = await hookFor(host, principal, input.hookId, 'bureau.hooks:write');
    if (input.dryRun === true) {
      try {
        // The check `hooks.delete` makes before it writes, on the hook this call authorized.
        assertHookDeletable(hook);
      } catch (error) {
        return faultOf(error);
      }
      const deliveries = await hooks.deliveries(input.hookId, { limit: DELIVERY_PAGE });
      // One read holds at most `DELIVERY_PAGE` records, so a full one may have left more behind:
      // both counts are floors then.
      const truncated = deliveries.length >= DELIVERY_PAGE;
      const counted = (kind: 'delivery-records' | 'deliveries-in-flight', count: number) =>
        truncated ? effectAtLeast(kind, count) : effect(kind, count);
      const inFlight = deliveries.filter((delivery) => delivery.status === 'pending').length;
      return dryRunResult({ kind: 'hook', id: input.hookId }, [
        counted('delivery-records', deliveries.length),
        counted('deliveries-in-flight', inFlight),
      ]);
    }
    const actor = actorOf(principal);
    try {
      const deleted = await hooks.delete(
        input.hookId,
        actor === undefined ? {} : { principal: actor },
      );
      if (!deleted) throw resourceNotFound('hook', input.hookId);
      return { hookId: input.hookId, deleted };
    } catch (error) {
      return faultOf(error);
    }
  },
});

export const hooksGetOperation = defineOperation<
  typeof idInput,
  typeof hookSchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.get',
  authorize: authorizeWorkspaceOperation('bureau.hooks.get'),
  mcpExposable: false,
  summary: 'Read a hook',
  description:
    'Returns one of the caller’s hooks; a caller holding `bureau.hooks:read` reads any owner’s. Another owner’s hook answers as a missing one does. The signing secret is never part of the answer.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: idInput,
  outputSchema: hookSchema,
  producibleFaults: ['NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hook } = await hookFor(host, principal, input.hookId, 'bureau.hooks:read');
    return hookViewOf(hook);
  },
});

const listInput = z.object({
  scope: scopeInput
    .optional()
    .describe('Only the hooks scoped to exactly this subject. Omitted, every hook.'),
});

export const hooksListOperation = defineOperation<
  typeof listInput,
  z.ZodObject<{ hooks: z.ZodArray<typeof listedHookSchema> }>,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.list',
  authorize: authorizeWorkspaceOperation('bureau.hooks.list'),
  mcpExposable: false,
  summary: 'List hooks',
  description:
    'Lists the caller’s own hooks, oldest first; a caller holding `bureau.hooks:read` lists every owner’s. `scope` narrows the list to the hooks scoped to exactly that subject. Each hook carries `lastDelivery`, a summary of its newest delivery, so a list needs no `bureau.hooks.deliveries` call per hook. The signing secret is never part of the answer.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: listInput,
  outputSchema: z.object({ hooks: z.array(listedHookSchema) }),
  producibleFaults: ['Forbidden', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    if (host.hooks === undefined) throw unsupported();
    const everyOwner =
      isWorkspaceAdministrator(principal) ||
      (principal.method !== 'unauthenticated' &&
        principal.workspace === undefined &&
        holds(principal, 'bureau.hooks:read'));
    const owner = everyOwner ? undefined : ownerFor(principal);
    const listed = await host.hooks.list({
      ...(owner === undefined ? {} : { owner }),
      ...(input.scope === undefined ? {} : { scope: input.scope }),
    });
    return {
      hooks: listed.map((hook) => ({
        ...listedHookViewOf(hook),
        ...(!authorizeWorkspaceClass('deployment-operator', principal).allowed &&
        ownerOfPrincipal(principal) !== hook.owner
          ? { lastDelivery: null }
          : {}),
      })),
    };
  },
});

export const hooksTestOperation = defineOperation<
  typeof idInput,
  typeof deliverySchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.test',
  authorize: authorizeWorkspaceOperation('bureau.hooks.test'),
  mcpExposable: false,
  summary: 'Send a test delivery',
  description:
    'Sends one `hook.test` delivery to a webhook hook (signed), or to a plugin hook whose reaction has a `dryRun` (`bureau.plugins.contributions` says which; the reaction’s `dryRun` is called with the usual context, and its `run` never is). Any other action, and a plugin hook whose reaction has no `dryRun`, is not registered or needs setup, is `InvalidParams`, because a test would start a real run, write a real notification or run a real plugin action. It makes one attempt with no retry, and answers its record once the attempt has ended: the request, the response status and a bounded excerpt of the response, or the error. It works on a disabled hook and sends a fixed message, never an event, so it needs no `bureau.events:observe-all`. A caller tests its own hooks; `bureau.hooks:write` tests any owner’s. A failed delivery is an answer (`status: "exhausted"`), not a fault.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: idInput,
  outputSchema: deliverySchema,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks, hook } = await hookFor(host, principal, input.hookId, 'bureau.hooks:write');
    if (
      principal.method !== 'unauthenticated' &&
      principal.workspace !== undefined &&
      ownerFor(principal) !== hook.owner
    )
      throw resourceNotFound('hook', input.hookId);
    const actor = actorOf(principal);
    try {
      const delivery = await hooks.test(
        input.hookId,
        actor === undefined ? {} : { principal: actor },
      );
      if (delivery === undefined) throw resourceNotFound('hook', input.hookId);
      return deliveryViewOf(delivery);
    } catch (error) {
      return faultOf(error);
    }
  },
});

const draftTestInput = z.object({
  url: urlField,
  signingSecret: signingSecret
    .optional()
    .describe(
      'The secret to sign the test with, 16 to 256 characters, when the person chose one. Omitted, the test is signed with a secret made for it alone and then forgotten. Never returned.',
    ),
});

export const hooksDraftTestOperation = defineOperation<
  typeof draftTestInput,
  typeof deliverySchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.draft.test',
  authorize: authorizeWorkspaceOperation('bureau.hooks.draft.test'),
  mcpExposable: false,
  summary: 'Test a webhook before saving it',
  description:
    'Sends one signed `hook.test` delivery to `url`, the webhook a person is writing, before the hook is saved (COR-2022), with one attempt and no retry, and answers the delivery as it would have been recorded: the request, the response status and a bounded excerpt of the response, or the error. Nothing is written: no hook, no delivery record, no secret. The answer’s `hookId` is `draft`. `signingSecret` signs it when given; otherwise a secret made for this test alone does, since a hook’s own secret is made when it is first saved. The URL and secret are refused as `bureau.hooks.create` refuses them (`InvalidParams`). It needs an owner and, as `bureau.hooks.create` does, `bureau.events:observe-all`. A failed delivery is an answer (`status: "exhausted"`), not a fault.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: draftTestInput,
  outputSchema: deliverySchema,
  producibleFaults: ['InvalidParams', 'Forbidden', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const owner = ownerFor(principal);
    requireObserveAll(principal);
    if (host.hooks === undefined) throw unsupported();
    try {
      const sent = await host.hooks.testDraft({
        url: input.url,
        principal: owner,
        ...(input.signingSecret === undefined ? {} : { signingSecret: input.signingSecret }),
      });
      return deliveryViewOf(sent);
    } catch (error) {
      return faultOf(error);
    }
  },
});

const deliveriesInput = z.object({
  hookId,
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('At most this many, 1 to 200. Defaults to 50.'),
});

export const hooksDeliveriesOperation = defineOperation<
  typeof deliveriesInput,
  z.ZodObject<{ deliveries: z.ZodArray<typeof deliverySchema> }>,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.deliveries',
  authorize: authorizeWorkspaceOperation('bureau.hooks.deliveries'),
  mcpExposable: false,
  summary: 'List a hook’s deliveries',
  description:
    'Lists a hook’s deliveries, newest first: each carries the request that was sent (without its signature), every attempt with its response status and a bounded excerpt of the response (at most 1024 bytes), and its status (`pending`, `delivered`, `exhausted`, `aborted`, `failed-secret` or `failed`, a `start-workflow` or `notify` action that a retry could not change, such as input the workflow refused). A `start-workflow` or `notify` delivery has `work` instead of `request`, and its completed attempt a `receipt` naming the run or notification. A caller reads its own hooks’ deliveries; `bureau.hooks:read` reads any owner’s. A pending delivery is resumed after a restart.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: deliveriesInput,
  outputSchema: z.object({ deliveries: z.array(deliverySchema) }),
  producibleFaults: ['NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks } = await hookFor(host, principal, input.hookId, 'bureau.hooks:read');
    const listed = await hooks.deliveries(
      input.hookId,
      input.limit === undefined ? {} : { limit: input.limit },
    );
    return { deliveries: listed.map(deliveryViewOf) };
  },
});

const retryInput = z.object({
  hookId,
  deliveryId: z
    .string()
    .min(1)
    .max(256)
    .describe('The identifier of the delivery to send again; it must be one of the hook’s.'),
});

export const hooksRetryDeliveryOperation = defineOperation<
  typeof retryInput,
  typeof deliverySchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.deliveries.retry',
  authorize: authorizeWorkspaceOperation('bureau.hooks.deliveries.retry'),
  mcpExposable: false,
  summary: 'Retry a hook delivery',
  description:
    'Sends one of a hook’s deliveries again from its record (COR-2022): the request recorded when the delivery was made, with the same body, `X-Delivery-Id` and `Idempotency-Key`, never one rebuilt from the hook as it is now; it is signed with the hook’s current secret. A delivery that was not delivered (`exhausted`, `failed`, `aborted` or `failed-secret`) gets one more attempt, made now, and the answer is its record once that attempt has ended. A `pending` delivery waiting out its backoff is tried now, and the answer is its record at once; one whose attempt is in flight is left to it. A `delivered` delivery is `InvalidParams` on `deliveryId`, and a delivery that is not the hook’s is `NotFound`. A caller retries its own hooks’ deliveries; `bureau.hooks:write` retries any owner’s.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: retryInput,
  outputSchema: deliverySchema,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks } = await hookFor(host, principal, input.hookId, 'bureau.hooks:write');
    const actor = actorOf(principal);
    try {
      const retried = await hooks.retryDelivery(input.hookId, input.deliveryId, {
        ...(actor === undefined ? {} : { principal: actor }),
        startedBy: starterOf(principal),
      });
      if (retried === undefined) throw resourceNotFound('hook-delivery', input.deliveryId);
      return deliveryViewOf(retried);
    } catch (error) {
      return faultOf(error);
    }
  },
});

const duplicateInput = z.object({
  hookId,
  name: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('The copy’s label, 1 to 100 characters. Omitted, it keeps the hook’s own.'),
});

export const hooksDuplicateOperation = defineOperation<
  typeof duplicateInput,
  typeof createdHookSchema,
  BureauHooksOperationHost
>({
  name: 'bureau.hooks.duplicate',
  authorize: authorizeWorkspaceOperation('bureau.hooks.duplicate'),
  mcpExposable: false,
  summary: 'Copy a hook',
  description:
    'Makes a hook of the caller’s own from one the caller may read (COR-2181): the same action, events and scope, off, with no `declaredBy`, so a default hook a plugin declared becomes a hook the owner can change. `name` labels the copy, else it keeps the hook’s own label. The copy is owned by the caller, whoever owned the original, and is checked as `bureau.hooks.create` checks a hook, so it needs `bureau.events:observe-all` (a hook observes the whole Bureau’s events), and a copy of a `start-workflow` hook needs a caller allowed to start workflows. A webhook’s copy gets a signing secret the Bureau generates, shown once as `signingSecret` on the answer (`null` otherwise) and never copied from the original. A caller copies its own hooks, and `bureau.hooks:read` reads any owner’s to copy; another owner’s hook the caller may not read answers `NotFound`, as `bureau.hooks.get` does, and in a workspace a hook of another owner is copied only when it is a webhook for events shared to the workspace. A hook whose plugin no longer offers its action is `InvalidParams` on `action.kind`, because a copy would be checked against a schema that is gone. The copy is made of the hook as it was when the caller was allowed to copy it: a hook that changed in between is a `StaleRevision` fault whose `currentRevision` is the revision now current, and nothing is made.',
  destructive: false,
  tags: ['Hooks'],
  inputSchema: duplicateInput,
  outputSchema: createdHookSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const { hooks, hook } = await hookFor(host, principal, input.hookId, 'bureau.hooks:read');
    const owner = ownerFor(principal);
    // A copy is a hook of the caller's, so it is held to what writing one is held to.
    requireObserveAll(principal);
    if (hook.action.type === 'start-workflow') requireWorkflowAuthority(host, principal);
    const workspace = principal.method !== 'unauthenticated' && principal.workspace !== undefined;
    if (workspace && owner !== hook.owner && !isSharedWebhook(hook.action, hook.events)) {
      throw resourceNotFound('hook', input.hookId);
    }
    try {
      // Fenced on the revision authorized above: a hook that changed since (to another owner's
      // action or events, say) is refused, never copied as it is now.
      const copy = await hooks.duplicate(input.hookId, {
        principal: owner,
        startedBy: starterOf(principal),
        expectedRevision: hook.revision,
        ...(input.name === undefined ? {} : { name: input.name }),
      });
      if (copy === undefined) throw resourceNotFound('hook', input.hookId);
      return {
        ...hookViewOf(copy),
        signingSecret: authorizeWorkspaceClass('deployment-operator', principal).allowed
          ? (copy.signingSecret ?? null)
          : null,
      };
    } catch (error) {
      return faultOf(error);
    }
  },
});

/** The eleven `bureau.hooks.*` operations. */
export const bureauHooksOperations = [
  hooksCreateOperation,
  hooksUpdateOperation,
  hooksReplaceSigningSecretOperation,
  hooksDeleteOperation,
  hooksGetOperation,
  hooksListOperation,
  hooksTestOperation,
  hooksDraftTestOperation,
  hooksDeliveriesOperation,
  hooksRetryDeliveryOperation,
  hooksDuplicateOperation,
] as const;
