import { AGENT_PAGE_COPY, AGENTS_COPY } from '~/src/application/copy/agents.ts';
import type { AgentDetail } from '~/src/lib/agent-definitions.ts';
import type { AgentSummary, ChatContext } from '~/src/lib/bureau-client.ts';
import { viewerTimeZone } from '~/src/lib/format/clock.ts';
import { formatBytes } from '~/src/lib/format/index.ts';

/** The path that opens a new chat with `agent`. */
export function newChatPath(agent: string): string {
  return `/chats/new?agent=${encodeURIComponent(agent)}`;
}

/** What the chats an agent has had say of its use: how many, and when the latest was last active. */
export type AgentChatUsage = {
  readonly count: number;
  readonly lastChatAt: number | null;
  /** How many of the chats wait on the person: the Bureau's `awaiting-input` activity. */
  readonly waiting: number;
  /** How many of the chats have a run going now: the Bureau's `running` activity. */
  readonly running: number;
};

/**
 * The chat count and last-chat time of each agent, from the sessions the Bureau lists. Both are the
 * Bureau's own figures grouped by the agent each session names: a count is the sessions, and the
 * last-chat time is the latest `updatedAt` among them (a session that is still being talked in
 * counts as used now). `waiting` counts the sessions that wait on the person, and `running` the
 * ones with a run going. A session read twice counts once. An agent with no session has no entry.
 */
export function chatUsageByAgent(
  contexts: readonly Pick<ChatContext, 'id' | 'agentName' | 'updatedAt' | 'activity'>[],
): ReadonlyMap<string, AgentChatUsage> {
  const usage = new Map<string, AgentChatUsage>();
  // The Bureau pages by offset, and a list that shifts while it is read gives the next page a
  // session the last one already gave: a session is one chat, so it counts once.
  const counted = new Set<string>();
  for (const context of contexts) {
    if (counted.has(context.id)) continue;
    counted.add(context.id);
    const updated = Date.parse(context.updatedAt);
    const known = usage.get(context.agentName);
    const latest = Number.isNaN(updated) ? null : updated;
    usage.set(context.agentName, {
      count: (known?.count ?? 0) + 1,
      waiting: (known?.waiting ?? 0) + (context.activity === 'awaiting-input' ? 1 : 0),
      running: (known?.running ?? 0) + (context.activity === 'running' ? 1 : 0),
      lastChatAt:
        latest === null
          ? (known?.lastChatAt ?? null)
          : Math.max(latest, known?.lastChatAt ?? latest),
    });
  }
  return usage;
}

/** The words for how many chats an agent has had, whatever the usage says (none when it has no entry). */
export function chatCountText(usage: AgentChatUsage | undefined): string {
  return usage === undefined ? AGENTS_COPY.noChats : AGENTS_COPY.chatCount(usage.count);
}

/** The status line under an agent's description: its words, and the tone of the dot beside them. */
export type AgentStatusLine = {
  /** How many chats the person started, as a fact of its own after the word. */
  readonly chats?: number;
} & (
  | {
      /** The dot's tone. */
      readonly tone: 'warning' | 'info' | 'neutral';
      /** The word beside the dot ("Waiting on you"). */
      readonly text: string;
    }
  | {
      /** A line with no dot. */
      readonly tone: null;
      /** "No chats yet"; absent when the line is the count alone. */
      readonly text?: string;
    }
);

/**
 * The status line under an agent's description (board PageAgent, rows 38b, 39c and 39o): what its
 * chats are doing, in the tone of the dot beside it, then how many the person started. A chat that waits
 * on the person comes first, then one that is running. An agent a disabled plugin ships is
 * unavailable whatever its chats are doing. An agent with no chats says so alone, and one whose
 * chats are all at rest has only its count, with no dot. `undefined` while the chats are not
 * `known`. `othersStarted` says a goal or a schedule started a chat with it, so an agent the person
 * has started none with is not said to have no chats at all.
 */
export function agentStatusLine(
  usage: AgentChatUsage | undefined,
  options: {
    readonly known: boolean;
    readonly unavailable: boolean;
    readonly othersStarted?: boolean;
  },
): AgentStatusLine | undefined {
  const words = AGENT_PAGE_COPY.header;
  const count = usage?.count ?? 0;
  if (options.unavailable) {
    return {
      tone: 'neutral',
      text: words.unavailable,
      ...(options.known ? { chats: count } : {}),
    };
  }
  if (!options.known) return undefined;
  if (usage === undefined || count === 0) {
    return options.othersStarted === true
      ? { tone: null, chats: 0 }
      : { tone: null, text: words.noChats };
  }
  if (usage.waiting > 0) return { tone: 'warning', text: words.waiting, chats: count };
  if (usage.running > 0) return { tone: 'info', text: words.running, chats: count };
  return { tone: null, chats: count };
}

/**
 * How many tools an agent may call, for its Access tab's count: the tools its file names, the tools
 * an agent defined in code states for itself, or else the tools its listing names. `undefined`
 * when none of them says, which is never shown as none.
 */
export function allowedToolCount(
  detail: Pick<AgentDetail, 'definition' | 'codeDefinition'> | undefined,
  listed: readonly string[] | undefined,
): number | undefined {
  const tools = detail?.definition?.tools ?? detail?.codeDefinition?.tools ?? listed;
  return tools?.length;
}

/**
 * A tab's count as the tab bar shows it after the tab's name: the number, with a plus when only the
 * first pages have been read, or `undefined` while it is not known. Zero is shown, because an empty
 * tab is a fact the person reads before opening it (board PageAgent, row 39o).
 */
export function tabCountText(count: number | undefined, more = false): string | undefined {
  if (count === undefined) return undefined;
  return `${String(count)}${more ? '+' : ''}`;
}

/** The short form of an agent file's hash that names its version, as the revision history shows it. */
export function shortVersion(hash: string): string {
  return hash.slice(0, 8);
}

/**
 * The line over an agent's instructions: "Version 4, saved Oct 29 by you", from the newest saved
 * version (board PageAgent, row 38i). `savedBy` is `null` for a version made by editing the file
 * by hand, which has no person to name. `undefined` when the version or its time cannot be read.
 */
export function versionLine(
  version: { readonly revision: number; readonly savedAt: string; readonly savedBy: string | null },
  zone: string = viewerTimeZone(),
): string | undefined {
  const saved = Date.parse(version.savedAt);
  if (Number.isNaN(saved)) return undefined;
  const day = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(saved);
  return AGENT_PAGE_COPY.instructions.version(version.revision, day, version.savedBy !== null);
}

/** A file's fingerprint, as the Bureau's `hash` writes it: a long hexadecimal string, no version a person reads. */
const FILE_FINGERPRINT = /^[0-9a-f]{64}$/u;

/**
 * The line on a copy whose source has changed since it was copied (COR-2234), or `undefined` when
 * nothing is said: the file is not a copy, is invalid, its source is not loaded (the Bureau answers
 * no current version), or the version the copy recorded is the version the source is at now. The
 * Bureau computes the source's version now; this compares the two strings and derives nothing
 * else. `versions` is `null` where a version is a file's fingerprint, which a person cannot read, so
 * the line says only that the source changed. The source is named as the agent list names it, or by
 * its identifier when the list does not hold it or names it as the copy is named (`copyName`), which
 * would read as the copy pointing at itself.
 */
export function copiedFromNotice(
  detail: Pick<AgentDetail, 'definition' | 'fromNow'> | undefined,
  agents: readonly Pick<AgentSummary, 'name' | 'displayName'>[] | undefined,
  copyName?: string,
):
  | {
      readonly agent: string;
      readonly name: string;
      readonly versions: { readonly copied: string; readonly now: string } | null;
    }
  | undefined {
  const from = detail?.definition?.from;
  const now = detail?.fromNow;
  if (from === null || from === undefined || now === null || now === undefined) return undefined;
  if (from.version === now) return undefined;
  const readable = !FILE_FINGERPRINT.test(from.version) && !FILE_FINGERPRINT.test(now);
  const sourceName = agents?.find((entry) => entry.name === from.agent)?.displayName;
  return {
    agent: from.agent,
    name: sourceName === undefined || sourceName === copyName ? from.agent : sourceName,
    versions: readable ? { copied: from.version, now } : null,
  };
}

/**
 * A reference document's size as its row says it: "4 KB", "1.5 KB" or "210 B", or `undefined` when
 * the Bureau did not say. A whole number of units drops its decimal ("4.0 KB" is "4 KB").
 */
export function referenceSizeText(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  return formatBytes(bytes).replace(/\.0(?=\s)/u, '');
}
