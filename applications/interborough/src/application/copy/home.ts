import { nameList } from './shared.ts';

/**
 * The words of Home (`/`): the date line, the Spotlight that says how many reviews wait on you and
 * the one count under it, what needs you, what needs attention, the box that starts a chat, and
 * the chats you were last in. The count uses the label and window Health uses for it.
 */
export const HOME_COPY = {
  /** The screen-reader heading; the breadcrumb already says Home, so none is drawn. */
  heading: 'Home',
  /** The accessible name of the count under the Spotlight. */
  countsLabel: 'Home counts',
  counts: {
    /** The one count: the runs that failed in the last day, the one Home lists nowhere else. */
    failed: 'Failed in 24 hours',
  },
  /** The value of a count that could not be read. */
  unavailable: '—',
  /** The words of a row's link to where the rest lives, such as "Open Reviews". */
  needsYou: {
    /** The Spotlight that leads Home: how many reviews wait on you, from the list under it. */
    spotlight: (count: number): string => `${String(count)} ${count === 1 ? 'needs' : 'need'} you`,
    /** The one quiet line that stands for the Spotlight when nothing waits (owner, 2026-11-19). */
    nothing: 'Nothing needs you.',
    /** The list's heading, drawn only when no Spotlight stands over it (the read failed). */
    title: 'Needs you',
    /** The link beside the Spotlight to the page that holds the rest. */
    link: 'Open Reviews',
    /** The accessible name of the list of reviews waiting on the person. */
    listLabel: 'Reviews waiting on you',
    answer: 'Answer',
    review: 'Review',
    kind: { approval: 'Approval', question: 'Question', workflow: 'Workflow review' },
    dangerous: 'Dangerous',
    cantBeUndone: 'Can’t be undone',
    /** The line under the rows when more wait than Home lists. */
    more: (count: number): string => `${String(count)} more in Reviews`,
  },
  attention: {
    title: 'Needs attention',
    link: 'Open Health',
    listLabel: 'System problems',
    storage: {
      title: 'Storage is over its warning level',
      detail: (size: string): string => `${size} used`,
      action: 'Review storage',
    },
    failureRate: {
      title: 'Workflow failure rate is over its warning level',
      detail: (rate: string): string => `${rate} of recent runs failed`,
      action: 'Review health',
    },
    slowSteps: {
      title: 'Slowest steps are over their warning level',
      detail: (duration: string): string => `Slowest steps take ${duration}`,
      action: 'Review health',
    },
    otherAlert: {
      title: (metric: string): string => `${metric} is over its warning level`,
      action: 'Review health',
    },
    missedRuns: {
      title: (name: string, count: number, since: string): string =>
        `${name} missed ${String(count)} ${count === 1 ? 'run' : 'runs'} since ${since}`,
      /** What a schedule with no description of its own is called. */
      unnamed: 'A schedule',
      kind: 'Schedule',
      action: 'View schedule',
    },
    hookFailed: {
      title: (name: string, gaveUp: boolean): string =>
        `${name}’s ${gaveUp ? 'delivery gave up' : 'last delivery failed'}`,
      /** What a hook with no name of its own is called. */
      unnamed: 'A hook',
      action: 'View hook',
    },
    pluginNotLoaded: {
      title: (plugin: string): string => `${plugin} did not load`,
      action: 'View plugins',
    },
    noProvider: {
      title: 'No model provider connected',
      detail: 'Model agents can’t answer until one is connected. Assistant works now.',
      action: 'Connect a provider',
    },
  },
  startChat: {
    title: 'Start a chat',
    messageLabel: 'Message',
    placeholder: 'Ask an agent to do something',
    agentLabel: 'Agent',
    send: 'Send',
    /** What the card says when the agents it offers could not be read. */
    failed: 'Couldn’t load agents.',
  },
  recent: {
    title: 'Recent chats',
    link: 'All chats',
    listLabel: 'Recent chats',
  },
  /**
   * The two activity bands, Home's last region (COR-2227): what the workflow engine and the agents
   * did lately, newest first, three rows each. The tier words (Warning, Critical) are Cinder's
   * StatusDot words, not page copy.
   */
  activity: {
    /** Line two of a row that stands for the same event happening more than once. */
    repeated: (count: number): string => `${String(count)} times`,
    /** The band of workflow runs, steps and workers. */
    fleet: {
      title: 'Workflow activity',
      listLabel: 'Recent workflow activity',
      empty: {
        title: 'No workflow activity yet',
        description: 'Workflow runs, steps and workers appear here as they happen.',
      },
      stillLoading: 'Still loading workflow activity. This is taking longer than usual.',
    },
    /** The band of chats, reviews, goals, schedules and hooks. */
    bureau: {
      title: 'Agent activity',
      listLabel: 'Recent agent activity',
      empty: {
        title: 'No agent activity yet',
        description: 'Chats, reviews, goals, schedules and hooks appear here as they happen.',
      },
      stillLoading: 'Still loading agent activity. This is taking longer than usual.',
    },
    /**
     * The titles of the agent events whose kinds name Interborough's own parts ("steering",
     * "governance", a run that is "settled"), which would mean nothing to a newcomer. Any other
     * event no plugin words is titled by its kind in plain words.
     */
    agentEvents: {
      'steering.accepted': 'Chat change accepted',
      'steering.applied': 'Chat change applied',
      'steering.rejected': 'Chat change refused',
      'steering.superseded': 'Chat change replaced by a newer one',
      'steering.failed': 'Chat change couldn’t be applied',
      'memory.governance': 'Memories updated',
      'run.registered': 'Run started',
      'run.settled': 'Run ended',
      'run.wait-changed': 'Run’s wait for its Worker changed',
      'run.abort-settled': 'Run stopped',
      'run.tripwire': 'Run stopped by a guardrail',
      'run.guardrail': 'Guardrail acted on a run',
      'session.tainted': 'Chat flagged by a guardrail',
      'tool.policy-denied': 'Tool call refused by a policy',
      'hook-plan.failed': 'Hook failed during a run',
      'multiagent.child-workflow.started': 'Agent started another agent',
      'multiagent.child-workflow.completed': 'Agent started by another agent finished',
      'multiagent.child-workflow.failed': 'Agent started by another agent failed',
      'multiagent.child-workflow.aborted': 'Agent started by another agent was stopped',
      'multiagent.handoff.occurred': 'Run handed to another agent',
      'definitions.changed': 'Agent or workflow files changed',
    } as Readonly<Record<string, string>>,
    /** The titles of the workflow events the band words itself, by what happened. */
    workflowEvents: {
      runStarted: 'Run started',
      runFinished: 'Run finished',
      runFailed: 'Run failed',
      runCanceled: 'Run canceled',
      runTimedOut: 'Run timed out',
      runPaused: 'Run paused',
      runResumed: 'Run resumed',
      runNotRecovered: 'Run not recovered after a restart',
      workflowRegistered: 'Workflow registered',
      stepFailed: 'Step failed',
      stepGaveUp: 'Step gave up',
      workerConnected: 'Worker connected',
      workerDisconnected: 'Worker disconnected',
      workerRefused: 'Worker refused',
      workerDeploymentChanged: 'Worker deployment changed',
      scheduleStarted: 'Schedule started a run',
      scheduleMissed: 'Schedule missed runs',
      scheduleSkipped: 'Schedule skipped a run',
      reviewRequested: 'Review requested',
      reviewAnswered: 'Review answered',
      alertFired: 'Alert fired',
      alertResolved: 'Alert resolved',
      constraintViolated: 'Constraint violated',
      checkpointLarge: 'Checkpoint is over its size warning',
      developmentWarning: 'Workflow code warning',
      cleanupWarning: 'Cleanup failed',
      revisionInstalled: 'Workflow revision installed',
      revisionActivated: 'Workflow revision activated',
      revisionRejected: 'Workflow revision not activated',
      revisionDraining: 'Workflow revision draining',
      revisionRemoved: 'Workflow revision removed',
      filesLoaded: 'Workflow files loaded',
      filesFailed: 'Workflow files failed to load',
      /** Line two of a step's row: the step's name, and its attempt when it is not the first. */
      step: (name: string, attempt: number | undefined): string =>
        attempt === undefined || attempt <= 1 ? name : `${name}, attempt ${String(attempt)}`,
      /** Line two of a missed-runs row. */
      missed: (count: number): string => `${String(count)} missed`,
      /** Line two of a worker's row: the queue it serves. */
      queue: (queue: string): string => `Queue ${queue}`,
    },
  },
  /**
   * What Home says while it loads and when a read fails: one card that cannot be read says so in
   * its own place and the rest stay live, a load that takes long can be canceled, and a server
   * that does not answer with nothing loaded yet is the full error state.
   */
  states: {
    /** The words of the status line under the loading placeholders, and its button. */
    stillLoading: 'Still loading Home. This is taking longer than usual.',
    /** The line that names the loading region for assistive technology. */
    loadingLabel: 'Loading Home',
    /** What the page says after the person canceled a slow load, with Try again beside it. */
    canceled: {
      title: 'Loading canceled',
      description: 'Home stopped loading. Try again when you’re ready.',
    },
    /** The sentence that ends every card's own failure: the other cards are fine. */
    restIsLive: 'The rest of Home is live.',
    /** What each card says it could not load; the card's title is already above it. */
    cardFailed: {
      needsYou: 'Couldn’t load what needs you.',
      attention: 'Couldn’t load system problems.',
      recent: 'Couldn’t load recent chats.',
      fleetActivity: 'Couldn’t load workflow activity.',
      bureauActivity: 'Couldn’t load agent activity.',
    },
  },
  /** The Running now card, which sits under Needs you while any run is going. */
  running: {
    title: 'Running now',
    link: 'Open Runs',
    listLabel: 'Runs running now',
    /** The button at the end of a row, which opens the run. */
    viewRun: 'View run',
    /** The word that leads line two, in Cinder's status table. */
    status: 'Running',
    /** What a run reads when no title can be found for it: its agent, else this. */
    untitled: 'A run',
    startedAt: (time: string): string => `started ${time}`,
    /** What started the run, as line two says it: one word, kind first. */
    startedBy: {
      chat: 'Chat',
      person: 'Person',
      schedule: 'Schedule',
      api: 'API',
      agent: 'Agent',
      'agent-run': 'Agent',
      goal: 'Goal',
      parent: 'Workflow',
      system: 'Interborough',
      trigger: 'Trigger',
    },
    /** The line under the rows when more run than Home lists. */
    more: (count: number): string => `${String(count)} more in Runs`,
  },
  /**
   * The checklist a new installation shows in place of the overview (rows 01y to 02b), until the
   * person has had a chat. It is the whole page: one heading at the page title's size, one short
   * sentence under it, and the steps (owner, 2026-11-19).
   */
  firstRun: {
    /** The page's one heading while the checklist shows, and the checklist's accessible name. */
    title: 'Set up Interborough',
    /** The one sentence under the heading. */
    lead: 'Connect a model, choose an agent, then say hello.',
    provider: {
      title: 'Connect a provider',
      description: 'Agents need a model provider before they can answer.',
      /** What a connected step says: the providers that hold a key, by name. */
      done: (providers: readonly string[]): string =>
        `${nameList(providers)} ${providers.length === 1 ? 'is' : 'are'} connected.`,
      action: 'Connect a provider',
      href: '/settings/models',
    },
    agent: {
      title: 'Create an agent, or start from Assistant',
      description: 'Assistant works now; other agents need a provider.',
      /** The title and the sentence of a host that lists no Assistant, where Assistant is not offered or named. */
      titleWithoutAssistant: 'Create an agent',
      descriptionWithoutAssistant: 'An agent is a model with instructions and tools.',
      /** What a done step says: the agent that is ready, such as "Assistant", or "An agent" when none is named. */
      done: (agent: string): string => `${agent} is ready to use.`,
      /** Who is ready when the host lists no agent to name. */
      anAgent: 'An agent',
      /** The quiet link that takes Assistant as the agent to start from. */
      useAssistant: 'Use Assistant',
      action: 'Create an agent',
      href: '/agents/new',
    },
    chat: {
      title: 'Say hello',
      description: 'Send a first message to see a chat run end to end.',
      /**
       * What the step says while a chat cannot work yet: the earlier step it waits on, which the
       * shared readiness rule names (`chatReadiness`).
       */
      waiting: {
        'needs-provider': 'Waits for step 1: connect a provider first.',
        'needs-agent': 'Waits for step 2: create an agent first.',
      },
      action: 'Start a chat',
    },
  },
} as const;
