/**
 * The host's side of the shared Codex lifecycle and connection binding (COR-3257): which credential
 * Codex runs on, the eligibility records that admit it, one runtime for each kind of client, and the
 * sentences a refusal says. Every turn is admitted once, to one connection revision, account and
 * billing source, and is never moved to another.
 */
// What starts a process is imported where it is called, so reading a host's state loads none of it.
import {
  CodexHostUnavailableError,
  requirePinnedCodex,
  type CodexAppServerClient,
  type CodexAppServerOptions,
  type CodexBilling,
  type CodexCatalogIdentity,
  type CodexCredential,
  type CodexExecutableResolution,
} from '@lostgradient/codex-app-server';
import { sha256HexSync } from '@lostgradient/cryptography';
import {
  CHATGPT_PLAN_CAPABILITY,
  createHostEligibility,
  type EligibilityStateStore,
  type HostEligibility,
  type HostWorkload,
} from '@lostgradient/host-eligibility';
import type { ModelConnection, ProviderCapability } from '@lostgradient/model-connections';
import {
  CodexConnectionRefusedError,
  createCodexBoundStarts,
  createCodexConnectionBinding,
  createCodexRuntime,
  type CodexBoundStarts,
  type CodexHostRuntime,
  type CodexRefusalReason,
  type CodexRuntime,
} from '@lostgradient/operative-codex';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { chatgptFailureRecords, type ChatgptPlan } from './chatgpt-plan.ts';
import { readCodexIdentity, writeCodexIdentity } from './codex-identity.ts';

/** What Codex is lent of the ChatGPT plan. */
export type CodexPlan = Pick<ChatgptPlan, 'status' | 'accessToken' | 'revision' | 'lentIdentity'>;

/** The host's own facts about its two Codex connections. */
export interface CodexConnectionFacts {
  /** The registry's identifier of the plan's connection. */
  readonly planId: string;
  /** The registry's identifier of the OpenAI key's connection. */
  readonly keyId: string;
  /** The host's owner, as the plan's policy names them. */
  readonly principal: string;
  /** The workspace and audience the plan's policy names. */
  readonly workspace: string;
  /** `user-installation` where the home confirms one. */
  readonly environment: 'user-installation' | undefined;
  /** Whether the home can keep a local credential. */
  readonly localCredentialStorage: boolean;
  /** The home's eligibility record: the one the plan's policy reads. */
  readonly state: EligibilityStateStore;
}

/** A Codex call the host refused. It carries a stable reason and a sentence for a person. */
class CodexHostRefusedError extends Error {
  constructor(
    /** Why it was refused: a stable code, never a message from a provider. */
    readonly reason: CodexRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = 'CodexHostRefusedError';
  }
}

const RELOAD = 'The Codex credential changed. Reload Codex models before continuing.';
const ACCOUNT_UNKNOWN = 'Couldn’t check your ChatGPT account. Try again.';
const SETUP = 'Install Codex and add a credential before using it.';
const INSTALL = 'Install Codex from Settings before using it.';

function sentenceOf(reason: CodexRefusalReason, billing: CodexBilling): string {
  switch (reason) {
    case 'executable-missing':
    case 'version-mismatch':
      return INSTALL;
    case 'identity-changed':
    case 'epoch-changed':
    case 'stale-revision':
    case 'account-changed':
      return RELOAD;
    case 'selection-blocked':
    case 'missing-selection':
    case 'selection-mismatch':
      return billing === 'plan-token'
        ? 'Sign in with ChatGPT again to use Codex.'
        : 'Save your OpenAI API key again to use Codex.';
    case 'disconnecting':
      return 'Codex is disconnecting. Try again.';
    case 'turns-active':
      return 'A Codex turn is still open. Try again when it finishes.';
    case 'runtime-unavailable':
      return 'Codex could not start. If a turn is running, wait for it to finish and try again.';
    default:
      return 'Codex can’t run now. Check your Codex setup and try again.';
  }
}

/** A refusal of the shared packages as the host's own sentence; anything else is left as it is. */
export function translateRefusal(error: unknown, billing: CodexBilling): unknown {
  return error instanceof CodexConnectionRefusedError
    ? new CodexHostRefusedError(error.reason, sentenceOf(error.reason, billing))
    : error;
}

/** The secret name and fixed account label of the key: neither says anything about its value. */
const KEY_REFERENCE = 'openai-api-key';
const KEY_ACCOUNT = 'openai-api-key';

const KEY_CAPABILITY: ProviderCapability = {
  provider: 'openai',
  provenance: 'The OpenAI API key saved in this home, billed to its owner (COR-3257)',
  deployments: ['user-installation', 'saas'],
  workloads: ['interactive', 'unattended'],
  grants: [],
  billing: ['api-key'],
  modes: ['api-key'],
};

const clientInfo = { name: 'interborough', title: 'Interborough', version: '1.0.0' };
const childArguments = ['-c', 'shell_environment_policy.exclude=["ACCESS_TOKEN","OPENAI_API_KEY"]'];

/** Direct turns use the managed daemon; a delegated call and a reply fork each start a child. */
export type CodexClientKind = 'direct' | 'delegated' | 'fork';

type HostClient = CodexAppServerClient & { billing?: CodexBilling };

/** What the host gives the connections Codex runs on. */
export interface CodexConnectionsOptions {
  /** The Codex directory of the home. */
  readonly directory: string | undefined;
  /** The ChatGPT plan as it is lent to Codex. */
  readonly plan: CodexPlan;
  /** Reads the OpenAI API key saved now. */
  readonly readOpenAIKey: () => Promise<string | undefined>;
  /** Whether Codex is enabled now. */
  readonly enabled: () => boolean;
  /** The host's own facts about its two connections. */
  readonly facts: CodexConnectionFacts;
  /** Looks for the installed Codex, starting nothing but `--version`. */
  readonly locate: () => Promise<CodexExecutableResolution>;
}

/** The host's Codex connections: what they admit, start and close. */
export function createCodexConnections(options: CodexConnectionsOptions) {
  const { directory, plan, facts, locate } = options;
  const runtimes = new Map<CodexClientKind, CodexHostRuntime<HostClient>>();
  const planClients = new Set<CodexAppServerClient>();
  /** The open clients a key pays for, by runtime: a plan sign-out leaves those runtimes running. */
  const keyClients = new Map<CodexClientKind, Set<CodexAppServerClient>>();
  /** Advances each time the key is saved or removed. */
  let keyGeneration = 0;
  /** The {@link keyGeneration} the key was last chosen at. */
  let chosenGeneration = 0;
  let signingOut = 0;
  /** Advances with each sign-out, so one that started and ended during a child's start is seen. */
  let signOuts = 0;
  let closed = false;

  async function readKey(): Promise<string | undefined> {
    const key = await options.readOpenAIKey();
    return key === undefined || key.length === 0 ? undefined : key;
  }

  /**
   * Whether only the chats' verdict refuses the plan: their selection is there and spent. A home
   * with no selection of the plan has nothing for Codex to judge.
   */
  async function onlyChatsRefuse(status: Awaited<ReturnType<CodexPlan['status']>>) {
    if (status.planUse !== 'granted' || status.denied !== 'selection') return false;
    const { state } = await facts.state.read();
    return state.selections.has(facts.planId);
  }

  /** Which credential Codex would run on now. */
  async function account() {
    const status = await plan.status();
    const key = await readKey();
    // An account nobody could read, or whose sign-in expired, is not a signed-out one: the saved
    // key waits for a sign-out.
    const accountUnknown = status.accountUnknown === true;
    // `signedIn` is the chats' verdict. A plan the chats alone have stopped is still Codex's to
    // judge, by its own policy.
    const signedIn = status.signedIn || (await onlyChatsRefuse(status));
    let planSpent = false;
    if (signedIn) {
      const decision = await planPolicy.decide(facts.planId, 'direct');
      planSpent = !decision.eligible && decision.reason === 'selection-blocked';
    }
    const planNeedsAttention =
      accountUnknown ||
      planSpent ||
      (!signedIn && (status.expired === true || status.planUse !== undefined));
    const billing: CodexBilling | undefined =
      signedIn && !planSpent
        ? 'plan-token'
        : key !== undefined && !planNeedsAttention
          ? 'api-key'
          : undefined;
    return {
      billing,
      key,
      accountUnknown,
      planNeedsAttention,
      planSpent,
      email: signedIn ? status.email : undefined,
    };
  }

  const keyEpoch = () => readKey().then((key) => `${keyGeneration}:${sha256HexSync(key ?? '')}`);

  /**
   * The key's selection is spent apart from the sign-in's: a failure blocks every selection of its
   * scope, and the two credentials are two scopes of the one record.
   */
  const keyWorkspace = `${facts.workspace}/api-key`;

  function describe(
    id: string,
    mode: 'plan' | 'api-key',
    runtime: ModelConnection['runtime'],
    reference: string,
    revision: number,
  ): ModelConnection {
    return {
      version: 1,
      id,
      workspace: mode === 'api-key' ? keyWorkspace : facts.workspace,
      owner: 'user',
      ownerId: facts.principal,
      audience: facts.workspace,
      runtime,
      auth: mode,
      billing: mode,
      purpose: 'agent-harness',
      reference,
      revision,
    };
  }

  /** The policy over one connection. Only a rejected sign-in or key spends its selection. */
  function policy(
    environment: 'user-installation' | 'saas' | undefined,
    workspace: string,
    id: string,
    capability: ProviderCapability,
    connection: () => ModelConnection,
    accountId: () => Promise<string | undefined>,
    records?: ReturnType<typeof chatgptFailureRecords>,
  ): HostEligibility {
    return createHostEligibility({
      environment,
      localCredentialStorage: facts.localCredentialStorage,
      principal: facts.principal,
      workspace,
      deployment: facts.workspace,
      state: facts.state,
      spendingFailures: ['reauthorize'],
      ...records,
      connection: async (asked) =>
        asked === id
          ? { connection: connection(), capability, accountId: await accountId() }
          : undefined,
      grants: async () => [],
      // Admission judges the connection; Codex reads its credential from the host, not from here.
      readCredential: async () => 'held-by-the-host',
    });
  }

  const planPolicy = policy(
    facts.environment,
    facts.workspace,
    facts.planId,
    CHATGPT_PLAN_CAPABILITY,
    () => describe(facts.planId, 'plan', 'local', 'chatgpt-account', plan.revision() + 1),
    () => plan.lentIdentity().then((lent) => lent?.accountId),
    // The sign-in is shared with the chats, whose other failures are not Codex's.
    chatgptFailureRecords('lent'),
  );
  // A key is a secret of the home, not a sign-in kept on this machine, so a home that confirms no
  // single person may still use it. A host with members never gets here: it does not run Codex.
  const keyPolicy = policy(
    facts.environment ?? 'saas',
    keyWorkspace,
    facts.keyId,
    KEY_CAPABILITY,
    () => describe(facts.keyId, 'api-key', 'customer-managed', KEY_REFERENCE, keyGeneration + 1),
    () => readKey().then((key) => (key === undefined ? undefined : KEY_ACCOUNT)),
  );
  const policyFor = (billing: CodexBilling) =>
    billing === 'plan-token'
      ? { eligibility: planPolicy, id: facts.planId }
      : { eligibility: keyPolicy, id: facts.keyId };

  async function requireExecutable(): Promise<string> {
    try {
      const found = requirePinnedCodex(await locate());
      return found.executable;
    } catch (error) {
      if (!(error instanceof CodexHostUnavailableError)) throw error;
      throw new CodexHostRefusedError(error.reason, INSTALL);
    }
  }

  async function credentialOf(billing: CodexBilling): Promise<CodexCredential> {
    if (billing === 'plan-token') return { kind: 'plan-token', token: plan.accessToken };
    const key = await readKey();
    if (key === undefined) throw new CodexHostRefusedError('identity-changed', RELOAD);
    return { kind: 'api-key', token: () => key };
  }

  /**
   * The lifecycle's identity. The account carries the credential's revision, so a connection queued
   * behind another is refused after a change, before it starts anything.
   */
  async function identify(): Promise<CodexCatalogIdentity> {
    const current = await account();
    let label: string | undefined;
    if (current.billing === 'plan-token') {
      const lent = await plan.lentIdentity();
      if (lent !== undefined) label = `${lent.accountId}#${plan.revision()}`;
    } else if (current.billing === 'api-key') {
      label = `${KEY_ACCOUNT}#${await keyEpoch()}`;
    }
    const found = await locate();
    return {
      account: label,
      revision: label,
      billing: current.billing,
      executableVersion: found.status === 'missing' ? undefined : found.version,
    };
  }

  /** Starts one child process on `cwd`, on a throwaway home unless one is named. */
  async function startChild(
    billing: CodexBilling,
    cwd: string,
    rest: Pick<
      CodexAppServerOptions,
      'codexHome' | 'approvals' | 'requestTimeoutMilliseconds'
    > = {},
  ) {
    const executable = await requireExecutable();
    const credential = await credentialOf(billing);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const { startCodexClient } = await import('./codex-process.ts');
    return startCodexClient({
      ...rest,
      executable,
      credential,
      cwd,
      extraArguments: childArguments,
      clientInfo,
    });
  }

  function runtimeOf(kind: CodexClientKind, home: string): CodexHostRuntime<HostClient> {
    if (closed)
      throw new CodexHostRefusedError('disconnecting', sentenceOf('disconnecting', 'api-key'));
    let runtime = runtimes.get(kind);
    if (runtime !== undefined) return runtime;
    const sessions = join(home, 'sessions');
    runtime = createCodexRuntime<HostClient>({
      // A label of the lifecycle's own for the two that start children.
      home: join(home, { direct: 'sessions', delegated: 'workspace', fork: 'forks' }[kind]),
      identify,
      async connect(mode, approvals, { billing }) {
        let client: HostClient;
        if (kind === 'direct') {
          const { connectManagedCodex } = await import('@lostgradient/codex-app-server');
          client = await connectManagedCodex(
            {
              executable: await requireExecutable(),
              codexHome: sessions,
              credential: await credentialOf(billing),
              client: { clientInfo, approvals },
            },
            mode,
          );
        } else {
          // A delegated child keeps the throwaway home the client makes for it.
          client = await startChild(
            billing,
            join(home, kind === 'fork' ? 'sessions' : 'workspace'),
            kind === 'fork' ? { approvals, codexHome: sessions } : { approvals },
          );
        }
        client.billing = billing;
        return client;
      },
    });
    runtimes.set(kind, runtime);
    return runtime;
  }

  /** Holds an open client in `clients` until it closes. */
  function hold(clients: Set<CodexAppServerClient>, client: CodexAppServerClient): void {
    clients.add(client);
    const forget = () => void clients.delete(client);
    void client.closed.then(forget, forget);
  }

  /**
   * Starts a client. A plan client is held so that a sign-out closes it before anything else is
   * sent, and one a sign-out passed while it started is closed here.
   */
  async function startHeld<Client extends CodexAppServerClient>(
    billing: CodexBilling,
    kind: CodexClientKind | undefined,
    start: () => Promise<Client>,
  ): Promise<Client> {
    const refuse = () => new CodexHostUnavailableError('disconnecting', 'Codex is disconnecting.');
    if (billing !== 'plan-token') {
      const client = await start();
      if (kind !== undefined) {
        const clients = keyClients.get(kind) ?? new Set<CodexAppServerClient>();
        keyClients.set(kind, clients);
        hold(clients, client);
      }
      return client;
    }
    const before = signOuts;
    if (signingOut > 0) throw refuse();
    const client = await start();
    if (signOuts !== before) {
      await client.close();
      throw refuse();
    }
    hold(planClients, client);
    return client;
  }

  /** The child that lists models, held to a sign-out like a turn's client. */
  async function startListingClient(
    billing: CodexBilling,
    cwd: string,
    rest: Pick<CodexAppServerOptions, 'requestTimeoutMilliseconds'>,
  ): Promise<CodexAppServerClient> {
    return startHeld(billing, undefined, () => startChild(billing, cwd, rest));
  }

  /** What one turn is admitted to: the account, and how to tell that it has changed. */
  async function admissionOf(billing: CodexBilling) {
    if (billing === 'api-key') {
      return { account: KEY_ACCOUNT, tag: await keyEpoch(), readEpoch: keyEpoch };
    }
    const revision = plan.revision();
    const lent = await plan.lentIdentity();
    if (lent === undefined || lent.label === undefined)
      throw new CodexHostRefusedError('authority-unavailable', ACCOUNT_UNKNOWN);
    return {
      account: lent.accountId,
      tag: String(revision),
      readEpoch: async () => plan.revision(),
    };
  }

  /**
   * Admits one call to the connection Codex would use now and returns the functions that hold its
   * client to it. `billedTo` is what the caller resolved under.
   */
  async function admit(
    kind: CodexClientKind,
    workload: HostWorkload,
    billedTo?: CodexBilling,
  ): Promise<CodexBoundStarts> {
    if (directory === undefined) throw new CodexHostRefusedError('unavailable', SETUP);
    const current = await account();
    if (current.accountUnknown)
      throw new CodexHostRefusedError('authority-unavailable', ACCOUNT_UNKNOWN);
    await requireExecutable();
    const { billing } = current;
    if (options.enabled() && billing === undefined && current.planSpent)
      throw new CodexHostRefusedError(
        'selection-blocked',
        sentenceOf('selection-blocked', 'plan-token'),
      );
    if (!options.enabled() || billing === undefined)
      throw new CodexHostRefusedError('unavailable', SETUP);
    if (billedTo !== undefined && billedTo !== billing)
      throw new CodexHostRefusedError('identity-changed', RELOAD);

    const { account: label, tag, readEpoch } = await admissionOf(billing);
    const { eligibility, id } = policyFor(billing);
    const decision = await eligibility.decide(id, workload);
    const bound = decision.eligible ? await eligibility.bind(id, workload) : undefined;
    if (bound === undefined || !bound.ok) {
      const reason = bound?.reason ?? (decision.eligible ? 'unavailable' : decision.reason);
      const code: CodexRefusalReason = reason === 'deployment' ? 'unavailable' : reason;
      throw new CodexHostRefusedError(code, sentenceOf(code, billing));
    }

    const runtime = runtimeOf(kind, directory);
    const held: CodexRuntime = {
      turns: runtime.turns,
      approvals: runtime.approvals,
      lifecycle: {
        async connect(request = {}) {
          return startHeld(billing, kind, () => {
            // A turn whose client ended and that no call will rejoin would refuse every new start.
            if (request.reattach !== true && runtime.lifecycle.liveConnections === 0)
              runtime.turns.abandon();
            return runtime.lifecycle.connect({
              ...request,
              ...(request.account === undefined ? {} : { account: `${request.account}#${tag}` }),
            });
          });
        },
      },
    };
    return createCodexBoundStarts({
      binding: createCodexConnectionBinding({
        admission: bound.admission,
        connection: bound.connection,
        request: bound.request,
        account: label,
        runtime: held,
        readEpoch,
      }),
    });
  }

  /**
   * Records an explicit choice of the key: a save or a sign-out with no plan signed in. A sign-out
   * keeps a choice of the saved key that still works, so a turn running under it carries on.
   */
  async function chooseKey({ keepWorking }: { readonly keepWorking: boolean }): Promise<void> {
    const current = await account();
    if (current.key === undefined || current.billing === 'plan-token' || current.planNeedsAttention)
      return;
    const generation = keyGeneration;
    // A key saved while the plan was signed in has no choice of its own yet, and keeping the
    // replaced key's would let that key's late rejection block it.
    if (keepWorking && chosenGeneration === generation) {
      const decision = await keyPolicy.decide(facts.keyId, 'direct');
      if (decision.eligible) return;
    }
    await keyPolicy.select(facts.keyId);
    chosenGeneration = generation;
  }

  /** Stops new connections while `stop` runs, but for runtimes with a key-paid client open. */
  async function disconnectAll<Result>(stop: () => Promise<Result>): Promise<Result> {
    let work = stop;
    for (const [kind, { lifecycle }] of runtimes) {
      if ((keyClients.get(kind)?.size ?? 0) > 0) continue;
      const next = work;
      work = () => lifecycle.disconnect(next);
    }
    return work();
  }

  const identityFile = directory === undefined ? undefined : join(directory, 'identity.json');
  let savedIdentity: string | undefined;

  return {
    account,
    admit,
    credentialOf,
    startListingClient,
    /** Who the saved model list belongs to now, or last belonged to while the account is unread. */
    catalogIdentity: async (): Promise<CodexCatalogIdentity> => {
      const current = await account();
      const found = await locate();
      const executableVersion = found.status === 'missing' ? undefined : found.version;
      const unknown = {
        account: undefined,
        revision: undefined,
        billing: undefined,
        executableVersion,
      };
      if (identityFile === undefined) return unknown;
      if (current.accountUnknown) {
        const saved = await readCodexIdentity(identityFile);
        if (saved === undefined) return unknown;
        const revision =
          saved.billing === 'plan-token'
            ? saved.revision
            : current.key === undefined
              ? undefined
              : sha256HexSync(current.key);
        return { account: saved.account, revision, billing: saved.billing, executableVersion };
      }
      if (current.billing === undefined) return unknown;
      const lent = current.billing === 'plan-token' ? await plan.lentIdentity() : undefined;
      const identity =
        current.billing === 'api-key'
          ? { account: KEY_ACCOUNT, revision: sha256HexSync(current.key ?? '') }
          : { account: lent?.accountId, revision: lent?.label };
      if (identity.account !== undefined && identity.revision !== undefined) {
        const record =
          current.billing === 'api-key'
            ? { version: 1 as const, billing: current.billing, account: identity.account }
            : {
                version: 1 as const,
                billing: current.billing,
                account: identity.account,
                revision: identity.revision,
              };
        const text = JSON.stringify(record);
        if (text !== savedIdentity) {
          await writeCodexIdentity(identityFile, record);
          savedIdentity = text;
        }
      }
      return { ...identity, billing: current.billing, executableVersion };
    },
    /**
     * Records one selection for the connection Codex would use, only where it has none. A spent one
     * stays spent, and a record that cannot be read is left alone.
     */
    async recordUpgradeSelection(): Promise<void> {
      try {
        const { billing } = await account();
        if (billing === undefined) return;
        const { eligibility, id } = policyFor(billing);
        const decision = await eligibility.decide(id, 'direct');
        if (!decision.eligible && decision.reason === 'missing-selection')
          await eligibility.select(id);
      } catch {
        // The start that needs the selection is refused, and the next host start tries again.
      }
    },
    /** The key was saved or removed. */
    keyChanged: async (): Promise<void> => {
      keyGeneration += 1;
      try {
        await chooseKey({ keepWorking: false });
      } catch {
        // The key is saved; a run says to save it again.
      }
    },
    /**
     * Signs out of the plan: every client closes, the daemon stops, then `signOut` runs, and no
     * connection is made meanwhile. A saved key is then what was chosen.
     */
    disconnectPlan: async <Result>(signOut: () => Promise<Result>): Promise<Result> => {
      // Refused from here on. With a plan client open nothing waits first, so the close below is
      // observed before anything else is sent.
      signingOut += 1;
      signOuts += 1;
      try {
        if (planClients.size === 0) {
          const status = await plan.status();
          const lendsPlan =
            status.signedIn ||
            status.expired === true ||
            status.planUse !== undefined ||
            status.accountUnknown === true;
          if (!lendsPlan) return await signOut();
        }
        const closing = Array.from(planClients, (client) => client.close());
        const result = await disconnectAll(async () => {
          // A runtime left running for a key-paid client still has its plan clients to finish.
          await Promise.allSettled(closing);
          if (identityFile !== undefined) {
            await rm(identityFile, { force: true });
            savedIdentity = undefined;
          }
          if (directory !== undefined) {
            const found = await locate();
            if (found.status === 'ready') {
              const { stopManagedCodex } = await import('@lostgradient/codex-app-server');
              await stopManagedCodex(found.executable, join(directory, 'sessions'), 'plan-token');
            }
          }
          return signOut();
        });
        await chooseKey({ keepWorking: true }).catch(() => undefined);
        return result;
      } finally {
        signingOut -= 1;
      }
    },
    /**
     * Frees the home. Children end; a daemon turn keeps running, for the next host to rejoin.
     */
    close: async (): Promise<void> => {
      closed = true;
      for (const [kind, runtime] of runtimes) {
        if (kind !== 'direct') await runtime.lifecycle.disconnect(async () => undefined);
        runtime.dispose();
      }
      runtimes.clear();
    },
  };
}
