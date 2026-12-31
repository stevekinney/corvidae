/** The deletion states `bureau.memory.forget` answers with, in the receipt's own vocabulary. */
export type MemoryDeletionState = 'completed' | 'pending' | 'exempt' | 'failed' | 'unknown';

/**
 * The words of an agent's Memory tab (`/agents/:agent/memory`): the list, the search, one memory's
 * lineage, and what forgetting and correcting answer. The tab's first load and a first read that
 * fails are worded as every tab's are (`AGENT_PAGE_COPY.tabState`), and not found is the Agents
 * view's (`VIEW_COPY.agents`).
 */
export const MEMORY_COPY = {
  unavailable: {
    title: (agent: string): string => `${agent} isn’t available`,
    description: (plugin: string): string =>
      `Its plugin, ${plugin}, is disabled. Memories stay readable and exportable; adding, correcting and forgetting wait until ${plugin} is enabled.`,
    actionReason: 'This agent’s plugin is disabled. Enable it to change its memories.',
  },
  /** The link on an agent's page that opens its memory. */
  link: 'Memory',
  heading: {
    title: (agent: string): string => `What ${agent} knows`,
    description: 'It reads these in every chat.',
  },
  listLabel: 'What this agent remembers',
  searchLabel: 'Search memories',
  searchPlaceholder: 'Search memories',
  /** On a phone the field shares its row with three buttons, and keeps its whole name for a reader. */
  searchPlaceholderShort: 'Search',
  clearSearch: 'Clear search',
  loadMore: 'Load more',
  loading: 'Loading memories',
  listFailed: 'The memories could not be loaded.',
  /** The title of the Memory tab's error state when its first read fails (row 45z). */
  listFailedTitle: 'Couldn’t load memories',
  /** The retained-data warning after an already visible Memory list cannot refresh. */
  refreshFailed: {
    title: 'Couldn’t refresh memories.',
    subject: 'the list',
    consequence: 'Adding, correcting and forgetting are off until it refreshes.',
    retry: 'Retry now',
  },
  readForbidden: 'Reading memories needs the bureau.memory:read scope.',
  /** Under an open memory the list or search does not hold, which the list leads with. */
  pinnedNote: 'Open now, not in this list',
  /**
   * The quarantined memories, a view of the tab (`?view=quarantined`) the way archived chats are
   * a view of Chats: an entry after the list opens it, and it has its own title and a way back.
   */
  quarantinedView: {
    /** The entry after the list that opens the view, and the view's title. */
    title: 'Quarantined memories',
    /** The way back above the title shows "Memory", so its accessible name says "Back to Memory". */
    back: 'Memory',
    backLabel: 'Back to Memory',
    /** The detail's Back where it replaces the list on a phone, inside the view. */
    detailBackLabel: 'Back to quarantined memories',
    /** What the view says when it lists nothing, with the way back to the memories. */
    empty: {
      title: 'No quarantined memories',
      description:
        'A memory the checks hold, or one you quarantine, is listed here until you release or forget it.',
      back: 'Back to Memory',
    },
    /** Said instead of the list when viewing quarantined memories is not allowed. */
    forbiddenTitle: 'This is locked',
    /** What the details say of a memory the address names but the view does not hold. */
    notHere: {
      /** More pages of the view are unread, so the memory may still be in one of them. */
      unread:
        'This memory is not in the quarantined memories read so far. Load more to look further.',
      /** Every page was read: the memory is not quarantined (released, forgotten, or never held). */
      absent:
        'This memory is not quarantined. It may have been released or forgotten, or it may be in use.',
    },
  },
  noContent: 'This memory has no text.',
  relevance: 'Relevance',
  /**
   * What a search found. The server ranks every memory the agent has and has no score floor, so a
   * memory matches when it holds a word of the query, and its relevance only orders the matches.
   * `total` is the agent's memory count when every page of it has been read, and `more` says the
   * search filled its page, so more may match than are shown, unless every memory already does.
   */
  matchCount: (matched: number, total: number | undefined, more: boolean): string => {
    const plus = more && matched !== total ? '+' : '';
    return total !== undefined
      ? `${matched}${plus} of ${total} ${total === 1 ? 'memory matches' : 'memories match'}`
      : `${matched}${plus} ${matched === 1 && plus === '' ? 'memory matches' : 'memories match'}`;
  },
  /**
   * The list is empty because the agent has no memory (board PageMemory, "First use"). Its Add a
   * memory is the page's one primary button, so the header's Add and Export are hidden meanwhile.
   */
  nothing: {
    title: 'This agent remembers nothing',
    description:
      'A memory is saved when the agent answers in a chat, and you can add one in your own words.',
    readOnlyDescription: 'A memory is saved when the agent answers in a chat.',
  },
  /** The list is empty because a search matched nothing. */
  noMatch: {
    title: (query: string): string => `No memory matches “${query}”`,
    description: 'Try other words, or show every memory.',
  },
  /** The list is empty because no loaded memory is of the kind, or by the writer, chosen. */
  noFiltered: {
    title: 'No loaded memory matches these filters',
    description: 'Show every memory to see them again.',
  },
  /** The action under an empty search that lists everything again. */
  clearMatch: 'Show all memories',
  /** The Back button above the open memory where it replaces the list. */
  backToList: 'Back to memories',
  /** What the empty detail says while no memory is open. */
  nothingOpen: {
    title: 'No memory open',
    description: 'Choose a memory to read it, correct it, forget it or see where it came from.',
  },
  /**
   * The two filters over the list, each a single-choice select that reads "Kind: All" and
   * "Written by: Anyone" (board PageMemory). They filter the memories loaded so far, not every
   * memory the agent has, and say so.
   */
  filter: {
    kindLabel: 'Kind',
    writerLabel: 'Written by',
    /** The phone's sheet of filters, and the button that opens it, which says how many are on. */
    sheetTitle: 'Filter memories',
    open: (on: number): string =>
      on === 0 ? 'Filter memories' : `Filter memories (${String(on)} on)`,
    kind: { all: 'Kind: All', fact: 'Kind: Fact', howTo: 'Kind: How-to' },
    writer: {
      all: 'Written by: Anyone',
      you: 'Written by: You',
      agent: (agent: string): string => `Written by: ${agent}`,
    },
    /** The line under the filters while one is on: it works over the loaded pages only. */
    note: (shown: number, loaded: number, more: boolean): string =>
      `${shown} of the ${loaded}${more ? ' loaded so far' : ''} ${loaded === 1 ? 'memory matches' : 'memories match'} these filters.${
        more ? ' Load more to look further.' : ''
      }`,
  },
  /** What a memory is: a person tells a fact from a how-to, and nothing finer. */
  kind: { fact: 'Fact', 'how-to': 'How-to' },
  /**
   * Who wrote a memory, as line two of a row says it ("From you") and as the detail says it
   * ("Written by You"). An agent's memory is written by the agent, named where it is shown.
   */
  writer: {
    person: { row: 'you', detail: 'You' },
    system: { row: 'the system', detail: 'The system' },
  },
  /** `From <writer>` on line two of a row. */
  from: (writer: string): string => `From ${writer}`,
  /**
   * When a memory was written, from the clock's day: a row says "Just now", the time for today
   * ("10:42 AM"), "Yesterday" or the day ("Oct 21"); the detail's line says the same after
   * "remembered".
   */
  when: {
    justNow: 'Just now',
    yesterday: 'Yesterday',
    /** The detail's line, after "remembered": `today at 10:42 AM`. */
    today: (clock: string): string => `today at ${clock}`,
  },
  /** The detail's context line: `Fact, remembered yesterday`. Parts are joined by commas, never a middle dot. */
  remembered: (kind: string, when: string): string => `${kind}, remembered ${when}`,
  detail: {
    heading: 'Memory details',
    loading: 'Loading this memory',
    failed: 'This memory could not be loaded.',
    notFound: {
      title: 'This memory was not found',
      description:
        'It may have been forgotten, or it may not be yours. A quarantined memory opens from Quarantined memories.',
    },
    content: 'Memory',
    /** The label/value rows below the text. Trust is not drawn: it follows from who wrote the memory. */
    fields: {
      cameFrom: 'Came from',
      writtenBy: 'Written by',
      history: 'History',
      legalHold: 'Legal hold',
    },
    /** The value of Came from, shown only for a memory someone other than you wrote. */
    cameFrom: {
      chat: (title: string): string => `Chat “${title}”`,
      untitled: 'Untitled chat',
      deleted: 'A chat that was deleted',
      notRecorded: 'Not recorded',
      /** When the chat could not be read for a reason other than being deleted. */
      openChat: 'Open chat',
    },
    /** The value of History: what a correction replaced, and what replaced this memory. */
    history: {
      none: 'Not corrected.',
      corrects: (content: string): string => `Corrects an earlier memory: “${content}”`,
      correctsUnread: 'Corrects an earlier memory.',
      original: 'View the original',
      correctedBy: 'A later memory corrects this one.',
      correction: 'View the correction',
    },
    /** The legal hold is shown only once it is known: from a hold, a release, or a refused forget. */
    legalHold: {
      held: 'Held: this memory stays stored',
      free: 'Not held',
    },
    /** The disclosure under the facts that holds sharing, the legal hold and quarantine. */
    more: 'More options',
  },
  forget: {
    action: 'Forget',
    /** The name of the icon button that forgets the open memory. */
    iconLabel: 'Forget this memory',
    /**
     * The toast the trash button shows, with its Undo (row 45r): there is no question first. The
     * forget is sent once the toast closes.
     */
    toast: (excerpt: string): string => `Forgot “${excerpt}”.`,
    /** The words for each state the deletion can answer with. */
    outcome: {
      completed: {
        title: 'Memory forgotten',
        description:
          'It no longer appears in this list, in search, or in what the agent recalls. A copy of it that a chat already saved is not scrubbed.',
      },
      exempt: {
        title: 'This memory is under a legal hold',
        description: 'It stays stored and listed. Forgetting it resumes when the hold is released.',
      },
      pending: {
        title: 'Forgetting has not finished',
        description:
          'The server started removing this memory and has not confirmed it. Check again shortly.',
      },
      failed: {
        title: 'The memory was not removed',
        description:
          'The step that removes it failed, so it is still stored. Forget it again to retry.',
      },
      unknown: {
        title: 'The result could not be confirmed',
        description:
          'The server could not say whether this memory was removed. Check the list, and forget it again if it is still there.',
      },
    } satisfies Record<MemoryDeletionState, { title: string; description: string }>,
    receiptLabel: 'What the deletion reached',
    targets: {
      'source-evidence': 'The memory itself',
      'canonical-projections': 'Projections of it',
      'identity-views': 'Identity views',
      'managed-asset-record': 'Managed asset record',
      indexes: 'The search index',
      caches: 'Caches',
      summaries: 'Summaries made from it',
      'managed-asset-bytes': 'Managed asset files',
      'durable-snapshots': 'Chats that saved a copy',
      exports: 'Exports',
      'external-processors': 'Outside processors',
    },
    targetStatus: {
      completed: 'Done',
      pending: 'Waiting',
      exempt: 'Held',
      failed: 'Failed',
      unknown: 'Unknown',
    } satisfies Record<MemoryDeletionState, string>,
    failed: 'The memory was not forgotten',
  },
  add: {
    action: 'Add a memory',
    /** The dialog over a scrim (board PageMemory, "Add a memory"): the agent is named by its own name. */
    dialog: {
      title: 'Add a memory',
      description: (agent: string): string =>
        `${agent} reads this in every chat. You can correct or forget it later.`,
      label: (agent: string): string => `What should ${agent} remember?`,
      kind: {
        label: 'Kind',
        fact: 'Fact',
        factDescription: (agent: string): string => `Something ${agent} should know.`,
        howTo: 'How-to',
        howToDescription: 'Steps or a rule to follow.',
      },
      /** At the field when Add memory is pressed with nothing written: nothing is saved. */
      empty: (agent: string): string => `Write what ${agent} should remember.`,
      submit: 'Add memory',
      /** The primary button once a save failed. */
      retry: 'Try again',
      cancel: 'Cancel',
    },
    /** The toast after a save, with Undo, which forgets the memory just added. */
    saved: (agent: string): string => `Memory added. ${agent} uses it from its next chat.`,
    /** What the page says when the Undo does not go through. */
    undoFailed: 'Couldn’t undo. The memory stays.',
    /** The title of a refusal the Bureau gave its own words for. */
    notSaved: 'Couldn’t save the memory',
    /**
     * The reason under a failed save, in the dialog or in the correction's form: the status the
     * server answered with, and that what was typed is kept.
     */
    stillHere: {
      server: (status: number): string =>
        `The server answered with an error (${String(status)}). What you typed is still here.`,
      unreached: 'The server did not answer. What you typed is still here.',
    },
    /** Text the content rules flagged: stored for inspection, in no list, and the agent never recalls it. */
    held: {
      title: 'The text was held back',
      description:
        'Interborough’s content rules flagged it, so the agent will not recall it. A copy is still stored for inspection until you remove it. Remove it, or reword the text and save again: saving again removes the held copy first.',
      remove: 'Remove the held copy',
      removing: 'Removing…',
      notRemoved: {
        title: 'The held copy was not removed',
        description:
          'The server did not confirm the removal, so the copy is still stored. Try removing it again.',
      },
    },
    refusal: {
      'not-admitted': {
        title: 'The memory was not accepted',
        description:
          'Interborough’s content rules or this agent’s memory limit refused it, so nothing was saved. Reword it and try again.',
      },
      'not-found': {
        title: 'This agent was not found',
        description: 'It may have been deleted, or it may not be yours to change.',
      },
    },
  },
  correct: {
    action: 'Correct',
    /** The name of the icon button that edits the open memory in place. */
    iconLabel: 'Correct this memory',
    edit: {
      description: 'The original stays in History.',
      label: 'Memory',
      submit: 'Save correction',
      /** The primary button once a save failed. */
      retry: 'Try again',
      cancel: 'Cancel',
    },
    /** The page-level report of a correction that was refused: its title leads, then the words the person wrote. */
    notSaved: {
      title: 'Couldn’t save the correction',
      draftLabel: 'What you wrote',
      editAgain: 'Edit it again',
    },
    saved: {
      title: 'Memory corrected',
      description:
        'The agent now recalls your correction in place of the old memory. The old one is kept in its history.',
    },
    refusal: {
      superseded: {
        title: 'This memory was already corrected',
        description: 'Open its correction from the list to change it again.',
      },
      'successor-not-admitted': {
        title: 'The correction was not accepted',
        description:
          'Interborough’s content rules or this agent’s memory limit refused it, so nothing changed. Reword it and try again.',
      },
      forbidden: {
        title: 'Changing memory is locked',
        description:
          'Adding, correcting or forgetting a memory needs the bureau.memory:write scope.',
      },
      'not-found': {
        title: 'This memory was not found',
        description: 'It may have been forgotten, or it may not be yours.',
      },
      other: { title: 'Couldn’t save the correction', description: '' },
    },
  },
  /** Sharing, holding, quarantining and exporting: each is recorded in the memory ledger. */
  govern: {
    heading: 'Sharing and governance',
    recorded: 'The memory ledger records this.',
    share: {
      action: 'Share',
      dialog: {
        title: 'Share this memory',
        /** The memory the dialog is about, on its own line above what the dialog does to it. */
        quote: (excerpt: string): string => `“${excerpt}”`,
        description:
          'Another owner you name can read this memory. They cannot list, search, correct, forget or share it again.',
        label: 'Owner to share with',
        /** At the field when either button is pressed with no owner written: nothing changes. */
        empty: 'Enter an owner.',
        submit: 'Share memory',
        revoke: 'Stop sharing',
        cancel: 'Cancel',
      },
      outcome: {
        granted: {
          title: 'Memory shared',
          description: (owner: string): string => `${owner} can now read it.`,
        },
        alreadyGranted: {
          title: 'Already shared',
          description: (owner: string): string => `${owner} could already read it.`,
        },
        revoked: {
          title: 'Sharing stopped',
          description: (owner: string): string => `${owner} can no longer read it.`,
        },
        notShared: {
          title: 'It was not shared',
          description: (owner: string): string => `${owner} could not read it, so nothing changed.`,
        },
      },
    },
    hold: {
      place: 'Place legal hold',
      release: 'Release legal hold',
      outcome: {
        placed: {
          title: 'Legal hold placed',
          description:
            'Forgetting this memory, and the retention sweep, leave it stored until the hold is released.',
        },
        alreadyPlaced: {
          title: 'Already on legal hold',
          description: 'It stays stored until the hold is released.',
        },
        released: {
          title: 'Legal hold released',
          description: 'A forget that was waiting on the hold now goes ahead.',
        },
        notHeld: {
          title: 'It was not on legal hold',
          description: 'Nothing changed.',
        },
      },
    },
    quarantine: {
      action: 'Quarantine',
      dialog: {
        title: 'Quarantine this memory?',
        /** The memory the dialog is about, on its own line above what the dialog does to it. */
        quote: (excerpt: string): string => `“${excerpt}”`,
        description:
          'This memory and anything derived from it go out of use. You can release this memory later, but not what was derived from it.',
        reasonLabel: 'Why quarantine it?',
        /** At the field when Quarantine memory is pressed with no reason written: nothing changes. */
        empty: 'Give a reason.',
        confirm: 'Quarantine memory',
        cancel: 'Cancel',
      },
      outcome: {
        done: {
          /** Names the memory, so two quarantines never read as one message. */
          title: (excerpt: string): string => `“${excerpt}” quarantined`,
          description: (affected: number): string =>
            `${affected} ${affected === 1 ? 'record was' : 'records were'} taken out of use.`,
          /** The action in the notice that opens the quarantined view, where the memory now is. */
          see: 'See quarantined memories',
        },
        already: {
          title: (excerpt: string): string => `“${excerpt}” was already quarantined`,
          description: 'Nothing changed.',
        },
      },
    },
    release: {
      /** The action in a quarantined memory's details; the legal hold's own is “Release legal hold”. */
      action: 'Release from quarantine',
      outcome: {
        done: {
          title: (excerpt: string): string => `“${excerpt}” released`,
          description:
            'It is listed, searched and recalled again. If a check flags it again, it is quarantined again.',
        },
        already: {
          title: (excerpt: string): string => `“${excerpt}” was already in use`,
          description: 'Nothing changed.',
        },
      },
      /**
       * Why a release was refused, by the reason the server names: the title is shown, then what is
       * true now and what, if anything, to do.
       */
      refusal: {
        'verification-failed': {
          title: 'A check flagged this memory again',
          description:
            'It stays quarantined, because it did not pass the checks a new memory passes. Leave it for inspection, or remove it with the Forget this memory button.',
        },
        'derived-record': {
          title: 'This memory was derived from another',
          description:
            'A derived memory is never released on its own, and releasing the memory it came from leaves it quarantined. Nothing else is needed.',
        },
        'deletion-pending': {
          title: 'This memory is being deleted',
          description:
            'A deletion has claimed it, so it cannot be released. It stays quarantined until the deletion finishes; nothing else is needed.',
        },
        superseded: {
          title: 'This memory was corrected',
          description:
            'A correction replaced it, so it cannot be released. It stays quarantined; nothing else is needed.',
        },
        tampered: {
          title: 'This memory changed after it was saved',
          description:
            'Its text no longer matches what was saved, so it stays quarantined. Remove it with the Forget this memory button, and add it again if you still need it.',
        },
      },
      /** What the quarantined memory's details say about why it is held. */
      detail: {
        /** The details' heading, and the label of the held text under it. */
        heading: 'Quarantined memory',
        flaggedText: 'Flagged text',
        quarantinedRow: 'Quarantined',
        whyRow: 'Why',
        /**
         * The checks and categories the ledger names, in plain words. A name not listed here is
         * never shown: the sentence falls back to the one that names no check.
         */
        detectors: { 'memory-poisoning': 'The memory safety check' },
        categories: {
          'memory-poisoning': 'a possible prompt injection',
          'detector-failure': 'text it could not check',
        },
        how: {
          admission: (detector: string, category: string): string =>
            `${detector} flagged it as ${category} when it was saved.`,
          recall: (detector: string, category: string): string =>
            `${detector} flagged it as ${category} when the agent recalled it.`,
          admissionUnnamed: 'A check flagged it when it was saved.',
          recallUnnamed: 'A check flagged it when the agent recalled it.',
          owner: 'You quarantined it.',
          unknown: 'The memory ledger does not say why.',
        },
      },
    },
    export: {
      action: 'Export',
      failed: 'Couldn’t export memories',
      retry: 'Try again',
      /** The button while the export runs. */
      exporting: 'Exporting…',
      /**
       * The self-dismissing toast once the file is saved, under the name the server gave it
       * (`<agent>-memories.json`). Parts are joined by a comma, never a middle dot.
       */
      done: (count: number, fileName: string): string =>
        `Exported ${String(count)} ${count === 1 ? 'memory' : 'memories'}, ${fileName}`,
    },
    failed: 'That change was not made',
    refusal: {
      forbidden: {
        title: 'This is locked',
        description:
          'Sharing and quarantine need the bureau.memory:write scope. A legal hold, viewing quarantined memories, and releasing one need bureau.memory:govern.',
      },
      'invalid-grantee': {
        title: 'That owner cannot be shared with',
        description: 'Name another owner: not this memory’s own owner, and not nobody.',
      },
      'not-found': {
        title: 'This memory was not found',
        description: 'It may have been forgotten, or it may not be yours.',
      },
    },
  },
} as const;
