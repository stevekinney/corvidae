import { nameList } from './shared.ts';

/** The words for a reasoning effort, from least to most: the agent editor, the agent page and Model policy say them alike. */
export const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
} as const;

/**
 * What an agent waits for before it runs, and what to do (COR-3670): over its form, and over every
 * tab of its page. The host's own sentence says what is missing; these say the way on.
 */
export const AGENT_SETUP_COPY = {
  title: 'This agent can’t run yet',
  /** The heading once a save landed and the agent still waits; the reason follows it. */
  savedTitle: 'Saved. It still can’t run:',
  /** The notice after a save that lets the agent run. */
  runs: (agent: string): string => `Saved. ${agent} can run now.`,
  /** For the person who paired the Worker, on a host with several people. */
  save: 'Several people use this Interborough, and this file was changed outside it. Save it here to let it run on your Worker.',
  /** The same for an agent that hands work to a helper on the Worker, whose own file has to be saved. */
  saveForHelpers:
    'Several people use this Interborough, and this file was changed outside it. Save it here to let its helpers run on your Worker for it:',
  saveAction: 'Save and allow',
  /** The same on the agent's page, which links to the form. */
  reviewAction: 'Review and save',
  duplicate: 'Duplicate it to make a copy you can save.',
  /** What leads the list of the agents it hands work to, each with its reason. */
  helpers: 'It hands work to helpers that can’t run now:',
  /** The reason of a helper that waits for a helper of its own. */
  helperOfHelper: 'It waits for a helper of its own.',
  /** While none of them can be named. */
  helperUnnamed: 'A helper it hands work to can’t run now.',
  pair: 'Pair it, or choose another model.',
  model: 'Choose another model.',
  workersAction: 'Open Workers',
  settingsAction: 'Open Settings',
  pluginsAction: 'Open plugins',
  documents: {
    title: 'A document has changed',
    /** The heading where nothing else is wrong and nothing was refused. */
    first: 'Read this before you save',
    /** Names the documents whose text stands under the notice. */
    read: (paths: readonly string[]): string =>
      paths.length === 1
        ? `You haven’t saved this agent with the document ${paths.join('')} as it is now. Read it below before you save.`
        : `You haven’t saved this agent with the documents ${nameList(paths)} as they are now. Read them below before you save.`,
    label: 'Changed documents',
    textOf: (path: string): string => `Text of ${path}`,
    unreadable: 'You can’t read this document here.',
  },
} as const;

/** How a save went wrong at the server: the status it answered with, or that it did not answer. */
const serverFailure = (status: number | undefined): string =>
  status === undefined
    ? 'Interborough didn’t answer.'
    : `The server answered with an error (${String(status)}).`;

/** The words the agent editor uses outside its view states (`/agents/new`, `/agents/:agent/edit`). */
export const AGENT_EDITOR_COPY = {
  createHeading: 'New agent',
  /**
   * The New agent form (`/agents/new`, board PageAgentEditor): the line under the heading, the
   * identifier the name sets and the field that changes it, what a submit says at a field, the
   * tools table and its Asks selects, the question before leaving with unsaved changes, and what
   * the form says while a save is in flight, when it fails, and when it is not answered.
   */
  newAgent: {
    /** The line under the heading (row 41a). */
    subtitle:
      'An agent is a model with instructions and tools. Try it beside the form before you save.',
    /** The line under the heading while no provider is connected: there is no form to try beside. */
    subtitleNoProvider: 'An agent is a model with instructions and tools.',
    /** The icon button beside the file path (row 41c), and what it says once it has copied. */
    copyFilePath: 'Copy the file path',
    copiedFilePath: 'File path copied',
    /** What follows the identifier while it follows the name (row 41e). */
    setFromName: ', set from the name',
    /** The link that turns the identifier into a field (rows 41e, 42x), and its accessible name. */
    changeIdentifierLabel: 'Change ID',
    /** The hint under the identifier field once it can be changed (row 42x). */
    identifierHint:
      'Lowercase letters, numbers and hyphens. It appears in URLs and wherever you type the agent’s name.',
    /** The action that puts the identifier back to the one the name sets (row 42x). */
    resetIdentifier: (identifier: string): string => `Reset to ${identifier}`,
    /** The message at Name after a submit with no name (row 42m). */
    nameRequired: 'Enter a name. It becomes the agent’s ID.',
    /** The message at Name when it holds no letter or digit an identifier could be made of. */
    nameNeedsLetters: 'Use letters or numbers in the name. It becomes the agent’s ID.',
    /** The message at Name when the identifier it sets is taken (rows 42n, 14u). */
    nameTaken: (name: string): string =>
      `An agent named ${name} already exists. Pick another name.`,
    /** The message at Model after a submit with no model, or one that cannot be saved (row 42m). */
    modelRequired: 'Choose a model so the agent can answer.',
    /** What leads the link to Settings › Models under the abilities (row 41h). */
    notListed: 'Not listed? Connect a provider in',
    /** The model field when the catalog did not load (row 42v): a failure, so a danger callout. */
    modelsFailed: {
      placeholder: 'No models to show',
      title: 'Couldn’t load models',
      description: 'The provider list didn’t load. You can keep editing.',
      retry: 'Try again',
    },
    /** The Tools section while the catalog has not loaded: its tools come with its models. */
    toolsWaitOnModels: 'The tools load with the models.',
    /** The counter at the right of the Instructions label (row 41i), as two words. */
    instructionsFormat: 'Markdown',
    wordCount: (count: number): string => (count === 1 ? '1 word' : `${String(count)} words`),
    /** The count beside the Tools title (row 41k), such as `3 of 9`. */
    toolCount: (chosen: number, offered: number): string =>
      `${String(chosen)} of ${String(offered)}`,
    /** The tools table (rows 41k, 41l): its caption and columns. */
    toolsCaption: 'The tools this agent may call',
    columns: { tool: 'Tool', risk: 'Risk', asks: 'Asks' },
    /** The accessible name of a row's Asks select. */
    asksLabel: (tool: string): string => `When ${tool} asks first`,
    /** An Asks option; the tool's own default says so (row 41l). */
    asksOption: (level: string, isDefault: boolean): string =>
      isDefault ? `${level} (default)` : level,
    /** The note under the tools table (row 41m). */
    asksNote:
      'Each Asks level starts at the tool’s default and is set here with one select per row while the agent is new; once it is saved, the Access tab owns the levels and every change there saves a version.',
    /** The sticky bar's status while a save is in flight (rows 43j, 14w). */
    saving: 'Saving…',
    /** The banner's text when the server failed a save (row 42w), or did not answer at all. */
    serverError: (status: number | undefined): string =>
      `${serverFailure(status)} Nothing was changed. What you typed is still here.`,
    /** What the form says when a save has had no answer for 15 seconds (row 14x). */
    timedOut: 'Couldn’t confirm the save. Your changes are still here.',
    tryAgain: 'Try again',
    /** The question before leaving a form that differs from what was saved (rows 42o, 42p). */
    leave: {
      title: 'Leave without saving?',
      description: (changed: readonly string[]): string =>
        `This agent has changes that aren’t saved: ${nameList(changed)}. Leaving discards them.`,
      keep: 'Keep editing',
      discard: 'Discard and leave',
    },
  },
  /**
   * The Edit agent form (`/agents/:agent/edit`, board PageAgentEditor, rows 41q to 43k): the line
   * under the heading, the read-only lines that stand for what the Settings and Access tabs own (the
   * model, the tools, the guardrails and the spend limit), the reference documents, the block that
   * holds the delete, the sticky bar's saved status, and what the form says while the agent loads.
   * Every separator is a comma or a full stop, never a middle dot.
   */
  edit: {
    /** The line under the heading (row 41q). */
    subtitle:
      'Changes are saved as a new version. Running chats keep the version they started with.',
    /** The same line while a save is in flight, naming the version it makes (row 43k). */
    subtitleSaving: (revision: number): string =>
      `Changes are saved as a new version (Version ${String(revision)} once this finishes).`,
    /** The message at Name when a saved agent's name is emptied and Save is pressed (row 41s). */
    nameRequired: 'Enter a name.',
    /** The label before the saved identifier, which is shown small and monospaced (row 41s). */
    idLabel: 'ID',
    /** The replacement identifier that will take effect only when Save succeeds. */
    pendingIdLabel: 'Pending ID',
    pendingIdDescription: 'Applies when you save.',
    /** The title of the confirmation that stages a saved agent ID change. */
    changeIdTitle: (name: string): string =>
      name === '' ? 'Change saved agent ID' : `Change ID for ${name}`,
    changeIdAction: 'Change ID',
    newIdLabel: 'New ID',
    changeIdDescription: 'This stages the saved identifier until Save.',
    renameImpact: {
      loading: 'Checking what Save will update.',
      unavailable: 'The rename impact could not be checked. Close this dialog and try again.',
      noRewrites: 'Save will update no schedules, workflows, or hooks.',
      rewrites: (references: string): string => `Save will automatically update ${references}.`,
      blocked: 'Save cannot apply this ID change:',
    },
    /** The sticky bar's status for the version the agent is at (row 41y). */
    saved: (revision: number): string => `Saved, Version ${String(revision)}`,
    /** The sticky bar after a save that was not made: that nothing was saved, and why (COR-3748). */
    notSaved: {
      because: (reason: string): string => `Not saved. ${reason}`,
      /** The reason when the server failed the save, or did not answer at all. */
      serverFailure,
      changedElsewhere: 'Not saved. The file has changed since this page opened.',
      document: (name: string): string => `Not saved, because ${name} couldn’t be added.`,
      /** Leads from the bar to what happened to the document. */
      showDocument: 'Go to reference documents',
    },
    /** The sticky bar says that the staged identifier still needs the ordinary Save. */
    pendingSave: (identifier: string, revision: number | undefined): string =>
      revision === undefined
        ? `ID change to ${identifier} is pending. Save to apply.`
        : `Version ${String(revision)} is saved. ID change to ${identifier} is pending. Save to apply.`,
    /** What the form announces and the sticky summary reads while the agent loads (rows 43h, 43i). */
    loading: 'Loading agent',
    /**
     * The model of a saved agent (row 41u): read-only text, with where to change it. The model is
     * saved on the Settings tab, so a person who cannot save here because of it is sent there.
     */
    model: {
      /** The model's name and its provider's, as one line. */
      value: (model: string, provider: string): string => `${model}, ${provider}`,
      /** The note under the model: a link on "Settings tab" sits between these two halves. */
      changeLead: 'Change it on the ',
      settingsTab: 'Settings tab',
      changeTail: '; a saved agent’s model is saved there.',
      /** The notice when the agent's own model is only turned off: a save keeps it. */
      keptNotice: (model: string, reason: string): string =>
        `This agent’s model, ${model}, is not offered now. ${reason} Saving keeps it.`,
      /** The notice when the model policy forbids it: a save is refused and a run fails. */
      refusedNotice: (model: string, reason: string): string =>
        `This agent’s model, ${model}, is not offered now. ${reason} Saving is refused and a run fails until another model is chosen on the Settings tab.`,
      /** The notice when the model is retired or gone from the catalog: a save is refused. */
      replacementNotice: (model: string, reason: string): string =>
        `This agent’s model, ${model}, is not offered now. ${reason} Saving is refused until another model is chosen on the Settings tab.`,
    },
    /** The tools line (row 41v): the count, then a link on "Access tab" between these two halves. */
    tools: {
      count: (count: number): string => (count === 1 ? '1 tool.' : `${String(count)} tools.`),
      changeLead: 'Change on the ',
      accessTab: 'Access tab',
      changeTail: '.',
    },
    /** The guardrails and spend line (row 41w), then a link on "Access tab" and what a change there does. */
    guardrails: {
      summary: (guardrails: readonly string[], spendLimit: string | null): string =>
        `Guardrails: ${guardrails.length === 0 ? 'none' : guardrails.join(', ')}. Spend limit: ${spendLimit ?? 'none'}.`,
      /** Read-only money carries digit grouping ("$1,000,000"); an amount that is not a number reads as typed. */
      spendPerRun: (usd: string): string => {
        const amount = Number(usd);
        const text = Number.isFinite(amount)
          ? amount.toLocaleString('en-US', { maximumFractionDigits: 6 })
          : usd;
        return `$${text} per run`;
      },
      changeLead: 'Change on the ',
      accessTab: 'Access tab',
      changeTail: '. Changes there save a version on their own.',
    },
    /** The reference documents the file reads (row 41t); each can be removed with the next save. */
    references: {
      heading: 'Reference documents',
      note: 'Read with every chat',
      none: 'No reference documents',
      add: 'Add a document',
      /** The arriving row of a document on its way in (row 43b). */
      uploading: (name: string): string => `Adding ${name}`,
      cancelUpload: 'Cancel upload',
      /** Where the document would stand, over why it could not be added (COR-3748). */
      addFailed: (name: string): string => `Couldn’t add ${name}`,
      /** The sticky bar's status after Save while a document is on its way in (COR-3748). */
      saveWaits: 'Saves once the document is added',
      removeLabel: (path: string): string => `Remove ${path}`,
    },
    /** The demoted block at the foot of the form that holds the delete (row 41x). */
    deleteBlock: {
      title: 'Delete this agent',
      description: (name: string): string =>
        `${name} is an agent you created, so it can be deleted. Chats that already happened keep the version they used.`,
    },
  },
  /** The name a copy of an agent starts with. */
  copyName: (name: string): string => `${name} copy`,
  /** Duplicate (`/agents/new?from=`): what the page says about the agent it copies. */
  copy: {
    /** The line under the heading of a form filled from another agent. */
    from: (agent: string): string =>
      `Copied from ${agent}. Nothing is saved until you create the agent: name it, change what you like, then create it.`,
    /** What the page says when the agent to copy cannot be read, or has nothing to copy. */
    sourceFailed: {
      title: 'This agent could not be copied',
      description:
        'The agent could not be read, or it has no usable definition. Check that it exists and its file is valid, then try again.',
    },
    /** The tools of the original the catalog does not offer, so the copy leaves them out. */
    droppedTools: (tools: readonly string[]): string =>
      `${tools.length === 1 ? 'This tool is' : 'These tools are'} not offered by this installation, so the copy leaves ${tools.length === 1 ? 'it' : 'them'} out: ${tools.join(', ')}.`,
  },
  /**
   * Try it (COR-1911): a throwaway chat with the definition as it stands in the form, saved or
   * not. It writes no file and no memory, and ends when the drawer closes or the page is left.
   */
  try: {
    /** The header button that opens Try it below 1024px (rows 43t, 44a). */
    action: 'Try it',
    /** The title of the panel beside the form, and of the sheet (rows 41n, 43x). */
    title: 'Try it',
    /** Said when the agent names reference documents, which a trial runs without. */
    leftOut: (documents: readonly string[]): string =>
      `This agent reads ${documents.length === 1 ? 'a document' : 'documents'} that ${documents.length === 1 ? 'is' : 'are'} not available in a trial, so the trial runs without ${documents.length === 1 ? 'it' : 'them'}: ${documents.join(', ')}.`,
    /** The line under the title: what the trial runs on. */
    usesChanges: 'Uses your unsaved changes',
    /** Said beside `usesChanges` once the host reports a model provider with a key (rows 43g, 43x). */
    providerConnected: 'Provider connected',
    /** The line above an approval the test run is parked on (row 43d). */
    waitingOn: (tool: string): string => `Waiting on you for ${tool}`,
    /** The context line of an approval inside Try it: answering it runs the tool for real (row 43e). */
    testChat: 'Test chat, this runs for real',
    /** The accessible name of the sheet's Close control, which keeps the transcript (rows 43x, 43z). */
    closeSheet: 'Close',
    /** The page's subtitle on a tablet, where Try it opens from the header (row 44a). */
    subtitleTablet: 'An agent is a model with instructions and tools. Try it before you save.',
    /** The page's subtitle on a phone (row 43u). */
    subtitlePhone: 'An agent is a model with instructions and tools.',
    /** The new agent form's sticky status while nothing is saved yet (rows 43w, 44b). */
    notSavedYet: 'Not saved yet',
    messagePlaceholder: 'Send a test message',
    /** The line under the composer, said while no other status is. */
    hint: 'Tools run for real, under this agent’s approval rules. Test chats aren’t saved and leave no memories.',
    chatLabel: 'Trial chat',
    /** Ends the chat and starts a fresh one with the form as it is now. */
    startOver: 'Reset',
    /** The title of a test answer that failed, and what it adds to the reason: the trial saves nothing. */
    failureTitle: 'Couldn’t get an answer',
    nothingSaved: 'Nothing was saved.',
    tryAgain: 'Try again',
    /** The name of a tool call that is running, "Using Lookup order…", and one that finished. */
    usingTool: 'Using',
    usedTool: 'Used',
    /** Said when the form has changed since the trial chat started. */
    changed: 'The form changed after this chat started, so the agent here is the earlier version.',
    notRemoved: 'The trial chat could not be removed. It is left out of your chat list.',
    forbidden: 'This installation does not let you try agents.',
    failed: 'The agent could not be tried',
  },
  editHeading: (name: string): string => `Edit ${name}`,
  /** The accessible name of the form. */
  formLabel: 'Agent definition',
  /** The label before the agent's file path. */
  fileLabel: 'File',
  /**
   * The words that differ when the host keeps its state in a bucket (`mode: 'remote'` from
   * `/host/paths`). An agent is an object there, so it is not "a file". Everything not named here
   * is the same in both modes.
   */
  remote: {
    fileLabel: 'Stored in',
    noProvider: {
      description:
        'An agent needs a model to answer. This installation keeps its provider keys in its deployment, so connect one there, then check again.',
      configurationStep:
        'Put this in configuration.json in the bucket. If it exists, add the provider’s plugin to its plugins.',
      secretStep: 'Set the provider’s API key in the deployment, then restart the host.',
    },
  },
  /** The directory under the state directory that holds agent files, when the host does not say where. */
  fallbackDirectory: 'agents',
  /** The titles of the form's sections. */
  sections: {
    identity: 'Identity',
    model: 'Model',
    /** Over a new agent's two choices, whose first field is itself labeled "Model". */
    modelAndEffort: 'Model and effort',
    /** The same section for a Codex agent: its model, its folder and what it asks before doing. */
    modelAndPermissions: 'Model and permissions',
    instructions: 'Instructions',
    tools: 'Tools',
    limits: 'Guardrails and limits',
    /** Whether other agents can reach this one. */
    availability: 'Availability',
  },
  limits: {
    description:
      'What keeps a run in bounds. Leave a spend or tool field empty for no limit; the agent page shows what is set.',
    guardrailsLabel: 'Guardrails',
    guardrailsDescription:
      'Plugin guardrails the agent runs besides the default ones, as plugin:name, one per line.',
    stepLimitLabel: 'Steps per run',
    stepLimitDescription: 'The most steps one run may take. Empty uses the default of 25.',
    spendPerRunLabel: 'Spend per run (USD)',
    spendPerRunDescription: 'A run that reaches this stops.',
    spendPerChatLabel: 'Spend per chat (USD)',
    spendPerChatDescription: 'All the runs of one chat together. Needs a limit per run.',
    toolCallsLabel: 'Tool calls per run',
    toolCallsDescription: 'The most tool calls one run may make.',
    toolSecondsLabel: 'Tool time per run (seconds)',
    toolSecondsDescription: 'How long a run may keep calling tools, counted from its start.',
    errors: {
      guardrails: 'Write each guardrail as plugin:name, one per line.',
      stepLimit: (maximum: number): string => `Use a whole number from 1 to ${String(maximum)}.`,
      spend: (maximum: number): string => `Use an amount above 0, up to ${String(maximum)}.`,
      chatNeedsRun: 'Set a limit per run first: a chat limit sits on top of it.',
      toolCalls: (maximum: number): string => `Use a whole number from 1 to ${String(maximum)}.`,
      toolSeconds: (maximum: number): string =>
        `Use a number of seconds above 0, up to ${String(maximum)}.`,
    },
  },
  /** The keyboard shortcut's group in the `?` map. */
  shortcutGroup: 'Agent editor',
  nameLabel: 'Name',
  nameDescription: 'What people see.',
  identifierLabel: 'Identifier',
  identifierCreateDescription: 'The file name, without .md. Fixed once saved.',
  /** What an identifier that is not a file name gets at its field on submit (row 42y). */
  identifierInvalid: 'Use lowercase letters, numbers and hyphens, for example order-helper.',
  /** `new` is the address of the page that creates an agent, so an agent called `new` could never be opened. */
  identifierReserved:
    'This identifier is reserved: /agents/new is the page that creates an agent, so an agent called new could never be opened. Choose another.',
  /**
   * What a typed identifier the Bureau refused gets at its field (row 42y), whether a file or an
   * agent defined in code holds it. An identifier the name set says so at the name instead
   * (`newAgent.nameTaken`).
   */
  identifierTaken: (identifier: string): string =>
    `An agent with the ID ${identifier} already exists. Pick another ID.`,
  descriptionLabel: 'Description',
  /** The helper under Description (row 41f). */
  descriptionDescription: 'Shown in the agent list and when picking an agent.',
  modelLabel: 'Model',
  modelPlaceholder: 'Choose a model',
  /**
   * The model field's words (`agent-editor-model-field.svelte`): models grouped by provider, a
   * provider with no key disabled and pointing to Settings › Models, a model that is not offered
   * disabled with its reason, and the abilities of the chosen one.
   */
  model: {
    /** The option that stands for a provider with no key. */
    notConnected: (provider: string): string => `${provider} is not connected`,
    /** The placeholder of the search field in the open model list. */
    searchPlaceholder: 'Search models',
    /** What the unconnected option says, in the provider's own noun (row 42e): a GPT model, a Gemini model. */
    notConnectedDescription: (provider: string): string => {
      const nouns: Readonly<Record<string, string>> = {
        anthropic: 'Claude model',
        openai: 'GPT model',
        gemini: 'Gemini model',
      };
      const noun = Object.hasOwn(nouns, provider) ? (nouns[provider] ?? 'model') : 'model';
      return `Connect in Settings › Models to choose a ${noun}.`;
    },
    /** What precedes the link to Settings › Models when a provider is not connected. */
    unconnectedLead: (providers: readonly string[]): string => {
      const names = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(
        providers,
      );
      return providers.length === 1
        ? `${names} is not connected. Connect it in`
        : `${names} are not connected. Connect them in`;
    },
    settingsLink: 'Settings › Models',
    /** Why a model is listed and cannot be chosen. */
    reasons: {
      'provider-denied': 'The model policy does not allow this provider.',
      'model-denied': 'The model policy does not allow this model.',
      'turned-off': 'Turned off in Settings › Models.',
      retired: 'Retired by its provider.',
      'not-in-catalog': 'This installation no longer offers this model.',
    },
    abilitiesLabel: 'Abilities of the chosen model',
    abilities: {
      tools: 'Tools',
      images: 'Images',
      structuredOutput: 'Structured output',
      streaming: 'Streaming',
    },
    textOnly: 'Text only',
    context: (size: string): string => `${size} context window`,
    maxOutput: (size: string): string => `${size} largest answer`,
  },
  /**
   * The default effort field (`agent-editor-effort-field.svelte`): the reasoning effort a chat of
   * the agent starts at, limited to what the chosen model supports.
   */
  effort: {
    label: 'Default effort',
    description:
      'How hard a chat of this agent thinks until the person changes it in the chat. None leaves the provider’s own default.',
    /** The option that leaves the file without an effort. */
    none: 'None',
    /** The select's note for a model that has no effort control. */
    notSupportedByModel: 'This model does not support a default effort.',
    /** What the field says when a change of model dropped an effort the new model cannot do. */
    cleared: (effort: string, model: string): string =>
      `${effort} effort is not supported by ${model}, so the default effort was cleared. Choose another, or leave it as None.`,
    /** Why the effort the file holds cannot be saved with the file's own model. */
    unsupported: (effort: string, model: string): string =>
      `${model} does not support ${effort} effort. Choose another effort or None, or choose another model.`,
  },
  /**
   * What the page shows instead of the form when the catalog holds no model: an agent cannot be
   * saved without one, and nothing in the application can add a provider.
   */
  noProvider: {
    title: 'No model provider yet',
    /** What the card says under its title (row 42b). */
    description:
      'An agent needs a model to answer. Connect a provider in Settings › Models; you return to this form afterwards.',
    configurationStep:
      'Put this in the configuration file. If the file exists, add the provider’s plugin to its plugins.',
    /** Where or how a key is stored is never said (owner, 2026-11-19): no secret reference renders. */
    secretStep: 'Save the provider’s API key in Settings › Models.',
    /** The Copy button beside the configuration file's location. */
    copyConfigurationFile: 'Copy configuration file location',
    restartStep: 'Restart the host, then check again.',
    reload: 'Check again',
    snippetLabel: 'Provider configuration',
    /** The action that opens Settings › Models, which returns to the form once a provider is connected. */
    connectAction: 'Connect a provider',
    /** What leads the steps for a person who would rather edit the files. */
    byHand: 'Or set it up by hand:',
  },
  noTools: 'This installation offers no tools.',
  /** What the list says when the agent has no tool yet. */
  noToolsChosen: 'No tools chosen. The agent can reply, but it cannot call anything.',
  /** The action that opens the picker. */
  addToolsAction: 'Add tools',
  /** The marker on a tool that asks before it runs, and on one that never runs. */
  toolStanding: {
    'asks-first': 'Asks first',
    blocked: 'Blocked',
  },
  /** The tool picker (`Add tools`): a search over every tool the installation offers, grouped by source. */
  toolPicker: {
    title: 'Add tools',
    done: 'Done',
    searchLabel: 'Search tools',
    searchPlaceholder: 'Search by name, description or source',
    /** Announced as the search narrows. */
    resultCount: (count: number): string => (count === 1 ? '1 tool' : `${String(count)} tools`),
    /** The level a tool starts at once picked: "Asks: On changes" (rows 42h to 42j). */
    asks: (level: string): string => `Asks: ${level}`,
    noMatchesTitle: (search: string): string => `No tools match “${search}”`,
    noMatchesDescription: 'Try a shorter word.',
    clearSearch: 'Clear search',
    /** The count in a group's heading, such as `2 of 5`. */
    groupCount: (chosen: number, total: number): string => `${String(chosen)} of ${String(total)}`,
    /** The heading of a saved tool source's group; the source is the identifier its tool names start with. */
    savedSource: (source: string): string => source,
  },
  /** The disclosure on a tool row that shows the full text the model is told about the tool. */
  toolDisclosure: 'What the agent is told',
  instructionsLabel: 'Instructions',
  instructionsDescription: 'What the agent should do. This is the body of its file.',
  a2aLabel: 'Available over A2A',
  a2aDescription:
    'Lets other agents and A2A clients find and call this agent. Chats with it work either way.',
  /** The action on the agent list that opens the form for a new agent. */
  newAction: 'New agent',
  /** The action on an agent's page that opens its editor. */
  editAction: 'Edit',
  /** The badge on an agent file the Bureau cannot use, in the agent list. */
  invalidBadge: 'Invalid file',
  forbidden: 'This installation does not let you change agents.',
  /** Save on the New agent form (row 42n): the sticky bar reads Cancel, then Save. */
  createAction: 'Save',
  saveAction: 'Save changes',
  cancelAction: 'Cancel',
  deleteAction: 'Delete agent',
  deleteDialog: {
    title: 'Delete this agent?',
    description: (name: string): string =>
      `This removes the file for ${name}. Runs that already happened keep the version they used.`,
    confirm: 'Delete agent',
  },
  /** The title of the banner above the form when a save failed (row 42w). */
  saveFailed: 'Couldn’t save the agent',
  deleteFailed: 'The agent was not deleted',
  stale: {
    title: 'This agent changed outside Interborough',
    description:
      'Its file was edited or replaced after this page loaded, so nothing was saved or deleted. Reloading shows what is on disk and discards your unsaved edits.',
    action: 'Reload from disk',
  },
  /** Over the host's own reason, for an agent this kind of host never runs (COR-3660). */
  unavailableHereTitle: 'This agent is unavailable on this install',
  /** An agent whose payer Codex isn't using now (COR-3265): the host's own message follows the title. */
  codexSetup: {
    title: 'Codex needs setup',
    action: 'Open model settings',
    /** Said after the host's message on the form for a copy, which can be saved all the same. */
    copy: 'You can still save this copy, but it can’t run until then.',
  },
  /** Who pays for a Codex agent, by what its file names (COR-3265). */
  codexPayer: {
    names: { plan: 'your ChatGPT plan', 'api-key': 'your OpenAI API key' },
    /** Under the model field of a new agent. */
    models: (payer: string): string => `The models Codex can run, on ${payer}.`,
    /** The read-only line of a saved agent. */
    saved: (payer: string): string => `Codex runs this agent on ${payer}.`,
  },
  invalid: {
    title: 'This agent’s file is invalid',
    description: 'Interborough cannot run it until the file is fixed. Edit the file, then reload.',
    unknownModel:
      'The model in this file is not available. Check available models in Settings › Models, update the model field in this file, then reload.',
    action: 'Reload from disk',
    fileLabel: 'File',
  },
  loadFailed: {
    title: 'The agent could not be loaded',
    description: 'The server did not answer. Check that the host is running, then try again.',
  },
} as const;

/**
 * The words the agent list and an agent's page use for what an agent is and has: its model, its
 * tools, and how much it has been used. Where an agent is defined is a fact for the developer, so
 * it is not worded.
 */
export const AGENTS_COPY = {
  modelLabel: 'Model',
  toolsLabel: 'Tools',
  skillsLabel: 'Skills',
  noTools: 'No tools',
  toolCount: (count: number): string => (count === 1 ? '1 tool' : `${count} tools`),
  chatCount: (count: number): string => (count === 1 ? '1 chat' : `${count} chats`),
  noChats: 'No chats yet',
  /** The line under the heading of the list (rows 12d and 36r). */
  subtitle: 'Agents run your chats, goals and schedules.',
  filtersLabel: 'Filter agents',
  searchLabel: 'Search agents',
  searchPlaceholder: 'Search agents',
  clearAction: 'Clear filters',
  /** What the segments choose, and the prefix of the narrow form's select: "Status: Available". */
  statusLabel: 'Status',
  /** The segments of the list: every agent, and the ones that can run (row 11c). */
  segments: { all: 'All', available: 'Available' },
  /** The card of the agents that can run, and the card of the ones a disabled plugin holds back (rows 36d and 36j). */
  groups: {
    availableCount: (count: number): string => `Available ${String(count)}`,
    sortedBy: 'Sorted by last activity',
    unavailableCount: (count: number): string => `Unavailable ${String(count)}`,
    /** Why the agents of the second card cannot run, and what brings them back. */
    held: (plugins: readonly string[], agents: number): string =>
      `${agents === 1 ? 'Its plugin' : plugins.length === 1 ? 'Their plugin' : 'Their plugins'}, ${nameList(plugins)}, ${plugins.length === 1 ? 'is' : 'are'} disabled. ${agents === 1 ? 'Chats with this agent are' : 'Chats with these agents are'} read-only until you enable ${plugins.length === 1 ? 'it' : 'them'} and restart.`,
    availableLabel: 'Available agents',
    unavailableLabel: 'Unavailable agents',
  },
  /** A row of the list (rows 36f to 36k, 37d and 37f). */
  row: {
    /** The words after the chat count of an agent the host ships itself (row 36g). */
    builtIn: 'Built in',
    /** The status of an agent a person disabled (COR-2429). */
    disabled: 'Disabled',
    noActivity: 'No activity yet',
    yesterday: 'Yesterday',
    memoryOf: (agent: string): string => `Memory of ${agent}`,
    newChatWith: (agent: string): string => `New chat with ${agent}`,
    editAgent: (agent: string): string => `Edit ${agent}`,
    /** Why New chat is held while no provider can answer (row 11e). */
    connectToChat: 'Connect a provider to start a chat',
  },
  /** Nothing has been created, and no plugin holds any agent back (row 36m). */
  empty: {
    title: 'No agents yet',
    description: 'An agent is a model with instructions and tools. Create one to chat with it.',
    addPlugin: 'Add a plugin',
    /** The closed row under the state that opens to the folder agent files are read from. */
    files: {
      label: 'Where agent files live',
      lead: 'Interborough reads agents from',
      copyLabel: 'Copy the folder',
      copiedLabel: 'Folder copied',
    },
  },
  /** Every agent is held back by a disabled plugin (row 36o). */
  onlyUnavailable: {
    title: 'No agent can run yet',
    // Two agents are named; more are counted, because a centered list of names is hard to read.
    description: (agents: readonly string[], plugins: readonly string[]): string =>
      `${agents.length > 2 ? `${String(agents.length)} agents` : nameList(agents)} ${agents.length === 1 ? 'is' : 'are'} held back while ${nameList(plugins)} ${plugins.length === 1 ? 'is' : 'are'} disabled.`,
  },
  /** Only the host's own agents exist (row 12c): a compact line beneath them. */
  noneOfYours: {
    title: 'No agents of your own yet',
    description: 'Built-in agents are ready; add your own for work they don’t cover.',
  },
  noMatch: {
    title: 'No agent matches this search',
    description: 'Change the search to see more agents.',
  },
  loading: 'Loading agents',
  stillLoading: 'Still loading agents. This is taking longer than usual.',
  /** The accessible name of the list of agent files the Bureau cannot use. */
  invalidListLabel: 'Agent files with a problem',
  /** The heading and accessible name of the agents this kind of host never runs (COR-3660). */
  unavailableHereLabel: 'Unavailable on this install',
  /** The heading and accessible name of the agents that wait to be set up (COR-3265, COR-3670). */
  needSetupLabel: 'Agents that need setup',
  /** The badge of one that waits for something other than Codex. */
  needsSetupBadge: 'Needs setup',
  /** The Memory tab with the agent's memory count; `more` is true when pages of it are unread. */
  memoryWithCount: (shown: number, more: boolean): string => `Memory ${shown}${more ? '+' : ''}`,
  fileVersion: 'File version',
  history: 'History',
  /**
   * Enabling the plugin behind the unavailable agents, from the list (rows 36x, 36y, 37g and 37h):
   * the question Settings › Plugins asks, with the effect on running work in an inset note.
   */
  enable: {
    action: 'Enable and restart',
    title: (plugins: readonly string[]): string => `Enable ${nameList(plugins)} and restart?`,
    description: (plugins: readonly string[], agents: readonly string[]): string =>
      `Plugins load at startup, so Interborough restarts to load ${nameList(plugins)}.${agents.length === 0 ? '' : ` ${nameList(agents)} ${agents.length === 1 ? 'becomes' : 'become'} available afterwards.`}`,
    /** The runs going now, said first when there are any; the note never says that nothing is running. */
    running: (runs: number): string =>
      runs === 1 ? '1 run is running now.' : `${String(runs)} runs are running now.`,
    /** What a restart does to work in flight: running work resumes and reviews keep waiting. */
    work: (waiting: number): string =>
      `Running work picks up where it stopped; reviews stay waiting${waiting === 0 ? '' : ` (${String(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting on you)`}. Interborough reconnects on its own when it is back.`,
    confirm: 'Enable and restart',
    /** The bold lead of the failure callout, and what it says when nothing was restarted. */
    failedTitle: (plugin: string): string => `Couldn’t enable ${plugin}.`,
    failedReason: (reason: string): string =>
      `${reason.endsWith('.') ? reason : `${reason}.`} Nothing was restarted and nothing changed.`,
    unknownReason: 'The host did not accept the change.',
    /**
     * The lead of the banner when the switch was saved and the host would not restart: the reason
     * after it is `RESTART_COPY.refusal`, which says to restart it where it runs.
     */
    notRestartedTitle: (plugins: readonly string[]): string =>
      `${nameList(plugins)} ${plugins.length === 1 ? 'is' : 'are'} switched on, but Interborough has not restarted.`,
    openPlugins: 'Open Plugins',
    /** The success banner after the host is back; Settings › Plugins draws the steps of the restart (row 37a). */
    back: (plugins: readonly string[], agents: readonly string[]): string =>
      `${nameList(plugins)} ${plugins.length === 1 ? 'is' : 'are'} on.${agents.length === 0 ? '' : ` ${nameList(agents)} ${agents.length === 1 ? 'is' : 'are'} available again.`}`,
  },
} as const;

/** Words joined as a sentence says them, the last pair with "and" and no comma before it: "A, B and C". */
function joinedWithAnd(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}

/**
 * The behaviors of a code agent that an agent file cannot state, by the names the Bureau uses on
 * the wire, in a person's words: each is a name and what the copy does instead. A `Record`, so a
 * sixth name here fails the type-check until it has words; a name the Bureau adds first is shown as
 * it is by {@link droppedBehaviorWords}, never left out.
 */
const DROPPED_BEHAVIOR_WORDS: Record<
  'generate' | 'stopWhen' | 'approvals' | 'outputSchema' | 'guardrails',
  { readonly name: string; readonly effect: string }
> = {
  guardrails: { name: 'Guardrails.', effect: 'The copy runs only the default guardrails.' },
  approvals: { name: 'Asks.', effect: 'Every tool in the copy starts at its default.' },
  outputSchema: { name: 'Structured output.', effect: 'The copy’s replies have no fixed shape.' },
  stopWhen: { name: 'When it stops.', effect: 'The copy stops at its step limit.' },
  generate: {
    name: 'Its own way of answering.',
    effect: 'The copy answers with a model instead.',
  },
};

/**
 * One item of the Duplicate confirmation: the name in bold and the sentence after it. A name the
 * page has no words for is its own name with no sentence, so nothing the Bureau says is lost is hidden.
 */
export function droppedBehaviorWords(wireName: string): {
  readonly name: string;
  readonly effect: string | null;
} {
  const known: ReadonlyMap<string, { readonly name: string; readonly effect: string }> = new Map(
    Object.entries(DROPPED_BEHAVIOR_WORDS),
  );
  return known.get(wireName) ?? { name: wireName, effect: null };
}

/** The words of an agent's page: its tabs, the controls over its chats, its instructions and its settings. */
export const AGENT_PAGE_COPY = {
  tabsLabel: 'Sections of this agent',
  /** Each tab's name, in the tab bar, in the narrow form's select and as the last breadcrumb. */
  tabs: {
    chats: 'Chats',
    instructions: 'Instructions',
    access: 'Access',
    hooks: 'Hooks',
    memory: 'Memory',
    settings: 'Settings',
  },
  /**
   * The header every tab shares (board PageAgent, rows 38a to 38c): the status line under the
   * description, which names what the agent's chats are doing and then how many there are, and the
   * reason an agent that needs a model cannot answer while no provider is connected.
   */
  header: {
    waiting: 'Waiting on you',
    running: 'Running',
    unavailable: 'Unavailable',
    noChats: 'No chats yet',
    /**
     * The status line's count reads as the agent list's does ("4 chats", rows 38b and 46g). It
     * covers only the chats the person started, and says so on the count itself, with how the
     * Chats tab's own count differs: theirs from every origin, archived ones left out.
     */
    chatsStartedNote:
      'Counts only the chats you started. The Chats tab also counts schedule and goal chats, but not archived ones.',
    /** Before the link that fixes it. */
    needsProvider: 'Needs a model provider.',
    connectProvider: 'Connect a provider',
    /**
     * The line on a copy whose source has changed since the copy was made: "Copied from Triager at
     * 1.0.0. It is at 1.1.0 now." The source's name is the link between `lead` and the rest. The
     * source's version is shown as it is written, never as "Version N", which on this page is the
     * copy's own saved revision. A source whose version is a file's fingerprint has no number to
     * show, so the line says only that it changed.
     */
    copiedFrom: {
      lead: 'Copied from',
      changedFrom: (then: string, now: string): string => ` at ${then}. It is at ${now} now.`,
      changed: '. It has changed since.',
    },
  },
  /**
   * What a tab body shows when it has nothing to show yet or its read failed (board PageAgent,
   * "Loading" and "Error" frames, rows 39e to 39g). The header and the tab bar stay as they are.
   */
  tabState: {
    loading: (tab: string): string => `Loading ${tab}`,
    stillLoading: 'Still loading this tab. This is taking longer than usual.',
    failedTitle: 'Couldn’t load this tab',
    failedDescription: (status: number | undefined): string =>
      status === undefined
        ? 'The server didn’t answer. Nothing you did caused it.'
        : `The server answered with an error (${String(status)}). Nothing you did caused it.`,
    /** The tab still shows what it last loaded, and the banner over it says when that was. */
    staleTitle: 'Couldn’t refresh this tab.',
    staleSubject: 'this tab',
  },
  /**
   * An agent whose plugin is disabled (board PageAgent, "Agent from a disabled plugin", rows 39c and
   * 39d): it can be read and duplicated, and the banner over each tab says why it cannot run.
   */
  unavailable: {
    title: (agent: string): string => `${agent} isn’t available`,
    description: (plugin: string): string =>
      `Its plugin, ${plugin}, is disabled. Chats stay readable; sending, approving and running need the agent.`,
    enable: 'Enable and restart',
    /** Why New chat is held: the reason its tooltip gives. */
    newChatReason: (plugin: string): string => `Enable ${plugin} to start a chat`,
    /**
     * The one muted line on a tab of such an agent: the reason (`Plugin Demo is disabled`, as the
     * Bureau says it) and why the tab is read-only, with Duplicate in the header the way to a copy.
     */
    readOnly: (plugin: string): string =>
      `Plugin ${plugin} is disabled, so this agent can’t be changed here. Duplicate it to make a copy you can edit.`,
  },
  /**
   * The Chats tab (board PageAgent, rows 38e to 38g and 39p): one filter row of the state segments
   * with their counts, a search, Started by and Sort by, over the chats under day bands. Sort by
   * reads "Newest first" while it is clear: the chats by their last activity.
   */
  chats: {
    filtersLabel: 'Filter this agent’s chats',
    stateLabel: 'Status',
    states: { all: 'All', 'needs-you': 'Waiting on you', running: 'Running' },
    searchLabel: 'Search chats by title',
    searchPlaceholder: 'Search chats',
    startedByLabel: 'Started by',
    startedByAnyone: 'Anyone',
    startedBy: { chat: 'You', schedule: 'A schedule', goal: 'A goal' },
    sortLabel: 'Sort by',
    sortDefault: 'Newest first',
    sorts: { newest: 'Newest started', oldest: 'Oldest first' },
    emptyTitle: 'No chats yet',
    emptyDescription: (agent: string): string => `Chats with ${agent} appear here, newest first.`,
    /** The empty state of an agent whose plugin is disabled: no chat can start, so it names the way back. */
    unavailableDescription: (plugin: string): string => `Enable ${plugin} to start a chat.`,
    filteredTitle: 'No chats match',
    filteredDescription: 'None of this agent’s chats match these filters.',
    clearFilters: 'Clear filters',
  },
  /**
   * Duplicate on an agent defined in code or kept in a file: opens the form for a new agent filled
   * from it. The copy is named there, so nothing exists until it is created.
   */
  duplicate: 'Duplicate',
  /** A plugin's agent: read-only, with Duplicate to make a copy the owner can edit (COR-1873). */
  plugin: {
    duplicate: 'Duplicate',
    /** The one muted line on each tab of a plugin's agent that is a file, which the page cannot change. */
    note: (plugin: string): string =>
      `The ${plugin} plugin ships this agent, so it is read-only. Duplicate it to make a copy you can edit.`,
    /**
     * The one muted line on each tab of an agent defined in code that the page can change
     * (COR-2229): a running plugin's, named by its title, or a built-in agent.
     */
    overridable: (plugin: string | null): string =>
      plugin === null
        ? 'This agent is built in. Your changes are saved as versions over its own settings.'
        : `${plugin} ships this agent. Your changes are saved as versions over its own settings.`,
    /**
     * After that line on the Access tab, when the agent states Asks or guardrails of its own: a save
     * of either replaces the agent's whole set, so the tab leaves them as they are. A change to the
     * tools drops the agent's own Asks too, so the tools stay with them.
     */
    overridableKept: (kept: readonly string[]): string => {
      const names = kept.flatMap((key) => (key === 'approvals' ? ['tools', 'Asks'] : [key]));
      return `Its own ${nameList(names)} stay as they are here, because a change would replace all of them.`;
    },
    replaceAsks: 'Replace its Asks',
    exists: (name: string): string =>
      `You already have an agent named ${name}. Open it, or rename or delete it to duplicate this one again.`,
    notLoaded: 'This agent is not loaded now, so it cannot be duplicated.',
    forbidden: 'You may not add agents.',
    failed: 'The agent could not be duplicated.',
    /**
     * The question before a copy that leaves something out: the Bureau states what the copy loses
     * before any write, and the list is each item's name and what the copy does instead.
     */
    confirm: {
      title: (agent: string): string => `Duplicate ${agent}?`,
      description:
        'The copy is an agent file you can edit. A file can’t hold everything this agent does in code, so the copy leaves these out.',
      busy: 'Duplicating…',
      errorTitle: 'Couldn’t duplicate the agent.',
    },
  },
  /**
   * The Instructions tab (board PageAgent, rows 38i, 38j and 39r): the version line, the agent
   * file's body as a document, and the reference documents it reads, which are changed in the
   * editor, so the tab only lists them.
   */
  instructions: {
    heading: 'Instructions',
    builtIn: 'This agent is built in, so its instructions cannot be edited here.',
    /** The line over the document of a code agent the page can change: where its instructions are edited (COR-2229). */
    changeBefore: 'Change them on the ',
    changeSettings: 'Settings tab',
    changeAfter: '.',
    emptyTitle: 'No instructions',
    emptyDescription: 'This agent has no instructions of its own.',
    emptyAction: 'Add instructions',
    /** The line over the document: "Version 4, saved Oct 29 by you". A save made by editing the file has no person to name. */
    version: (revision: number, saved: string, byYou: boolean): string =>
      `Version ${String(revision)}, saved ${saved}${byYou ? ' by you' : ' in the file'}`,
    referencesHeading: 'Reference documents',
    referencesDescription: 'Read with every chat',
    referencesNote:
      'Documents are added and removed in the editor, so each change becomes a version.',
    editAgent: 'Edit agent',
    /** The one muted line of an agent that reads no document: the editor, its one link, between the two halves. */
    noReferencesBefore: 'None added. Add one in ',
    noReferencesEditor: 'the editor',
    noReferencesAfter: '.',
    /** The same line for a plugin's agent, whose file the page cannot change, so it links nowhere. */
    noReferencesReadOnly: 'None added.',
  },
  /**
   * The Access tab (board PageAgent, rows 38l to 40c; board ResponsiveAndDark, rows 07a and 07b): a
   * toolbar with a search, a segment per source and the one allowed count, the tools in collapsible
   * groups with a leading allow box and an Asks select on each row, the skills, then Guardrails and
   * spend. Each change saves at once as a new version, and each row says when its own save is in
   * flight or failed.
   */
  access: {
    heading: 'Access',
    builtIn: 'This agent is built in, so its access cannot be changed here.',
    loadFailed: 'The access settings could not be loaded.',
    invalid: 'This agent’s file has a problem, so its access cannot be changed until it is fixed.',
    forbidden: 'You may not change this agent.',
    /** Under the row whose change was refused, in the table as the agent is now (COR-3748). */
    changedElsewhere:
      'This agent was saved somewhere else, so your last change was not saved. The table shows its access as it is now.',
    /** The same when more than one change was refused, under the last one's row. */
    changesElsewhere:
      'This agent was saved somewhere else, so your latest changes were not saved. The table shows its access as it is now.',
    /** Under the row whose change could not be saved, once the table was filled again since. */
    notSaved: (several: boolean): string =>
      `${several ? 'Your latest changes were' : 'Your last change was'} not saved. The table shows this agent’s access as it is now.`,
    /** The toolbar over the table (row 38l): the search, the source segments, and the allowed count. */
    toolbarLabel: 'Filter tools',
    searchLabel: 'Search tools by name',
    searchPlaceholder: 'Search tools',
    sourceLabel: 'Source',
    all: 'All',
    /** The one allowed count, at the right of the toolbar: "3 of 9 allowed". */
    toolCount: (allowed: number, total: number): string =>
      `${String(allowed)} of ${String(total)} allowed`,
    /** Beside the count once a change saved, and the toast that says the same (row 39h). */
    saved: (revision: number | null): string =>
      revision === null ? 'Saved' : `Saved as Version ${String(revision)}`,
    viewVersions: 'View versions',
    /** What the offline banner names as the data it still shows (row 40b). */
    offlineSubject: 'Access',
    tableCaption: 'The tools this agent may call, and when each asks first',
    /** The table's columns (row 38m); the first holds each row's allow box. */
    columns: {
      allow: 'Allowed',
      tool: 'Tool',
      does: 'What it does',
      risk: 'Risk',
      asks: 'Asks',
    },
    /** The accessible name of a row's allow box. */
    allowLabel: (tool: string): string => `Allow ${tool}`,
    /** The accessible name of a row's Asks select. */
    asksFirstLabel: (tool: string): string => `When ${tool} asks first`,
    approvals: {
      never: 'Never',
      'on-changes': 'On changes',
      always: 'Always',
      blocked: 'Blocked',
    },
    /** An Asks option; the tool's own default says so (row 38p). */
    asksOption: (level: string, isDefault: boolean): string =>
      isDefault ? `${level} (default)` : level,
    /** Under `never`, for a tool that declares no tier: Armorer still asks about a call it cannot classify. */
    neverUnclassifiedHint:
      'This tool declares no tier, so it still asks before every call, even here.',
    /** A group's header after its source: how many of its tools are allowed (row 38m). */
    groupCount: (allowed: number, total: number): string =>
      `${String(allowed)} of ${String(total)} tools allowed`,
    /** The group of tools the file lists that the host no longer offers. */
    notInCatalogGroup: 'No longer offered',
    notInCatalog: 'Not offered by this host any more',
    noToolsTitle: 'This host offers no tools',
    noToolsDescription: 'Tools come from the host’s plugins and saved tool sources.',
    noMatchTitle: 'No tools match',
    noMatchDescription: 'No tool’s name matches this search in this source.',
    clearSearch: 'Clear search',
    /** A row's own state while its change is saved (row 39j). */
    saving: 'Saving…',
    /** The line under a row whose save failed (row 39k), before its Try again link. */
    failed: (subject: string, restored: string): string =>
      `Couldn’t save ${subject}. It went back to ${restored}.`,
    retry: 'Try again',
    /** What a failed allow box or guardrail box went back to. */
    restoredAllowed: 'allowed',
    restoredNotAllowed: 'not allowed',
    restoredOn: 'on',
    restoredOff: 'off',
    /** The Skills group (row 38q): its title and the note after it; skills are not counted with the tools. */
    skillsTitle: (count: number): string => (count === 1 ? '1 skill' : `${String(count)} skills`),
    skillsNote: 'They follow the tools they use.',
    skillWord: 'Skill',
    /** The Risk cell of a skill: it has no risk of its own. */
    skillRisk: '—',
    skillAsks: 'Follows its tools',
    /** A skill the agent's file defines itself (sweep S65), listed above the host's. */
    definedInFile: 'Defined in this file',
    grantLabel: (skill: string): string => `Grant ${skill}`,
    skillsLoadFailed: 'The skills could not be loaded.',
    /** The section under the table (row 38r). */
    guardrailsHeading: 'Guardrails and spend',
    guardrailsLabel: 'Guardrails',
    guardrailsNote: 'Guardrails come from enabled plugins. The default ones always run.',
    noGuardrails: 'No enabled plugin offers a guardrail.',
    guardrailsLoadFailed: 'The guardrails could not be loaded.',
    /** A guardrail the file lists that no enabled plugin offers now. */
    guardrailMissing: 'Not offered by an enabled plugin',
    spendLabel: 'Spend limit per chat',
    spendRunLabel: 'Spend limit per run',
    spendPlaceholder: 'No limit',
    spendUnit: 'USD',
    spendNote: 'Stops and asks when reached.',
    /** What a failed spend limit is called, and what it went back to when it had none. */
    spendSubject: 'the spend limit',
    spendRunSubject: 'the per-run spend limit',
    spendRunRequiresChatClear: 'Clear the chat limit before removing the run limit.',
    noLimit: 'No limit',
    /** The question before the tab is left while a change may not arrive without it (COR-3748). */
    leave: {
      title: 'Leave before your changes are saved?',
      description:
        'Changes to this agent’s access are still being saved. If you leave now, some may not be saved, and you won’t be told.',
      stay: 'Stay on Access',
      confirm: 'Leave anyway',
    },
  },
  settings: {
    heading: 'Settings',
    modelLabel: 'Model',
    /** The model a chat starts on and its provider, as the Model section names them (row 38u). */
    modelLine: (model: string, provider: string): string => `${model}, ${provider}`,
    /** The models a chat may change to (row 38v). */
    modelsLabel: 'Can switch to',
    modelsNote: 'Models a chat may change to.',
    addModel: 'Add a model',
    removeModel: (model: string): string => `Remove ${model}`,
    /** The provider of the agent's model holds no key (row 38u). */
    noProvider: {
      title: (provider: string): string => `${provider} isn’t connected`,
      description: (agent: string): string =>
        `${agent} can’t answer until a provider is connected. Connect one in Settings › Models.`,
      action: 'Connect a provider',
    },
    effortLabel: 'Effort',
    stepLimitLabel: 'Step limit',
    stepLimitNote: 'Most steps one run may take.',
    /** What an empty Step limit runs at: Operative's default. */
    stepLimitPlaceholder: (steps: number): string => `${String(steps)} (default)`,
    /** What a Step limit that is not a whole number from 1 to the bound says at the field (row 39s). */
    stepLimitError: (maximum: number): string =>
      `Enter a whole number from 1 to ${String(maximum)}. A run stops after this many steps.`,
    /** The step limit of an agent whose file sets none: Operative's default applies. */
    stepLimitDefault: (steps: number): string => `Default (${String(steps)} steps)`,
    defaultEffortLabel: 'Default effort',
    none: 'No limit',
    notSet: 'Not set',
    builtIn: 'This agent is built in, so its settings cannot be changed here.',
    /**
     * The Instructions section of a code agent's form (COR-2229): its instructions are changed here,
     * and saved with the rest by the one Save changes. An agent file's are changed in the editor.
     */
    instructionsHeading: 'Instructions',
    instructionsLabel: 'Instructions',
    instructionsNote:
      'Used in place of the agent’s own while this version is current. Leave it empty to use the agent’s own.',
    /** The model of an agent that names none, such as a scripted one. */
    modelNone: 'No model',
    /** What the Model select shows while the agent names no model. */
    modelChoose: 'Choose a model',
    /** The form's actions and what a save makes (row 38w). */
    save: 'Save changes',
    discard: 'Discard',
    /** Why Save changes is off. */
    unchanged: 'No changes to save.',
    saveNote: (next: number | null): string =>
      next === null ? 'Saving makes a new version.' : `Saving makes Version ${String(next)}.`,
    saved: (revision: number | null): string =>
      revision === null ? 'Saved' : `Saved as Version ${String(revision)}`,
    saveFailed: 'The settings could not be saved.',
    /** What the leave question calls each part of the form. */
    parts: {
      instructions: 'Instructions',
      model: 'Model',
      models: 'Can switch to',
      effort: 'Effort',
      stepLimit: 'Step limit',
    },
    /** The question a tab switch asks while the form holds changes (row 39b). */
    leave: {
      title: 'Leave without saving?',
      description: (parts: readonly string[]): string =>
        `Settings has changes that aren’t saved: ${joinedWithAnd(parts)}. Leaving this tab discards them.`,
      stay: 'Stay on Settings',
      confirm: 'Discard and leave',
    },
    /** The block at the end of an agent the owner keeps (row 39a). */
    deleteHeading: 'Delete this agent',
    deleteNote: 'Its chats stay, read-only. Its versions and memories are deleted.',
    deleteAction: 'Delete agent',
    deleteFailed: 'The agent could not be deleted.',
    deleteDialog: {
      title: (name: string): string => `Delete ${name}?`,
      description: (chats: number | undefined, dependents: string): string => {
        const kept =
          chats === undefined || chats === 0
            ? 'Its chats stay, read-only.'
            : chats === 1
              ? 'Its 1 chat stays, read-only.'
              : `Its ${String(chats)} chats stay, read-only.`;
        const lost = 'Its versions and memories are deleted, and this can’t be undone.';
        return dependents === ''
          ? `${kept} ${lost}`
          : `${kept} ${lost} ${dependents} will stop finding it.`;
      },
      typeLabel: (id: string): string => `Type ${id} to confirm`,
      confirm: 'Delete agent',
    },
    /** What finds the agent, as the delete question names it: "1 workflow (Order refund)". */
    dependents: {
      schedule: (count: number): string =>
        count === 1 ? '1 schedule' : `${String(count)} schedules`,
      workflow: (count: number): string =>
        count === 1 ? '1 workflow' : `${String(count)} workflows`,
      hook: (count: number): string => (count === 1 ? '1 hook' : `${String(count)} hooks`),
      named: (counted: string, names: readonly string[]): string =>
        `${counted} (${names.join(', ')})`,
      joined: (groups: readonly string[]): string => joinedWithAnd(groups),
    },
    /**
     * The block at the end of an agent defined in code, which can be disabled but not deleted (row
     * 38y), and the question Disable agent asks (row 40d). Afterwards Enable agent sits where
     * Disable was.
     */
    disable: {
      heading: 'Disable this agent',
      note: (name: string, plugin: string | null): string =>
        `${name} ${plugin === null ? 'is built in' : `comes from ${plugin}`}, so it can be disabled but not deleted. Its chats stay, read-only, until you enable it again.`,
      action: 'Disable agent',
      enabledHeading: 'This agent is disabled',
      enabledNote: (name: string): string =>
        `${name} is disabled. Its chats stay, read-only, and nothing finds it until you enable it again.`,
      enable: 'Enable agent',
      failed: 'The agent could not be disabled.',
      enableFailed: 'The agent could not be enabled.',
      dialog: {
        title: (name: string): string => `Disable ${name}?`,
        description: (chats: number | undefined, dependents: string): string => {
          const kept =
            chats === undefined || chats === 0
              ? 'Its chats stay, read-only.'
              : chats === 1
                ? 'Its 1 chat stays, read-only.'
                : `Its ${String(chats)} chats stay, read-only.`;
          return dependents === ''
            ? `${kept} Nothing can start it until you enable it again.`
            : `${kept} ${dependents} will stop finding it until you enable it again.`;
        },
        confirm: 'Disable agent',
      },
      /** Why New chat is held on a disabled agent's page. */
      newChatReason: (name: string): string => `Enable ${name} to start a chat`,
    },
    stale: 'This agent changed after the page loaded. Reload to see its current settings.',
    forbidden: 'You may not change this agent.',
  },
  versions: {
    heading: 'Versions',
    description: 'Every save keeps a version; running chats keep theirs.',
    revision: (revision: number): string => `Version ${String(revision)}`,
    current: 'Current',
    /** A version a run started on (sweep W60). */
    ran: 'Ran',
    /** When a version was saved and by whom: "Oct 29, 11:38 AM, you". */
    saved: (when: string, byHand: boolean): string =>
      `${when}, ${byHand ? 'edited in the file' : 'you'}`,
    created: 'Created',
    nothingChanged: 'Saved with no change',
    /** What a version changed, by part: "Model: Haiku 5.5 to Sonnet 5.5", "Tools: added Issue refund". */
    change: {
      fromTo: (part: string, from: string, to: string): string => `${part}: ${from} to ${to}`,
      edited: (part: string): string => `${part}: changed`,
      tools: (added: readonly string[], removed: readonly string[]): string =>
        [
          ...(added.length === 0 ? [] : [`added ${added.join(', ')}`]),
          ...(removed.length === 0 ? [] : [`removed ${removed.join(', ')}`]),
        ].join(', '),
      none: 'None',
    },
    /** What each changed key of a version is called. A key not named here is shown as it is. */
    keys: {
      name: 'Name',
      description: 'Description',
      model: 'Model',
      models: 'Can switch to',
      effort: 'Effort',
      tools: 'Tools',
      instructions: 'Instructions',
      limits: 'Limits',
      approvals: 'Asks',
      guardrails: 'Guardrails',
      interceptors: 'Interceptors',
      escalations: 'Escalations',
      skills: 'Skills',
      references: 'Reference documents',
      a2a: 'A2A',
      from: 'Copied from',
    },
    viewAction: 'View',
    viewLabel: (revision: number): string => `View Version ${String(revision)}`,
    restoreAction: 'Restore',
    restoreLabel: (revision: number): string => `Restore Version ${String(revision)}`,
    /** The confirmation a restore asks first (row 38z). */
    restoreDialog: {
      title: (revision: number): string => `Restore Version ${String(revision)}?`,
      /** The documents a restore leaves as they are, and that the page shows the ones to read first. */
      documents: (kept: readonly string[], unread: boolean): string => {
        if (kept.length === 0) return '';
        const one = kept.length === 1;
        const stays = one
          ? `The document ${kept.join('')} isn’t restored and stays as it is now.`
          : `The documents ${nameList(kept)} aren’t restored and stay as they are now.`;
        return unread
          ? `${stays} Read ${one ? 'it' : 'them'} on this page before you restore.`
          : stays;
      },
      description: (revision: number, current: number, changes: string): string => {
        const removed =
          current === revision + 1
            ? `Version ${String(current)}’s changes`
            : `the changes of Versions ${String(revision + 1)} to ${String(current)}`;
        // In parentheses, so a summary's own colons and a quoted line's period never double up.
        const what = changes === '' ? '' : ` (${changes})`;
        return `Restoring Version ${String(revision)} removes ${removed}${what}. This makes Version ${String(current + 1)}, and Version ${String(current)} stays in the list. Running chats keep the version they started with.`;
      },
      confirm: (revision: number): string => `Restore Version ${String(revision)}`,
      /** What the confirm button says while the restore is saving (row 39v). */
      busy: 'Restoring…',
    },
    /** One version opened read-only (rows 39t, 39u). */
    view: {
      back: 'Versions',
      readOnly: (saved: string): string => `${saved}, read-only`,
      changedFrom: (revision: number, summary: string): string =>
        `Changed from Version ${String(revision)}: ${summary}`,
      note: (current: number): string =>
        `Instructions, tools and guardrails are shown as they were. Version ${String(current)} is the current version.`,
      instructions: 'Instructions',
      tools: 'Tools',
      /** A tool the version allows, with when it asks first: "Lookup order (Never)". */
      tool: (tool: string, asks: string): string => `${tool} (${asks})`,
      notAllowed: (tool: string): string => `${tool} is not allowed in this version`,
      noTools: 'No tools',
      guardrails: 'Guardrails',
      noGuardrails: 'Only the default guardrails',
      noDefinition: 'This version holds no definition to show.',
      /** A code agent's version holds only what was changed; the rest is the agent's own (COR-2229). */
      ownInstructions: 'Not changed in this version. The agent’s own instructions apply.',
      ownTools: 'Not changed in this version. The agent’s own tools apply.',
      ownGuardrails: 'Not changed in this version. The agent’s own guardrails apply.',
      overridesNote: (current: number): string =>
        `Only what this version changed is shown. Version ${String(current)} is the current version.`,
    },
    restoreFailed: 'That version could not be restored.',
    restoreStale:
      'This agent changed after the page loaded. The versions below are up to date; restore again if you still want that version.',
    loadFailed: 'The versions could not be loaded.',
    emptyTitle: 'No saved versions',
    emptyDescription: 'A version is kept each time this agent is saved.',
  },
} as const;
