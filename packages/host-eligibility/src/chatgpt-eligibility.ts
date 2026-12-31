/**
 * The ChatGPT plan's declaration and policy (COR-3221), over the host's own facts. The declaration
 * is the COR-3128 boundary: a user's own installation only. The facts say where this host runs, and
 * the policy is {@link createHostEligibility} bound to them.
 *
 * @module chatgpt-eligibility
 */

import type {
  ExecutionEnvironment,
  ProviderCapability,
  ProviderFailureCode,
} from '@lostgradient/model-connections';

import { createHostEligibility, type EligibilityStateStore } from './host-eligibility.ts';
import type { HostEligibility } from './port.ts';

/** The ChatGPT plan's declaration: a user's own installation only (the COR-3128 boundary). */
export const CHATGPT_PLAN_CAPABILITY: ProviderCapability = {
  provider: 'chatgpt',
  provenance: 'Sign in with ChatGPT from Interborough model settings, local-only plan',
  deployments: ['user-installation'],
  workloads: ['interactive', 'unattended'],
  grants: [],
  billing: ['plan'],
  modes: ['plan'],
};

/** What the host confirms about itself when it builds the plan's policy. */
export type ChatgptEligibilityFacts = {
  /**
   * The environment the host's own deployment confirms, or `undefined` when it confirms none, and
   * then every call is refused as `deployment`. Never a request field.
   */
  readonly environment: ExecutionEnvironment | undefined;
  /** `canStoreLocalCredential`: whether this home can keep a renewable credential. */
  readonly localCredentialStorage: boolean;
  /** The host's owner, workspace and audience. */
  readonly principal: string;
  /** Workspace bound to the eligibility record. */
  readonly workspace: string;
  /** Deployment bound to the eligibility record. */
  readonly deployment: string;
  /** The authoritative store of the eligibility record. */
  readonly state: EligibilityStateStore;
  /** The failures that spend a selection, as {@link createHostEligibility} takes them. */
  readonly spendingFailures?: readonly ProviderFailureCode[];
  /** Whether a failure of a replaced selection spends nothing. */
  readonly ignoreReplaced?: boolean;
  /** The second record that only a rejected credential reaches. */
  readonly rejections?: { readonly scope: string; readonly judged?: boolean };
};

/**
 * The plan's policy over the host's facts. The credential location stays a safety input beside the
 * environment: a home that cannot keep a local credential refuses the plan whatever it declares.
 */
export function chatgptEligibility(
  facts: ChatgptEligibilityFacts,
  binding: {
    readonly account: () => string | undefined;
    readonly revision: () => number;
    readonly readCredential: () => Promise<string>;
  },
  connectionId: string,
): HostEligibility {
  const { principal, workspace, deployment } = facts;
  return createHostEligibility({
    environment: facts.environment,
    localCredentialStorage: facts.localCredentialStorage,
    principal,
    workspace,
    deployment,
    state: facts.state,
    ...(facts.spendingFailures === undefined ? {} : { spendingFailures: facts.spendingFailures }),
    ...(facts.ignoreReplaced === undefined ? {} : { ignoreReplaced: facts.ignoreReplaced }),
    ...(facts.rejections === undefined ? {} : { rejections: facts.rejections }),
    connection: async (id) =>
      id === connectionId
        ? {
            connection: {
              version: 1,
              id: connectionId,
              workspace,
              owner: 'user',
              ownerId: principal,
              audience: deployment,
              runtime: 'local',
              auth: 'plan',
              billing: 'plan',
              purpose: 'model-inference',
              reference: connectionId,
              // A sign-in or a sign-out changes the credential: a call that started before it is stale.
              revision: binding.revision() + 1,
            },
            capability: CHATGPT_PLAN_CAPABILITY,
            accountId: binding.account(),
          }
        : undefined,
    grants: async () => [],
    readCredential: () => binding.readCredential(),
  });
}
