/** The words `/reviews` uses outside its states. */
export const REVIEWS_COPY = {
  heading: 'Reviews',
  description: 'Approvals, questions and workflow reviews waiting on you.',
  /** The accessible name of the segments that say which reviews are listed; narrow, they read "Status: Waiting 2". */
  tabsLabel: 'Reviews by state',
  /** What the segments choose, and the prefix of the narrow form's select: "Status: Waiting 2". */
  statusLabel: 'Status',
  /** The segments of the list: the words ahead of their counts. */
  tabs: { waiting: 'Waiting', done: 'Done' },
  /** The accessible name of each list. */
  listLabel: { waiting: 'Waiting on you', done: 'Decided' },
  detailLabel: 'Review',
  /** Said at the head of the list: the keys that move through it. */
  keysHint: 'J and K move between reviews.',
  /** The bands the Done list is grouped under, before the day's date. */
  day: { today: 'Today', yesterday: 'Yesterday' },
  /** The two bands of the Waiting list, drawn only when it holds both. */
  asker: { own: 'From your work', outside: 'From remote agents and API keys' },
  /**
   * What a review says of who else is behind it: a remote caller, whose run it is, or an API key,
   * whose text is in the chat the run belongs to.
   */
  outside: {
    remoteAgent: {
      /** On a row's second line, in Reviews and on Home, for a caller that gave no name. */
      fact: 'For a remote agent',
      /** The same for one that did: what stands before its name and after it. */
      namedFact: ['For remote agent “', '”'],
      /** Over an open approval's heading, in place of `toolApproval`. */
      toolApproval: 'Tool approval for a remote agent',
      /** In the source line and the bell's second line, after the agent. */
      source: 'for a remote agent',
      /** In the source line, around the name the caller gave itself, worded as Settings › A2A does. */
      namedSource: ['for remote agent “', '”'],
    },
    chat: {
      fact: 'Includes text from an API key',
      toolApproval: 'Tool approval that includes text from an API key',
      /** In the source line, after the chat. */
      source: 'with text from an API key',
    },
  },
  /**
   * Where the note on an approval of a remote agent's task goes, under its field and after the note
   * of a denial. The agent continues with the decision and isn't given the note, which it could
   * repeat to the caller.
   */
  taskNote: {
    field: 'Saved for you, not the agent. It continues either way.',
    denied: 'The agent wasn’t given this note.',
  },
  /** The same two places, on an approval of any other run a remote caller began. */
  remoteAgentNote: 'Saved with your decision.',
  /**
   * On an approval whose task asked for the same call and had it decided: it is a request of its
   * own. The time is the decision's, as a sentence says it: "today at 10:44 AM".
   */
  askedAgain: (word: 'approved' | 'denied', time: string): string =>
    `This is a new request. The same call was ${word} ${time}.`,
  /** On a row, in place of its age, with less than an hour left. */
  expiresIn: (left: string): string => `Expires in ${left}`,
  /** The small line over an open question's and an open workflow review's heading (an approval's is `toolApproval`). */
  questionEyebrow: 'Question from an agent',
  workflowEyebrow: 'Review requested by a workflow',
  /** Said under an approval's heading, ahead of the tool it wants to run. */
  wantsToRun: 'It wants to run',
  /** The disclosure of what an agent said when it asked (row 25f): "Request human input said …". */
  saidHeading: (agent: string): string => `What ${agent} said`,
  said: (agent: string, text: string): string => `${agent} said “${text}”`,
  /** On a row's second line, for an approval of a call that cannot be undone (rows 25x, 07c). */
  cantBeUndone: 'can’t be undone',
  /** The placeholder of the note field on an approval. */
  notePlaceholder: 'Add a note',
  /** Said in place of a review that left the queue while it was open. */
  noLongerWaiting: {
    message:
      'No longer waiting. It was answered or canceled, or it expired, so you don’t need to do anything.',
    /** In place of `message` once the Bureau says that it expired: "3:33 AM UTC". */
    expired: (time: string): string => `It expired at ${time}, so you don’t need to do anything.`,
    next: 'Next review',
  },
  /** What a decision that may not have landed says to do. */
  decisionUnconfirmed:
    'The decision could not be confirmed. Refresh the review before trying again.',
  /** Who decided a review, when it is not the viewer and the workspace's directory has no name. */
  decider: {
    apiKey: 'an API key',
    interborough: 'Interborough',
    unnamed: 'someone else',
  },
  /** The words a decision is announced with, politely, once it has landed. */
  announced: {
    approved: 'Approved',
    denied: 'Denied',
    answered: 'Answered',
    sentBack: 'Sent back',
    gone: 'No longer waiting',
  },
  /** One announcement: what happened, then the review it happened to ("Approved: Refund order 4471"). */
  announce: (word: string, title: string): string => (title === '' ? word : `${word}: ${title}`),
  /** A decided review's word when the viewer decided it ("Approved by you"). */
  decidedByYou: (word: string): string => `${word} by you`,
  /** What a workflow review's decision bar says. */
  workflow: {
    approve: 'Approve',
    sendBack: 'Send back',
    notePlaceholder: 'Say what to change if you send it back',
    noteDescription:
      'Saved with your decision. If you send it back, the workflow reads it as what to change.',
    footer: 'The workflow continues as soon as you answer.',
    /** The name of the docked bar that holds Send back and Approve. */
    decisionLabel: 'Decision',
    draftLabel: 'Draft',
    copyDraft: 'Copy the draft',
    draftCopied: 'Draft copied',
  },
  /** The status of the list while it is read. */
  loading: 'Loading reviews',
  /** What a person sees under the heading of a list that holds more than a page. */
  loadMore: 'Load more',
  workflowReview: 'Workflow review',
  /** The label for a review that asks to approve a tool call. */
  toolApproval: 'Tool approval',
  /** The label for a tool approval whose task had the same call decided. */
  newRequest: 'New request',
  /** The label for a review that asks a question. */
  humanWait: 'Question',
  openChat: 'Open chat',
  unknownAgent: 'An agent',
  untitledChat: 'Untitled chat',
  questionFallback: 'It is waiting for your answer.',
  waiting: (count: number): string => `${String(count)} waiting on you`,
  approve: 'Approve',
  deny: 'Deny',
  reject: 'Reject',
  reasonLabel: 'Reason (required to reject)',
  reasonDescription: 'Sent with the decision. A rejection cannot be sent without one.',
  answerLabel: 'Your answer',
  /** Said once in the footer of an open question: what the agent does with the answer. */
  answerHint: 'The agent continues as soon as you answer.',
  /** The footer button that commits a structured answer (a form), which picking a value does not send. */
  sendAnswer: 'Send answer',
  /** The optional note saved with any decision; on a denial the agent reads it. */
  noteLabel: 'Note',
  /** Said under the note field: where the note goes. */
  noteDescription: 'Saved with your decision. If you deny, the agent reads it as the reason.',
  toolLabel: 'Tool',
  argumentsLabel: 'Arguments',
  reasonFact: 'Reason',
  messageFact: 'Message',
  riskFact: 'Risk',
  requestedFact: 'Requested',
  agentFact: 'Agent',
  noReviewSelected: 'No review selected',
  chooseReview: 'Choose a review from the list.',
  allCaughtUp: 'Nothing waiting on you',
  nothingWaiting: 'When an agent asks for approval or has a question, it shows up here.',
  /** The quiet recovery link from an empty Waiting list to the already-read Done list. */
  pastDecisions: 'See past decisions',
  nothingDecided: 'Nothing decided yet',
  nothingDecidedDescription: 'Reviews you approve, deny or answer are listed here.',
  /** The source line under a question: who asked, where, and since when. */
  source: {
    askedBy: 'Asked by',
    in: 'in',
    /** After the agent, for a chat the viewer can't open, whose title they are not told. */
    inAChat: 'in a chat',
    /** Before how long it has waited, as a duration: "waiting 4 min" (rows 25f, 26o). */
    waiting: 'waiting',
    askedAt: 'asked',
    /** The workflow that asked, by its name (row 25o): "the Release notes workflow". */
    workflowNamed: (name: string): string => `the ${name} workflow`,
    /** The step of that workflow that asked: "step Collect merged changes". */
    step: (step: string): string => `step ${step}`,
    thisRun: 'this run',
    unknownWorkflow: 'a workflow',
  },
  /** The ways a review left the queue, in a word. */
  decided: {
    waiting: 'Waiting',
    approved: 'Approved',
    denied: 'Denied',
    rejected: 'Rejected',
    needsChanges: 'Changes requested',
    answered: 'Answered',
    expired: 'Expired',
    canceled: 'Canceled',
    closed: 'Closed',
  },
  approvalClosed: {
    revoked: 'This approval was revoked.',
    superseded: 'A newer request replaced this approval.',
    /** An expired approval whose effect was a refund says plainly that no money moved (row 25s). */
    expiredRefund: 'Nothing was refunded.',
  },
  /** The placeholder of a question's answer field (row 25g). */
  ownAnswerPlaceholder: 'Choose an answer above, or type your own…',
  /** Between what became of a review and who did it. */
  by: 'by',
  /** After a review's kind in its list row: "Tool approval from Tool runner". */
  fromAgent: (agent: string): string => `from ${agent}`,
  /** Who decided a review the caller decided, in place of their principal's identifier. */
  you: 'you',
  reasonIs: 'Reason',
  artifactLabel: 'What the workflow asks you to review',
  answerRecorded: 'The answer was sent to the agent.',
  allowForChat: 'Allow for the rest of this chat',
  /** Why Codex asks about something it could else be allowed for the rest of a chat. */
  hostFolder: (known: true | 'unknown'): string =>
    known === true
      ? 'This can change Interborough’s own files, so you’re asked every time.'
      : 'Interborough can’t tell whether this changes its own files, so you’re asked every time.',
  notRemembered: {
    title: 'Approved, but not remembered',
    message: 'The tool will ask again in this chat.',
  },
  /** Said in the chat when the approval went through but the grant will not stop the next ask. */
  notLoosened: {
    title: 'Approved, but it will ask again',
    message: (toolName: string): string =>
      `The permission was saved, but this agent will still ask before using ${toolName} again.`,
  },
  /** Said under a question that is picked from choices: the number keys. */
  pickHint: (count: number): string =>
    count === 1
      ? 'Press 1 to pick the choice.'
      : count === 2
        ? 'Press 1 or 2 to pick a choice.'
        : `Press 1 to ${String(count)} to pick a choice.`,
  noInput: 'This call was given no input.',
  /** What the open approval would run, and what it was given. */
  inputLabel: 'Input',
  /** The shortcuts the `?` map lists for this page. */
  shortcutGroup: 'Reviews',
  approveShortcut: 'Approve the open review',
  denyShortcut: 'Deny the open review',
  pickShortcut: (position: number): string => `Pick choice ${String(position)}`,
  decisionFailed: 'The decision was not recorded',
  approvalFailed: {
    approve: 'Couldn’t approve',
    deny: 'Couldn’t deny',
  },
  /**
   * The Bureau's answer when a decision took effect and only its write into the conversation
   * failed (`APPROVAL_OUTCOME_NOT_WRITTEN`). It is not a lost race, so it does not say the decision
   * was not recorded.
   */
  outcomeNotWritten: {
    title: 'The decision took effect',
    message:
      'The tool ran or was refused as you decided, but its outcome could not be written into the conversation. The chat may show the approval as pending until it is reloaded. Do not decide it again.',
  },
  /**
   * The Bureau's answer when the approval was gated again after the row showed it
   * (`REVIEW_ROUND_CHANGED`): it keeps its id, so the decision would have answered a request the
   * person never read, and nothing was decided.
   */
  roundChanged: {
    title: 'This review changed while you read it',
    message: 'it was not decided. Read it again before deciding.',
  },
  answerFailed: 'The answer was not sent',
  superseded:
    'The approval was gated again, so the tool did not run. A replacement approval is waiting.',
} as const;
