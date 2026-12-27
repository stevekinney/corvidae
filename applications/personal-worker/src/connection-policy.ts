/**
 * Which connections this Worker may hold and call: the shared host eligibility rules over this
 * installation's records. ChatGPT follows the shared plan declaration; an OpenAI API key is declared
 * here, for a person's own installation only, which is narrower than the provider requires.
 */
import {
  chatgptEligibility,
  createCredentialEligibilityStore,
  createHostEligibility,
  installationEnvironment,
  type HostEligibility,
} from '@lostgradient/host-eligibility';
import type { ProviderCapability } from '@lostgradient/model-connections';

import { connectionSources, type ConnectionHome } from './connection-home.ts';
import type { ProviderName } from './connection-records.ts';

export const openaiApiKeyCapability: ProviderCapability = {
  provider: 'openai',
  provenance: 'The personal Worker connects a person’s own OpenAI API key (COR-3267)',
  deployments: ['user-installation'],
  workloads: ['interactive', 'unattended'],
  grants: [],
  billing: ['api-key'],
  modes: ['api-key'],
};

export function connectionIdOfProvider(home: ConnectionHome, provider: ProviderName): string {
  return home.registry.idOf(connectionSources[provider]);
}

export type PolicyFacts = {
  /** Whether the host profile permits a model account right now. */
  readonly permitted: boolean;
  /** The account the connection is bound to, or `undefined` when none. */
  readonly account: string | undefined;
  readonly revision: number;
  readonly readCredential: () => Promise<string>;
};

/**
 * The failures that block every connection until `connect` is run: the provider refused the
 * credential, or it now belongs to another account. Any other failure says nothing of the credential.
 */
const spendingFailures = ['reauthorize', 'account-changed'] as const;

/** Built per operation, so it holds no fact older than the operation. */
export function eligibilityOf(
  home: ConnectionHome,
  provider: ProviderName,
  facts: PolicyFacts,
): HostEligibility {
  const environment = facts.permitted
    ? installationEnvironment(home.bungalow.capabilities, true)
    : undefined;
  const principal = home.owner;
  const workspace = home.bungalow.workspaceId;
  const state = createCredentialEligibilityStore(home.signInStore);
  const connectionId = connectionIdOfProvider(home, provider);
  if (provider === 'chatgpt') {
    return chatgptEligibility(
      {
        environment,
        localCredentialStorage: true,
        principal,
        workspace,
        deployment: home.owner,
        state,
        spendingFailures,
      },
      {
        account: () => facts.account,
        revision: () => facts.revision,
        readCredential: facts.readCredential,
      },
      connectionId,
    );
  }
  const connection = home.registry.describe(
    { id: connectionId, ...connectionSources.openai },
    facts.revision,
  );
  return createHostEligibility({
    environment,
    localCredentialStorage: true,
    principal,
    workspace,
    deployment: home.owner,
    state,
    spendingFailures,
    connection: async (id) =>
      id === connectionId
        ? { connection, capability: openaiApiKeyCapability, accountId: facts.account }
        : undefined,
    grants: async () => [],
    readCredential: () => facts.readCredential(),
  });
}
