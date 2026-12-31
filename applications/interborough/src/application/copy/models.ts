import { nameList } from './shared.ts';

/**
 * The words of Settings › Models: the providers agents call, the models those providers offer, and
 * the models that answer decisions (`routes/settings/models`).
 */
export const MODELS_COPY = {
  title: 'Models',
  intro: 'Agents run on a model. Connect a provider to make its models available.',
  loading: 'Loading providers and models',
  /** The notice shown when a page sent the person here to connect a provider, with the way back. */
  returnNotice: {
    title: 'Connect a provider to continue',
    description: 'Connect one provider, then go back to the agent form.',
    connectedDescription: 'A provider is connected. Go back to the agent form.',
    action: 'Back to the agent form',
  },
  loadFailed: {
    title: 'Providers are unavailable',
    description: 'The host did not answer. Check that it is running, then try again.',
  },
  /** The names of the providers the host can call. A provider not listed here shows its own name. */
  providerNames: {
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    chatgpt: 'OpenAI',
    gemini: 'Gemini',
    openrouter: 'OpenRouter',
    worker: 'Worker',
  } as Readonly<Record<string, string>>,
  /** The ChatGPT plan's name where it must be told apart from OpenAI's API (COR-3255). */
  planName: 'ChatGPT plan',
  /** What each provider's models are called, under its name. A provider not listed here shows nothing. */
  providerTaglines: {
    anthropic: 'Claude models',
    openai: 'GPT models',
    gemini: 'Gemini models',
    openrouter: 'Models from many providers',
  } as Readonly<Record<string, string>>,
  /** The order the providers are listed in; one the host adds follows them. */
  providerOrder: ['anthropic', 'openai', 'gemini', 'openrouter'] as readonly string[],
  locked:
    'This host keeps its providers and keys in its deployment, so they cannot be changed here.',
  providers: {
    heading: 'Providers',
    /** The reason there is no provider banner: while none is connected this says why agents can't answer. */
    description: 'Agents can’t answer until one is connected.',
    /** Said instead where models are listed though no provider can run them, as for a limited plan. */
    listedDescription: 'Agents can’t answer until a provider is ready to use.',
    connectedDescription: 'Connected providers offer their models to your agents.',
    listLabel: 'Providers',
    connected: 'Connected',
    connect: 'Connect',
    manage: 'Manage',
    connectLabel: (name: string): string => `Connect ${name}`,
    manageLabel: (name: string): string => `Manage ${name}`,
  },
  /** Connect (board SettingsShell, "Connect, empty", "testing", "invalid key" and "connected"). */
  connectDialog: {
    title: (name: string): string => `Connect ${name}`,
    /** The line under the title stays about the task; the inline status and result own the state. */
    subtitle: 'Paste an API key, then test it.',
    keyLabel: 'API key',
    keyPlaceholder: 'Paste your API key',
    /** Where or how a key is stored is never said (owner, 2026-11-19): no path, no secret reference. */
    keyHelp: 'Tested with the provider before it is saved.',
    getKey: 'Where do I get one?',
    /** The link under a no-credits notice, to the provider's page for adding them. */
    addCredits: 'Add credits',
    keyRequired: 'Enter the key.',
    /** Under the field while Connect, or Test, asks the provider. */
    testing: 'Testing the connection…',
    test: 'Test',
    connect: 'Connect',
    /** The primary button while it tests, disabled. */
    connecting: 'Testing…',
    cancel: 'Cancel',
    done: 'Done',
    /** The success banner: after Connect, and after Test on its own. */
    connectedTitle: 'Connected',
    testedTitle: 'The key works',
    models: (count: number): string =>
      count === 1 ? '1 model is available.' : `${String(count)} models are available.`,
    locked: 'This host keeps its keys in its deployment, so it cannot save one.',
    partial: 'The key was stored, but the configuration could not be written.',
    saveFailed: 'The key could not be saved.',
  },
  /** Why a test did not pass, worded at the field. Never carries the key. */
  keyTest: {
    rejected: (provider: string, status: number | undefined): string =>
      `${provider} didn’t accept this key${status === undefined ? '' : ` (${String(status)})`}. Check that you copied all of it.`,
    unfinished: (provider: string, status: number | undefined): string =>
      `Couldn’t finish testing the key with ${provider}${status === undefined ? '' : ` (${String(status)})`}. Check your connection and try again.`,
    /** A 402: the provider knows the key and has no credit to run the test against. */
    noCredits: (provider: string): string =>
      `${provider} accepted the key, but the account has no credits. Add credits, then test again.`,
    failed: 'The key could not be tested.',
  },
  /** Replace key (board SettingsShell, "Replace key, in progress"). */
  replaceDialog: {
    title: (name: string): string => `Replace the ${name === '' ? 'provider' : name} key`,
    subtitle: 'The old key stays in use until the new one passes.',
    keyLabel: 'New API key',
    testing: 'Testing the new key…',
    replace: 'Replace key',
    cancel: 'Cancel',
    toast: (name: string): string => `${name} key replaced`,
  },
  /** Manage (board SettingsShell, "Manage, a connected provider"). The saved key is never shown. */
  manageDialog: {
    /** The title while no provider is chosen, which a closed dialog still carries. */
    fallbackTitle: 'Provider',
    connected: 'Connected',
    models: (count: number): string => `${String(count)} ${count === 1 ? 'model' : 'models'}`,
    removeKey: 'Remove key',
    replaceKey: 'Replace key',
    done: 'Done',
    /** The primary button while the provider's settings differ from what is stored, in place of Done. */
    save: 'Save',
    saving: 'Saving…',
    discardTitle: 'Discard provider settings?',
    discardChanges: 'Discard changes',
    keepEditing: 'Keep editing',
    discardDescription: 'Your unsaved settings will be lost.',
  },
  /** A provider's plugin settings, drawn from the plugin's own schema in the Connect and Manage dialogs. */
  configuration: {
    /** Names the settings under the key field of the Connect dialog. */
    heading: 'Settings',
    /** Said when the plugin's settings could not be written as a schema the page can draw. */
    unavailable: (plugin: string): string => `The settings of ${plugin} can’t be shown here.`,
  },
  /** Remove key (board SettingsShell, "Remove key, confirm"). */
  removeDialog: {
    title: (name: string): string => `Remove the ${name} key?`,
    /** Names the agents that stop answering. Run now on their schedules is disabled with them. */
    description: (agents: readonly string[]): string =>
      `${nameList(agents)} ${agents.length === 1 ? 'stops' : 'stop'} answering until you add a key. Run now on ${agents.length === 1 ? 'its' : 'their'} schedules is disabled too. Chats and runs stay.`,
    /** When no agent uses the provider's models, so nothing stops answering. */
    descriptionNoAgents: (name: string): string =>
      `No agent uses ${name} models, so none stops answering. Chats and runs stay.`,
    checking: (name: string): string => `Looking for agents that use ${name} models…`,
    agentsUnknown: (name: string): string =>
      `The agents could not be read, so which ones use ${name} models is not known. Chats and runs stay.`,
    trimmedNote: (agents: readonly string[], name: string): string =>
      `${nameList(agents)} still ${agents.length === 1 ? 'answers' : 'answer'}, but ${agents.length === 1 ? 'loses' : 'lose'} ${name} models from the ones ${agents.length === 1 ? 'it' : 'they'} can be switched to.`,
    confirm: 'Remove key',
    busy: 'Removing…',
    cancel: 'Cancel',
    toast: (name: string): string => `${name} key removed`,
    failedTitle: 'Couldn’t remove the key.',
    failed: 'The key is still saved.',
    locked: 'This host keeps its keys in its deployment, so it cannot remove one.',
  },
  /** The catalog (board SettingsShell, "Models, /settings/models" and "Models, provider connected"). */
  models: {
    heading: 'Models',
    /** With no model to list, the catalog says only what it is. */
    emptyDescription: 'Every model your connected providers offer.',
    description:
      'Every model your connected providers offer. Which models agents may use is set under Allowed models.',
    tableLabel: 'Models',
    /** The filter over a long table of models: shown once there is more than a page of them. */
    filterLabel: 'Filter models',
    filterPlaceholder: 'Filter by name or ID',
    /** Said under the filter when nothing it names is in the list. */
    noMatches: 'No model matches the filter.',
    paginationLabel: 'Models pages',
    columns: {
      model: 'Model',
      abilities: 'Abilities',
      context: 'Context',
      allowed: 'Allowed',
    },
    allowed: 'Allowed',
    notAllowed: 'Not allowed',
    empty: {
      title: 'No models yet',
      description: 'Models appear here once you connect a provider.',
      action: 'Go to Providers',
    },
    /** The catalog failed to load after the key was saved: the error sits here, not on the provider row. */
    loadFailed: {
      title: 'Couldn’t load the models',
      description: (providers: readonly string[], status: number | undefined): string => {
        const code = status === undefined ? '' : ` (${String(status)})`;
        if (providers.length === 0) return `The model list didn’t come back${code}.`;
        const subject =
          providers.length === 1
            ? `${providers.join('')} is connected, but its model list`
            : `${nameList(providers)} are connected, but their model lists`;
        return `${subject} didn’t come back${code}.`;
      },
      retry: 'Try again',
    },
  },
  /** The Decisions section (board SettingsShell, "Models, /settings/models"). */
  decisions: {
    heading: 'Decisions',
    description:
      'The model that makes quick judgments for the app, apart from the models agents chat with.',
    model: {
      label: 'Decision model',
      description: 'Answers yes-or-no and classification questions for Interborough.',
      /** Said instead while the chosen row is empty, missing or needs setup: the row that answers, named by the Bureau. */
      hostAnswers: (host: string): string => `${host} answers the decision types it supports.`,
      hostAndFallback: (host: string, fallback: string): string =>
        `${host} answers the decision types it supports. ${fallback} answers the rest.`,
      fallbackAnswers: (model: string) => `${model} answers until a decision model is ready.`,
      /**
       * Said while the Bureau reports no row that can answer. It does not name TypeSafe: while its
       * plugin waits for a key, a quiet "Connect TypeSafe" link follows.
       */
      nothingAnswers:
        'None of your connected models can answer decisions. Connect a provider whose models can.',
      connect: 'Connect TypeSafe',
      /**
       * Said while the chosen row's own provider is not connected, so the row cannot answer yet:
       * the chosen model is named, and a quiet link to connect its provider follows.
       */
      providerNotConnected: (model: string, provider: string): string =>
        `${model} can’t answer until ${provider} is connected.`,
      connectProvider: (provider: string): string => `Connect ${provider}`,
      /**
       * Said as the row's load error while the rows that can answer decisions did not load, with
       * the row's quiet Try again: the selects cannot offer a row until they do.
       */
      loadFailed: 'Couldn’t load the models that can answer decisions.',
      tryAgain: 'Try again',
      /**
       * The Bureau dropped the stored value and records why; the row warns in these words, not the
       * Bureau's. It names no row that answers, so it cannot be read as a claim about the value the
       * trigger shows (which is the default while the stored one is set aside).
       */
      dropped:
        'Your earlier decision model was retired, so this shows the default. Choose another.',
      /** The stored value names a row the Bureau does not list as able to answer. */
      missing: (name: string) => `“${name}” can’t answer decisions. Choose another.`,
      /**
       * The same two warnings while TypeSafe waits for its key: the row's two next steps are said
       * once, at the end of the warning, and the separate Connect TypeSafe link is left out.
       */
      droppedWaiting:
        'Your earlier decision model was retired, so this shows the default. Connect TypeSafe or choose another.',
      missingWaiting: (name: string) =>
        `“${name}” can’t answer decisions. Connect TypeSafe or choose another.`,
    },
    fallbackModel: {
      label: 'Fallback model',
      description: 'Used when the decision model can’t answer.',
      /** The stored fallback is a row the Bureau's fallback never uses (it returns no structured output). */
      unusable: (name: string) => `“${name}” can’t be the fallback. Choose another.`,
      missing: (name: string) => `“${name}” is no longer listed.`,
      needsSetup: (name: string) => `“${name}” needs setup.`,
      inUse: (name: string) => `${name} is the fallback.`,
      unavailable: 'No fallback is available.',
    },
    /** The mark beside a row whose provider has no key saved yet or whose model is off. */
    needsSetup: 'Needs setup',
    maximumPerTask: {
      label: 'Maximum per task',
      description: 'The most decision calls one task may make.',
    },
  },
} as const;

/**
 * The words of Settings › Allowed models (board PageSettingsSections, "Allowed models,
 * /settings/allowed-models"): which models agents may use, and the caller's own preferences among
 * them. Saving is explicit, because it raises the policy revision.
 */
export const ALLOWED_MODELS_COPY = {
  intro: 'Which models agents may use, and what to prefer among them.',
  models: {
    title: 'Models',
    description:
      'Every model your connected providers offer; untick one to keep agents from using it.',
    /** Cinder's one empty state, alone in place of the section (owner report, 2026-11-19). */
    empty: {
      title: 'No models yet',
      description: 'Connect a provider and its models appear here to allow.',
    },
    /** The button names the page it opens as the section navigation does (Models), not a section of it. */
    goToModels: 'Go to Models',
    /** The name of a provider's group of models. */
    groupLabel: (provider: string): string => `${provider} models`,
    loading: 'Loading models…',
    loadFailed: 'Couldn’t load the models.',
    tryAgain: 'Try again',
    /** Said under a model whose whole provider the policy keeps agents from using. */
    providerDenied: 'Its provider is not allowed by the host.',
    /** What a model that has none of the abilities below says in their place. */
    noAbilities: 'Text only',
    abilities: { tools: 'tools', images: 'images' },
  },
  preferences: {
    title: 'Preferences',
    description: 'Cost, speed and effort, among the models allowed above.',
    prefer: {
      label: 'Prefer',
      identifier: 'preferences.prefer',
      description: 'Which to favour when more than one allowed model fits.',
      options: {
        neither: 'Neither',
        cost: 'Lowest cost',
        speed: 'Fastest',
        both: 'Lowest cost and fastest',
      },
    },
    effort: {
      label: 'Default effort',
      identifier: 'preferences.effort',
      description: 'How hard a model thinks when an agent doesn’t say.',
      notSet: 'Not set',
    },
  },
  /** The effect of saving, under the preferences and beside the buttons. */
  note: 'Saving raises the policy revision, so plans made under the old policy are re-checked.',
  effect: 'Saving raises the policy revision.',
  reset: 'Reset to default',
  save: 'Save',
  saveFailed: {
    title: 'Couldn’t save.',
    didNotAnswer: 'Interborough didn’t answer.',
    stillHere: 'Your choices are still here.',
  },
  lockedNote: 'The host sets the model policy, and it cannot be changed here.',
} as const;
