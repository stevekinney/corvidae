/**
 * The host's side of a bound run, as throwaway fixtures: the authority, the admission policy, the
 * failure record and the credential store of `@lostgradient/model-connections`, plus the fake
 * daemon. Every protected fact lives in these host records, and no live account is touched.
 */
import {
  createProviderAdmission,
  type AdmissionRequest,
  type ModelConnection,
} from '@lostgradient/model-connections';
import {
  createCountingCredentialReader,
  createFakeAdmissionAuthority,
  createFakeAuthority,
  createFakeFailureRecorder,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleConnection,
} from '@lostgradient/model-connections/testing';

import type { CodexApprovalAnswer, CodexApprovalRequest } from './codex-approval-router.ts';
import type { CodexConnectionBindingOptions } from './codex-connection-binding.ts';
import { createFakeDaemon } from './fake-codex-daemon.test-support.ts';

/** Stands in for a bearer value. It must never appear in anything a run reports. */
export const SENTINEL = 'sentinel-bearer-value-7d1f';
export const KEY_SENTINEL = 'sentinel-api-key-value-93ac';

export function codexConnection(
  overrides: Partial<Omit<ModelConnection, 'reference'>> & { reference?: string | undefined } = {},
): ModelConnection {
  return exampleConnection({
    id: 'codex-plan',
    runtime: 'local',
    audience: 'user-installation',
    auth: 'plan',
    billing: 'plan',
    purpose: 'agent-harness',
    reference: 'vault/plan',
    ...overrides,
  });
}

export function hostFixture() {
  const connection = codexConnection();
  const keyConnection = codexConnection({
    id: 'codex-key',
    auth: 'api-key',
    billing: 'api-key',
    reference: 'vault/key',
  });
  const canonical = (value: ModelConnection) => ({
    memberOfWorkspace: true,
    grantedOrganizations: [] as string[],
    connection: value,
  });
  const authority = createFakeAuthority({
    [connection.id]: canonical(connection),
    [keyConnection.id]: canonical(keyConnection),
  });
  const policy = createFakeAdmissionAuthority({
    [connection.id]: exampleAdmissionSnapshot(connection),
    [keyConnection.id]: exampleAdmissionSnapshot(keyConnection),
  });
  const failures = createFakeFailureRecorder();
  const credentials = createCountingCredentialReader({
    'vault/plan': SENTINEL,
    'vault/key': KEY_SENTINEL,
  });
  const admission = createProviderAdmission({
    authority: authority.port,
    admission: policy.port,
    failures: failures.recorder,
    readCredential: credentials.readCredential,
  });
  const daemon = createFakeDaemon();
  const approvals: CodexApprovalRequest[] = [];
  const approval = { answer: 'accept' as CodexApprovalAnswer, gate: undefined as Gate | undefined };
  const bindingOptions = (
    overrides: Partial<CodexConnectionBindingOptions> = {},
  ): CodexConnectionBindingOptions => ({
    admission,
    connection,
    request: exampleAdmissionRequest(connection) as AdmissionRequest,
    account: 'account-1',
    runtime: daemon.runtime,
    ...overrides,
  });
  const approve = async (request: CodexApprovalRequest): Promise<CodexApprovalAnswer> => {
    approvals.push(request);
    await approval.gate?.promise;
    return approval.answer;
  };
  return {
    connection,
    keyConnection,
    authority,
    policy,
    failures,
    credentials,
    admission,
    daemon,
    approvals,
    approval,
    approve,
    bindingOptions,
    /** The host replaces the connection with a newer revision. */
    replace(): void {
      authority.set(connection.id, canonical({ ...connection, revision: connection.revision + 1 }));
    },
    /** The host removes the principal from the workspace. */
    revoke(): void {
      authority.set(connection.id, { ...canonical(connection), memberOfWorkspace: false });
    },
  };
}

export type Gate = PromiseWithResolvers<void>;

export function gate(): Gate {
  return Promise.withResolvers<void>();
}
