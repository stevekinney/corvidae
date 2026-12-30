/**
 * What an audit record says, in the words the log's table and its pane use. The trail holds
 * metadata only (never a tool's arguments, a chat's title or a memory's text), so a sentence like
 * "Asked to refund order 4471" is made from the record and from what the page looks up for it: the
 * review the call waits in, the chat a run belongs to, the schedule that missed its runs, the
 * memory that was corrected, the tool's name for a person. A lookup that has not arrived leaves a
 * plainer sentence ("Asked to use Issue refund"), and the sentence sharpens when it does.
 *
 * Only some records are events (`lib/audit-event-types.ts`): the engine's steps are a run's own
 * timeline, and a tool that ran without asking is not news.
 */
import {
  formatDate,
  formatDateTime,
  formatTimeOfDay,
  formatTimeZoneLabel,
  humanizeIdentifier,
  keepMeridiemAttached,
} from '@lostgradient/cinder';

import { AUDIT_COPY, AUDIT_EVENT_COPY } from '~/src/application/copy/audit.ts';
import type { AuditEventKind } from '~/src/lib/audit-event-types.ts';
import { AUDIT_EVENT_KINDS } from '~/src/lib/audit-event-types.ts';
import type { AuditRecord } from '~/src/lib/bureau-audit.ts';
import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import { providerDisplayName } from '~/src/routes/settings/models/format-model.ts';
import {
  AUDIT_UNNAMED_ACTORS,
  isPersonFilter,
  splitResource,
  type AuditActorFilter,
  type AuditUnnamedActor,
} from './audit-filter.ts';
import { createAuditPeople, type AuditPeople } from './audit-people.ts';

/** What the page has looked up to word records; anything absent leaves a plainer sentence. */
export interface AuditLookups {
  /** Each chat's title by session identifier; `null` for a chat that is gone. */
  readonly chatTitles: ReadonlyMap<string, string | null>;
  /** Each schedule's name by schedule identifier. */
  readonly scheduleNames: ReadonlyMap<string, string>;
  /** The review a tool call waits in or waited in, by review identifier; `null` when it cannot be read. */
  readonly reviews: ReadonlyMap<string, BureauToolApproval | null>;
  /** The text of a corrected memory by memory identifier. */
  readonly memories: ReadonlyMap<string, string>;
  /** The tools a person can name, by identifier. */
  readonly tools: ReadonlyMap<string, AuditTool>;
  /** What an agent is called where a person reads it. */
  readonly agentName: (identifier: string) => string;
  /** Each hook's name by hook identifier, for the hooks that have one. */
  readonly hookNames?: ReadonlyMap<string, string>;
}

/** A tool as the catalog names it for a person. */
export interface AuditTool {
  /** The tool's name for a person ("Issue refund"), or `null` when it has none. */
  readonly title: string | null;
  /** What the tool may technically do, or `null` when it declares nothing. */
  readonly tier: 'read-only' | 'mutating' | 'dangerous' | null;
}

/** Lookups with nothing in them, for a page that has not asked yet. */
export const NO_LOOKUPS: AuditLookups = {
  chatTitles: new Map(),
  scheduleNames: new Map(),
  reviews: new Map(),
  memories: new Map(),
  tools: new Map(),
  agentName: (identifier) => humanizeIdentifier(identifier, { casing: 'sentence' }),
};

/** Who did it, as the table's Who column reads it. */
export interface AuditActor {
  /**
   * `you` for the reader, `person` for another member or a service, `agent` for an agent, `host`
   * for Interborough itself.
   */
  readonly kind: 'you' | 'person' | 'agent' | 'host';
  /** The name to show: "You", "Ada Lovelace", "A member", "Tool runner" or "Interborough". */
  readonly name: string;
}

/** One audit event: a record, worded. */
export interface AuditEvent {
  /** The record's own key: its time and its place in the trail's order within that time. */
  readonly key: string;
  readonly record: AuditRecord;
  /** When it happened, in epoch milliseconds. */
  readonly at: number;
  readonly actor: AuditActor;
  /** What the Who select narrows to for this actor. */
  readonly actorFilter: AuditActorFilter;
  /**
   * The label's own choice, for a record listed under a person while its row reads the label:
   * it matches both.
   */
  readonly labelFilter?: AuditActorFilter;
  /** What was done, as a sentence that starts with a verb: "Removed the Anthropic key". */
  readonly action: string;
  /** What it was done to, as one short line: "Anthropic provider". */
  readonly target: string;
  /** The pane's title: the actor and the action as one sentence. */
  readonly title: string;
  readonly kind: AuditEventKind;
}

/**
 * The longest a target is before the pane shows it whole under a heading with its length, instead
 * of as a fact. A storage key can be thousands of characters long.
 */
export const LONG_TARGET_CHARACTERS = 80;

/** The key a record is listed and selected under. */
export function recordKey(record: AuditRecord): string {
  return `${record.timestamp}#${String(record.sequence ?? '')}`;
}

function text(record: AuditRecord, name: string): string | undefined {
  const value = record.detail?.[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function numberOf(record: AuditRecord, name: string): number | undefined {
  const value = record.detail?.[name];
  return typeof value === 'number' ? value : undefined;
}

const lowerFirst = (sentence: string): string =>
  `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;

/** The review a tool record names, or the one its call opened (`approval:<run>:<call>`). */
export function reviewIdOf(record: AuditRecord): string | undefined {
  const named = text(record, 'reviewId');
  if (named !== undefined) return named;
  const call = text(record, 'toolCallId') ?? text(record, 'callId');
  return call === undefined ? undefined : `approval:${record.resource}:${call}`;
}

/**
 * Whether a `tool.settled` record is news: the call asked first (`paused`), or it ran after a
 * person approved it (it names its review). A tool that ran without asking is not an event.
 */
function isGatedToolRecord(record: AuditRecord): boolean {
  return text(record, 'status') === 'paused' || text(record, 'reviewId') !== undefined;
}

/**
 * The first money amount in a tool's own sentence, "$42.00" in "Refund order 4471 for $42.00?",
 * which is how a tool says what a call is worth: the trail never carries the arguments.
 */
export function amountOf(summary: string | undefined): string | undefined {
  return summary === undefined ? undefined : /[$€£]\d[\d,]*(?:\.\d+)?/.exec(summary)?.[0];
}

/** The tool's own sentence for a call, from its review, with no closing question mark. */
export function summaryOf(review: BureauToolApproval | null | undefined): string | undefined {
  const message = review?.approval.action.message?.trim();
  if (message === undefined || message === '' || message === review?.approval.reason) {
    return undefined;
  }
  return message.replace(/[?.]+$/, '');
}

/** The call's own sentence without its amount: "Refund order 4471 for $42.00" reads "Refund order 4471". */
export function withoutAmount(summary: string): string {
  return summary.replace(/\s+for\s+[$€£]\d[\d,]*(?:\.\d+)?$/, '');
}

/** The few verbs a tool's sentence is likely to start with that do not take -ed. */
const IRREGULAR_PAST = new Map([
  ['build', 'built'],
  ['do', 'did'],
  ['find', 'found'],
  ['get', 'got'],
  ['give', 'gave'],
  ['make', 'made'],
  ['pay', 'paid'],
  ['put', 'put'],
  ['read', 'read'],
  ['reset', 'reset'],
  ['run', 'ran'],
  ['send', 'sent'],
  ['set', 'set'],
  ['take', 'took'],
  ['write', 'wrote'],
]);

/**
 * A tool's own sentence told in the past: "Refund order 4472" reads "Refunded order 4472". Its
 * first word is the verb, which takes -ed (-d after an e, -ied after a consonant and y) unless it is
 * one of the few that do not.
 */
export function pastTense(sentence: string): string {
  const [verb = '', ...rest] = sentence.split(' ');
  const lower = verb.toLowerCase();
  const past =
    IRREGULAR_PAST.get(lower) ??
    (/[^aeiou]y$/.test(lower)
      ? `${lower.slice(0, -1)}ied`
      : lower.endsWith('e')
        ? `${lower}d`
        : `${lower}ed`);
  return [`${past.charAt(0).toUpperCase()}${past.slice(1)}`, ...rest].join(' ');
}

/**
 * What a call was about, from its arguments: the first identifier-like argument, named by its key
 * ("orderId" with 4471 reads "order 4471"), or `undefined` when the arguments hold none.
 */
export function callLabelOf(review: BureauToolApproval | null | undefined): string | undefined {
  const args = review?.approval.arguments;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  for (const [key, value] of Object.entries(args)) {
    if (!/[a-z]Id$/.test(key)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const noun = key
      .slice(0, -2)
      .replace(/([A-Z])/g, ' $1')
      .toLowerCase()
      .trim();
    return `${noun} ${String(value)}`;
  }
  return undefined;
}

function toolTitle(record: AuditRecord, lookups: AuditLookups): string {
  const name = text(record, 'toolName') ?? '';
  return lookups.tools.get(name)?.title ?? humanizeIdentifier(name, { casing: 'sentence' });
}

/** Who did it, and what the Who select narrows to for them. */
type Attribution = Pick<AuditEvent, 'actor' | 'actorFilter'>;

const byAnAgent = (name: string): Attribution => ({
  actor: { kind: 'agent', name },
  actorFilter: 'agents',
});
const BY_HOST: Attribution = {
  actor: { kind: 'host', name: AUDIT_EVENT_COPY.host },
  actorFilter: 'interborough',
};
const BY_YOU: Attribution = {
  actor: { kind: 'you', name: AUDIT_EVENT_COPY.you },
  actorFilter: 'you',
};

const isUnnamed = (filter: AuditActorFilter): boolean =>
  (AUDIT_UNNAMED_ACTORS as readonly string[]).includes(filter);

/** The label of someone the Bureau answered no name for. */
function unnamed(label: AuditUnnamedActor): Attribution {
  return { actor: { kind: 'person', name: AUDIT_COPY.actors[label] }, actorFilter: label };
}

/** The one person of a home, whose own records a host says nothing about. */
const HOME_OWNER = 'anonymous:local';

/**
 * Who a principal is when the Bureau says nothing of it, by how it is written: only the one person
 * of a home is "You", and a string the page does not know is nobody in particular.
 */
function unsaid(principal: string): Attribution {
  if (principal === HOME_OWNER) return BY_YOU;
  if (/^(agent-run|run):/.test(principal)) return byAnAgent(AUDIT_EVENT_COPY.anAgent);
  if (/^(system|plugin|governance):/.test(principal)) return BY_HOST;
  return unnamed(principal.startsWith('api-key:') ? 'api-key' : 'member');
}

/**
 * Who is behind a record's principal, as the Bureau answered it. A kind added later reads as a
 * member, never as the reader. A named person's filter still carries the owner here;
 * `describeRecords` puts the token the address says in its place.
 */
function actorOf(record: AuditRecord, principal: string, lookups: AuditLookups): Attribution {
  const actedBy = record.actedBy;
  if (actedBy === undefined) return unsaid(principal);
  const { kind, name } = actedBy;
  if (kind === 'self') return BY_YOU;
  if (kind === 'host') return BY_HOST;
  if (kind === 'agent') {
    return byAnAgent(name === undefined ? AUDIT_EVENT_COPY.anAgent : lookups.agentName(name));
  }
  if ((kind === 'person' || kind === 'service') && name !== undefined) {
    return { actor: { kind: 'person', name }, actorFilter: `person:${principal}` };
  }
  if (kind === 'former') return unnamed('former');
  return unnamed(kind === 'service' ? 'api-key' : 'member');
}

/** Who did it: the reader, another person or service, an agent, or Interborough. */
function attributionOf(record: AuditRecord, lookups: AuditLookups): Attribution {
  const agent = text(record, 'agentName');
  const principal = record.principal;
  // A tool's records and a memory an agent wrote name no actor, or the run: the agent did it.
  const byAgent =
    agent !== undefined &&
    (record.type === 'tool.settled' ||
      (record.type === 'memory.corrected' && text(record, 'writer') === 'agent'));
  if (byAgent) return byAnAgent(lookups.agentName(agent));
  // A Worker rotates its own key and the host refuses it: the record names whose Worker it is,
  // not who did this.
  const byHost = record.type === 'worker.rotated' || record.type === 'worker.refused';
  if (byHost) return BY_HOST;
  if (principal === null) {
    return agent === undefined ? BY_HOST : byAnAgent(lookups.agentName(agent));
  }
  return actorOf(record, principal, lookups);
}

/** What a record says was done and to what, before it is dressed as an event. */
interface Wording {
  readonly action: string;
  readonly target: string;
  /** The pane's title when it is not the actor and the action. */
  readonly title?: string;
}

function resourceName(resource: string, lookups: AuditLookups): string {
  const { kind, id } = splitResource(resource);
  if (kind === 'agent') return lookups.agentName(id);
  if (kind === 'workflow' || kind === 'schedule') {
    return humanizeIdentifier(id, { casing: 'sentence' });
  }
  return resource;
}

/** The identifier of the hook a record is about: its detail's, or the one its resource names. */
function hookIdOf(record: AuditRecord): string {
  return text(record, 'hookId') ?? record.resource.replace(/^hook:/, '');
}

/** A hook by its name once the hooks are read, and by its identifier until then or when it has none. */
function hookTarget(record: AuditRecord, lookups: AuditLookups): string {
  const identifier = text(record, 'hookId') ?? record.resource;
  return lookups.hookNames?.get(hookIdOf(record)) ?? identifier;
}

/**
 * What a settings change was about: the settings it changed, named in words ("Retention audit"),
 * so rows of the same event tell apart. The Bureau records the dotted keys; a record that names
 * none is about the resource it was written to.
 */
function settingsTarget(record: AuditRecord): string {
  const keys = (text(record, 'keys') ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key !== '');
  if (keys.length === 0) return record.resource;
  const names = keys.map((key) =>
    humanizeIdentifier(key.replaceAll('.', ' '), { casing: 'sentence' }),
  );
  return names.length <= 2
    ? names.join(', ')
    : `${names.slice(0, 2).join(', ')} and ${String(names.length - 2)} more`;
}

/** Whether the host refused a Worker's home as an older copy (COR-3663). */
export const isRefusedOldCopy = (record: AuditRecord): boolean =>
  record.type === 'worker.refused' && text(record, 'reason') === 'old_copy';

/** A record about one enrolled Worker, told apart by the start of its installation identifier. */
function workerWording(record: AuditRecord, action: string): Wording {
  const installationId = text(record, 'installationId') ?? record.resource.replace(/^worker:/, '');
  return { action, target: AUDIT_EVENT_COPY.workerTarget(installationId) };
}

function wordingOf(
  record: AuditRecord,
  lookups: AuditLookups,
  newestRuns: ReadonlySet<string> | undefined,
): Wording | undefined {
  const copy = AUDIT_EVENT_COPY;
  const agent = text(record, 'agentName');
  switch (record.type) {
    case 'host.started': {
      const version = text(record, 'version');
      return {
        action: copy.serverStarted,
        target:
          version === undefined
            ? copy.serverStartedTarget
            : copy.serverStartedVersionTarget(version),
        title: copy.serverStarted,
      };
    }
    case 'provider.disconnected': {
      const provider = text(record, 'provider');
      const name = provider === undefined ? 'provider' : providerDisplayName(provider);
      return { action: copy.removedProviderKey(name), target: copy.providerTarget(name) };
    }
    case 'run.started':
    case 'run.aborted':
    case 'run.error': {
      const sessionId = text(record, 'sessionId');
      // A chat's title is the start of its latest message, so only the newest run of a chat is
      // called after it; an earlier run's own message is not recorded, and the title would name
      // the wrong one.
      const named = newestRuns === undefined || newestRuns.has(recordKey(record));
      const title =
        sessionId === undefined || !named ? undefined : lookups.chatTitles.get(sessionId);
      const action =
        record.type === 'run.started'
          ? copy.startedRun
          : record.type === 'run.aborted'
            ? copy.stoppedRun
            : copy.runFailed;
      return {
        action,
        target:
          title === undefined || title === null
            ? agent === undefined
              ? record.resource
              : lookups.agentName(agent)
            : copy.chatTarget(title),
      };
    }
    case 'schedule.missed':
    case 'schedule.fired':
    case 'schedule.created':
    case 'schedule.updated':
    case 'schedule.paused':
    case 'schedule.resumed':
    case 'schedule.cancelled': {
      const scheduleId = text(record, 'scheduleId') ?? splitResource(record.resource).id;
      const name = lookups.scheduleNames.get(scheduleId) ?? copy.aSchedule;
      const action =
        record.type === 'schedule.missed'
          ? copy.missedRuns(numberOf(record, 'missedCount') ?? 1)
          : record.type === 'schedule.fired'
            ? copy.scheduleRan
            : record.type === 'schedule.created'
              ? copy.createdSchedule
              : record.type === 'schedule.updated'
                ? copy.updatedSchedule
                : record.type === 'schedule.paused'
                  ? copy.pausedSchedule
                  : record.type === 'schedule.resumed'
                    ? copy.resumedSchedule
                    : copy.canceledSchedule;
      return { action, target: name };
    }
    case 'tool.settled': {
      if (!isGatedToolRecord(record)) return undefined;
      const review = lookups.reviews.get(reviewIdOf(record) ?? '');
      const tool = toolTitle(record, lookups);
      const callLabel = callLabelOf(review);
      const summary = summaryOf(review);
      if (text(record, 'status') === 'paused') {
        return {
          action:
            summary === undefined
              ? copy.askedToUse(tool)
              : copy.askedTo(lowerFirst(withoutAmount(summary))),
          target: callLabel === undefined ? tool : `${tool}, ${callLabel}`,
        };
      }
      // What the call was worth, then the tool; with no amount, what it was about.
      const amount = amountOf(summary);
      const detail = amount ?? callLabel;
      return {
        // The tool's own sentence in the past ("Refunded order 4472") when its review can be read.
        action:
          summary !== undefined && text(record, 'status') === 'success'
            ? pastTense(withoutAmount(summary))
            : copy.ranTool(tool),
        target: detail === undefined ? tool : `${detail}, ${tool}`,
      };
    }
    case 'review.tool-approval.approved':
    case 'review.tool-approval.denied': {
      const review = lookups.reviews.get(reviewIdOf(record) ?? '');
      const tool = toolTitle(record, lookups);
      const callLabel = callLabelOf(review);
      return {
        action:
          record.type === 'review.tool-approval.approved'
            ? copy.approvedToolCall
            : copy.deniedToolCall,
        target: callLabel === undefined ? tool : `${tool}, ${callLabel}`,
      };
    }
    case 'memory.corrected':
    case 'memory.forgotten': {
      const memoryId = text(record, 'memoryId');
      const memory = memoryId === undefined ? undefined : lookups.memories.get(memoryId);
      return {
        action: record.type === 'memory.corrected' ? copy.correctedMemory : copy.forgotMemory,
        target:
          memory === undefined
            ? agent === undefined
              ? ''
              : lookups.agentName(agent)
            : `“${memory}”`,
      };
    }
    case 'agent.updated': {
      const revision = numberOf(record, 'revision');
      const previous = numberOf(record, 'previousRevision');
      const name = resourceName(record.resource, lookups);
      return {
        action: copy.editedAgent,
        target: `${name}, ${copy.versionRange(previous, revision)}`,
      };
    }
    case 'workflow.created':
    case 'workflow.updated':
      return {
        action: record.type === 'workflow.created' ? copy.createdWorkflow : copy.editedWorkflow,
        target: resourceName(record.resource, lookups),
      };
    case 'hook.created':
    case 'hook.updated':
      return {
        action: record.type === 'hook.created' ? copy.createdHook : copy.editedHook,
        target: hookTarget(record, lookups),
      };
    case 'session.deleted': {
      const title = text(record, 'title');
      return {
        action: copy.deletedChat,
        target:
          title === undefined
            ? copy.chatTargetDeleted
            : copy.deletedChatTarget(title, numberOf(record, 'messageCount')),
      };
    }
    case 'storage.key.deleted':
      return {
        action: copy.deletedStorageKey,
        target: copy.storageTarget(record.resource.replace(/^storage:/, '')),
      };
    case 'tool.source.connected':
    case 'tool.source.removed':
      return {
        action:
          record.type === 'tool.source.connected'
            ? copy.connectedToolSource
            : copy.removedToolSource,
        target: text(record, 'sourceId') ?? record.resource.replace(/^tool-source:/, ''),
      };
    case 'skill.source.trusted':
      return {
        action: copy.trustedSkillSource,
        target: text(record, 'sourceId') ?? record.resource,
      };
    case 'settings.changed':
      return { action: copy.changedSettings, target: settingsTarget(record) };
    case 'webhook.delivery.exhausted':
      return { action: copy.webhookGaveUp, target: hookTarget(record, lookups) };
    case 'worker.code-created':
      return { action: copy.createdWorkerCode, target: copy.workerCodeTarget };
    case 'worker.code-cancelled':
      return { action: copy.canceledWorkerCode, target: copy.workerCodeTarget };
    case 'worker.paired':
      return workerWording(record, copy.pairedWorker);
    case 'worker.rotated':
      return workerWording(record, copy.changedWorkerKey);
    case 'worker.revoked':
      return workerWording(record, copy.revokedWorker);
    case 'worker.refused':
      return workerWording(
        record,
        isRefusedOldCopy(record) ? copy.refusedOldCopy : copy.refusedWorker,
      );
    default:
      return undefined;
  }
}

/**
 * The event a record is, or `undefined` when it is not one the log lists: a step of a run, a tool
 * that ran without asking, a type the page has no wording for.
 */
export function describeRecord(
  record: AuditRecord,
  lookups: AuditLookups,
  newestRuns?: ReadonlySet<string>,
): AuditEvent | undefined {
  const kind = AUDIT_EVENT_KINDS.get(record.type);
  if (kind === undefined) return undefined;
  const wording = wordingOf(record, lookups, newestRuns);
  if (wording === undefined) return undefined;
  const { actor, actorFilter } = attributionOf(record, lookups);
  const at = Date.parse(record.timestamp);
  return {
    key: recordKey(record),
    record,
    at,
    actor,
    actorFilter,
    action: wording.action,
    target: wording.target,
    title: wording.title ?? `${actor.name} ${lowerFirst(wording.action)}`,
    kind,
  };
}

/** The keys of the `run.started` records that are the newest of their chat, whatever order `records` come in. */
function newestRunOfEachChat(records: readonly AuditRecord[]): ReadonlySet<string> {
  const newest = new Map<string, AuditRecord>();
  for (const record of records) {
    const sessionId = text(record, 'sessionId');
    if (record.type !== 'run.started' || sessionId === undefined) continue;
    const held = newest.get(sessionId);
    if (
      held === undefined ||
      Date.parse(record.timestamp) > Date.parse(held.timestamp) ||
      (record.timestamp === held.timestamp && (record.sequence ?? 0) > (held.sequence ?? 0))
    ) {
      newest.set(sessionId, record);
    }
  }
  return new Set([...newest.values()].map(recordKey));
}

/**
 * The events of a trail's records, in the trail's order. `people` is what the visit has named; a
 * caller that keeps none tells apart only those of these records.
 */
export function describeRecords(
  records: readonly AuditRecord[],
  lookups: AuditLookups,
  people: AuditPeople = createAuditPeople(),
): AuditEvent[] {
  const newestRuns = newestRunOfEachChat(records);
  return tellApart(
    records.flatMap((record) => {
      const event = describeRecord(record, lookups, newestRuns);
      return event === undefined ? [] : [event];
    }),
    people,
  );
}

/**
 * The events with each named actor's token, and a number after a name two people share. New people
 * are numbered in the order of their owner strings, and nobody's number changes afterwards. A
 * record the Bureau can no longer name, by an owner the tab has named, stays listed under that
 * person, still worded as the Bureau answered it and still found under that wording.
 */
function tellApart(events: AuditEvent[], people: AuditPeople): AuditEvent[] {
  const named = new Map(
    events.flatMap(({ actor, actorFilter }): [string, string][] =>
      isPersonFilter(actorFilter) ? [[actorFilter, actor.name]] : [],
    ),
  );
  const filters = new Map(
    [...named]
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([owned, name]) => {
        const filter = people.filterOf(owned.slice('person:'.length));
        people.remember(filter, name);
        return [owned, filter] as const;
      }),
  );
  return events.map((event) => {
    const { actor, actorFilter } = event;
    const filter = filters.get(actorFilter);
    if (filter === undefined) {
      const { principal } = event.record;
      if (principal === null || !isUnnamed(actorFilter)) return event;
      const held = people.heldFilterOf(principal);
      return held === undefined ? event : { ...event, actorFilter: held, labelFilter: actorFilter };
    }
    const name = people.nameOf(filter) ?? actor.name;
    return {
      ...event,
      actorFilter: filter,
      actor: { ...actor, name },
      title: name === actor.name ? event.title : `${name} ${lowerFirst(event.action)}`,
    };
  });
}

/** A choice of the Who select. */
export interface AuditActorChoice {
  readonly value: AuditActorFilter;
  readonly label: string;
}

/**
 * The Who choices for the events read so far: the reader, each named person and service, each
 * label of the unnamed that some event is by, agents and Interborough. Everyone the visit has
 * named stays listed, and so does `chosen`, the address's choice, under a label that names nobody
 * until an event is by it: one while the log is still `reading`, another once it is read.
 */
export function actorChoicesOf(
  events: readonly AuditEvent[],
  chosen: AuditActorFilter | '',
  people: AuditPeople = createAuditPeople(),
  reading = false,
): AuditActorChoice[] {
  // A person's choice says their name, not the label a record of theirs reads by.
  const seen = new Map(
    events.map(({ actor, actorFilter }) => [
      actorFilter,
      (isPersonFilter(actorFilter) ? people.nameOf(actorFilter) : undefined) ?? actor.name,
    ]),
  );
  for (const [filter, name] of people.seen()) seen.set(filter, name);
  for (const { actor, labelFilter } of events) {
    if (labelFilter !== undefined) seen.set(labelFilter, actor.name);
  }
  if (isPersonFilter(chosen) && !seen.has(chosen)) {
    const unnamedYet = reading ? AUDIT_COPY.actorReading : AUDIT_COPY.actorUnseen;
    seen.set(chosen, people.nameOf(chosen) ?? unnamedYet);
  }
  const named = [...seen]
    .flatMap(([value, label]) => (isPersonFilter(value) ? [{ value, label }] : []))
    .toSorted((left, right) => left.label.localeCompare(right.label, 'en-US'));
  const fixed = (value: Exclude<AuditActorFilter, `person:${string}`>): AuditActorChoice => ({
    value,
    label: AUDIT_COPY.actors[value],
  });
  return [
    fixed('you'),
    ...named,
    ...AUDIT_UNNAMED_ACTORS.filter((label) => seen.has(label) || chosen === label).map(fixed),
    fixed('agents'),
    fixed('interborough'),
  ];
}

/**
 * The events a Who choice and a search keep: who did it, and the text anywhere in the actor,
 * the action or the target, whatever its case.
 */
export function narrowEvents(
  events: readonly AuditEvent[],
  actor: AuditActorFilter | '',
  query: string,
): AuditEvent[] {
  const wanted = query.trim().toLowerCase();
  return events.filter((event) => {
    if (actor !== '' && event.actorFilter !== actor && event.labelFilter !== actor) return false;
    return (
      wanted === '' ||
      `${event.actor.name} ${event.action} ${event.target}`.toLowerCase().includes(wanted)
    );
  });
}

/** The record types whose events name a chat, a review or a memory the page needs to look up. */
export interface AuditLookupRequests {
  readonly sessionIds: readonly string[];
  readonly reviewIds: readonly string[];
  readonly scheduleIds: readonly string[];
  /** The hooks the records are about, whose names the targets say in place of their identifiers. */
  readonly hookIds: readonly string[];
  readonly memories: readonly { readonly agent: string; readonly id: string }[];
}

/** What the records ask the page to look up, so it reads exactly those. */
export function lookupRequestsFor(records: readonly AuditRecord[]): AuditLookupRequests {
  const sessionIds = new Set<string>();
  const reviewIds = new Set<string>();
  const scheduleIds = new Set<string>();
  const hookIds = new Set<string>();
  const memories = new Map<string, { agent: string; id: string }>();
  for (const record of records) {
    if (!AUDIT_EVENT_KINDS.has(record.type)) continue;
    if (
      record.type === 'hook.created' ||
      record.type === 'hook.updated' ||
      record.type === 'webhook.delivery.exhausted'
    ) {
      hookIds.add(hookIdOf(record));
    }
    const sessionId = text(record, 'sessionId');
    if (sessionId !== undefined && record.type !== 'schedule.fired') sessionIds.add(sessionId);
    if (
      record.type === 'review.tool-approval.approved' ||
      record.type === 'review.tool-approval.denied' ||
      (record.type === 'tool.settled' && isGatedToolRecord(record))
    ) {
      const reviewId = reviewIdOf(record);
      if (reviewId !== undefined) reviewIds.add(reviewId);
    }
    if (record.type.startsWith('schedule.')) {
      scheduleIds.add(text(record, 'scheduleId') ?? splitResource(record.resource).id);
    }
    const memoryId = text(record, 'memoryId');
    const agent = text(record, 'agentName');
    if (record.type.startsWith('memory.') && memoryId !== undefined && agent !== undefined) {
      memories.set(memoryId, { agent, id: memoryId });
    }
  }
  return {
    sessionIds: [...sessionIds],
    reviewIds: [...reviewIds],
    scheduleIds: [...scheduleIds],
    hookIds: [...hookIds],
    memories: [...memories.values()],
  };
}

/** The time of a table row: "10:45 AM". */
export function clockOf(at: number): string {
  return formatTimeOfDay(at);
}

/** "Thu Oct 29": the weekday, month and day, with no comma, as the log's day headings read. */
function calendarDay(at: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).formatToParts(new Date(at));
  const read = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${read('weekday')} ${read('month')} ${read('day')}`;
}

/** The day a group of rows is under: "today", "yesterday", or the day. */
export function dayGroupOf(
  at: number,
  now: number,
): { readonly key: string; readonly label: string; readonly detail: string } {
  const label = formatDateTime(at, { now, dayWords: true });
  const detail = formatTimeZoneLabel(at, { style: 'long' });
  const key = calendarDay(at);
  if (label.startsWith('Today, ')) {
    const date = formatDate(at, 'en-US', { month: 'short', day: 'numeric' });
    return { key, label: AUDIT_COPY.dayHeading.today(date), detail };
  }
  if (label.startsWith('Yesterday, ')) {
    return { key, label: AUDIT_COPY.dayHeading.yesterday(key), detail };
  }
  return { key, label: key, detail };
}

/** "Today at 10:45:12 AM", "Yesterday at 4:12:00 PM" or "Thu Oct 29 at 7:40:12 AM". */
export function whenOf(at: number, now: number): string {
  const day = formatDateTime(at, { now, dayWords: true }).split(', ')[0] ?? '';
  const clock = keepMeridiemAttached(
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date(at)),
  );
  return `${day === 'Today' || day === 'Yesterday' ? day : calendarDay(at)} at ${clock}`;
}
