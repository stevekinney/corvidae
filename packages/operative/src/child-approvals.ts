/**
 * The port a child run that is not an Operative agent uses to put an approval to a person. A tool
 * that hands work to another agent runtime (Codex, for one) cannot park its own run on the question
 * that runtime asks, so it opens a review through this port and waits for the answer. Bureau
 * implements it as `bureau.childApprovals`; it lives here, beside {@link PeerCallJournal}, so the
 * tool imports no Bureau.
 */

/** What the child asks to do: a command, or a change to files. */
export type ChildApprovalAction = 'command' | 'file-change';

/** The native session permission offered alongside an ordinary one-time approval. */
export type ChildApprovalRememberScope =
  { readonly kind: 'command'; readonly program: string } | { readonly kind: 'file-change' };

/** What a person is asked to decide, and which child asks. */
export interface ChildApprovalRequest {
  /** The run whose tool call started the child. The review belongs to it and to its owner. */
  readonly parentRunId: string;
  /** The child's own run id, as its registry entry names it. */
  readonly childRunId: string;
  /** The child's own id for the request (the JSON-RPC request id, as text). */
  readonly requestId: string;
  /** The protocol the child speaks, for a reader: `codex`. */
  readonly protocol: string;
  /** The kind of operation that requires approval. */
  readonly action: ChildApprovalAction;
  /** The command the child asks to run, when it names one. */
  readonly command?: string | undefined;
  /** The directory the command runs in, when the child names one. */
  readonly cwd?: string | undefined;
  /**
   * Files described by the native action before it asked for approval. `movePath` is where a file
   * moves to, when the change moves it; `kind` says that a file is new or goes away; the `diff` may
   * be cut.
   */
  readonly changes?:
    | readonly {
        readonly path: string;
        readonly diff: string;
        readonly movePath?: string | undefined;
        readonly kind?: 'add' | 'delete' | undefined;
      }[]
    | undefined;
  /** Total files described by the approval before the preview is bounded. */
  readonly fileCount?: number | undefined;
  /**
   * Whether every file the change touches is inside `cwd` once links are followed. Left out when
   * that isn't known, so a reader never names `cwd` as the place of the files without it.
   */
  readonly insideFolder?: true | undefined;
  /**
   * Whether the host asks about this each time because it changes a folder the host keeps its own
   * files in, or is a command that can. `unknown` when it asks because nobody can tell.
   */
  readonly hostFolder?: true | 'unknown' | undefined;
  /** A folder the child also asks to write to from now on, when it asks for one. */
  readonly grantRoot?: string | undefined;
  /** Why the child asks, in its own words, when it says. */
  readonly reason?: string | undefined;
  /** If present, an explicit approval can also remember this permission in the native session. */
  readonly rememberScope?: ChildApprovalRememberScope | undefined;
  /** The question shown to the person. */
  readonly prompt: string;
  /** When the external runtime first parked this request. */
  readonly requestedAt?: number | undefined;
  /** Aborting it closes the review: the child no longer waits for an answer. */
  readonly signal: AbortSignal;
  /** The remote request stays pending when the local host disconnects. */
  readonly detaching?: AbortSignal | undefined;
}

/**
 * How a request ended: a person approved it (`approve`), a person denied or rejected it (`deny`), or
 * it was closed unanswered because the child no longer waits (`closed`).
 */
export type ChildApprovalOutcome = 'approve' | 'deny' | 'closed';

/** The operator's decision and the reason for a denial, when supplied. */
export type ChildApprovalDecision =
  | ({ readonly outcome: 'approve'; readonly remember?: true } & ChildApprovalReceipt)
  | { readonly outcome: 'closed' }
  | ({ readonly outcome: 'deny'; readonly reason?: string } & ChildApprovalReceipt);

interface ChildApprovalReceipt {
  readonly decisionSurface?: 'chat' | 'reviews';
  readonly decidedAt?: number;
}

/**
 * Where a child run's approval becomes a review. `request` resolves once the review is decided or
 * closed, and never resolves while a person has yet to answer a review that is still open.
 */
export interface ChildApprovalGate {
  /** Opens a review and waits for its outcome. */
  request(input: ChildApprovalRequest): Promise<ChildApprovalOutcome>;
  /** Opens a review and returns the decision with its receipt when supported. */
  requestDecision?(input: ChildApprovalRequest): Promise<ChildApprovalDecision>;
  /**
   * Whether an answer a person gave for the rest of a chat counts for run `runId` now, and may be
   * offered to it. Ask before each use: words an API key adds can change it while the run goes on. A
   * gate without it leaves every remembered answer in force.
   */
  mayRemember?(runId: string): Promise<boolean>;
}
