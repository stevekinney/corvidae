/**
 * What the Workers page says (COR-2018, rows 78g to 79i, 78q to 78u, 79a to 79e): the list pane,
 * the open worker's header and notice, the tasks on its queue, and the two confirmations. The
 * words are the agreed design's, so a change here is a change to the design.
 */

/** "1 task", "2 tasks". */
function tasks(count: number): string {
  return `${String(count)} ${count === 1 ? 'task' : 'tasks'}`;
}

/**
 * What stays on the queue when its worker is forgotten: "The 12 waiting tasks and the 2 that failed
 * for good stay on the reports queue and continue when a reports worker connects."
 */
function forgetHeldLine(queue: string, waiting: number, failed: number): string {
  if (waiting === 0 && failed === 0) return `Nothing is waiting on the ${queue} queue.`;
  const subjects = [
    ...(waiting > 0 ? [`the ${String(waiting)} waiting ${waiting === 1 ? 'task' : 'tasks'}`] : []),
    ...(failed > 0 ? [`the ${String(failed)} that failed for good`] : []),
  ];
  const plural = subjects.length > 1 || waiting + failed > 1;
  const subject = subjects.join(' and ');
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} ${plural ? 'stay' : 'stays'} on the ${queue} queue and ${plural ? 'continue' : 'continues'} when a ${queue} worker connects.`;
}

export const WORKER_COPY = {
  list: {
    title: 'Workers',
    detailLabel: 'Worker',
    filterLabel: 'Filter workers',
    filterPlaceholder: 'Filter workers',
    emptyTitle: 'No workers connected',
    emptyDescription: 'Connect a remote worker to this queue to see it here.',
    noMatchTitle: (filter: string): string => `No workers match “${filter}”`,
    noMatchDescription: 'Workers are matched by name and queue.',
    clearFilter: 'Clear filter',
    /** Line two of a row, by how the worker stands. */
    meta: {
      running: (running: number): string => `${String(running)} running`,
      disconnected: (queue: string): string => `${queue} queue`,
      draining: (running: number): string => `Finishing ${tasks(running)}, then stops`,
      stopped: (finished: number): string => `Drained, finished its ${tasks(finished)}`,
    },
    /** What the empty detail pane says while no worker is open. */
    closedTitle: 'Worker closed',
    closedDescription:
      'The server does not list this worker. It may have been removed or never connected here.',
    backToList: 'Back to all workers',
  },
  /**
   * The page while it has no worker to list (rows 78c to 78e, 78x to 78z): empty because work runs
   * inside Interborough, being read, or not read.
   */
  states: {
    regionLabel: 'Workers',
    /** The line under the heading while the workers are read; the design's text, with its ellipsis. */
    loadingLine: 'Loading workers…',
    /** Cinder's loading rule: a read that finishes inside it never flashes a placeholder. */
    loadingDelayMilliseconds: 300,
    /** How long a read runs before the placeholders say it is taking longer than usual. */
    stillLoadingMilliseconds: 10_000,
    empty: {
      title: 'No workers connected',
      description:
        "Work runs inside Interborough. Connect a worker to run it elsewhere. You can also pair one on Interborough's computer and name it in an agent's file.",
      /**
       * While "Paired Workers" is below, where a Worker may well read "Connected" (COR-3273). That
       * section says when a paired Worker gets work, so this doesn't (COR-3670).
       */
      abovePaired: {
        title: 'No other workers connected',
        description: 'Work runs inside Interborough or on a paired Worker.',
      },
      howToConnect: 'How to connect a worker',
      /** The guide that says how: Weft's remote workers guide, in the public repository. */
      guideAddress:
        'https://github.com/stevekinney/corvidae/blob/main/packages/weft/documentation/guides/remote-workers.md',
    },
    failed: {
      title: 'Couldn’t load workers',
      /** A server error: the status it answered with, then what is and is not at fault. */
      answered: (status: number): string =>
        `The server answered with an error (${String(status)}). Nothing you did caused it. Workers keep running while this page is down.`,
      /** A refusal (401 or 403) is something to fix, so it carries the server's own words. */
      refused: (status: number, message: string): string =>
        `The server answered with an error (${String(status)}): ${message.replace(/[.\s]+$/, '')}. Workers keep running while this page is down.`,
      noAnswer:
        'The server didn’t answer. Nothing you did caused it. Workers keep running while this page is down.',
      unknown:
        'Something went wrong reading the workers. Nothing you did caused it. Workers keep running while this page is down.',
      /** What the read says after "Cancel" in the "Still loading" line: nothing failed, the person stopped it. */
      cancelledTitle: 'Stopped loading workers',
      cancelledDescription:
        'You stopped the read, so the list is not shown. Workers keep running while this page is stopped.',
      tryAgain: 'Try again',
    },
  },
  detail: {
    unnamed: 'Unnamed worker',
    forget: 'Forget this worker',
    drain: 'Drain this worker',
    resume: 'Resume this worker',
    copyLabel: 'Copy the worker ID',
    copied: 'Copied',
    status: {
      connected: 'Connected',
      draining: 'Draining',
      disconnected: 'Disconnected',
      stopped: 'Stopped',
    },
    /** The sentence after the status word. */
    statusLine: {
      lastHeard: (when: string): string => `Last heard from ${when}`,
      draining: (running: number): string => `Finishing ${tasks(running)}, then it stops.`,
      stopped: (finished: number): string =>
        `It finished its ${tasks(finished)} and stopped. Nothing is waiting on it.`,
    },
    /** The amber notice on a worker that went away and left its queue with nobody. */
    notice: {
      lead: (queue: string): string => `Nothing is running the ${queue} queue.`,
      body: (queue: string, waiting: number, failed: number): string => {
        const counted = [
          waiting > 0 ? `${tasks(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting for it` : '',
          failed > 0 ? `${String(failed)} failed for good` : '',
        ].filter((part) => part !== '');
        const lead =
          counted.length === 0
            ? ''
            : `${counted.join(' and ')}. They continue when a ${queue} worker connects. `;
        return `${lead}Start the worker process again on its machine; it reconnects by itself.`;
      },
    },
    facts: {
      queues: 'Queues',
      running: 'Running now',
      serves: 'Serves',
      version: 'Version',
      none: '—',
      runningValue: (count: number): string => tasks(count),
    },
  },
  tasks: {
    heading: (queue: string): string => `Tasks on the ${queue} queue`,
    tabsLabel: 'Tasks on this queue',
    all: 'All',
    waiting: 'Waiting',
    failed: 'Failed for good',
    retryAll: (count: number): string => `Retry all (${String(count)})`,
    retrying: (count: number): string => `Retrying ${String(count)}…`,
    clearAll: (count: number): string => `Clear all (${String(count)})`,
    retry: 'Retry',
    clear: 'Clear',
    viewPayload: 'View payload',
    payloadTitle: (task: string): string => `Payload of ${task}`,
    payloadLabel: 'Payload',
    runLink: (workflow: string): string => `${workflow} run`,
    forThe: 'for the',
    failedLine: (attempts: number, cause: string): string =>
      `Failed after ${String(attempts)} ${attempts === 1 ? 'try' : 'tries'}: ${cause}`,
    unknownCause: 'Its result could not be saved.',
    waitingLine: (queue: string): string => `On the ${queue} queue, waiting for a ${queue} worker`,
    backLine: (attempt: number): string => `Back on the queue, try ${String(attempt)}`,
    footnote:
      'Retry puts a task back on the queue. Clear removes the task and its payload; an Undo toast follows.',
    showing: 'waiting tasks',
    showingFailed: 'failed tasks',
    showingAll: 'tasks',
    loadMore: 'Load more',
    emptyFailed: (waiting: number): string =>
      waiting === 0 ? 'No failed tasks.' : `No failed tasks. ${String(waiting)} are still waiting.`,
    emptyWaiting: (failed: number): string =>
      failed === 0
        ? 'No tasks are waiting.'
        : `No tasks are waiting. ${String(failed)} failed for good.`,
    emptyAll: 'No tasks on this queue.',
    cleared: (count: number, queue: string): string =>
      `Cleared ${String(count)} failed ${count === 1 ? 'task' : 'tasks'} from the ${queue} queue.`,
    retried: (count: number, queue: string): string =>
      `Put ${String(count)} ${count === 1 ? 'task' : 'tasks'} back on the ${queue} queue. ${count === 1 ? 'It runs' : 'They run'} when a ${queue} worker connects.`,
    loadFailure: 'Couldn’t load the tasks on this queue.',
    tryAgain: 'Try again',
  },
  drain: {
    title: (name: string): string => `Drain ${name}?`,
    confirm: 'Drain worker',
    body: (running: number, queue: string, successor: string | null): string => {
      const own =
        running === 0
          ? 'It takes no new tasks, and then stops.'
          : `It finishes the ${tasks(running)} it is running, takes no new ones, and then stops.`;
      const rest =
        successor === null
          ? `New ${queue} tasks wait until a ${queue} worker connects.`
          : `New ${queue} tasks go to ${successor}.`;
      return `${own} ${rest}`;
    },
    others: (queue: string): string => `the other ${queue} workers`,
  },
  forget: {
    title: (name: string): string => `Forget ${name}?`,
    confirm: 'Forget worker',
    body: (queue: string, waiting: number, failed: number): string =>
      `Interborough stops listing it. ${forgetHeldLine(queue, waiting, failed)} If the worker is still running, it shows up again the next time it checks in.`,
  },
} as const;

/** What the page says to run, from a Corvidae folder, because `corvidae-worker` isn't published. */
export const WORKER_COMMAND = './applications/personal-worker/src/main.ts';
export const UNPAIR_COMMAND = `${WORKER_COMMAND} unpair`;
/** Has to have run once before a Worker can start. It asks for the key. */
export const CONNECT_COMMAND = `${WORKER_COMMAND} connect --provider openai`;
export const MODEL_BLANK = '<model-id>';
/**
 * Fixed text, with a blank for the model. The models a Worker announced are its own words, and they
 * never go into a command a person pastes into a terminal.
 */
export const START_COMMAND = `${WORKER_COMMAND} run --provider openai --model ${MODEL_BLANK}`;

/**
 * What the "Paired Workers" section says (COR-3264). The words are the outcome tables' of that
 * issue, so a change here is a change to them.
 */
export const PAIRED_WORKER_COPY = {
  title: 'Paired Workers',
  description:
    "Programs you paired on Interborough's computer. One gets work only from an agent whose file names it.",
  /** Under the heading of a deployment that is one Worker's own, by whether it is still paired. */
  deployment: {
    paired: 'Paired Worker. See it in Paired Workers, above.',
    removed: 'No longer paired.',
  },
  openDeployment: 'Open deployment',
  pair: 'Pair a Worker',
  removeAccess: 'Remove access',
  tryAgain: 'Try again',
  loading: 'Loading paired Workers',
  emptyTitle: 'No Worker paired',
  emptyDescription: 'Pair one to see it here.',
  readFailed: "Couldn't load paired Workers.",
  refreshFailed: "Couldn't refresh paired Workers. This may be out of date.",
  forbidden: 'Only a workspace administrator can see or pair Workers.',
  readOnly: "You can see paired Workers but you can't change them.",
  row: {
    /** A Worker that isn't connected (COR-3273). The shared list calls that "Disconnected". */
    active: { label: 'Offline', reason: 'Start it on its computer to use it' },
    confirmed: { label: 'Finishing setup', reason: 'Waiting for the pair command to finish' },
    expired: { label: "Setup didn't finish", reason: 'Pair it again with a new code' },
    revoked: { label: 'Access removed' },
  },
  draining: 'It takes no new work until an operator resumes it.',
  neverConnected: 'Never connected',
  /** What a connected Worker may call and who pays for it; only the models when that isn't known. */
  models: (models: string, provider: string, billing: string): string => {
    if (provider === 'openai' && billing === 'api-key') return `${models} on your OpenAI API key`;
    if (provider === 'chatgpt' && billing === 'plan') return `${models} on your ChatGPT plan`;
    return models;
  },
  pairing: {
    title: 'Pair a Worker',
    titleFor: (name: string): string => `Pair ${name}`,
    pairedTitle: 'Worker paired',
    place: 'The Worker must be on the same computer as Interborough.',
    name: 'Name',
    nameHelp: 'So you can tell it apart, such as Studio laptop.',
    nameMissing: 'Enter a name.',
    nameTooLong: 'Use 128 characters or fewer.',
    create: 'Create code',
    creating: 'Creating code…',
    createFailed: "Couldn't create a code.",
    unavailable:
      "Pairing isn't available here. A Worker can only pair with Interborough on its own computer.",
    forbidden: 'You no longer have permission to pair Workers.',
    cancelled: 'This code was cancelled.',
    cancelling: 'Cancelling the code…',
    checking: 'Checking whether the code was used…',
    where: "In a terminal on Interborough's computer, from your Corvidae folder, run:",
    setUp: '1. Set up the Worker',
    start: '2. Start pairing',
    paste: '3. When it asks "Pairing code:", paste this code. Nothing shows as you paste.',
    warning:
      'Anyone who uses this code can pair a Worker in your name. Paste it only into that command.',
    expiresIn: (left: string): string => `Expires in ${left}`,
    waiting: 'Waiting for a Worker to use the code…',
    copyFailed: "Couldn't copy. Select the text and copy it yourself.",
    expiring: 'This code is about to expire.',
    checkFailing: "Can't check whether the code was used. Trying again.",
    expired: 'This code expired. Nothing was paired.',
    expiredUnknown: 'This code expired. Check the list to see whether a Worker used it.',
    finishing: 'A Worker used your code. Waiting for the command to finish…',
    compare:
      'Check that this matches the "Installation:" line printed after you pasted the code. Step 1 printed a different one.',
    mismatch: "If it doesn't match, something else used your code. Remove its access.",
    unfinished:
      "A Worker used your code but didn't finish. Create a new code and run the pair command again.",
    removed: "That Worker's access was removed.",
    usedUnknown: 'The code was used. Check the list of paired Workers.',
    cancelFailed: (time: string): string =>
      `Couldn't cancel the code. It still works until ${time}.`,
    copySetUp: 'Copy setup command',
    copyPair: 'Copy pair command',
    commandCopied: 'Command copied',
    copyCode: 'Copy code',
    codeCopied: 'Code copied',
    newCode: 'New code',
    cancelCode: 'Cancel code',
    cancel: 'Cancel',
    close: 'Close',
    closeAnyway: 'Close anyway',
    done: 'Done',
  },
  removal: {
    title: (name: string): string => `Remove access for ${name}?`,
    body: 'It loses access now. To use it again, pair it with a new code.',
    busy: 'Removing access…',
    installation: 'Installation',
    typeLabel: (characters: string): string => `Type ${characters} to confirm`,
    already: 'Access was already removed.',
    changed: (name: string): string =>
      `${name} changed since you opened this, so nothing was removed. Check it and try again.`,
    absent: 'Interborough no longer lists this Worker.',
    unchecked: "Couldn't check this Worker, so nothing was removed.",
    failed: "Couldn't remove access. It may still have access.",
  },
} as const;
