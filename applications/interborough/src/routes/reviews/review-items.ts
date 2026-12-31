/**
 * What `/reviews` lists: the merged list of `bureau.reviews.list`, which holds the Bureau's tool
 * approvals and questions and the engine's workflow reviews together. An item is one of them with a
 * key that is unique across the sources, for selection and keyed rendering. The server orders the
 * list (waiting: the longest first; decided: the latest decision first), and this keeps its order,
 * except that the waiting reviews a remote caller or an API key is behind come after the others.
 */
import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
import type { BureauHumanWait, ListedReview } from '~/src/lib/bureau-reviews.ts';
import { spellUnseen } from '~/src/lib/plain-text.ts';
import { approvalQuestion, declaredSummary } from '~/src/lib/tool-text.ts';

/**
 * How long a review that is no longer waiting stays in the list, its place saying so, before it
 * leaves and that is announced (COR-2426, row 26h: "after a moment").
 */
export const NO_LONGER_WAITING_LINGER_MILLISECONDS = 3_000;

/** One review of the inbox, with the key the list selects it by. */
export interface InboxItem {
  /** Unique across both sources: a Bureau review and an engine review may share an identifier. */
  readonly key: string;
  readonly review: ListedReview;
}

/** The key an item is selected by, and the address names it by. */
export function inboxKey(review: Pick<ListedReview, 'source' | 'id'>): string {
  return `${review.source}:${review.id}`;
}

/** Reviews with the review named by `key` open. */
export function reviewPath(key: string): string {
  return `/reviews?review=${encodeURIComponent(key)}`;
}

function toItem(review: ListedReview): InboxItem {
  return { key: inboxKey(review), review };
}

/**
 * Who else is behind a review, which the Bureau says with `caller`: a remote caller, whose run it
 * is, or an API key, whose text is in the chat its run belongs to. `undefined` for a person's alone.
 */
export function outsideAskerOf(
  review: ListedReview,
): keyof typeof REVIEWS_COPY.outside | undefined {
  if (review.caller === undefined) return undefined;
  return review.kind !== 'engine-review' && review.caller.chat === true ? 'chat' : 'remoteAgent';
}

/** The name the remote caller behind a review gave itself, or `undefined` when it gave none. */
export function callerNameOf(review: ListedReview): string | undefined {
  return review.kind === 'engine-review' ? undefined : review.caller?.name;
}

/** What a review's row says of who else is behind it, in Reviews and on Home, with the caller's name. */
export function outsideFactOf(review: ListedReview): string | undefined {
  const asker = outsideAskerOf(review);
  if (asker === undefined) return undefined;
  const name = callerNameOf(review);
  return name === undefined
    ? REVIEWS_COPY.outside[asker].fact
    : REVIEWS_COPY.outside.remoteAgent.namedFact.join(name);
}

/** When a waiting approval stops being answerable, in epoch milliseconds; `undefined` for no limit. */
export function deadlineOf(review: ListedReview): number | undefined {
  if (review.status !== 'pending' || review.kind !== 'tool-approval') return undefined;
  const { action } = review.approval;
  if (action.type !== 'approval' || action.expiresAt === undefined) return undefined;
  const at = Date.parse(action.expiresAt);
  return Number.isNaN(at) ? undefined : at;
}

/** Whether a review still waits at `now`: it is pending, and its time, when it has one, is not up. */
export function stillWaits(review: ListedReview, now: number): boolean {
  const deadline = deadlineOf(review);
  return review.status === 'pending' && (deadline === undefined || deadline > now);
}

/** `items` with those that have an {@link outsideAskerOf} after the others, each half in the order given. */
export function ownFirst(items: readonly InboxItem[]): InboxItem[] {
  return [
    ...items.filter(({ review }) => outsideAskerOf(review) === undefined),
    ...items.filter(({ review }) => outsideAskerOf(review) !== undefined),
  ];
}

/** The reviews still waiting, each once, {@link ownFirst} and otherwise in the order the list gave them. */
export function waitingItems(reviews: readonly ListedReview[]): InboxItem[] {
  const seen = new Set<string>();
  const items: InboxItem[] = [];
  for (const review of reviews) {
    if (review.status !== 'pending') continue;
    const item = toItem(review);
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    items.push(item);
  }
  return ownFirst(items);
}

/**
 * The reviews a person decided, in the order given, as items. The pages are joined first
 * (`lib/combine-pages.ts`), so a review that two pages both held is listed once.
 */
export function doneItems(reviews: readonly ListedReview[]): InboxItem[] {
  return reviews.filter((review) => review.status !== 'pending').map(toItem);
}

/** The item after the one at `key`, or the one before it when it is last, or `null` when it is alone. */
export function neighbourKey(items: readonly InboxItem[], key: string): string | null {
  const index = items.findIndex((item) => item.key === key);
  if (index === -1) return null;
  return items[index + 1]?.key ?? items[index - 1]?.key ?? null;
}

type CodexFileChange = Pick<NonNullable<BureauHumanWait['child']>, 'changes' | 'fileCount'>;

const filesOf = ({ changes, fileCount }: CodexFileChange): number =>
  fileCount ?? changes?.length ?? 0;

/**
 * What Codex asks to do to files, in the words its question and a chat's step share: the file when
 * it is one, else how many. A move of one file also says where it goes.
 */
export function fileChangeWords(change: CodexFileChange): {
  readonly verb: 'move' | 'change';
  readonly target: string;
  readonly movePath?: string;
} {
  const count = filesOf(change);
  if (count !== 1) return { verb: 'change', target: count === 0 ? 'files' : `${count} files` };
  const file = change.changes?.[0];
  if (file === undefined) return { verb: 'change', target: 'a file' };
  const target = spellUnseen(file.path);
  return file.movePath === undefined
    ? { verb: 'change', target }
    : { verb: 'move', target, movePath: spellUnseen(file.movePath) };
}

/**
 * The words before the agent's folder that say where the files of a change are. The folder reads as
 * their place only when every file is known to be inside it.
 */
export function fileChangePlace(
  change: CodexFileChange & Pick<NonNullable<BureauHumanWait['child']>, 'insideFolder'>,
): string {
  const count = filesOf(change);
  const files = count === 0 ? 'files' : count === 1 ? '1 file' : `${count} files`;
  return `It wants to change ${files}${change.insideFolder === true ? ' in' : ', possibly outside'}`;
}

/** The step of a chat in which Codex asked: "Asked to move notes.txt". */
export function fileChangeStep(change: CodexFileChange): string {
  const { verb, target } = fileChangeWords(change);
  return `Asked to ${verb} ${target}`;
}

/**
 * What a review asks, as one sentence: the approval's question, the question's prompt, and for a
 * workflow's review its draft's own title when it has one (row 25o), else its type of review. The
 * list row and the pane's heading both read it, so they say the same.
 */
export function reviewTitle(review: ListedReview): string {
  if (review.kind === 'tool-approval') {
    return approvalQuestion({
      toolName: review.approval.toolName,
      arguments: review.approval.arguments,
      summary: declaredSummary(review.approval.action.message, review.approval.reason),
    });
  }
  if (review.kind === 'human-wait') {
    if (review.child?.protocol === 'codex') {
      if (review.child.action === 'command') return `Run ${review.child.command ?? 'a command'}?`;
      const { verb, target, movePath } = fileChangeWords(review.child);
      const { cwd, insideFolder } = review.child;
      const place =
        movePath !== undefined
          ? ` to ${movePath}`
          : filesOf(review.child) > 1 && insideFolder === true && cwd !== undefined
            ? ` in ${spellUnseen(cwd)}`
            : '';
      return `${verb === 'move' ? 'Move' : 'Change'} ${target}${place}?`;
    }
    return review.prompt ?? REVIEWS_COPY.questionFallback;
  }
  return draftTitle(review.artifact) ?? review.reviewType;
}

/** The `title` a workflow's draft gives itself, trimmed, or `undefined` when it gives none. */
export function draftTitle(artifact: unknown): string | undefined {
  if (typeof artifact !== 'object' || artifact === null || Array.isArray(artifact)) {
    return undefined;
  }
  const title: unknown = Reflect.get(artifact, 'title');
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined;
}

/**
 * A row's second line (rows 25x, 07c): what kind of review it is, the agent that asked by its
 * display name (`agentName`, already worded by the page), and, for an approval of a call that
 * cannot be undone (the action's actual irreversible fact), that it cannot be.
 */
export function reviewLineTwo(
  review: ListedReview,
  agentName: string | undefined,
): { readonly kind: string; readonly from?: string; readonly risk?: string } {
  const irreversible =
    review.status === 'pending' &&
    review.kind === 'tool-approval' &&
    review.approval.action.type === 'approval' &&
    review.approval.action.irreversible === true;
  return {
    kind: reviewKindLabel(review),
    ...(review.kind === 'human-wait' && review.child?.protocol === 'codex'
      ? { from: 'Codex' }
      : agentName === undefined
        ? {}
        : { from: REVIEWS_COPY.fromAgent(agentName) }),
    // Only a review still waiting says so: a decided one has nothing left to undo (row 25x).
    ...(irreversible ? { risk: REVIEWS_COPY.cantBeUndone } : {}),
  };
}

/** The label of what kind of review it is. */
export function reviewKindLabel(review: ListedReview): string {
  if (review.kind === 'tool-approval') {
    return review.caller?.earlierDecision === undefined
      ? REVIEWS_COPY.toolApproval
      : REVIEWS_COPY.newRequest;
  }
  if (review.kind === 'human-wait') {
    if (review.child?.protocol === 'codex') {
      return review.child.action === 'command' ? 'Command approval' : 'File change approval';
    }
    return REVIEWS_COPY.humanWait;
  }
  return REVIEWS_COPY.workflowReview;
}

const ENGINE_DECISION_LABELS: Readonly<Record<'approved' | 'rejected' | 'needs-changes', string>> =
  {
    approved: REVIEWS_COPY.decided.approved,
    rejected: REVIEWS_COPY.decided.rejected,
    'needs-changes': REVIEWS_COPY.decided.needsChanges,
  };

/** What became of a review that is no longer waiting, in a word: Approved, Denied, Answered. */
export function resolutionLabel(review: ListedReview): string {
  if (review.kind === 'engine-review') {
    const decision = review.resolution?.decision;
    return decision === undefined ? REVIEWS_COPY.decided.closed : ENGINE_DECISION_LABELS[decision];
  }
  if (review.status === 'pending') return REVIEWS_COPY.decided.waiting;
  if (review.kind === 'human-wait' && review.child?.protocol !== 'codex') {
    return review.status === 'approved'
      ? REVIEWS_COPY.decided.answered
      : REVIEWS_COPY.decided.closed;
  }
  switch (review.status) {
    case 'approved':
      return REVIEWS_COPY.decided.approved;
    case 'denied':
      return REVIEWS_COPY.decided.denied;
    case 'rejected':
      return REVIEWS_COPY.decided.rejected;
    case 'expired':
      return REVIEWS_COPY.decided.expired;
    case 'canceled':
      return REVIEWS_COPY.decided.canceled;
    default:
      return REVIEWS_COPY.decided.closed;
  }
}

/**
 * The tone of the dot a decided review's word carries. Only an approval is a success: an answer, a
 * send-back and a denial are neutral, because a decision is not a failure.
 */
export function resolutionTone(review: ListedReview): 'success' | 'neutral' {
  return resolutionLabel(review) === REVIEWS_COPY.decided.approved ? 'success' : 'neutral';
}

/**
 * Who decided a review, as a person says it: "you" when it was the caller, or the Interborough's one
 * local principal (`anonymous:local`), and otherwise the name the workspace's directory gives. One
 * it has no name for is said by what it is, never by its identifier.
 */
export function decidedByName(
  resolution: { readonly decidedBy: string; readonly decidedByName?: string | undefined },
  viewer: string | undefined,
): string {
  const { decidedBy, decidedByName: name } = resolution;
  if (decidedBy === viewer || decidedBy.startsWith('anonymous:')) return REVIEWS_COPY.you;
  if (name !== undefined) return name;
  if (decidedBy.startsWith('api-key:')) return REVIEWS_COPY.decider.apiKey;
  if (decidedBy.startsWith('system:')) return REVIEWS_COPY.decider.interborough;
  return REVIEWS_COPY.decider.unnamed;
}

/**
 * A decided review's word, with "by you" after it when `viewer` (the caller's principal) is the one
 * who decided it. A review the Bureau closed itself keeps its plain word.
 */
export function resolutionWord(review: ListedReview, viewer: string | undefined): string {
  const word = resolutionLabel(review);
  const decidedBy = review.resolution?.decidedBy;
  const { closed, expired, canceled } = REVIEWS_COPY.decided;
  const closedByBureau = word === closed || word === expired || word === canceled;
  if (viewer === undefined || decidedBy !== viewer || closedByBureau) {
    return word;
  }
  return REVIEWS_COPY.decidedByYou(word);
}
