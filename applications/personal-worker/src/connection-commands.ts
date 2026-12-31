/**
 * `connect`, `connections`, `models`, `refresh`, `disconnect` and `capability`. Nothing here prints
 * a token, a key, a verifier, an authorization address or an account identifier, and no failure of
 * one connection ever reaches another.
 */
import { ChatgptAccountError, type AccountRefusalReason } from '@lostgradient/chatgpt-sign-in';
import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';
import { sha256HexSync } from '@lostgradient/cryptography';
import { CHATGPT_PLAN_CAPABILITY } from '@lostgradient/host-eligibility';
import { classifyDiscoveryFailure } from '@lostgradient/model-connections';
import { createOpenAIResponsesConnection } from '@lostgradient/operative-openai/connection';
import { InputFailure } from '@lostgradient/terminal-prompt';

import type { ParsedArguments } from './arguments.ts';
import { removeRedirectPage, writeRedirectPage } from './browser.ts';
import {
  connectionSources,
  finishRemoval,
  forgetRemoval,
  holdsNewerEnvelope,
  holdsUnfinishedRemoval,
  NewerSharedRecord,
  openConnectionHome,
  removalDirectory,
  removeConnectionHome,
  removedRecord,
  UnreadableConnections,
  type ConnectionHome,
} from './connection-home.ts';
import {
  connectionIdOfProvider,
  eligibilityOf,
  openaiApiKeyCapability,
} from './connection-policy.ts';
import {
  isProviderName,
  NewerRecord,
  providerNames,
  type ConnectionEntry,
  type ProviderName,
} from './connection-records.ts';
import { ConnectionRefusal, type ConnectionReason } from './connection-refusal.ts';
import {
  accountDigest,
  accountPointerKey,
  chatgptAccount,
  chatgptRecords,
  chatgptRegistrations,
  entryOf,
  guardedFetch,
  heldState,
  holdsTokens,
  isPermitted,
  readableClients,
  requirePermitted,
  type ChatgptRecords,
  type ConnectionPorts,
  type HeldState,
} from './connection-session.ts';
import type { CredentialInput, StartDeadline } from './credential-input.ts';
import { CommandFailure, errorCode, exitCodes } from './failure.ts';
import type { Installation } from './installation.ts';
import { createIssuerExchanges, type IssuerExchanges } from './issuer-exchanges.ts';
import {
  inputFailureText,
  protectedSource,
  timeoutSeconds,
  withinDeadline,
} from './secure-input.ts';

/** Longer than any access token lives, so asking for one renews it. */
const alwaysRenew = 10 * 365 * 24 * 60 * 60 * 1000;

/** How long a sign-in that ran out of time may spend taking back what it was issued. */
const cleanupSeconds = 10;

const providerMayHold =
  ' The provider may still hold that sign-in; end the session in the account’s settings.';

export type ConnectionCommandName =
  'connect' | 'connections' | 'models' | 'refresh' | 'disconnect' | 'capability';

export type ConnectionCommandContext = {
  readonly installation: Installation;
  readonly parsed: ParsedArguments;
  readonly ports: ConnectionPorts;
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  /** Resolves once the text is written; a report waits for that before anything is forgotten. */
  readonly writeOutput: (text: string) => unknown;
};

/**
 * `connections --json`. `version` is the format of this object.
 *
 * @internal Exported so tests take the shape from here.
 */
export type ConnectionsReport = {
  readonly version: 1;
  readonly connections: readonly { readonly provider: ProviderName; readonly state: HeldState }[];
};

/**
 * `capability`. `version` is the format of this object. `generation` names the credentials and
 * policy it describes: after a renewal an earlier summary no longer matches and is stale.
 *
 * @internal Exported so tests take the shape from here.
 */
export type CapabilitySummary = {
  readonly version: 1;
  readonly generation: string;
  readonly providers: readonly {
    readonly provider: ProviderName;
    readonly mode: 'plan' | 'api-key';
    readonly billing: 'plan' | 'api-key';
    readonly workloads: readonly string[];
  }[];
};

/** Whether the command writes. A renewal is a write. */
function changesConnections(parsed: ParsedArguments): boolean {
  if (parsed.command === 'connections') return false;
  return parsed.command !== 'capability' || parsed.share || parsed.withdraw;
}

/**
 * Whether the command takes the instance guard: it writes, or it finds a removal to finish, which
 * deletes.
 */
export function needsGuard(parsed: ParsedArguments, installation: Installation): boolean {
  return changesConnections(parsed) || holdsUnfinishedRemoval(installation);
}

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

export function providerOf(parsed: ParsedArguments): ProviderName {
  if (!isProviderName(parsed.provider))
    throw usage(`${parsed.command} needs --provider chatgpt or --provider openai.`);
  return parsed.provider;
}

/** What opening the connection home takes of a command's context. */
type HomeContext = Pick<ConnectionCommandContext, 'installation' | 'ports'>;

async function openForWrite(context: HomeContext): Promise<ConnectionHome> {
  const home = await openConnectionHome({
    installation: context.installation,
    access: 'write',
    afterWrite: context.ports.afterWrite,
    beforeWrite: context.ports.beforeWrite,
  });
  return home!;
}

/** The home for reading, or `undefined` when nothing was ever connected. */
function openForRead(context: HomeContext): Promise<ConnectionHome | undefined> {
  return openConnectionHome({ installation: context.installation, access: 'read' });
}

/** Opens an existing home for writing, creating nothing for a provider never connected. */
export async function openExisting(
  context: HomeContext,
  provider: ProviderName,
): Promise<ConnectionHome> {
  const existing = await openForRead(context);
  if (existing === undefined) throw new ConnectionRefusal(provider, 'not_connected');
  existing.close();
  return openForWrite(context);
}

export function accountReason(reason: AccountRefusalReason): ConnectionReason {
  if (reason === 'reauthorize' || reason === 'signed_out' || reason === 'not_signed_in')
    return 'reauthorize_required';
  if (reason === 'plan_not_granted' || reason === 'ineligible') return 'ineligible';
  return 'provider_unavailable';
}

/** Records the connection as a new revision and the person's selection of it. */
async function bind(
  context: ConnectionCommandContext,
  home: ConnectionHome,
  provider: ProviderName,
  account: string,
): Promise<void> {
  requirePermitted(context.ports, provider);
  await home.registry.ensure(connectionSources[provider]);
  const state = home.state();
  const revision = state.revision + 1;
  await home.save({
    ...state,
    revision,
    connections: [
      ...state.connections.filter((entry) => entry.provider !== provider),
      { provider, account, revision },
    ],
    // A new connection withdraws the opt-in: the owner shared a different set.
    summary: null,
    rejected: state.rejected.filter((each) => each.provider !== provider),
  });
  requirePermitted(context.ports, provider);
  const eligibility = eligibilityOf(home, provider, {
    permitted: isPermitted(context.ports),
    account,
    revision,
    readCredential: () => Promise.reject(new Error('A selection reads no credential.')),
  });
  await eligibility.select(connectionIdOfProvider(home, provider));
}

/** Drops the connection's record and the opt-in, before its credential is touched. */
async function unbind(home: ConnectionHome, provider: ProviderName): Promise<void> {
  const state = home.state();
  await home.save({
    ...state,
    revision: state.revision + 1,
    connections: state.connections.filter((entry) => entry.provider !== provider),
    summary: null,
    rejected: state.rejected.filter((each) => each.provider !== provider),
  });
}

/** Drops the opt-in before a key is removed, and notes the connection if nothing else does. */
async function withdraw(
  home: ConnectionHome,
  provider: ProviderName,
  apiKey: string | null,
): Promise<void> {
  const state = home.state();
  const revision = state.revision + 1;
  const unnamed = apiKey !== null && !state.connections.some((e) => e.provider === provider);
  await home.save({
    ...state,
    revision,
    connections: unnamed
      ? [...state.connections, { provider, account: accountDigest(apiKey), revision }]
      : state.connections,
    summary: null,
    rejected: state.rejected.filter((each) => each.provider !== provider),
  });
}

/** Replaces a record that cannot be read, and forgets the registration it belonged to. */
async function destroy(home: ConnectionHome, key: string): Promise<void> {
  // A registration's record may have held a token, and nothing can say which.
  const { unsettled } = home.state();
  if (key !== accountPointerKey && !unsettled.includes('dropped'))
    await home.save({ ...home.state(), unsettled: [...unsettled, 'dropped'] });
  const stored = await home.signInStore.read(key);
  if (stored !== undefined) await home.signInStore.write(key, removedRecord, stored.revision);
  const state = home.state();
  if (state.clients.includes(key))
    await home.save({ ...state, clients: state.clients.filter((client) => client !== key) });
}

function damagedRecords(records: ChatgptRecords): string[] {
  return [
    ...(records.pointer === 'damaged' ? [accountPointerKey] : []),
    ...[...records.clients].flatMap(([client, condition]) =>
      condition === 'damaged' ? [client] : [],
    ),
  ];
}

/** A failure that may say nothing changed, if this command neither dropped nor was issued anything. */
class MayBeUnchanged extends CommandFailure {}

function signInFailure(
  context: ConnectionCommandContext,
  reason: AccountRefusalReason,
  seconds: number,
): CommandFailure {
  if (!isPermitted(context.ports)) return new ConnectionRefusal('chatgpt', 'ineligible');
  if (reason === 'ineligible' || reason === 'plan_not_granted')
    return new ConnectionRefusal('chatgpt', 'ineligible');
  if (reason === 'issuer_unavailable')
    return new ConnectionRefusal('chatgpt', 'provider_unavailable');
  if (reason === 'authorization_denied') return new MayBeUnchanged('The sign-in was denied.');
  if (reason === 'cancelled')
    return new CommandFailure(`The sign-in was cancelled within ${seconds} seconds.`);
  if (reason === 'issuer_invalid')
    return new MayBeUnchanged(
      'The sign-in answer was not accepted; an account other than the one signed in before is refused.',
    );
  return new CommandFailure(`The sign-in failed (${reason}).`);
}

/** What a connect command has done, for whatever it says when it then fails. */
type Attempt = {
  /** The connections whose entry or stored credential this command dropped. */
  readonly dropped: Set<ProviderName>;
  /** The sign-in's own account of the tokens it was issued, once it has one. */
  tokens?: () => Promise<{ remains: boolean; held: boolean; revoked: boolean }>;
};

/** The failure as it is thrown, completed with what this command dropped and was issued. */
async function withAftermath(attempt: Attempt, error: unknown): Promise<unknown> {
  const tokens = await attempt.tokens?.();
  const said = [
    attempt.dropped.has('chatgpt') ? ' The earlier connection was removed: run connect again.' : '',
    attempt.dropped.has('openai') ? ' The earlier API key was replaced: run connect again.' : '',
    tokens?.remains === true ? ' A credential remains here: run disconnect.' : '',
    tokens?.held === true && !tokens.remains ? providerMayHold : '',
    tokens?.revoked === true ? ' What it was issued is revoked.' : '',
  ].join('');
  const unchanged = error instanceof MayBeUnchanged ? ' Nothing changed.' : '';
  const tail = said || unchanged;
  if (tail === '') return error;
  if (error instanceof ConnectionRefusal)
    return new ConnectionRefusal(error.provider, error.reason, `${error.detail}${said}`);
  if (error instanceof CommandFailure)
    return new CommandFailure(`${error.message}${tail}`, error.exitCode);
  return new CommandFailure(`unexpected failure (${errorCode(error) ?? 'no error code'}).${tail}`);
}

/** Refuses a sign-in that does not permit plan use, after taking it back. */
async function refuseWithoutPlan(account: ReturnType<typeof chatgptAccount>): Promise<never> {
  await account.signOut();
  throw new ConnectionRefusal('chatgpt', 'ineligible');
}

/** Runs one browser sign-in and returns the account it signed in. */
async function signIn(
  context: ConnectionCommandContext,
  home: ConnectionHome,
  seconds: number,
  attempt: Attempt,
): Promise<string> {
  const { ports, installation, writeOutput } = context;
  let deadline: ReturnType<StartDeadline> | undefined;
  let cleanup: ReturnType<StartDeadline> | undefined;
  /** Set once it is decided whether the deadline or the sign-in came first. */
  let decided = false;
  let arrived = false;
  const passed = () => deadline?.signal.aborted === true;
  const startCleanup = () => (cleanup ??= context.startDeadline(cleanupSeconds * 1000));
  // A request still running at the deadline ends there. What revokes a token or takes a sign-in
  // back, after the deadline or once the sign-in is decided, gets a limit of its own.
  const exchanges = createIssuerExchanges(
    home,
    (revoking) => (revoking || decided || passed() ? startCleanup().signal : deadline?.signal),
    () => attempt.dropped.add('chatgpt'),
  );
  attempt.tokens = async () => {
    const saved = exchanges.record;
    const stored = saved === undefined ? undefined : await home.signInStore.read(saved.client);
    return {
      // Saving it unbound the connection, so what could not be cleared is not in use.
      // `held` and `revoked` are about the token this sign-in was issued, not one it replaced.
      remains: saved !== undefined && stored?.revision === saved.revision,
      held: exchanges.issued && !exchanges.revoked,
      revoked: exchanges.issued && exchanges.revoked,
    };
  };
  const account = chatgptAccount(home, ports, {
    exchanges,
    refused: () => !decided && passed(),
    listen: async ({ signal }) => {
      const listener = await startLoopbackListener({ signal });
      void listener.callback.then(
        () => (arrived = true),
        () => undefined,
      );
      return listener;
    },
  });
  /**
   * Waits for what was replaced or refused to be revoked, inside the cleanup limit, and settles the
   * notes that stood for it: this process ends with the command.
   */
  const settleDropped = async () => {
    const limit = startCleanup().signal;
    if (limit.aborted) exchanges.abandon();
    else limit.addEventListener('abort', () => exchanges.abandon(), { once: true });
    await account.settleRevocations();
    await exchanges.finish();
  };
  try {
    const begun = await account.begin().catch((error: unknown) => {
      if (!(error instanceof ChatgptAccountError)) throw error;
      throw signInFailure(context, error.reason, seconds);
    });
    deadline = context.startDeadline(seconds * 1000);
    const expire = () => void account.cancel(begun.attemptId);
    deadline.signal.addEventListener('abort', expire, { once: true });
    try {
      const page = writeRedirectPage(installation.home, begun.authorizationUrl);
      writeOutput(
        `Finish signing in in the browser. If none opens, open this file on this machine: ${page}\n`,
      );
      // Not awaited: an opener can stay running as long as the browser does.
      void ports.openPage(page).catch(() => undefined);
      const outcome = await begun.completion;
      // The sign-in's last look at the deadline is where one of the two wins.
      decided = true;
      if (outcome.status === 'refused') {
        // A sign-in's own lost answer is told below, with what the provider may hold.
        if (exchanges.unnoted) throw homeFailure(exchanges, 'chatgpt')!;
        if (passed())
          throw new MayBeUnchanged(
            `${arrived ? 'The sign-in did not finish' : 'No sign-in arrived'} within ${seconds} seconds.`,
          );
        throw signInFailure(context, outcome.reason, seconds);
      }
    } finally {
      deadline.signal.removeEventListener('abort', expire);
      deadline.cancel();
      await account.cancel(begun.attemptId);
      removeRedirectPage(installation.home);
    }
    const view = await account.active();
    if (view.state === 'plan-not-granted') await refuseWithoutPlan(account);
    if (view.state !== 'signed-in' || view.accountId === undefined)
      throw signInFailure(context, view.reason ?? 'sign_in_failed', seconds);
    // Settled before a damaged record is removed, which adds a note nothing here may take away.
    await settleDropped();
    for (const record of damagedRecords(await chatgptRecords(home, ports)))
      await destroy(home, record);
    return view.accountId;
  } finally {
    await account.close();
    await settleDropped();
    cleanup?.cancel();
  }
}

/** A record of a newer version is never replaced by signing in again. */
async function requireReplaceable(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
): Promise<void> {
  if (provider === 'openai') {
    const condition = await home.apiKeyCondition();
    if (condition === 'newer') throw new NewerRecord('API key record');
    return;
  }
  const records = await chatgptRecords(home, ports);
  if (records.newer) throw new NewerRecord('ChatGPT credential record');
}

/**
 * A key, read without echo. It is never repeated back. `consequence` says what a failed read leaves
 * behind.
 */
export async function readKey(
  context: Pick<ConnectionCommandContext, 'input' | 'startDeadline'>,
  source: 'stdin' | number | undefined,
  seconds: number,
  {
    name,
    prompt,
    consequence,
  }: { name: 'API key' | 'engine key' } & Record<'prompt' | 'consequence', string>,
): Promise<string> {
  let text: string;
  try {
    text = await withinDeadline(context.startDeadline, seconds, (signal) =>
      source === undefined
        ? context.input.readTerminal(prompt, false, signal)
        : context.input.readProtected(source, signal),
    );
  } catch (error) {
    if (!(error instanceof InputFailure)) throw error;
    throw new CommandFailure(
      `No ${name} was read: ${inputFailureText(error.reason, seconds)}. ${consequence}`,
    );
  }
  const key = text.trim();
  // The key travels in a header, where any other character would fail with the key in the error.
  if (!/^[!-~]{1,4096}$/.test(key))
    throw new CommandFailure(`That is not an ${name}. ${consequence}`);
  return key;
}

async function connect(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  const provider = providerOf(parsed);
  if (provider === 'chatgpt' && (parsed.keyStdin || parsed.keyDescriptor !== undefined))
    throw usage('--key-stdin and --key-fd apply to --provider openai.');
  const seconds = timeoutSeconds(parsed);
  const source = protectedSource(parsed.keyStdin, parsed.keyDescriptor, '--key-fd');
  // Refused before anything is read or written.
  requirePermitted(ports, provider);
  const apiKey =
    provider === 'openai'
      ? await readKey(context, source, seconds, {
          name: 'API key',
          prompt: 'OpenAI API key: ',
          consequence: 'Nothing changed.',
        })
      : undefined;
  requirePermitted(ports, provider);
  const home = await openForWrite(context);
  const attempt: Attempt = { dropped: new Set() };
  try {
    await requireReplaceable(home, ports, provider);
    if (apiKey === undefined) {
      await bind(context, home, provider, await signIn(context, home, seconds, attempt));
    } else {
      const earlier = await home.readApiKey().catch(() => null);
      await home.writeApiKey(apiKey, () => requirePermitted(ports, provider));
      if (earlier !== null && earlier !== apiKey) attempt.dropped.add(provider);
      await bind(context, home, provider, accountDigest(apiKey));
    }
  } catch (error) {
    throw await withAftermath(attempt, error);
  } finally {
    home.close();
  }
  writeOutput(`${provider}: connected.\n`);
  return exitCodes.ok;
}

async function list(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  requirePermitted(ports);
  let home: ConnectionHome | undefined;
  /** What both providers are when there is no home to ask. */
  let unopened: HeldState = 'not_connected';
  try {
    home = await openForRead(context);
  } catch (error) {
    if (error instanceof UnreadableConnections) unopened = 'unreadable';
    else if (error instanceof NewerSharedRecord) unopened = 'newer_version';
    else throw error;
  }
  let connections: ConnectionsReport['connections'];
  try {
    const found = [];
    for (const provider of providerNames) {
      let state: HeldState = unopened;
      if (home !== undefined) state = await heldState(home, ports, provider);
      found.push({ provider, state });
    }
    connections = found;
  } finally {
    home?.close();
  }
  if (parsed.json) {
    const report: ConnectionsReport = { version: 1, connections };
    writeOutput(`${JSON.stringify(report)}\n`);
  } else {
    for (const { provider, state } of connections) writeOutput(`${provider}: ${state}\n`);
  }
  return exitCodes.ok;
}

/** The connection's entry, or the reason it cannot be used. */
export async function usable(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
  renewing = false,
): Promise<ConnectionEntry> {
  const state = await heldState(home, ports, provider, renewing);
  if (state === 'newer_version') throw new NewerRecord('credential record');
  if (state === 'unreadable') throw new ConnectionRefusal(provider, 'reauthorize_required');
  if (state !== 'connected') throw new ConnectionRefusal(provider, state);
  return entryOf(home, provider)!;
}

/**
 * What a command says when this home failed it around a token request, whatever the workflow made
 * of that: it is not the provider's failure.
 */
function homeFailure(
  exchanges: IssuerExchanges,
  provider: ProviderName,
): CommandFailure | undefined {
  if (exchanges.unnoted)
    return new CommandFailure(
      `${provider}: The home could not be written, so no token request was sent. Make it writable and run the command again.`,
    );
  if (exchanges.lost)
    return new ConnectionRefusal(
      provider,
      'reauthorize_required',
      ' The credential was renewed but could not be saved, so the saved one may no longer work, and a disconnect cannot confirm that the provider holds nothing. Make the home writable first.',
    );
  return undefined;
}

/** Records that the provider refused the credential of this generation, and no other. */
async function reject(
  home: ConnectionHome,
  provider: ProviderName,
  generation: string,
): Promise<void> {
  const state = home.state();
  await home.save({
    ...state,
    rejected: [
      ...state.rejected.filter((each) => each.provider !== provider),
      { provider, generation },
    ],
  });
}

/** A refusal of the request that does not say the credential is bad, so nothing is marked. */
const forbidden =
  ' The provider refused this request (403). That does not say the credential is refused, so it is not marked; check the account and where this machine is.';

/** The credential of the connection as it is recorded: the access token, renewed if due, or the key. */
export async function storedCredential(
  home: ConnectionHome,
  provider: ProviderName,
  entry: ConnectionEntry,
  account: ReturnType<typeof chatgptAccount>,
): Promise<string> {
  if (provider === 'chatgpt') return account.accessToken();
  const apiKey = await home.readApiKey();
  if (apiKey === null || accountDigest(apiKey) !== entry.account)
    throw new ConnectionRefusal(provider, 'reauthorize_required');
  return apiKey;
}

/** The provider's model list through the admitted connection: the one call this command makes. */
async function listModels(
  context: ConnectionCommandContext,
  home: ConnectionHome,
  provider: ProviderName,
  exchanges: IssuerExchanges,
): Promise<readonly string[]> {
  const { ports } = context;
  const entry = await usable(home, ports, provider);
  const account = chatgptAccount(home, ports, { exchanges });
  /** The generation of the credential the provider is given, taken after any renewal. */
  let used: string | undefined;
  const eligibility = eligibilityOf(home, provider, {
    permitted: isPermitted(ports),
    account: entry.account,
    revision: entry.revision,
    readCredential: async () => {
      const credential = await storedCredential(home, provider, entry, account);
      used = await home.credentialRevision(provider);
      return credential;
    },
  });
  const bound = await eligibility.bind(connectionIdOfProvider(home, provider), 'direct');
  if (!bound.ok) throw new ConnectionRefusal(provider, 'ineligible');
  /** The provider's answer, which the adapter's failure codes do not keep apart. */
  let status: number | undefined;
  const send = guardedFetch(ports);
  const connection = createOpenAIResponsesConnection({
    admission: bound.admission,
    connection: bound.connection,
    request: bound.request,
    fetch: async (input, init) => {
      const response = await send(input, init);
      status = response.status;
      return response;
    },
  });
  let answer: unknown;
  try {
    answer = await connection.discoveryProvider().discover({
      connection: bound.connection,
      request: bound.request,
    });
  } catch (error) {
    requirePermitted(ports, provider);
    const cause = bound.credentialError();
    if (cause instanceof ChatgptAccountError)
      throw new ConnectionRefusal(provider, accountReason(cause.reason));
    const code = classifyDiscoveryFailure(error);
    if (code === 'quota-exhausted') throw new ConnectionRefusal(provider, 'quota_exhausted');
    if (status === 403) throw new ConnectionRefusal(provider, 'provider_unavailable', forbidden);
    if (code === 'reauthorize' || code === 'signed-out') {
      if (used !== undefined) await reject(home, provider, used);
      throw new ConnectionRefusal(provider, 'reauthorize_required');
    }
    throw new ConnectionRefusal(provider, 'provider_unavailable');
  }
  requirePermitted(ports, provider);
  const models = (answer as { models?: readonly { id: string }[] } | null)?.models;
  if (models === undefined) throw new ConnectionRefusal(provider, 'provider_unavailable');
  // Provider text reaches the terminal only as a plain identifier.
  return models.map(({ id }) => id).filter((id) => /^[A-Za-z0-9._:/-]{1,200}$/.test(id));
}

async function printModels(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  const provider = providerOf(parsed);
  requirePermitted(ports, provider);
  const home = await openExisting(context, provider);
  const exchanges = createIssuerExchanges(home);
  let listed: readonly string[];
  try {
    listed = await listModels(context, home, provider, exchanges);
  } catch (error) {
    throw homeFailure(exchanges, provider) ?? error;
  } finally {
    home.close();
  }
  const failure = homeFailure(exchanges, provider);
  if (failure !== undefined) throw failure;
  const billing = connectionSources[provider].kind;
  writeOutput(
    parsed.json
      ? `${JSON.stringify({ version: 1, provider, billing, models: listed })}\n`
      : `${provider} (billed to: ${billing})\n${listed.map((id) => `  ${id}\n`).join('')}`,
  );
  return exitCodes.ok;
}

async function refresh(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  const provider = providerOf(parsed);
  if (provider === 'openai') throw usage('An API key is not renewed. Connect the new key.');
  requirePermitted(ports, provider);
  const home = await openExisting(context, provider);
  const exchanges = createIssuerExchanges(home);
  try {
    await usable(home, ports, provider, true);
    const account = chatgptAccount(home, ports, {
      exchanges,
      renewalWindowMilliseconds: alwaysRenew,
    });
    try {
      await account.accessToken();
    } catch (error) {
      const failure = homeFailure(exchanges, provider);
      if (failure !== undefined) throw failure;
      if (!(error instanceof ChatgptAccountError)) throw error;
      throw new ConnectionRefusal(provider, accountReason(error.reason));
    }
  } finally {
    home.close();
  }
  const failure = homeFailure(exchanges, provider);
  if (failure !== undefined) throw failure;
  writeOutput(`${provider}: renewed.\n`);
  return exitCodes.ok;
}

/** Signs out the account and every registration that still holds tokens. */
async function signOut(
  home: ConnectionHome,
  ports: ConnectionPorts,
  exchanges: IssuerExchanges,
): Promise<{ confirmed: boolean }> {
  const account = chatgptAccount(home, ports, { removing: true, exchanges });
  const results = [await account.signOut()];
  const registrations = chatgptRegistrations(home, ports, exchanges);
  for (const client of await readableClients(home, ports)) {
    const session = await registrations.getSession(client);
    if (session?.signedIn === true) results.push(await registrations.signOut(client));
  }
  if (results.some((result) => !result.clearedLocally))
    throw new CommandFailure(
      'The credential kept changing and was not removed. Run disconnect again.',
    );
  await home.save({ ...home.state(), clients: [] });
  const refused = results.some((result) => result.revocation === 'not_confirmed');
  // Nothing sent confirms nothing, and a token no record names was never sent.
  return {
    confirmed: exchanges.revocationSent && !refused && home.state().unsettled.length === 0,
  };
}

/** Whether there is anything to remove, including what an interrupted command left. */
async function holdsAnything(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
): Promise<boolean> {
  if (entryOf(home, provider) !== undefined) return true;
  if (provider === 'openai') return (await home.readApiKey()) !== null;
  if (home.state().unsettled.length > 0) return true;
  const view = await chatgptAccount(home, ports, { removing: true }).active();
  if (view.state !== 'none' && view.state !== 'signed-out') return true;
  return holdsTokens(home, ports);
}

/** What `disconnect` did. */
type Removal = {
  readonly local: 'removed' | 'failed';
  readonly remoteRevocation: 'confirmed' | 'unconfirmed' | 'not_applicable';
  /** Whether a revocation request left this process. */
  readonly requestSent: boolean;
  /** Whether the connections could not be read, so every one of them was removed. */
  readonly removedEveryConnection: boolean;
};

type Removed = {
  readonly removal: Removal;
  /** Whether what keeps it unconfirmed is a sign-in this home can no longer revoke. */
  readonly earlier?: boolean;
  /** Whether it also reports an earlier removal of everything that nothing had yet been told of. */
  readonly unfinished?: boolean;
};

/** Nothing is removed while any record, of either provider, belongs to a newer version. */
async function requireNothingNewer(home: ConnectionHome, ports: ConnectionPorts): Promise<void> {
  const { newer } = await chatgptRecords(home, ports);
  if (newer || (await home.apiKeyCondition()) === 'newer')
    throw new NewerRecord('credential record');
}

/** `unfinished` is a removal not yet reported, which is something to report on its own. */
async function removeChatgpt(
  home: ConnectionHome,
  ports: ConnectionPorts,
  unfinished: boolean,
): Promise<Removed> {
  const damaged = damagedRecords(await chatgptRecords(home, ports));
  if (!unfinished && damaged.length === 0 && !(await holdsAnything(home, ports, 'chatgpt')))
    throw new ConnectionRefusal('chatgpt', 'not_connected');
  await unbind(home, 'chatgpt');
  // The pointer goes with any damaged record: it must not go on naming one that was removed.
  if (damaged.length > 0)
    for (const record of new Set([accountPointerKey, ...damaged])) await destroy(home, record);
  // Read before the stored token is revoked and cleared, which may leave a note of its own: a note
  // here is a sign-in this home can no longer revoke, whatever the provider answers next.
  const earlier = home.state().unsettled.length > 0;
  const exchanges = createIssuerExchanges(home);
  const { confirmed } = await signOut(home, ports, exchanges);
  return {
    earlier,
    removal: {
      local: 'removed',
      remoteRevocation: confirmed ? 'confirmed' : 'unconfirmed',
      requestSent: exchanges.revocationSent,
      removedEveryConnection: false,
    },
  };
}

async function removeApiKey(
  home: ConnectionHome,
  ports: ConnectionPorts,
  unfinished: boolean,
): Promise<Removed> {
  const damaged = (await home.apiKeyCondition()) === 'damaged';
  if (!unfinished && !damaged && !(await holdsAnything(home, ports, 'openai')))
    throw new ConnectionRefusal('openai', 'not_connected');
  // The entry stays, with the opt-in withdrawn, until the removal has been reported: a command
  // interrupted once the key is gone leaves it for the next disconnect to report.
  await withdraw(home, 'openai', damaged ? null : await home.readApiKey());
  await home.writeApiKey(null);
  return {
    removal: {
      local: 'removed',
      remoteRevocation: damaged ? 'unconfirmed' : 'not_applicable',
      requestSent: false,
      removedEveryConnection: false,
    },
  };
}

/** A removal that was started and could not be completed. It says where what is left stands. */
class UnremovedConnections extends CommandFailure {
  constructor(installation: Installation, error: unknown) {
    const where = holdsUnfinishedRemoval(installation)
      ? `Files remain in ${removalDirectory(installation)}`
      : 'Nothing was removed';
    super(
      `The stored connections could not be removed (${errorCode(error) ?? 'no error code'}). ${where}. Make the home writable and run disconnect again.`,
    );
    this.name = 'UnremovedConnections';
  }
}

/** Runs a step of removing the connection home, and says so when it cannot be done. */
export function removing(installation: Installation, change: () => void): void {
  try {
    change();
  } catch (error) {
    throw new UnremovedConnections(installation, error);
  }
}

const everyConnection: Removed = {
  removal: {
    local: 'removed',
    remoteRevocation: 'unconfirmed',
    requestSent: false,
    removedEveryConnection: true,
  },
};

/** Drops what stood for a removal, once its report has been delivered. */
function forget(installation: Installation, ports: ConnectionPorts): void {
  try {
    forgetRemoval(installation, ports);
  } catch (error) {
    throw new CommandFailure(
      `The removal is done and reported, but ${removalDirectory(installation)} could not be removed (${errorCode(error) ?? 'no error code'}). Delete that directory: until it is gone, disconnect reports the removal again.`,
    );
  }
}

/**
 * Resolves once the report has been written. Nothing it says is forgotten before then. `again` says
 * what the next disconnect still reports if it cannot be written, and is absent when nothing is kept.
 */
type Report = (removed: Removed, again?: string) => Promise<void>;

/**
 * Removes a provider and reports it. What could not be revoked is forgotten only after the report
 * has been written, so an interruption or a closed pipe has it reported again.
 */
async function removeProvider(
  context: ConnectionCommandContext,
  provider: ProviderName,
  report: Report,
): Promise<Removed> {
  const { installation, ports } = context;
  const unfinished = holdsUnfinishedRemoval(installation);
  /** Everything is gone: say so, and only then drop what stood for it. */
  const reportEverything = async () => {
    const removed: Removed = { ...everyConnection, unfinished };
    await report(removed, 'The next disconnect reports it again.');
    forget(installation, ports);
    return removed;
  };
  let home: ConnectionHome;
  try {
    home = await openExisting(context, provider);
  } catch (error) {
    const nothingHere = error instanceof ConnectionRefusal && error.reason === 'not_connected';
    if (nothingHere && unfinished) return reportEverything();
    if (!(error instanceof UnreadableConnections)) throw error;
    if (holdsNewerEnvelope(installation)) throw new NewerRecord('credential record');
    removing(installation, () => removeConnectionHome(installation, ports));
    return reportEverything();
  }
  try {
    if (holdsNewerEnvelope(installation)) throw new NewerRecord('credential record');
    await requireNothingNewer(home, ports);
    const remove = provider === 'openai' ? removeApiKey : removeChatgpt;
    const found = await remove(home, ports, unfinished);
    // What an unfinished removal took was never confirmed, whatever this one confirms.
    const removed: Removed = unfinished
      ? { ...found, unfinished, removal: { ...found.removal, remoteRevocation: 'unconfirmed' } }
      : found;
    const marked = provider === 'chatgpt' && home.state().unsettled.length > 0;
    const again = unfinished
      ? 'The next disconnect reports the earlier removal again.'
      : marked || provider === 'openai'
        ? `The next disconnect --provider ${provider} reports it again.`
        : undefined;
    try {
      await home.registry.remove(connectionSources[provider]);
    } catch (error) {
      // The credential is already gone, so a later disconnect may find nothing to say this about.
      throw new CommandFailure(
        `The connection was removed, but the home could not be updated (${errorCode(error) ?? 'no error code'}). ${removalText(provider, removed)}${again === undefined ? '' : ` ${again}`}`,
      );
    }
    await report(removed, again);
    // It is reported: a failure to forget it only has a later disconnect report it again.
    if (provider === 'chatgpt')
      await home.save({ ...home.state(), unsettled: [] }).catch(() => undefined);
    else await unbind(home, provider).catch(() => undefined);
    if (unfinished) forget(installation, ports);
    return removed;
  } finally {
    home.close();
  }
}

function removalText(provider: ProviderName, { removal, earlier, unfinished }: Removed): string {
  if (removal.removedEveryConnection)
    return 'The stored connections could not be read, so both were removed here. No request was sent to any provider; end the sessions and revoke the keys in each account’s settings.';
  if (unfinished === true)
    return `${provider}: removed here. An earlier removal of the stored connections was not reported until now; end the sessions and revoke the keys in each account’s settings.`;
  if (removal.remoteRevocation === 'not_applicable')
    return 'openai: removed here. Any key this home held still works until it is revoked at the provider.';
  if (removal.remoteRevocation === 'confirmed')
    return `${provider}: removed here and revoked at the provider.`;
  if (provider === 'openai')
    return 'openai: removed here. The stored key could not be read; revoke any key this home held at the provider.';
  if (earlier)
    return `${provider}: removed here.${removal.requestSent ? '' : ' No request was sent to the provider.'} An earlier sign-in may still be active; end the sessions in the account's settings.`;
  if (!removal.requestSent)
    return `${provider}: removed here. No request was sent to the provider; end the session in the account's settings.`;
  return `${provider}: removed here. The provider did not confirm revocation; end the session in the account's settings.`;
}

/** Works on any profile: removing a credential is always permitted. */
async function disconnect(context: ConnectionCommandContext): Promise<number> {
  const { parsed, writeOutput } = context;
  const provider = providerOf(parsed);
  const json = ({ removal, earlier, unfinished }: Removed) =>
    `${JSON.stringify({ version: 1, provider, ...removal, earlier: earlier === true, unfinished: unfinished === true })}\n`;
  // Standard error repeats the text report, so it says neither less nor more than that one.
  const report: Report = async (removed, again) => {
    const text = removalText(provider, removed);
    try {
      await writeOutput(parsed.json ? json(removed) : `${text}\n`);
    } catch (error) {
      throw new CommandFailure(
        `The connection was removed, but the report could not be written (${errorCode(error) ?? 'no error code'}). ${text}${again === undefined ? '' : ` ${again}`}`,
      );
    }
  };
  const unreported = holdsUnfinishedRemoval(context.installation);
  try {
    // A removal that was interrupted is finished before anything else is done.
    removing(context.installation, () => finishRemoval(context.installation, context.ports));
    const { removal } = await removeProvider(context, provider, report);
    return removal.remoteRevocation === 'unconfirmed'
      ? exitCodes.revocationUnconfirmed
      : exitCodes.ok;
  } catch (error) {
    if (parsed.json && error instanceof UnremovedConnections) {
      const failed: Removed = {
        removal: {
          local: 'failed',
          remoteRevocation: 'unconfirmed',
          requestSent: false,
          removedEveryConnection: false,
        },
        unfinished: unreported,
      };
      try {
        await writeOutput(json(failed));
      } catch {
        // The failure itself is still said, on standard error.
      }
    }
    throw error;
  }
}

/** What the opt-in was given under: a changed declaration withdraws it. */
function policyDigest(): string {
  return sha256HexSync(
    JSON.stringify([
      'corvidae-worker.capability-policy.v1',
      CHATGPT_PLAN_CAPABILITY,
      openaiApiKeyCapability,
    ]),
  );
}

async function summarize(home: ConnectionHome, ports: ConnectionPorts): Promise<CapabilitySummary> {
  const providers: CapabilitySummary['providers'][number][] = [];
  const bindings: [ProviderName, number, string][] = [];
  for (const provider of providerNames) {
    if ((await heldState(home, ports, provider)) !== 'connected') continue;
    const capability = provider === 'chatgpt' ? CHATGPT_PLAN_CAPABILITY : openaiApiKeyCapability;
    const kind = connectionSources[provider].kind;
    providers.push({ provider, mode: kind, billing: kind, workloads: [...capability.workloads] });
    bindings.push([
      provider,
      entryOf(home, provider)!.revision,
      await home.credentialRevision(provider),
    ]);
  }
  const generation = sha256HexSync(
    JSON.stringify(['corvidae-worker.capability-summary.v1', home.owner, policyDigest(), bindings]),
  );
  return { version: 1, generation, providers };
}

/** Prints the summary only while the owner's opt-in stands. Nothing sends it anywhere. */
async function exportCapability(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  requirePermitted(ports);
  const off = (why: string) =>
    new CommandFailure(
      `The capability summary is off${why}. Run capability --share to turn it on.`,
    );
  if (parsed.share || parsed.withdraw) {
    const existing = await openForRead(context);
    if (existing === undefined) {
      if (parsed.withdraw) {
        writeOutput('The capability summary is off.\n');
        return exitCodes.ok;
      }
      throw new ConnectionRefusal(undefined, 'not_connected');
    }
    existing.close();
    const home = await openForWrite(context);
    try {
      if (parsed.share) {
        const { providers } = await summarize(home, ports);
        if (providers.length === 0) throw new ConnectionRefusal(undefined, 'not_connected');
      }
      await home.save({
        ...home.state(),
        summary: parsed.share ? { policy: policyDigest() } : null,
      });
    } finally {
      home.close();
    }
    writeOutput(`The capability summary is ${parsed.share ? 'on' : 'off'}.\n`);
    return exitCodes.ok;
  }
  const home = await openForRead(context);
  if (home === undefined) throw off('');
  let summary: CapabilitySummary;
  try {
    const consent = home.state().summary;
    if (consent === null) throw off('');
    if (consent.policy !== policyDigest()) throw off(' because the policy changed');
    summary = await summarize(home, ports);
  } finally {
    home.close();
  }
  writeOutput(`${JSON.stringify(summary)}\n`);
  return exitCodes.ok;
}

const commands: Readonly<
  Record<ConnectionCommandName, (context: ConnectionCommandContext) => Promise<number>>
> = {
  connect,
  connections: list,
  models: printModels,
  refresh,
  disconnect,
  capability: exportCapability,
};

export async function runConnectionCommand(
  command: ConnectionCommandName,
  context: ConnectionCommandContext,
): Promise<number> {
  // A sign-in that died left its page; the guard this command holds says nobody is using it.
  if (changesConnections(context.parsed)) removeRedirectPage(context.installation.home);
  // Every other command finishes it too. `disconnect` does it itself, to report a failure.
  if (command !== 'disconnect')
    removing(context.installation, () => finishRemoval(context.installation, context.ports));
  return commands[command](context);
}
