/**
 * How the hooks pages say what the Bureau holds: an event kind in plain words and the area it is
 * grouped under, which events an action may listen to, a hook as a sentence, and what a delivery
 * came to. Pure, so the pages and their tests share one reading.
 */
import type { StatusDotWord } from '@lostgradient/cinder';
import { HttpClientError } from '@lostgradient/weft/client';

import { agentLabel } from '~/src/lib/agent-label.ts';
import { agentPath } from '~/src/lib/agent-paths.ts';
import {
  HOOK_SCOPE_KINDS,
  type Hook,
  type HookActionType,
  type HookDelivery,
  type HookDeliverySummary,
  type HookEventKind,
  type HookScope,
  type HookScopeKind,
  type ListedHook,
} from '~/src/lib/bureau-hooks.ts';
import { isNetworkFailure } from '~/src/lib/faults.ts';
import { nextTryWords } from '~/src/lib/format/next-try.ts';
import { humanizeName } from '~/src/lib/plugin-presentation.ts';
import { scheduleDetailPath, workflowDetailPath } from '~/src/lib/router.svelte.ts';
import type { StatusWord } from '~/src/lib/status.ts';
import { activityTime } from '~/src/routes/health/health-times.ts';
import { HOOKS_COPY } from './hook-copy.ts';

const COPY = HOOKS_COPY.editor;

/** The area each family of events is grouped under in the picker, by the first word of the kind. */
const AREAS: Readonly<Record<string, string>> = {
  action: 'Agent actions',
  asset: 'Files',
  bureau: 'System',
  definitions: 'Definitions',
  diagnostic: 'System',
  goal: 'Goals',
  memory: 'Memory',
  notification: 'Notifications',
  recovery: 'Recovery',
  review: 'Reviews',
  run: 'Runs',
  schedule: 'Schedules',
  session: 'Chats',
  skill: 'Skills',
  steering: 'Chats',
  task: 'Tasks',
  // COR-2250: what a workflow file's plugin trigger did, and each fire.
  trigger: 'Triggers',
};

/** Words an event kind uses for something a person knows by another name. */
const PLAIN_WORDS: Readonly<Record<string, string>> = { session: 'chat', bureau: 'system' };

/** The kind of the event that a notification hook writes, which it must not listen to. */
const NOTIFICATION_CREATED = 'notification.created';

/**
 * A kind a plugin declares (COR-2226), `<plugin>:<name>`, read from a hook's entry, which may carry
 * the version the hook pinned it to (`reports:digest-ready@1.0.0`).
 */
export type PluginEventKind = {
  /** The declaring plugin's name. */
  readonly plugin: string;
  /** The kind's name within the plugin. */
  readonly name: string;
  /** The kind without its pin, `<plugin>:<name>`, as an event and the catalog name it. */
  readonly kind: string;
  /** The version a hook pinned it to; absent on a kind that is not pinned. */
  readonly version?: string;
};

/** The plugin kind `entry` names, or `undefined` for one of the Bureau's own kinds. */
export function pluginEventOf(entry: string): PluginEventKind | undefined {
  const colon = entry.indexOf(':');
  if (colon <= 0) return undefined;
  const at = entry.lastIndexOf('@');
  const pinned = at > colon && at < entry.length - 1;
  const kind = pinned ? entry.slice(0, at) : entry;
  return {
    plugin: entry.slice(0, colon),
    name: kind.slice(colon + 1),
    kind,
    ...(pinned ? { version: entry.slice(at + 1) } : {}),
  };
}

/** The kind an entry of a hook's events names, without the version a plugin kind is pinned to. */
export function eventKindOf(entry: string): string {
  return pluginEventOf(entry)?.kind ?? entry;
}

/**
 * A plugin's title by its name, as the page knows it from the host (`pluginTitleOf`): `reports`
 * reads `Weekly reports`. A person reads the title wherever the plugin is named; its name appears
 * only inside a raw kind's code (COR-2226, rows R3 and R10).
 */
export type PluginTitleOf = (plugin: string) => string;

/** A plugin's name in words (`reports` reads `Reports`), only while the host has not said its title. */
function pluginWords(plugin: string): string {
  return humanizeName(plugin);
}

/** The area an event kind is grouped under. A kind of a family the page has no name for is `Other`. */
export function eventArea(kind: string): string {
  const family = kind.split('.')[0] ?? kind;
  return Object.hasOwn(AREAS, family)
    ? (AREAS[family] ?? COPY.event.areaOther)
    : COPY.event.areaOther;
}

/**
 * An event kind in plain words: `goal.attempt.started` reads `Goal attempt started`. A plugin's kind
 * reads as its own name, without the plugin or a pin: `reports:digest-ready` reads `Digest ready`.
 */
export function eventWords(kind: string): string {
  const words = (pluginEventOf(kind)?.name ?? kind)
    .split(/[.\-_]/)
    .filter((word) => word !== '')
    .map((word) => (Object.hasOwn(PLAIN_WORDS, word) ? (PLAIN_WORDS[word] ?? word) : word));
  const sentence = words.join(' ');
  return sentence === '' ? kind : `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/**
 * One event the picker offers: the clause that names it, its area, and its raw kind only when
 * another event reads the same (R10-23: an event kind is not a visible word where its words name it).
 */
export type EventChoice = {
  readonly value: string;
  readonly label: string;
  /** The raw kind, drawn small and monospaced beside the label, present only when the label is shared. */
  readonly code?: string;
  /** The catalog subjects the event can narrow a hook by, or that it applies to the whole system. */
  readonly meta: string;
  /** Why the action cannot listen to this event, or empty when it can. */
  readonly description: string;
  readonly group: string;
  readonly disabled: boolean;
};

/** Compact words for the catalog scopes that appear at a Hook Event option's trailing edge. */
function eventScopeMeta(scopes: readonly HookScopeKind[]): string {
  if (scopes.length === 0) return COPY.event.scopeMeta.systemWide;
  const words = COPY.onlyFor;
  const labels: Readonly<Record<HookScopeKind, string>> = {
    agent: words.anyAgent,
    workflow: words.anyWorkflow,
    schedule: words.anySchedule,
  };
  return scopes
    .map((scope, index) => (index === 0 ? labels[scope] : labels[scope].replace('Any ', '')))
    .join(COPY.event.scopeMeta.separator);
}

/** Why `action` may not listen to an event, or `undefined` when it may. */
export function eventRefusal(
  action: HookActionType | 'plugin',
  event: Pick<HookEventKind, 'kind' | 'origin'>,
): string | undefined {
  if (action === 'notify' && event.kind === NOTIFICATION_CREATED) return COPY.event.notifyLoop;
  if (action === 'start-workflow' && event.origin === 'unattributed') {
    return COPY.event.workflowLoop;
  }
  return undefined;
}

/** The plugin that declares `event`, or `undefined` for a kind the Bureau itself publishes. */
function declaringPlugin(event: Pick<HookEventKind, 'kind' | 'source'>): string | undefined {
  return event.source ?? pluginEventOf(event.kind)?.plugin;
}

/**
 * Every event kind as a choice, grouped by area, with the ones `action` cannot listen to disabled.
 * The Bureau's areas come first, as they always have; then each plugin that declares kinds is one
 * group under its title (`titleOf`, its name in words when the page has no title for it), the
 * groups in title order (COR-2226, rows R1 and R2). A plugin's kind is named by its own words, its
 * raw kind beside them, and its plugin only in the group's heading.
 */
export function eventChoices(
  kinds: readonly HookEventKind[],
  action: HookActionType | 'plugin',
  titleOf: (plugin: string) => string = pluginWords,
): EventChoice[] {
  const core = kinds.filter((event) => declaringPlugin(event) === undefined);
  const ambiguous = kindsReadingAlike(core.map((event) => event.kind));
  const coreChoices = core
    .map((event) => {
      const refusal = eventRefusal(action, event);
      return {
        value: event.kind,
        label: eventOptionLabel(event.kind),
        ...(ambiguous.has(event.kind) ? { code: event.kind } : {}),
        meta: eventScopeMeta(event.scopes),
        description: refusal ?? '',
        group: eventArea(event.kind),
        disabled: refusal !== undefined,
      };
    })
    .toSorted((left, right) => left.group.localeCompare(right.group));
  const pluginChoices = kinds
    .flatMap((event): EventChoice[] => {
      const plugin = declaringPlugin(event);
      if (plugin === undefined) return [];
      const refusal = eventRefusal(action, event);
      return [
        {
          value: event.kind,
          label: eventWords(event.kind),
          code: event.kind,
          meta: eventScopeMeta(event.scopes),
          description: refusal ?? '',
          group: titleOf(plugin),
          disabled: refusal !== undefined,
        },
      ];
    })
    .toSorted((left, right) => left.group.localeCompare(right.group));
  return [...coreChoices, ...pluginChoices];
}

/**
 * Whether an event matches what was typed: its words, the raw kind, the area and what the
 * Bureau says the event means, so a person can search by any of them. `meanings` holds the last.
 */
export function eventMatches(
  choice: { readonly value: string; readonly label: string; readonly group?: string | undefined },
  query: string,
  meanings: ReadonlyMap<string, string>,
): boolean {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return true;
  const haystack = [
    choice.label,
    eventWords(choice.value),
    choice.value,
    choice.group ?? '',
    meanings.get(choice.value) ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * A plugin's kind as a sentence or a list names it (COR-2226, row R10): its plugin's title, then
 * its words, `Weekly reports: digest ready`, never its words alone and never its pin; `undefined`
 * for a Bureau kind.
 */
function pluginEventClause(kind: string, titleOf: PluginTitleOf): string | undefined {
  const plugin = pluginEventOf(kind);
  if (plugin === undefined) return undefined;
  const words = eventWords(kind);
  return `${titleOf(plugin.plugin)}: ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

/** The events of a hook as a phrase: one name, two joined by `or`, or the first and how many more. */
export function eventPhrase(
  events: readonly string[],
  titleOf: PluginTitleOf = pluginWords,
): string {
  const names = events.map((kind) => pluginEventClause(kind, titleOf) ?? eventWords(kind));
  const [first, second] = names;
  if (first === undefined) return HOOKS_COPY.sentence.noEvent;
  if (second === undefined) return first;
  if (names.length === 2) return `${first} ${HOOKS_COPY.sentence.or} ${second}`;
  return `${first} ${HOOKS_COPY.sentence.or} ${HOOKS_COPY.sentence.more(names.length - 1)}`;
}

/** What a hook does, as the end of its sentence. */
export function actionPhrase(action: Hook['action'] | DraftAction): string {
  const words = HOOKS_COPY.sentence;
  switch (action.type) {
    case 'webhook':
      return action.url === '' ? words.webhookUnset : words.webhook(action.url);
    case 'start-workflow':
      return action.workflowId === ''
        ? words.startWorkflowUnset
        : words.startWorkflow(action.workflowId);
    case 'notify':
      return words.notify;
    case 'plugin':
      // The plugin and its action in words, never as identifiers (COR-2181, row R10-23).
      return words.plugin(humanizeName(action.plugin), humanizeName(action.kind));
  }
}

/** The part of an action the sentence reads, for a hook not yet written. */
export type DraftAction =
  | { readonly type: 'webhook'; readonly url: string }
  | { readonly type: 'start-workflow'; readonly workflowId: string }
  | { readonly type: 'notify' }
  | { readonly type: 'plugin'; readonly plugin: string; readonly kind: string };

/** Whether `kind` is one this page knows. A home on a newer release can hold another. */
export function isScopeKind(kind: string): kind is HookScopeKind {
  return (HOOK_SCOPE_KINDS as readonly string[]).includes(kind);
}

/** What a hook's scope adds to its sentence, after the events. */
function scopePhrase(scope: HookScope): string {
  const words = HOOKS_COPY.sentence;
  return isScopeKind(scope.kind) ? words[scope.kind](scope.id) : words.other(scope.kind, scope.id);
}

/**
 * A hook as a sentence: `When Review requested, send a signed message to https://example.com`, with
 * what it is limited to after the events: `When Review requested for the agent scout, notify me`.
 */
export function hookSentence(
  hook: {
    readonly events: readonly string[];
    readonly action: Hook['action'] | DraftAction;
    readonly scope?: HookScope | null | undefined;
  },
  titleOf: PluginTitleOf = pluginWords,
): string {
  const scope =
    hook.scope === null || hook.scope === undefined ? '' : ` ${scopePhrase(hook.scope)}`;
  return `${HOOKS_COPY.sentence.when} ${eventPhrase(hook.events, titleOf)}${scope}, ${actionPhrase(hook.action)}`;
}

/** A hook's Only for cell: what it is limited to, or that it runs for everything. */
export function onlyForWords(scope: HookScope | null): string {
  const words = HOOKS_COPY.onlyFor;
  if (scope === null) return words.everything;
  return isScopeKind(scope.kind) ? words[scope.kind](scope.id) : words.other(scope.kind, scope.id);
}

/** The page of the subject a scope names, or `undefined` for a kind this page does not know. */
export function scopePath(scope: HookScope): string | undefined {
  switch (scope.kind) {
    case 'agent':
      return agentPath(scope.id);
    case 'workflow':
      return workflowDetailPath(scope.id);
    case 'schedule':
      return scheduleDetailPath(scope.id);
    default:
      return undefined;
  }
}

/**
 * What Only for can offer for `events`: the kinds of subject every one of them can be told by, which
 * is what the Bureau accepts. Nothing for no events, and nothing for an event the catalog does not
 * describe.
 */
export function scopeKindsFor(
  events: readonly string[],
  kinds: readonly Pick<HookEventKind, 'kind' | 'scopes'>[],
): HookScopeKind[] {
  if (events.length === 0) return [];
  return HOOK_SCOPE_KINDS.filter((scope) =>
    events.every((event) =>
      kinds.find((candidate) => candidate.kind === event)?.scopes.includes(scope),
    ),
  );
}

/** The word a delivery's status reads as, in the one vocabulary of the records pages. */
export function deliveryWord(status: HookDelivery['status']): StatusWord {
  switch (status) {
    case 'delivered':
      return 'Done';
    case 'pending':
      return 'Running';
    case 'aborted':
      return 'Canceled';
    case 'exhausted':
    case 'failed':
    case 'failed-secret':
      return 'Failed';
  }
}

/** Whether a delivery ended without reaching its end, so the hook it belongs to is failing. */
export function deliveryFailed(delivery: Pick<HookDelivery, 'status'> | null): boolean {
  return delivery !== null && deliveryWord(delivery.status) === 'Failed';
}

/** What a delivery came to, in a line: the answer, or why there was none. */
export function deliveryLine(delivery: HookDelivery | HookDeliverySummary): string {
  const copy = HOOKS_COPY.attempt;
  if (delivery.status === 'failed-secret') return copy.secretMissing;
  const last = 'attempts' in delivery ? delivery.attempts.at(-1) : delivery.lastAttempt;
  if (delivery.status === 'aborted') return copy.aborted;
  if (last === undefined || last === null) return copy.notStarted;
  const detail = last.error === null ? '' : `: ${last.error}`;
  switch (last.outcome) {
    case 'sending':
      return copy.sending;
    case 'response':
      return last.status === null ? copy.noAnswer : copy.answered(last.status);
    case 'network-error':
      return `${copy.noAnswer}${detail}`;
    case 'refused':
      return `${copy.refused}${detail}`;
    case 'interrupted':
      return copy.interrupted;
    case 'completed':
      return copy.completed;
    case 'rejected':
    case 'error':
      return `${copy.failed}${detail}`;
  }
}

/** The hooks with a failing last delivery first, then the rest in the order given. */
export function failingFirst<T>(items: readonly T[], failing: (item: T) => boolean): T[] {
  return [...items.filter(failing), ...items.filter((item) => !failing(item))];
}

/** Whether a hook matches the words typed into the search: its sentence, name, or action's address. */
export function hookMatches(
  hook: Hook,
  query: string,
  titleOf: PluginTitleOf = pluginWords,
): boolean {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return true;
  const haystack = [
    hookSentence(hook, titleOf),
    hookRowSentence(hook, 'path', titleOf),
    hook.name ?? '',
    ...hook.events,
  ]
    .join(' ')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * An event kind as the clause a list row's sentence opens with: `schedule.missed` reads `a schedule
 * misses a run`. A plugin's kind names its plugin by its title: `reports:digest-ready@1.0.0` reads
 * `Weekly reports: digest ready` (COR-2226, row R10).
 */
export function eventClause(kind: string, titleOf: PluginTitleOf = pluginWords): string {
  const plugin = pluginEventClause(kind, titleOf);
  if (plugin !== undefined) return plugin;
  const clauses = HOOKS_COPY.row.events;
  return Object.hasOwn(clauses, kind) ? (clauses[kind] ?? eventWords(kind)) : eventWords(kind);
}

/**
 * An event kind as a name for an option: the clause with its first letter raised, `A run fails`. A
 * plugin's kind is its own words alone (`Digest ready`): where it is offered, its plugin heads it.
 */
export function eventOptionLabel(kind: string): string {
  if (pluginEventOf(kind) !== undefined) return eventWords(kind);
  const clause = eventClause(kind);
  return `${clause.charAt(0).toUpperCase()}${clause.slice(1)}`;
}

/**
 * An event kind as it is named where no group heads it (a list of chosen or missing events, a line
 * that joins them, the list's event filter): a Bureau kind as an option is named, and a plugin's
 * kind as a sentence names it, its plugin's title first, `Weekly reports: digest ready`. So two
 * plugins' kinds of one name never read the same (COR-2226, row R3), and a comma only ever falls
 * between two events (R10's shape). `titleOf` gives a plugin's title; its name in words when the
 * page has none.
 */
export function eventChosenLabel(kind: string, titleOf: PluginTitleOf = pluginWords): string {
  return pluginEventClause(kind, titleOf) ?? eventOptionLabel(kind);
}

/**
 * Events named in one line, a comma between two (the locked When row, the Check line). The first
 * reads as {@link eventChosenLabel} does; after it a Bureau event's name is lower-cased, so the
 * line reads as one list ("Weekly reports: digest ready, a review is waiting", N6), and a plugin's
 * kind keeps its title's capital, since the title is a name.
 */
export function eventsChosenLine(
  events: readonly string[],
  titleOf: PluginTitleOf = pluginWords,
): string {
  return events
    .map((kind, index) => {
      const label = eventChosenLabel(kind, titleOf);
      if (index === 0 || pluginEventOf(kind) !== undefined) return label;
      return `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
    })
    .join(', ');
}

/** Why a plugin kind a hook lists is missing (COR-2226, row R5): the one cause line. */
export function missingEventCause(problem: {
  readonly kind: string;
  readonly loadedVersion: string | null;
}): string {
  const copy = COPY.event.missing;
  if (problem.loadedVersion === null) return copy.notLoaded;
  const pinned = pluginEventOf(problem.kind)?.version;
  return pinned === undefined ? copy.notPinned : copy.otherVersion(pinned, problem.loadedVersion);
}

/** The plugin kinds a hook lists that are missing, from the problems the Bureau lists for it. */
export function missingEventsOf(
  problems: readonly ListedHook['problems'][number][] | undefined,
): { readonly kind: string; readonly loadedVersion: string | null }[] {
  return (problems ?? []).flatMap((problem) =>
    problem.code === 'event-missing'
      ? [{ kind: problem.kind, loadedVersion: problem.loadedVersion }]
      : [],
  );
}

/**
 * The kinds among `kinds` whose words another kind in the list shares, so only these show their raw
 * kind beside the words (R10-23): `trigger.started` and `trigger-started` both read "Trigger started".
 * A pinned entry is read as its kind, and the kinds come back without their pins. `labelOf` names
 * each; a chosen list passes {@link eventChosenLabel}.
 */
export function kindsReadingAlike(
  kinds: readonly string[],
  labelOf: (kind: string) => string = eventOptionLabel,
): ReadonlySet<string> {
  const byLabel = new Map<string, Set<string>>();
  for (const kind of kinds.map(eventKindOf)) {
    const label = labelOf(kind);
    const alike = byLabel.get(label) ?? new Set<string>();
    alike.add(kind);
    byLabel.set(label, alike);
  }
  return new Set(
    [...byLabel.values()].filter((alike) => alike.size > 1).flatMap((alike) => [...alike]),
  );
}

/** The events of a hook as a clause: one, two joined by `or`, or the first and how many more. */
export function eventClauses(
  events: readonly string[],
  titleOf: PluginTitleOf = pluginWords,
): string {
  const clauses = events.map((kind) => eventClause(kind, titleOf));
  const [first, second] = clauses;
  if (first === undefined) return HOOKS_COPY.sentence.noEvent;
  if (second === undefined) return first;
  if (clauses.length === 2) return `${first} ${HOOKS_COPY.sentence.or} ${second}`;
  return `${first} ${HOOKS_COPY.sentence.or} ${HOOKS_COPY.sentence.more(clauses.length - 1)}`;
}

/** The host of a web address, which is what a row says a webhook goes to; the whole text when it is not an address. */
export function webhookHost(url: string): string {
  try {
    const host = new URL(url).host;
    return host === '' ? url : host;
  } catch {
    return url;
  }
}

/**
 * The address a webhook row can show safely: its destination and query keys identify where it goes,
 * while query values stay in the editor and the row tooltip. A malformed address stays visible so
 * the person can correct it.
 */
function webhookRowAddress(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.host === '') return url;
    const query = [...parsed.searchParams.keys()];
    const suffix = query.length === 0 ? '' : `?${query.map((key) => `${key}=…`).join('&')}`;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${suffix}`;
  } catch {
    return url;
  }
}

/** The part of a hook a list row's sentence reads. */
type RowHook = {
  readonly events: readonly string[];
  readonly action: Hook['action'];
  readonly scope?: HookScope | null | undefined;
};

/** What a subject is called where a row says it: an identifier in words (`tool-runner` reads `Tool runner`). */
function subjectName(id: string): string {
  return agentLabel(id, undefined);
}

/**
 * How much of a webhook's address a row says: all of it (the tooltip), its path with the query
 * values redacted (a wide row), or its host alone (a phone, where a path breaks over two lines).
 */
export type RowAddress = 'full' | 'path' | 'host';

/** What a row's action says. */
function rowActionPhrase(action: Hook['action'], address: RowAddress): string {
  const row = HOOKS_COPY.row;
  switch (action.type) {
    case 'webhook':
      return row.webhook(
        address === 'full'
          ? action.url
          : address === 'host'
            ? webhookHost(action.url)
            : webhookRowAddress(action.url),
      );
    case 'start-workflow':
      return row.startWorkflow(subjectName(action.workflowId));
    case 'notify':
      return HOOKS_COPY.sentence.notify;
    case 'plugin':
      return HOOKS_COPY.sentence.plugin(humanizeName(action.plugin), humanizeName(action.kind));
  }
}

/**
 * A hook as the sentence on line two of its list row: `When a run fails, send a webhook to
 * https://events.pagerduty.com/v2/enqueue?token=…`. A hook limited to a workflow reads it inside the sentence (`When a run
 * finishes in Triage inbox, notify me`). `address` says how much of a webhook's address it names.
 */
export function hookRowSentence(
  hook: RowHook,
  address: RowAddress = 'path',
  titleOf: PluginTitleOf = pluginWords,
): string {
  const workflow =
    hook.scope?.kind === 'workflow'
      ? ` ${HOOKS_COPY.row.inWorkflow(subjectName(hook.scope.id))}`
      : '';
  return `${HOOKS_COPY.sentence.when} ${eventClauses(hook.events, titleOf)}${workflow}, ${rowActionPhrase(hook.action, address)}`;
}

/** The two texts of a hook's list row: the bold title on line one and the muted line two. */
export type HookRowText = {
  readonly title: string;
  /** Line two; empty when a hook with no name has said all of it in its title. */
  readonly line: string;
};

/**
 * What line two says of an enabled hook's newest delivery: when the next try is while it is being
 * retried, or how many tries it made before it gave up (with no next time). Line one's status word
 * says the state itself (Retrying, Gave up), so line two never repeats it. Nothing otherwise.
 */
function deliveryStanding(
  hook: Pick<ListedHook, 'enabled' | 'lastDelivery'>,
  now: number,
): string[] {
  const last = hook.lastDelivery;
  if (!hook.enabled || last === null) return [];
  if (last.status === 'exhausted') {
    const tries = last.lastAttempt?.number;
    return tries === undefined ? [] : [HOOKS_COPY.row.gaveUp(tries)];
  }
  if (hookStatusWord(hook) === 'Retrying' && last.nextAttemptAt !== null) {
    return [HOOKS_COPY.row.retrying(nextTryWords(last.nextAttemptAt, now))];
  }
  return [];
}

/**
 * What a hook's list row says. The title is the hook's name, or its sentence when it has none. Line
 * two is the sentence (unless the title is it), then what else the hook is limited to, then, for a
 * hook that is off, when it last delivered, which line one does not say. The parts are joined by
 * commas. `address` says how much of a webhook's address the row names.
 */
export function hookRowText(
  hook: Pick<ListedHook, 'name' | 'events' | 'action' | 'scope' | 'enabled' | 'lastDelivery'> & {
    readonly problems?: ListedHook['problems'];
  },
  now: number,
  address: RowAddress = 'path',
  titleOf: PluginTitleOf = pluginWords,
): HookRowText {
  const sentence = hookRowSentence(hook, address, titleOf);
  // A plugin kind that is missing is said on line two, and nowhere on line one (row R6). It leads
  // the line, so a line the row cuts at two lines never cuts it on a phone.
  const causes = [...new Set(missingEventsOf(hook.problems).map(missingEventCause))];
  // Then how the newest delivery stands, when a person has something to wait for or act on.
  const delivery = deliveryStanding(hook, now);
  const leading = causes.length + delivery.length > 0;
  const lead = leading ? `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}` : sentence;
  const parts = [...causes, ...delivery, ...(hook.name === null ? [] : [lead])];
  if (hook.scope !== null && hook.scope.kind !== 'workflow') {
    parts.push(HOOKS_COPY.row.onlyFor(subjectName(hook.scope.id)));
  }
  if (!hook.enabled && hook.lastDelivery !== null) {
    parts.push(HOOKS_COPY.row.lastDelivery(activityTime(hook.lastDelivery.updatedAt, now)));
  }
  const line = parts.join(', ');
  // With no sentence to lead it, the line starts with its own first word.
  return {
    title: hook.name ?? sentence,
    line: hook.name === null ? `${line.charAt(0).toUpperCase()}${line.slice(1)}` : line,
  };
}

/**
 * What a read of the list that failed says: a server error names the status it answered with ("The
 * server answered with an error (500)"), a read that got no answer says so, and anything else is
 * said plainly. Each ends by saying nothing the person did caused it.
 */
export function hookListFailure(error: unknown): string {
  const copy = HOOKS_COPY.list.loadFailed;
  if (isNetworkFailure(error)) return copy.noAnswer;
  if (error instanceof HttpClientError) return copy.answered(error.status);
  return copy.unknown;
}

/** What a hook's row says in the status column, or `undefined` when it has had no delivery. */
export function hookStatusWord(
  hook: Pick<ListedHook, 'enabled' | 'lastDelivery'>,
): StatusDotWord | undefined {
  if (!hook.enabled) return 'Off';
  const last = hook.lastDelivery;
  if (last === null) return undefined;
  switch (last.status) {
    case 'delivered':
      return 'Delivered';
    case 'pending':
      if (last.lastAttempt === null) return 'Waiting';
      return last.lastAttempt.outcome === 'sending' ? 'Running' : 'Retrying';
    case 'exhausted':
      return 'Gave up';
    case 'aborted':
      return 'Canceled';
    case 'failed':
    case 'failed-secret':
      return 'Failed';
  }
}

/** The time at the end of line one: the last delivery's, and nothing for a hook that is off, whose line two says it. */
export function hookTime(
  hook: Pick<ListedHook, 'enabled' | 'lastDelivery'>,
  now: number,
): string | undefined {
  if (!hook.enabled || hook.lastDelivery === null) return undefined;
  return activityTime(hook.lastDelivery.updatedAt, now);
}

/**
 * Whether a hook is failing and on: its last delivery ended without reaching its end, so it comes
 * first in the list. A hook that is off is not failing, whatever its last delivery did.
 */
export function hookFailing(hook: Pick<ListedHook, 'enabled' | 'lastDelivery'>): boolean {
  return hook.enabled && deliveryFailed(hook.lastDelivery);
}
