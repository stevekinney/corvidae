/**
 * Who answers a run's approvals, and for how long each one waits: `BureauOptions.approvalAuthority`.
 *
 * An approval is a tool call that asks before it runs, or what a child run asks a person to allow.
 * A question an agent puts with `requestHumanInput` is neither. Without the option a run's owner of
 * record answers both, and nothing here is asked.
 *
 * With it, {@link createApprovalGate} is the one place that says whether a principal may answer an
 * approval. It decides from the verified principal, its credential's method included, and never from
 * an owner string: a directory may give a key and a person one owner.
 *
 * @module approval-authority
 */
import type { Principal } from '@lostgradient/backchannel';
import type { AnyToolbox, ToolboxExecuteOptions, ToolCallInput } from 'armorer';

import type {
  BureauReviews,
  PendingReview,
  ResolveReviewInput,
  ReviewStatus,
} from './bureau-types/reviews';
import { CHILD_APPROVAL_ID_PREFIX } from './child-approvals';
import { recordedStarter, type RunStarter } from './run-starter';
import { withToolboxLayer } from './toolbox-additions';

/** The run {@link ApprovalAuthority} is asked about. */
export interface ApprovalRun {
  /** The run's owner of record. */
  readonly owner: string;
  /** The run's id. */
  readonly runId: string;
  /** The agent the run is of, when the Bureau knows it. */
  readonly agentName: string | undefined;
  /**
   * How the run began ({@link RunStarter}); `undefined` for one a person began. A run whose record
   * does not say reads `api-key` when its owner is an API key's own.
   */
  readonly startedBy: RunStarter | undefined;
  /**
   * Present when the approval asked about is decided or closed already. Whoever may answer reads
   * what became of it, and there is nothing left to close, so an authority that answers `'closed'`
   * for a waiting one can still name who that is.
   */
  readonly decided?: true;
}

/** What a decided approval's own record says of its run, which outlives the run's. */
type RecordedRun = Omit<ApprovalRun, 'runId' | 'decided'>;

/** Who may answer a run's approvals, and how long each one waits. */
export interface ApprovalAnswerers {
  /** Whether this verified principal may answer. Never asked about an API key, which may not. */
  mayAnswer(principal: Principal): boolean | Promise<boolean>;
  /** How long a tool approval waits, in milliseconds. Omitted, as long as the agent's toolbox says. */
  readonly lifetimeMilliseconds?: number | undefined;
  /** The owner whose notifications say that an approval waits. Omitted, none is written. */
  readonly notifiedOwner?: string | undefined;
}

/**
 * Says who answers a run's approvals. `undefined` leaves them to the run's owner, for the usual
 * time; `'closed'` means nobody may, so the task is canceled when an answer is tried. It is asked at
 * each read and each decision, so its answer is never held. A rejection refuses.
 */
export type ApprovalAuthority = (
  run: ApprovalRun,
) => Promise<ApprovalAnswerers | 'closed' | undefined>;

/** The prefix of a tool approval review's id: `approval:<runId>:<callId>`. */
const TOOL_APPROVAL_ID_PREFIX = 'approval:';

/** Whether a review id names an approval, a tool call's or a child run's, and not a question. */
export function isApprovalId(reviewId: string): boolean {
  return (
    reviewId.startsWith(TOOL_APPROVAL_ID_PREFIX) || reviewId.startsWith(CHILD_APPROVAL_ID_PREFIX)
  );
}

/** Whether a review is an approval, a tool call's or a child run's, and not a question. */
export function isApproval(review: Pick<PendingReview, 'kind' | 'id'>): boolean {
  return review.kind === 'tool-approval' || isApprovalId(review.id);
}

/** The longest lifetime taken: a signed expiry past it is not a date. */
const MAXIMUM_LIFETIME_MILLISECONDS = 8.64e15;

/**
 * Gives each approval a run's tools ask for the lifetime `read` answers when the call pauses. A
 * layer over the run's toolbox, so it holds whatever kind of agent built it, and holds a call that
 * asks again once it is approved: `resumeApproval` runs the call through the toolbox's `execute`.
 */
export function withApprovalLifetime(
  toolbox: AnyToolbox,
  read: () => Promise<number | undefined>,
): AnyToolbox {
  return withToolboxLayer(toolbox, (inner) => {
    const execute = ((input: ToolCallInput | ToolCallInput[], options?: ToolboxExecuteOptions) => {
      const timed: ToolboxExecuteOptions = { ...options, approvalLifetimeMilliseconds: read };
      return Array.isArray(input) ? inner.execute(input, timed) : inner.execute(input, timed);
    }) as AnyToolbox['execute'];
    return new Proxy(inner, {
      get(target, property, receiver) {
        return property === 'execute'
          ? execute
          : (Reflect.get(target, property, receiver) as unknown);
      },
    });
  });
}

/** What {@link createApprovalGate} reads and does through the Bureau around it. */
interface ApprovalGateDependencies {
  readonly authority: ApprovalAuthority;
  /** The run as its records describe it; rejects when they cannot be read. */
  readonly runOf: (runId: string) => Promise<ApprovalRun>;
  /** Closes the run's waiting approvals and cancels its task. Does nothing when none waits. */
  readonly closeRun: (runId: string) => Promise<void>;
  /** The error a refusal is thrown as: that of a review that does not exist. */
  readonly notFound: (reviewId: string) => Error;
  /** Told of an authority that could not be asked, and of a task that could not be closed. */
  readonly report: (message: string, error: unknown) => void;
}

/** What {@link ApprovalGate.access} answers. */
export type ApprovalAccess = 'accepted' | 'refused' | 'closed' | 'owner';

/** Decides who reads and answers approvals. */
export interface ApprovalGate {
  /**
   * What `principal` may do with an approval of `runId`: `accepted` by the authority, `owner` when
   * the run's own owner decides, `refused`, or `closed` when nobody may answer it. It changes nothing.
   * `recorded` is what a decided approval's own record says of the run, which outlives the run's.
   */
  access(
    runId: string,
    principal: Principal | undefined,
    recorded?: RecordedRun,
  ): Promise<ApprovalAccess>;
  /** Refuses a decision its principal may not make, before anything of it is claimed or written. */
  assertMayDecide(
    input: Pick<ResolveReviewInput, 'id' | 'reviewer'>,
    review: { readonly runId: string; readonly status: ReviewStatus } | undefined,
  ): Promise<void>;
  /** How long an approval `runId` asks for waits, or `undefined` for the toolbox's own time. */
  lifetimeOf(runId: string): Promise<number | undefined>;
  /**
   * Whose notifications say that an approval of `runId` waits: `owner` is `undefined` for nobody's.
   * The whole answer is `undefined` when the run's own owner decides, who is then the one told.
   */
  notifiedOf(runId: string): Promise<{ readonly owner: string | undefined } | undefined>;
}

/** What a host over a Bureau with an {@link ApprovalAuthority} asks of it. */
export interface BureauApprovals extends ApprovalGate {
  /** Whether an API key began the run. */
  isKeyRun(runId: string): Promise<boolean>;
  /** Closes the run's waiting approvals and cancels its task. Answers whether any waited. */
  close(runId: string): Promise<boolean>;
  /**
   * Closes every waiting approval nobody may answer and cancels its task: those the authority says
   * are `'closed'`, and those of a run an API key began whose task is already canceled. A host calls
   * it when it starts, and when what its authority reads has changed; Bureau calls it in each
   * maintenance pass, for a change another process on the same storage made. Rejects, once every run
   * has been tried, when one could not be closed.
   */
  closeUnanswerable(): Promise<void>;
}

/** What {@link governReviews} reads and does through the Bureau around it. */
export interface GovernedReviewsDependencies extends Omit<
  ApprovalGateDependencies,
  'authority' | 'closeRun'
> {
  /** {@link BureauApprovals.close}. */
  readonly closeRun: (runId: string) => Promise<boolean>;
  readonly isKeyRun: (runId: string) => Promise<boolean>;
  /** Whether the run's task was canceled. */
  readonly isCanceled: (runId: string) => Promise<boolean>;
  /** Calls `listener` for each review a run asks for, once it is listed, and tracks its work. */
  readonly whenRequested: (
    listener: (review: { readonly reviewId: string; readonly runId: string }) => Promise<void>,
  ) => void;
}

/**
 * Puts `authority` in front of `reviews`, and answers what a host asks of the two together. Without
 * an authority the reviews are as they were, and there is nothing to ask.
 */
export function governReviews(
  authority: ApprovalAuthority | undefined,
  reviews: BureauReviews,
  dependencies: GovernedReviewsDependencies,
): { readonly reviews: BureauReviews; readonly approvals: BureauApprovals | undefined } {
  if (authority === undefined) return { reviews, approvals: undefined };
  const { closeRun, isCanceled, isKeyRun } = dependencies;
  const gate = createApprovalGate({
    ...dependencies,
    authority,
    closeRun: async (runId) => void (await closeRun(runId)),
  });
  const approvals: BureauApprovals = {
    ...gate,
    isKeyRun,
    close: closeRun,
    async closeUnanswerable() {
      const pending = await reviews.listPending();
      const waiting = new Set(pending.filter(isApproval).map(({ runId }) => runId));
      const failures: unknown[] = [];
      for (const runId of waiting) {
        try {
          if (
            (await gate.access(runId, undefined)) === 'closed' ||
            ((await isKeyRun(runId)) && (await isCanceled(runId)))
          ) {
            await closeRun(runId);
          }
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, 'Some waiting approvals could not be closed');
      }
    },
  };
  // A run already at work when its approvals became unanswerable can ask for one afterward.
  dependencies.whenRequested(async ({ reviewId, runId }) => {
    if (!isApprovalId(reviewId)) return;
    try {
      if ((await gate.access(runId, undefined)) === 'closed') await closeRun(runId);
    } catch (error) {
      dependencies.report(`The waiting approvals of run "${runId}" could not be closed`, error);
    }
  });
  return { reviews: gateReviews(reviews, gate, isKeyRun), approvals };
}

/**
 * What a run asks for a tool approval's lifetime, as an option of the runtime. A Bureau without an
 * authority gives none, so its toolboxes are used as they are.
 */
export function approvalLifetimeOption(
  authority: ApprovalAuthority | undefined,
  approvals: () => Pick<ApprovalGate, 'lifetimeOf'> | undefined,
): { readonly approvalLifetimeOfRun?: (runId: string) => Promise<number | undefined> } {
  if (authority === undefined) return {};
  return { approvalLifetimeOfRun: async (runId) => approvals()?.lifetimeOf(runId) };
}

/** The run an approval's id names, for one whose review is gone. */
function runIdOfApproval(reviewId: string): string | undefined {
  const [, runId] = reviewId.split(':');
  return runId === undefined || runId === '' ? undefined : runId;
}

/** Builds the gate over `dependencies.authority`. */
function createApprovalGate(dependencies: ApprovalGateDependencies): ApprovalGate {
  const { authority, runOf, closeRun, notFound, report } = dependencies;

  /** What the authority says of `runId`;`refused` when it cannot be asked. */
  async function answerFor(
    runId: string,
    recorded?: RecordedRun,
  ): Promise<ApprovalAnswerers | 'closed' | 'refused' | undefined> {
    try {
      return await authority(
        recorded === undefined
          ? await runOf(runId)
          : {
              ...recorded,
              runId,
              startedBy: recordedStarter(recorded.startedBy, recorded.owner),
              decided: true,
            },
      );
    } catch (error) {
      report(`Who answers the approvals of run "${runId}" could not be read`, error);
      return 'refused';
    }
  }

  async function access(
    runId: string,
    principal: Principal | undefined,
    recorded?: RecordedRun,
  ): Promise<ApprovalAccess> {
    const answer = await answerFor(runId, recorded);
    if (answer === 'closed' || answer === 'refused') return answer;
    if (
      principal === undefined ||
      principal.method === 'unauthenticated' ||
      principal.method === 'api-key'
    ) {
      return 'refused';
    }
    if (answer === undefined) return 'owner';
    try {
      return (await answer.mayAnswer(principal)) ? 'accepted' : 'refused';
    } catch (error) {
      report(`Whether a caller answers the approvals of run "${runId}" could not be read`, error);
      return 'refused';
    }
  }

  return {
    access,
    async assertMayDecide(input, review) {
      const runId = review?.runId ?? runIdOfApproval(input.id);
      if (runId === undefined) throw notFound(input.id);
      const allowed = await access(runId, input.reviewer);
      if (allowed === 'accepted' || allowed === 'owner') return;
      // A decision that already landed stands: only a call still waiting is closed.
      if (allowed === 'closed' && (review === undefined || review.status === 'pending')) {
        try {
          await closeRun(runId);
        } catch (error) {
          report(`The waiting approvals of run "${runId}" could not be closed`, error);
        }
      }
      throw notFound(input.id);
    },
    async lifetimeOf(runId) {
      const answer = await answerFor(runId);
      if (typeof answer !== 'object') return undefined;
      const lifetime = answer.lifetimeMilliseconds;
      if (lifetime === undefined) return undefined;
      if (!(lifetime > 0 && lifetime <= MAXIMUM_LIFETIME_MILLISECONDS)) {
        report(
          `The lifetime given for the approvals of run "${runId}" is not a positive number of milliseconds`,
          lifetime,
        );
        return undefined;
      }
      return lifetime;
    },
    async notifiedOf(runId) {
      const answer = await answerFor(runId);
      if (answer === undefined) return undefined;
      return { owner: typeof answer === 'object' ? answer.notifiedOwner : undefined };
    },
  };
}

/**
 * Puts `gate` in front of `reviews.resolve`, outside everything that routes a decision, so every
 * caller meets it. A question passes as it is. `forgetsGrants` says whether a run keeps no
 * remembered approval: a decision there that asks to remember is made without it.
 */
function gateReviews(
  reviews: BureauReviews,
  gate: ApprovalGate,
  forgetsGrants: (runId: string) => Promise<boolean>,
): BureauReviews {
  return {
    ...reviews,
    async resolve(requested) {
      // The caller owns the input: it is read once, before the first await.
      const input = { ...requested };
      if (!isApprovalId(input.id)) return reviews.resolve(input);
      const review = await reviews.get(input.id);
      await gate.assertMayDecide(input, review);
      if (input.remember === true && review !== undefined && (await forgetsGrants(review.runId))) {
        const { remember: _ignored, ...once } = input;
        return reviews.resolve(once);
      }
      return reviews.resolve(input);
    },
  };
}
