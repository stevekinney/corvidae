import type { OwnedResource } from '../bureau-types/facade.ts';
import type { HiddenModel } from '../agent-models.ts';
import { BUREAU_EVENT_CATALOG } from '../bureau-event-catalog.ts';
import type { DefinitionsChangedEvent } from '../events.ts';
import {
  resolveWorkspaceOwner,
  type WorkspaceRuntimeAuthority,
} from '../http/workspace-principal.ts';
import type { HookEventToDeliver } from './hook-delivery.ts';

const sharedFields: Readonly<Record<string, readonly string[]>> = {
  'definitions.changed': ['catalog', 'added', 'changed', 'removed', 'rejected'],
  'schedule.created': ['agentName', 'target', 'scheduleId'],
  'schedule.paused': ['scheduleId'],
  'schedule.resumed': ['scheduleId'],
  'schedule.cancelled': ['scheduleId'],
};

/** Who a hook's delivery reaches, and what an event holds that is only for some of them. */
export interface HookEventAudience {
  /** Whether only the hook's owner reads the delivery. */
  readonly toOwnerOnly: boolean;
  /** {@link DefinitionsChangedEvent.seenBy} of the event, when it has one. */
  readonly seenBy: DefinitionsChangedEvent['seenBy'];
}

/** Project before persistence: shared configuration is metadata, private events need an owner. */
export function workspaceHookEvents(
  workspace: WorkspaceRuntimeAuthority,
  ownerOf: (resource: OwnedResource) => Promise<string | undefined>,
  hiddenModelsOfOwner?: (owner: string) => Promise<HiddenModel | undefined>,
): (
  owner: string,
  event: HookEventToDeliver,
  audience?: HookEventAudience,
) => Promise<HookEventToDeliver | undefined> {
  /**
   * COR-3670 — `event` without what it says of a paired Worker, which is for whoever paired it: when
   * the Worker comes and goes, somebody else's agents would change with it.
   */
  async function withoutWorkers(
    owner: string,
    event: HookEventToDeliver,
    { toOwnerOnly, seenBy }: HookEventAudience,
  ): Promise<HookEventToDeliver | undefined> {
    if (seenBy === undefined) return event;
    const hides = toOwnerOnly ? await hiddenModelsOfOwner?.(owner) : () => true;
    const change = seenBy((row) => row.worker !== undefined && hides?.(row) === true);
    if (change === undefined) return undefined;
    const { added, changed, removed, rejected } = change;
    return { ...event, payload: { ...event.payload, added, changed, removed, rejected } };
  }

  return async (owner, published, audience) => {
    const member = await resolveWorkspaceOwner(workspace, owner);
    if (member === undefined || member.actorKind === 'service') return undefined;
    if (!Object.hasOwn(BUREAU_EVENT_CATALOG, published.kind)) return undefined;
    const event =
      audience === undefined ? published : await withoutWorkers(owner, published, audience);
    if (event === undefined) return undefined;
    const fields = Object.hasOwn(sharedFields, event.kind) ? sharedFields[event.kind] : undefined;
    if (fields !== undefined) {
      const payload = Object.fromEntries(
        fields.flatMap((field) =>
          Object.hasOwn(event.payload, field)
            ? [[field, structuredClone(event.payload[field])]]
            : [],
        ),
      );
      return { ...event, payload };
    }
    // Read authoritative records, never an owner asserted in an event payload.
    for (const [field, kind] of [
      ['runId', 'run'],
      ['taskId', 'run'],
      // COR-2097: a child run's events are about the run that dispatched it.
      ['parentRunId', 'run'],
      ['sessionId', 'session'],
      ['goalRunId', 'goal'],
      ['scheduleId', 'schedule'],
      ['reviewId', 'review'],
    ] as const) {
      const id = Object.hasOwn(event.payload, field) ? event.payload[field] : undefined;
      if (typeof id !== 'string') continue;
      return (await ownerOf({ kind, id })) === owner ? event : undefined;
    }
    return undefined;
  };
}

/** Only these projected events can be sent to a destination another workspace admin controls. */
export function isSharedWebhook(
  action: { readonly type: string },
  events: readonly string[],
): boolean {
  return action.type === 'webhook' && events.every((kind) => Object.hasOwn(sharedFields, kind));
}
