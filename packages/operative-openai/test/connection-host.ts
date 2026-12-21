/**
 * A throwaway host for the connection entry: its own authority, credential operation and failure
 * record (built from model-connections' public ports), and a routed `fetch` over two fake
 * endpoints. Nothing here imports an application or an engine.
 */
import { createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';

import {
  createProviderAdmission,
  type AdmissionAuthority,
  type AdmissionRequest,
  type AdmissionSnapshot,
  type AuthoritySnapshot,
  type ConnectionAuthority,
  type ModelConnection,
  type ProviderAdmission,
} from '@lostgradient/model-connections';
import {
  createFakeFailureRecorder,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleCapability,
  exampleConnection,
} from '@lostgradient/model-connections/testing';
import type { GenerateContext, StreamingHandle } from '@lostgradient/operative/provider-kit';

import type { ConnectionFetch } from '../src/connection.ts';
import {
  createResponsesFake,
  type RecordedRequest,
  type ResponsesAnswer,
  type ResponsesFake,
} from './responses-fake.ts';

/** A value no real token could be: if it shows up anywhere, a token was printed. */
export const PLAN_TOKEN = 'plan-SECRET-4b1e9c07';
export const KEY_TOKEN = 'key-SECRET-7d2a5f13';

export const PLAN_BASE_URL = 'https://plan.example.test/v1';
export const KEY_BASE_URL = 'https://key.example.test/v1';

/** One request the routed fetch carried to an endpoint. */
export interface SentRequest {
  readonly base: string;
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly organization: string | null;
  readonly project: string | null;
}

/** Two fake endpoints behind one `fetch`, with every request recorded by the endpoint it reached. */
export interface World {
  readonly fetch: ConnectionFetch;
  readonly sent: SentRequest[];
  /** Serve the endpoint at `base` with scripted answers; plan endpoints enforce the plan's refusals. */
  serve(base: string, answers: readonly ResponsesAnswer[]): ResponsesFake;
  /** Requests that reached one endpoint. */
  count(base: string): number;
  /** The requests one endpoint's fake recorded, with their bodies. */
  requestsAt(base: string): readonly RecordedRequest[];
  /** Replace what the routed fetch does with each request, after it is recorded. */
  intercept(
    handler: ((url: string, init: RequestInit | undefined) => Promise<Response>) | undefined,
  ): void;
}

export function createWorld(): World {
  const endpoints = new Map<string, ResponsesFake>();
  const sent: SentRequest[] = [];
  let interceptor: Parameters<World['intercept']>[0];
  const fetch: ConnectionFetch = async (url, init) => {
    // Both endpoints are always known, served or not: a request to either is recorded.
    const base = [PLAN_BASE_URL, KEY_BASE_URL].find((candidate) => url.startsWith(`${candidate}/`));
    if (base === undefined) throw new Error(`no endpoint serves ${url}`);
    const headers = new Headers(init?.headers);
    sent.push({
      base,
      url,
      method: init?.method ?? 'POST',
      authorization: headers.get('authorization'),
      organization: headers.get('openai-organization'),
      project: headers.get('openai-project'),
    });
    if (interceptor !== undefined) return interceptor(url, init);
    const served = endpoints.get(base);
    if (served === undefined) throw new Error(`nothing is served at ${base}`);
    return served.fetch(url, init);
  };
  return {
    fetch,
    sent,
    serve(base, answers) {
      const fake = createResponsesFake(answers, { plan: base === PLAN_BASE_URL });
      endpoints.set(base, fake);
      return fake;
    },
    count: (base) => sent.filter((request) => request.base === base).length,
    requestsAt: (base) => endpoints.get(base)?.requests ?? [],
    intercept(handler) {
      interceptor = handler;
    },
  };
}

export interface HostOptions {
  readonly mode: 'plan' | 'api-key';
  readonly id?: string;
  readonly token?: string | undefined;
  readonly principal?: string;
  /** A failure record shared with another host: two connections of one scope. */
  readonly failures?: Host['failures'];
}

/** What the host's own records say now. A test changes it to move the host between awaits. */
export interface Host {
  readonly connection: ModelConnection;
  readonly request: AdmissionRequest;
  readonly admission: ProviderAdmission;
  readonly failures: ReturnType<typeof createFakeFailureRecorder>;
  /** Every credential reference the host's credential operation was asked for. */
  readonly reads: string[];
  /** Mutable host state: what the next lookup answers. */
  readonly state: {
    member: boolean;
    known: boolean;
    /** Whether the host's authority answers at all. */
    reachable: boolean;
    environment: AdmissionSnapshot['environment'];
    /** The deployments the provider's declaration allows. */
    capabilityDeployments: readonly AdmissionSnapshot['environment'][];
    accountId: string;
    /** The revision the host's authority now holds for the connection. */
    revision: number;
    /** The billing source the host's authority now holds for the connection. */
    billing: ModelConnection['billing'];
    /** What the credential operation returns; `null` for none. */
    token: string | null;
    /** Runs when the credential operation is asked, before it answers. */
    onRead: (() => void) | undefined;
  };
  /** The public ports the host passes in. */
  readonly authority: ConnectionAuthority;
  readonly admissionAuthority: AdmissionAuthority;
}

export function createHost(options: HostOptions): Host {
  const plan = options.mode === 'plan';
  const connection = exampleConnection({
    id: options.id ?? (plan ? 'connection-plan' : 'connection-key'),
    auth: plan ? 'plan' : 'api-key',
    billing: plan ? 'plan' : 'api-key',
    ownerId: options.principal ?? 'user-1',
    reference: `vault/${options.id ?? options.mode}`,
  });
  const principal = options.principal ?? 'user-1';
  const request = exampleAdmissionRequest(connection, { principal });
  const failures = options.failures ?? createFakeFailureRecorder();
  const reads: string[] = [];
  const state: Host['state'] = {
    member: true,
    known: true,
    reachable: true,
    environment: 'user-installation',
    capabilityDeployments: ['user-installation', 'customer-worker', 'saas'],
    accountId: 'account-1',
    revision: connection.revision,
    billing: connection.billing,
    token: options.token ?? (plan ? PLAN_TOKEN : KEY_TOKEN),
    onRead: undefined,
  };
  const authority: ConnectionAuthority = {
    lookup: async () => {
      if (!state.reachable) throw new Error('the host authority is down');
      return {
        memberOfWorkspace: state.member,
        grantedOrganizations: [],
        connection: { ...connection, revision: state.revision, billing: state.billing },
      } satisfies AuthoritySnapshot;
    },
  };
  const admissionAuthority: AdmissionAuthority = {
    lookup: async (asked) => {
      if (!state.known) return null;
      return exampleAdmissionSnapshot(connection, {
        capability: exampleCapability({ deployments: [...state.capabilityDeployments] }),
        environment: state.environment,
        accountId: state.accountId,
        generation: failures.generation(),
        blockedThroughGeneration: failures.blockedThrough(asked.principal, asked.workspace),
        selection: {
          selectionId: request.selectionId,
          connectionId: connection.id,
          mode: connection.auth,
          billing: connection.billing,
          accountId: 'account-1',
          generation: 1,
        },
      });
    },
  };
  const admission = createProviderAdmission({
    authority,
    admission: admissionAuthority,
    failures: failures.recorder,
    readCredential: async (reference) => {
      reads.push(reference);
      state.onRead?.();
      return state.token;
    },
  });
  return {
    connection,
    request,
    admission,
    failures,
    reads,
    state,
    authority,
    admissionAuthority,
  };
}

/** A generate context over a real conversation and toolbox. */
export function context(extra: Partial<GenerateContext> = {}): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hi');
  return { conversation, step: 0, toolbox: createToolbox([]), ...extra };
}

export function streamingContext(
  extra: Partial<GenerateContext> = {},
  streaming: Partial<StreamingHandle> = {},
): GenerateContext & { streaming: StreamingHandle } {
  return {
    ...context(extra),
    streaming: { messageId: 'm', update: () => {}, ...streaming },
  };
}
