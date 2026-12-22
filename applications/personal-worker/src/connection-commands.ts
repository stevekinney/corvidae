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

import type { ParsedArguments } from './arguments.ts';
import { removeRedirectPage, writeRedirectPage } from './browser.ts';
import { connectionSources, openConnectionHome, type ConnectionHome } from './connection-home.ts';
import {
  connectionIdOfProvider,
  eligibilityOf,
  openaiApiKeyCapability,
} from './connection-policy.ts';
import {
  isProviderName,
  providerNames,
  type ConnectionEntry,
  type ProviderName,
} from './connection-records.ts';
import { ConnectionRefusal, type ConnectionReason } from './connection-refusal.ts';
import {
  accountDigest,
  chatgptAccount,
  chatgptRegistrations,
  entryOf,
  guardedFetch,
  heldState,
  holdsTokens,
  isPermitted,
  requirePermitted,
  type ConnectionPorts,
  type HeldState,
} from './connection-session.ts';
import { InputFailure, type CredentialInput, type StartDeadline } from './credential-input.ts';
import { CommandFailure, exitCodes } from './failure.ts';
import type { Installation } from './installation.ts';
import {
  inputFailureText,
  protectedSource,
  timeoutSeconds,
  withinDeadline,
} from './secure-input.ts';

/** Longer than any access token lives, so asking for one renews it. */
const alwaysRenew = 10 * 365 * 24 * 60 * 60 * 1000;

export type ConnectionCommandName =
  'connect' | 'connections' | 'models' | 'refresh' | 'disconnect' | 'capability';

export type ConnectionCommandContext = {
  readonly installation: Installation;
  readonly parsed: ParsedArguments;
  readonly ports: ConnectionPorts;
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  readonly writeOutput: (text: string) => void;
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

/** Whether the command writes, so holds the instance guard. A renewal is a write. */
export function changesConnections(parsed: ParsedArguments): boolean {
  if (parsed.command === 'connections') return false;
  return parsed.command !== 'capability' || parsed.share || parsed.withdraw;
}

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

function providerOf(parsed: ParsedArguments): ProviderName {
  if (!isProviderName(parsed.provider))
    throw usage(`${parsed.command} needs --provider chatgpt or --provider openai.`);
  return parsed.provider;
}

async function openForWrite(context: ConnectionCommandContext): Promise<ConnectionHome> {
  const home = await openConnectionHome({
    installation: context.installation,
    access: 'write',
    afterWrite: context.ports.afterWrite,
  });
  return home!;
}

/** The home for reading, or `undefined` when nothing was ever connected. */
function openForRead(context: ConnectionCommandContext): Promise<ConnectionHome | undefined> {
  return openConnectionHome({ installation: context.installation, access: 'read' });
}

/** Opens an existing home for writing, creating nothing for a provider never connected. */
async function openExisting(
  context: ConnectionCommandContext,
  provider: ProviderName,
): Promise<ConnectionHome> {
  const existing = await openForRead(context);
  if (existing === undefined) throw new ConnectionRefusal(provider, 'not_connected');
  existing.close();
  return openForWrite(context);
}

function accountReason(reason: AccountRefusalReason): ConnectionReason {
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
  });
}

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
  if (reason === 'authorization_denied')
    return new CommandFailure('The sign-in was denied. Nothing changed.');
  if (reason === 'cancelled')
    return new CommandFailure(`No sign-in arrived within ${seconds} seconds. Nothing changed.`);
  if (reason === 'issuer_invalid')
    return new CommandFailure(
      'The sign-in answer was not accepted; an account other than the one signed in before is refused. Nothing changed.',
    );
  return new CommandFailure(`The sign-in failed (${reason}).`);
}

/** Runs one browser sign-in and returns the account it signed in. */
async function signIn(
  context: ConnectionCommandContext,
  home: ConnectionHome,
  seconds: number,
): Promise<string> {
  const { ports, installation, writeOutput } = context;
  const account = chatgptAccount(home, ports, {
    listen: ({ signal }) => startLoopbackListener({ signal }),
  });
  try {
    const begun = await account.begin().catch((error: unknown) => {
      if (!(error instanceof ChatgptAccountError)) throw error;
      throw signInFailure(context, error.reason, seconds);
    });
    const deadline = context.startDeadline(seconds * 1000);
    const expire = () => void account.cancel(begun.attemptId);
    deadline.signal.addEventListener('abort', expire, { once: true });
    try {
      requirePermitted(ports, 'chatgpt');
      const page = writeRedirectPage(installation.home, begun.authorizationUrl);
      writeOutput(
        `Finish signing in in the browser. If none opens, open this file on this machine: ${page}\n`,
      );
      // Not awaited: an opener can stay running as long as the browser does.
      void ports.openPage(page).catch(() => undefined);
      const outcome = await begun.completion;
      if (outcome.status === 'refused') throw signInFailure(context, outcome.reason, seconds);
    } finally {
      deadline.signal.removeEventListener('abort', expire);
      deadline.cancel();
      await account.cancel(begun.attemptId);
      removeRedirectPage(installation.home);
    }
    const view = await account.active();
    if (view.state === 'plan-not-granted') {
      await unbind(home, 'chatgpt');
      await account.signOut();
      throw new ConnectionRefusal('chatgpt', 'ineligible');
    }
    if (view.state !== 'signed-in' || view.accountId === undefined)
      throw signInFailure(context, view.reason ?? 'sign_in_failed', seconds);
    return view.accountId;
  } finally {
    await account.close();
  }
}

/** The API key, read without echo. It is never repeated back. */
async function readApiKey(
  context: ConnectionCommandContext,
  source: 'stdin' | number | undefined,
  seconds: number,
): Promise<string> {
  let text: string;
  try {
    text = await withinDeadline(context.startDeadline, seconds, (signal) =>
      source === undefined
        ? context.input.readTerminal('OpenAI API key: ', false, signal)
        : context.input.readProtected(source, signal),
    );
  } catch (error) {
    if (!(error instanceof InputFailure)) throw error;
    throw new CommandFailure(
      `No API key was read: ${inputFailureText(error.reason, seconds)}. Nothing changed.`,
    );
  }
  const apiKey = text.trim();
  // The key travels in a header, where any other character would fail with the key in the error.
  if (!/^[!-~]{1,4096}$/.test(apiKey))
    throw new CommandFailure('That is not an API key. Nothing changed.');
  return apiKey;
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
  const apiKey = provider === 'openai' ? await readApiKey(context, source, seconds) : undefined;
  requirePermitted(ports, provider);
  const home = await openForWrite(context);
  try {
    if (apiKey === undefined) {
      await bind(context, home, provider, await signIn(context, home, seconds));
    } else {
      await home.writeApiKey(apiKey, () => requirePermitted(ports, provider));
      await bind(context, home, provider, accountDigest(apiKey));
    }
  } finally {
    home.close();
  }
  writeOutput(`${provider}: connected.\n`);
  return exitCodes.ok;
}

async function list(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  requirePermitted(ports);
  const home = await openForRead(context);
  let connections: ConnectionsReport['connections'];
  try {
    const found = [];
    for (const provider of providerNames) {
      const state: HeldState =
        home === undefined ? 'not_connected' : await heldState(home, ports, provider);
      found.push({ provider, state });
    }
    connections = found;
  } finally {
    home?.close();
  }
  requirePermitted(ports);
  if (parsed.json) {
    const report: ConnectionsReport = { version: 1, connections };
    writeOutput(`${JSON.stringify(report)}\n`);
  } else {
    for (const { provider, state } of connections) writeOutput(`${provider}: ${state}\n`);
  }
  return exitCodes.ok;
}

/** The connection's entry, or the reason it cannot be used. */
async function usable(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
): Promise<ConnectionEntry> {
  const state = await heldState(home, ports, provider);
  if (state !== 'connected') throw new ConnectionRefusal(provider, state);
  return entryOf(home, provider)!;
}

/** The provider's model list through the admitted connection: the one call this command makes. */
async function listModels(
  context: ConnectionCommandContext,
  home: ConnectionHome,
  provider: ProviderName,
): Promise<readonly string[]> {
  const { ports } = context;
  const entry = await usable(home, ports, provider);
  const account = chatgptAccount(home, ports);
  const eligibility = eligibilityOf(home, provider, {
    permitted: isPermitted(ports),
    account: entry.account,
    revision: entry.revision,
    readCredential: async () => {
      if (provider === 'chatgpt') return account.accessToken();
      const apiKey = await home.readApiKey();
      if (apiKey === null || accountDigest(apiKey) !== entry.account)
        throw new ConnectionRefusal(provider, 'reauthorize_required');
      return apiKey;
    },
  });
  const bound = await eligibility.bind(connectionIdOfProvider(home, provider), 'direct');
  if (!bound.ok) throw new ConnectionRefusal(provider, 'ineligible');
  const connection = createOpenAIResponsesConnection({
    admission: bound.admission,
    connection: bound.connection,
    request: bound.request,
    fetch: guardedFetch(ports),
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
    if (code === 'reauthorize' || code === 'signed-out')
      throw new ConnectionRefusal(provider, 'reauthorize_required');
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
  let listed: readonly string[];
  try {
    listed = await listModels(context, home, provider);
  } finally {
    home.close();
  }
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
  try {
    await usable(home, ports, provider);
    const account = chatgptAccount(home, ports, { renewalWindowMilliseconds: alwaysRenew });
    try {
      await account.accessToken();
    } catch (error) {
      requirePermitted(ports, provider);
      if (!(error instanceof ChatgptAccountError)) throw error;
      throw new ConnectionRefusal(provider, accountReason(error.reason));
    }
  } finally {
    home.close();
  }
  writeOutput(`${provider}: renewed.\n`);
  return exitCodes.ok;
}

/** Signs out the account and every registration that still holds tokens. */
async function signOut(
  home: ConnectionHome,
  ports: ConnectionPorts,
): Promise<'confirmed' | 'unconfirmed'> {
  const account = chatgptAccount(home, ports, { removing: true });
  const results = [await account.signOut()];
  const registrations = chatgptRegistrations(home, ports);
  for (const client of home.state().clients) {
    const session = await registrations.getSession(client);
    if (session?.signedIn === true) results.push(await registrations.signOut(client));
  }
  if (results.some((result) => !result.clearedLocally))
    throw new CommandFailure(
      'The credential kept changing and was not removed. Run disconnect again.',
    );
  await home.save({ ...home.state(), clients: [] });
  return results.some((result) => result.revocation === 'not_confirmed')
    ? 'unconfirmed'
    : 'confirmed';
}

/** Whether there is anything to remove, including what an interrupted command left. */
async function holdsAnything(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
): Promise<boolean> {
  if (entryOf(home, provider) !== undefined) return true;
  if (provider === 'openai') return (await home.readApiKey()) !== null;
  const view = await chatgptAccount(home, ports, { removing: true }).active();
  if (view.state !== 'none' && view.state !== 'signed-out') return true;
  return holdsTokens(home, ports);
}

/** Works on any profile: removing a credential is always permitted. */
async function disconnect(context: ConnectionCommandContext): Promise<number> {
  const { parsed, ports, writeOutput } = context;
  const provider = providerOf(parsed);
  const home = await openExisting(context, provider);
  let remoteRevocation: 'confirmed' | 'unconfirmed' | 'not_applicable' = 'not_applicable';
  try {
    if (!(await holdsAnything(home, ports, provider)))
      throw new ConnectionRefusal(provider, 'not_connected');
    await unbind(home, provider);
    if (provider === 'openai') await home.writeApiKey(null);
    else remoteRevocation = await signOut(home, ports);
    await home.registry.remove(connectionSources[provider]);
  } finally {
    home.close();
  }
  if (parsed.json)
    writeOutput(
      `${JSON.stringify({ version: 1, provider, local: 'removed', remoteRevocation })}\n`,
    );
  else if (remoteRevocation === 'unconfirmed')
    writeOutput(
      `${provider}: removed here. The provider did not confirm revocation; end the session in the account's settings.\n`,
    );
  else if (provider === 'openai')
    writeOutput('openai: removed here. The key still works until it is revoked at the provider.\n');
  else writeOutput(`${provider}: removed here and revoked at the provider.\n`);
  return remoteRevocation === 'unconfirmed' ? exitCodes.revocationUnconfirmed : exitCodes.ok;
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
  requirePermitted(ports);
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
  return commands[command](context);
}
