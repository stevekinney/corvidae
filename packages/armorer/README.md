# Armorer

This package runs on Cloudflare Workers with `nodejs_compat`. The root and protocol exports run in Workers. Coding and stdio tool sources require a host.

`armorer` is Corvidae's tool layer. It provides type-safe tool definitions, validated execution, toolbox registries, provider adapters, middleware, [Model Context Protocol](https://modelcontextprotocol.io/) integration, and testing utilities.

## Workspace usage

Declare `"armorer": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install`. Import the private package through `armorer`; it exports TypeScript source directly and has no library build or publication step.

## Table of Contents

- [Overview](#overview)
- [What It Does](#what-it-does)
- [How It Works](#how-it-works)
- [Project Role](#project-role)
- [Features](#features)
- [Tool protocol](#tool-protocol)
- [Embedding vectors](#embedding-vectors)
- [Package Structure](#package-structure)
- [Quick Start](#quick-start)
- [Safety, Policy, and Metadata](#safety-policy-and-metadata)
- [Creating Tools](#creating-tools)
- [Coding Toolbox (Read-Only)](#coding-toolbox-read-only)
- [TypeScript](#typescript)
- [Documentation](#documentation)

## Overview

Toolbox turns tool calling into a structured, observable, and searchable workflow. Define schemas once, validate at runtime, and export tools to popular providers without rewriting adapters.

## What It Does

- Creates validated tools with `createTool()`.
- Groups tools into immutable registries with `createToolbox()`.
- Executes tool calls with runtime validation, middleware, events, policies, idempotency, and streaming support.
- Converts tool definitions and tool results for [OpenAI](https://platform.openai.com/docs/), [Anthropic](https://docs.anthropic.com/), [Gemini](https://ai.google.dev/gemini-api/docs), the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/), and MCP.
- Supports registry querying, semantic search, inspection, truncation, and testing utilities.

## How It Works

A tool combines metadata, an input schema, and an execute function. A toolbox registers one or more tools, validates incoming calls, runs middleware and policy hooks, executes the matching tool, and emits typed lifecycle events. Provider adapters materialize the same toolbox into provider-specific tool declarations and parse provider tool calls back into the shared tool protocol contract that `armorer/protocol` exports.

## Project Role

`armorer` is Corvidae's action layer. `@lostgradient/operative` uses it to execute tool calls during an agent run and to send tool declarations to providers. Bureau's skills subsystem and `@lostgradient/memory` expose their capabilities as toolboxes, while host applications decide how to surface the composed tool set through an API or interface.

## Features

- Zod-powered schema validation with TypeScript inference
- Central tool registry with execution, policy, and event hooks
- Query helpers with text, tag, schema, and metadata filters
- Semantic search with vector embeddings (OpenAI, Pinecone, etc.)
- Provider adapters for OpenAI, Anthropic, and Gemini
- Tool composition utilities (pipe/bind/when/parallel/retry)
- **OpenTelemetry Instrumentation**: Native tracing for agentic loops
- **Built-in Middleware**: Caching, Rate Limiting, and Timeouts
- **Testing Utilities**: Mock tools and test registries for easy verification
- MCP server integration for exposing tools over MCP
- OpenAI Agents SDK integration with tool gating and MCP support
- Concurrency controls and execution tracing hooks
- Pre-configured search tool for semantic tool discovery in agentic workflows

## Runtime and export support

Armorer is a private ESM workspace with two exports. The root, `armorer`, points to `src/index.ts`: import tools, composition helpers, provider integrations, instrumentation, embedding utilities, and test utilities from it. The `armorer/protocol` subpath points to `src/protocol/index.ts` and carries only the JSON-safe tool protocol described below. The consuming application compiles the source. Filesystem tools and server SDK integrations still require their underlying server capabilities; consolidation does not make those operations available in a browser.

Required runtime integrations are direct catalog-backed dependencies. Run this package's `lint`, `typecheck`, and `test` scripts against source; there is no package archive, generated declaration output, or library build to validate.

## Tool protocol

`armorer/protocol` owns the JSON-safe contracts that tool-producing and tool-consuming packages exchange: primitive, object, array, tool-call, tool-result, tool-error, tool-action, and tool-policy types, plus the functions that materialize permissive inputs into those records. It is a separate subpath because Conversationalist, and the browser Chat component through it, need the protocol without the rest of Armorer. The subpath imports nothing but its own files and `@lostgradient/lifecycle`, so importing it never pulls in the MCP, OpenAI Agents, or OpenTelemetry dependencies; `test/boundaries.test.ts` enforces that.

**Materialization** turns a permissive runtime input into the protocol record that another package can store or exchange. A missing call identifier comes from the supplied generator or the Lifecycle runtime; omitted arguments become an empty object.

```typescript
import { materializeToolCall, materializeToolResult } from 'armorer/protocol';

const call = materializeToolCall(
  { name: 'lookup-order', arguments: { orderId: 'order-42' } },
  { generateId: () => 'call-1' },
);
const result = materializeToolResult({
  callId: call.id,
  outcome: 'success',
  content: { status: 'shipped' },
});
console.log(call.id, result.content);
```

Materialization preserves an existing identifier. It normalizes non-JSON values through serialization or a string fallback, and strips runtime-only result fields. It is not strict input validation or a deep-copy guarantee: already JSON-safe content can retain its object identity. Use `isJSONValue` or `assertJSONValue` when your boundary must reject unsupported values instead of representing them.

`materializeToolResult` rejects a live stream because a synchronous call cannot wait for its chunks. Use `await materializeToolResultAsync(result, { signal })` to collect an async iterable before producing the record. The resulting `content` is an array of collected chunks, normalized as JSON; this API does not forward a live stream to the caller. The plural asynchronous helper collects results concurrently with `Promise.all`, so supply cancellation when the owner can stop waiting, and avoid collecting unbounded streams into one protocol record.

**Text and media parts.** A tool can answer with ordered text and media parts instead of, or beside, a JSON value. It returns `toolContent(parts, { value })`, and Armorer produces a result whose `parts` are those parts, in order, and whose `content` is `value` (or `null`). A result that carries only JSON has no `parts`, exactly as before. The part types (`TextContent`, `ImageContent`, `AudioContent`, `VideoContent`, `DocumentContent`, `FileContent`, and their `ContentSource`) are defined here and re-exported unchanged by Conversationalist.

```typescript
import { createTool } from 'armorer';
import { toolContent } from 'armorer/protocol';
import { z } from 'zod';

declare const pngBase64: string;

export const chart = createTool({
  name: 'chart',
  description: 'Draws a sales chart',
  input: z.object({ quarter: z.string() }),
  async execute({ quarter }) {
    return toolContent(
      [
        { type: 'text', text: `Sales for ${quarter}:` },
        {
          type: 'image',
          mimeType: 'image/png',
          source: { kind: 'inline', data: pngBase64, encoding: 'base64' },
        },
      ],
      { value: { quarter } },
    );
  },
});
```

`toolContent` validates the parts' shape, and the value it returns is plain JSON, so a cached or persisted copy is recognized again after a JSON round trip: an idempotent replay returns the same parts. Inline bytes are only a hand-off format. Operative admits them as managed assets before a result reaches the conversation or its step events, and the events that fire before admission (Armorer's tool and toolbox lifecycle events and Operative's `tool.settled`) show a media part through `redactToolResultPart`: its type, MIME type, size, and asset identity, never its bytes. Over MCP, `fromMcpTools` turns a result's non-text blocks into these parts and `toMcpTools` turns parts back into the same blocks; see the MCP guide.

## Embedding vectors

The root export also owns the shared embedding contract that Memory and Operative's embedding providers use: `Embedder`, `EmbeddingVector`, and `EmbeddingVectorLike` describe providers and their vectors, `isEmbeddingVector` validates unknown arrays and typed arrays at trust boundaries, `computeEmbeddingVectorMagnitude` computes the Euclidean norm, and `cosineSimilarity` compares equal-length finite vectors.

```typescript
import { cosineSimilarity, isEmbeddingVector } from 'armorer';

const candidate: unknown = new Float32Array([1, 0, 0]);
if (!isEmbeddingVector(candidate, { dimension: 3 })) {
  throw new TypeError('Expected a finite three-dimensional embedding');
}

const score = cosineSimilarity(candidate, [0, 1, 0]);
console.log(score); // 0: the vectors are perpendicular.
```

`isEmbeddingVector` accepts arrays and numeric typed arrays, rejects `NaN`, infinity, sparse entries, `DataView`, and arbitrary objects with a `length` property, and rejects empty vectors unless `allowEmpty: true` is supplied. `cosineSimilarity` returns `0` for equal-length empty vectors or a zero-magnitude vector. Different lengths throw `RangeError`; non-finite entries throw `TypeError`. Similarity is a ranking value, not a probability or a model-independent confidence score.

## Package Structure

The root API groups the following capabilities:

### Core Modules

### Root API

The primary API for creating and managing tools:

```typescript
import { createToolbox, createTool, isTool } from 'armorer';
```

**Exports:** `createToolbox`, `createTool`, `createToolCall`, `combineToolboxes`, `lazy`, `withContext`, `isTool`, `isToolbox`, `createMiddleware`, provider import helpers on `createToolbox`, and all core types.

### Composition utilities

Composition and utility functions:

```typescript
import { pipe, parallel, retry, when } from 'armorer';
```

**Exports:** Everything from main entry point **plus** `pipe`, `bind`, `parallel`, `retry`, `when`, `tap`, `preprocess`, `postprocess`, `PipelineError`, error utilities, and composition types.

### Tool queries

Query helpers and predicates for filtering tools:

```typescript
import { queryTools, textMatches, tagsMatchAll, schemaMatches } from 'armorer';
```

**Exports:** `queryTools`, `reindexSearchIndex`, `textMatches`, `tagsMatchAll`, `tagsMatchAny`, `tagsMatchNone`, `schemaMatches`, `schemaHasKeys`, and related types.

### Tool inspection

Tool and registry inspection utilities:

```typescript
import { inspectTool, inspectRegistry } from 'armorer';
```

**Exports:** `inspectTool`, `inspectRegistry`, `extractSchemaSummary`, `extractMetadataFlags`, and Zod schemas for inspection results.

### Provider Adapters

### OpenAI conversion

OpenAI Chat Completions API format:

```typescript
import {
  formatOpenAIToolResults,
  formatOpenAIToolResultsAsync,
  fromOpenAITools,
  parseOpenAIToolCalls,
  toOpenAITools,
} from 'armorer';
```

### Anthropic conversion

Anthropic Messages API format:

```typescript
import {
  formatAnthropicToolResults,
  fromAnthropicTools,
  parseAnthropicToolCalls,
  toAnthropicTools,
} from 'armorer';
```

### Gemini conversion

Google Gemini API format:

```typescript
import {
  formatGeminiToolResults,
  fromGeminiTools,
  parseGeminiToolCalls,
  toGeminiTools,
} from 'armorer';
```

Toolboxes also expose lazy provider exporters, and `createToolbox` exposes matching lazy provider import helpers:

```typescript
import { createToolbox, type Toolbox } from 'armorer';

declare const toolbox: Toolbox;

const openAITools = await toolbox.toOpenAITools();
const importedToolbox = await createToolbox.fromOpenAITools(openAITools, {
  getTool(configuration) {
    return async (params) => {
      throw new Error(`Add execute for ${configuration.name}`);
    };
  },
});
```

Use the toolbox methods when your tools define runtime availability hooks. `toolbox.toOpenAITools()`, `toolbox.toAnthropicTools()`, `toolbox.toGeminiTools()`, and `toolbox.toProvider(...)` evaluate availability against the toolbox context and omit unavailable tools from the provider manifest.

### Output truncation

Truncation utilities for tool results:

```typescript
import { truncateToolResultContent, containsBase64Data } from 'armorer';
```

**Exports:** `truncateToolResultContent`, `truncateToolResultContentStructured`, `truncateText`, `safeSlice`, `createTruncatingAsyncIterable`, `containsBase64Data`, `stripBase64Data`, `isHighSurrogate`, `isLowSurrogate`, `DEFAULT_MAX_CHARACTERS`, `DEFAULT_ERROR_MAX_CHARACTERS`, and types `TruncationOptions`, `ToolResultTruncationOptions`, `StructuredToolResultTruncationOptions`, and `StructuredToolResultTruncation`.

### Idempotency

Persistent idempotency helpers for at-least-once executors:

```typescript
import { createToolResultCache, fullInputKey, withToolboxIdempotency } from 'armorer';
```

**Exports:** `createToolResultCache`, `withIdempotency`, `withToolboxIdempotency`, `fullInputKey`, `fieldKey`, `compositeKey`, `namespacedKey`, and idempotency cache/result types.

### Infrastructure

### Instrumentation

OpenTelemetry tracing:

```typescript
import { instrument } from 'armorer';
```

### Middleware

Standard middleware (caching, rate limiting, timeouts, truncation):

```typescript
import {
  createCacheMiddleware,
  createRateLimitMiddleware,
  createTimeoutMiddleware,
  createTruncationMiddleware,
} from 'armorer';
```

### Test utilities

Testing utilities:

```typescript
import { createMockTool, createTestRegistry } from 'armorer/testing';
```

### Integrations

### Model Context Protocol

Model Context Protocol server integration:

```typescript
import { createMCP, toMcpTools, fromMcpTools } from 'armorer';
```

### OpenAI Agents

OpenAI Agents SDK integration with tool gating:

```typescript
import { toOpenAIAgentTools, createOpenAIToolGate } from 'armorer/open-ai/agents';
```

### Other Utilities

### Prebuilt tools

Pre-built tools (search, etc.):

```typescript
import { createSearchTool } from 'armorer';
```

### Composition utilities

Composition utilities are exported from `armorer`:

```typescript
import { pipe, bind, parallel } from 'armorer';
```

## Quick Start

```typescript
import { createToolbox, createTool } from 'armorer';
import { z } from 'zod';

const addNumbers = createTool({
  name: 'add-numbers',
  description: 'Add two numbers together',
  input: z.object({
    a: z.number(),
    b: z.number(),
  }),
  tags: ['math', 'calculator'],
  async execute({ a, b }) {
    return a + b;
  },
});

const toolbox = createToolbox([addNumbers]);

const toolCall = await toolbox.execute({
  id: 'call-123',
  name: 'add-numbers',
  arguments: { a: 5, b: 3 },
});

console.log(toolCall.result); // 8
```

## Immutable Toolbox Composition

Compose toolboxes without mutating existing instances.

```typescript
import { createToolbox, combineToolboxes, type Tool } from 'armorer';

declare const mathTool: Tool;
declare const stringTool: Tool;
declare const auditTool: Tool;

const base = createToolbox([mathTool], {
  context: { region: 'us-east-1' },
});

const extended = base.extend(stringTool);
// `base` is unchanged, `extended` has both tools.

const adminTools = createToolbox([auditTool], {
  context: { role: 'admin' },
});

const merged = base.extend(adminTools);
// Context is shallow merged, last toolbox wins:
// merged context => { region: 'us-east-1', role: 'admin' }

const combined = combineToolboxes(base, adminTools);
// Same merge rules, useful when combining many toolboxes at once.
```

`combineToolboxes` also forwards the **first** toolbox's approval- and toolbox-identity-related options—`policy` (including any `needs_approval` `beforeExecute` hook), `policyContext` (the registry-level context that hook reads its tenant/approval-context values from), `approvalPolicy`, `approvalSecret`, `approvalStateStore`, `grantStateStore`, `approvalBindingTtlMs`, `approvalNow`, `approvalNonce`, `policyRevision`, `approvalRevision`, `toolboxRevision`, `readOnly`, `allowMutation`, and `allowDangerous`—into the combined toolbox, the same way `extend()` already forwards its own options into an extended toolbox. This is a narrow, explicit allowlist, not every option `ToolboxOptions` carries: `middleware` is excluded because every configuration `toJSON()` returns has already been transformed by it at registration time (forwarding it again would apply it a second time to already-transformed input), and `signal` is excluded because it would tie the combined toolbox's abort listener to a signal it never gets a chance to detach from on normal completion. Combining is not a merge of approval configuration across toolboxes: only the first toolbox's approval gating and reusable-grant matching governs calls to the combined toolbox. This matters whenever you graft extra tools onto a toolbox that already gates calls behind approval—the combined toolbox must keep gating them, not silently drop the policy. This forwarding never exposes `approvalSecret` on the combined toolbox's own public surface—it is never a method or property on `Toolbox` at all, so no caller holding a toolbox reference can read it back off.

## Safety and Policy

### Started work, authority, and cleanup

The cross-package provider, steering, selection, and ownership map is in [Runtime contracts across Corvidae](../../documentation/runtime-contracts.md).

Every admitted tool call has a stable `ExecutionHandle` and a revisioned snapshot. Use `toolbox.executions.locate(executionId)` or the handle returned on the tool result to inspect state, `handle.abort()` to request cancellation, and `handle.whenSettled()` to await the callback's actual terminal or `unknown-effect` state. An aborted signal is not proof that an external side effect stopped: a callback that ignores cancellation remains `cleanup-pending` until its own promise settles.

Toolboxes are reusable catalogs; authority is request-scoped. Supply principal, tenant, capability, authorization, audience, agent, and run identity through `requestContext` on each execution. Use `projectExecutionSnapshot()` for untrusted output and reserve `privilegedSnapshot()` for trusted host code. During shutdown, close admission first and await `shutdown({ policy: 'drain' | 'abort' })`; inspect the cleanup report for unresolved effects and cleanup failures before declaring the owner quiescent.

Use policy hooks to block or gate risky actions before execution.

## Batch Execution

Execute multiple tools in parallel or sequentially with global controls.

```ts
import type { Toolbox, ToolCallInput } from 'armorer';

declare const toolbox: Toolbox;
declare const call1: ToolCallInput, call2: ToolCallInput, call3: ToolCallInput;

const results = await toolbox.execute([call1, call2, call3], {
  concurrency: 5, // Global concurrency limit
  mode: 'parallel', // 'parallel' | 'sequential'
  errorMode: 'collect', // 'collect' (default) | 'failFast'
});
```

## Approval Flows

Policies can pause execution for human approval or input. Return `status: 'needs_approval'` to pause a call. `allow` may be omitted whenever `status` is present—it is derived from the status (`'allow'` → `true`; `'deny'`, `'needs_approval'`, `'needs_input'` → `false`).

```ts
import {
  createToolbox,
  type ApprovalStateStore,
  type PendingToolApproval,
  type ToolCallInput,
} from 'armorer';

// Host-owned durable storage and the current request's identity.
type DurableCollection = {
  get(id: string): Promise<PendingToolApproval & { approvalToken: string }>;
  set(id: string, value: PendingToolApproval | undefined): Promise<void>;
};
declare function openSharedDurableApprovalStore(): {
  collection(name: string): DurableCollection;
};
declare function createDurableApprovalStateStore(
  store: ReturnType<typeof openSharedDurableApprovalStore>,
): ApprovalStateStore;
declare const currentUser: { id: string };
declare const currentTenant: { id: string };
declare const currentSession: { id: string };
declare const currentAuthorization: { capabilities: string[]; revision: string };
declare const agent: { id: string };
declare const run: { id: string };
declare const sensitiveCall: ToolCallInput;

const sharedDurableApprovalStore = openSharedDurableApprovalStore();
const approvalStateStore = createDurableApprovalStateStore(sharedDurableApprovalStore);
const approvalDescriptors = sharedDurableApprovalStore.collection('approval-descriptors');

function buildToolbox() {
  return createToolbox([], {
    // Use the same secret and durable approval state anywhere pending approvals may be resumed.
    approvalSecret: process.env['ARMORER_APPROVAL_SECRET']!,
    approvalStateStore,
    policy: {
      async beforeExecute(context) {
        if (context.metadata?.['sensitive']) {
          return {
            status: 'needs_approval',
            reason: 'Sensitive action requires confirmation',
          };
        }
        return { allow: true };
      },
    },
  });
}

const toolbox = buildToolbox();

const requestContext = {
  authority: {
    principalId: currentUser.id,
    tenantId: currentTenant.id,
    ownerId: currentSession.id,
    capabilities: currentAuthorization.capabilities,
    authorizationRevision: currentAuthorization.revision,
  },
  audience: 'tenant',
  agentId: agent.id,
  runId: run.id,
} as const;

const result = await toolbox.execute(sensitiveCall, { requestContext });
if (result.outcome === 'action_required') {
  // Persist the descriptor and show the approval UI to the user.
  await approvalDescriptors.set(result.pendingApproval!.callId, result.pendingApproval);
}

// Later, possibly in another process, rebuild the same toolbox over the same durable store.
const recoveredToolbox = buildToolbox();
const approved = await approvalDescriptors.get('tool-call-id');
const resumed = await recoveredToolbox.resumeApproval(approved, { requestContext });

if (resumed.executedArgumentsEdited) {
  // Record both the proposed and executed arguments in your transcript.
}
```

A policy can tell the person deciding more than the risk. Its `action` may carry `irreversible` (whether the operation cannot be undone), `consequence` (what approving does, in one sentence of at most 500 characters) and `why` (why the agent wants to do it, at most 2000 characters). Each is optional and lands on the approval action only when the policy declares it, so an approval stored before these fields existed reads unchanged and keeps its idempotency key. `materializeToolResult` refuses a non-boolean `irreversible` and an empty or over-long `consequence` or `why`, and conversationalist's `toolActionSchema` holds the same bounds.

`pendingApproval` is JSON-serializable and includes the proposed call plus a signed, versioned binding to the principal, tenant, audience, agent, run, toolbox revision, tool-definition revision, policy revision, issue time, expiry, nonce, and replay scope. A valid signature proves descriptor integrity; it does not authorize whoever presents it. `resumeApproval()` also requires the current `requestContext`, consumes the binding once, re-validates the original or edited arguments, and re-runs policy. Expired, revoked, replayed, cross-tenant, cross-principal, and revision-mismatched approvals fail closed.

The built-in approval state store is explicitly process-local. Pass the same storage-backed `ApprovalStateStore` configuration to every toolbox instance that issues, restores, revokes, or resumes approvals across processes, and back it with the same durable database, queue, or key-value store as the approval descriptors themselves. `createDurableApprovalStateStore()` in the example is host code: Armorer defines the contract, but your process owns the durable storage implementation. Without `approvalSecret`, pending approvals are unsigned and cannot be resumed.

A complete `ApprovalStateStore` implementation must implement every method used by `resumeApproval()`, `restoreApproval()`, and `revokeApproval()`:

- `issue(binding)`: validate and record a newly issued binding keyed by `replayScope` and `nonce`; fail if that binding is already issued, reserved, consumed, or revoked.
- `reserve(binding, context, now)`: atomically validate the binding, match the supplied principal, tenant, owner, authorization, capability, audience, agent, run, toolbox, tool-definition, policy, and approval revisions, then move the binding from `issued` to an in-flight reserved state; fail closed for expired, missing, consumed, revoked, or mismatched bindings.
- `commit(binding)`: atomically mark a reserved binding as `consumed` after the resumed execution has been admitted, so later replay attempts fail with `already-consumed`.
- `release(binding)`: return a reserved binding to `issued` when admission is rolled back or the resumed execution does not actually start; if your implementation supports rollback after a just-committed admission, it must restore that same binding rather than minting a new one.
- `consume(binding, context, now)`: keep this shortcut only where it is still applicable; it must be equivalent to `reserve(binding, context, now)` followed by `commit(binding)` with storage-native atomicity.
- `revoke(binding)`: atomically move an issued binding to `revoked`; revoking an already consumed binding must fail, and revoking an already revoked binding may be idempotent.
- `state(binding)`: return `issued`, `consumed`, `revoked`, or `undefined` for the binding key; recovery uses this to restore missing issued bindings without reviving consumed or revoked approvals.

### Reusable Approval Grants

A `ReusableApprovalGrant` lets a matching future tool call skip human review entirely, bounded by principal, agent, tool, resource pattern, argument constraints, scope, expiry, use count, policy revision, revocation, and delegation behavior:

```ts file=grants.ts
import {
  createProcessLocalGrantStateStore,
  GRANT_VERSION,
  signGrant,
  verifyGrantSignature,
  type ReusableApprovalGrant,
} from 'armorer';

export const grantStore = createProcessLocalGrantStateStore();
// Reuses the same secret configured as the toolbox's `approvalSecret` (see
// "Approval Flows" above)—grant signing shares `signPendingApproval`'s HMAC
// primitive, not a separate secret.
export const grantSigningSecret = process.env['ARMORER_APPROVAL_SECRET']!;

const grant: ReusableApprovalGrant = {
  version: GRANT_VERSION,
  id: 'grant:nonce-1',
  principalId: 'principal-1',
  tenantId: 'tenant-1',
  ownerId: 'owner-1',
  agentId: 'agent-1',
  toolName: 'read-file',
  scope: 'session',
  sessionId: 'session-1', // required when scope is 'session'—see "Scoping a grant" below
  issuedAt: Date.now(),
  expiresAt: Date.now() + 60 * 60 * 1000,
  maxUses: 5,
  usesRemaining: 5,
  policyRevision: 'policy-1',
  revoked: false,
  delegationBehavior: 'does-not-propagate',
  signature: '',
};
const signed = { ...grant, signature: signGrant(grant, grantSigningSecret) };

await grantStore.issue(signed);
verifyGrantSignature((await grantStore.get(signed.id))!, grantSigningSecret); // throws GrantError on tamper
await grantStore.decrementUse(signed.id); // { usesRemaining: 4 }
await grantStore.revoke(signed.id); // idempotent; never throws on an unknown or already-revoked id
```

`signGrant` and `verifyGrantSignature` use the same HMAC primitive as `signPendingApproval`, applied to every grant field except `signature` and `usesRemaining`. `usesRemaining` is excluded deliberately: it's the trusted `GrantStateStore`'s own live usage counter, mutated directly by `decrementUse` (which has no access to the signing secret) on every consuming call, so signing it would make any grant with `maxUses > 1` fail signature verification after its first use. `maxUses` itself—the issuance-time ceiling—stays signed, so a tampered ceiling is still caught. `createProcessLocalGrantStateStore()` is process-local, in-memory storage: `issue` always initializes `usesRemaining` to `maxUses` regardless of what the caller passed, and `decrementUse` is the only method that ever changes `usesRemaining`, floored at `0`.

### Scoping a grant

`scope` bounds which calls a grant can authorize, beyond the principal/tenant/owner/agent/tool/resource checks below:

- `'principal'` matches any call under the same principal, tenant, owner, agent, and tool—the same behavior as before scoping was enforced. Neither `runId` nor `sessionId` is required or read.
- `'run'` requires `runId` and matches only a call whose request context carries that exact `runId`—a sibling run under the same principal never matches, even mid-session.
- `'session'` requires `sessionId` and matches any call whose request context carries that exact `sessionId`, spanning every run of that session.

`Toolbox.issueGrant` validates that the chosen scope has its required identifier: a `run` grant needs `runId`, and a `session` grant needs `sessionId`. Invalid input throws a `GrantError` with code `'invalid-scope'`. Matching is symmetric: a restored or untrusted grant that lacks its scope identifier never matches. A request context supplies `runId` and `sessionId`; Bureau stamps both onto every run it starts, so a Bureau-hosted toolbox does not set them by hand.

### Matching a grant against an incoming call

A toolbox constructed with both `approvalSecret` and a `grantStateStore` (defaulted to a process-local store whenever `approvalSecret` is configured, exactly like `approvalStateStore`) matches reusable approval grants inside its policy pipeline, ahead of the two-axis capability approval policy's `ask` outcome:

```ts
import { createToolbox, type Tool, type ToolRequestContext } from 'armorer';
import { grantSigningSecret, grantStore } from './grants.ts';

declare const readFileTool: Tool;
declare const requestContext: ToolRequestContext;

const toolbox = createToolbox([readFileTool], {
  approvalSecret: grantSigningSecret,
  approvalPolicy: { mode: 'always' },
  grantStateStore: grantStore, // omit to default to createProcessLocalGrantStateStore()
});

const grant = await toolbox.issueGrant({
  principalId: 'principal-1',
  tenantId: 'tenant-1',
  ownerId: 'owner-1',
  agentId: 'agent-1',
  toolName: 'read-file',
  resourcePattern: 'reports/*',
  scope: 'session',
  sessionId: 'session-1', // required for 'session' scope; throws GrantError('...', 'invalid-scope') otherwise
  expiresAt: Date.now() + 60 * 60 * 1000,
  maxUses: 5,
  delegationBehavior: 'does-not-propagate',
}); // mints id/issuedAt/usesRemaining/policyRevision and signs the result

// A call whose requestContext.authority reauthorizes the grant's principal,
// tenant, and owner, whose `sessionId` matches the grant's (any run of that
// session), and whose `resource` argument matches the pattern, executes
// without prompting for approval:
await toolbox.execute(
  { id: 'call-1', name: 'read-file', arguments: { resource: 'reports/q1' } },
  { requestContext: { ...requestContext, sessionId: 'session-1' } },
);

await toolbox.listGrants({ principalId: 'principal-1' });
await toolbox.revokeGrant(grant.id); // idempotent
```

A match decrements `usesRemaining` by one and emits a `'grant.used'` toolbox event carrying the grant id, the matched tool call, the deciding principal, and the grant's remaining uses—the audit entry the decision record calls for. A grant failing any check (no match, wrong scope, expired, revoked, exhausted, a stale `policyRevision`, or a signature that no longer verifies) is treated as absent, never an implicit deny or approve—the ordinary `ask` pipeline runs unchanged, and a capability `deny` is never overridden by a grant. `resourcePattern` is a glob-style match (`*` wildcard) against a caller-declared `resource` field in the call's arguments; `argumentConstraints` is plain JSON data (never a live Zod schema instance—a grant's signature is computed over its JSON-serialized fields) matched by deep equality per declared key.

### Gateway grant routes

An HTTP host can expose the same fields, but it owns authentication, status-code mapping, and caller scoping. Keep `principalId` under host control rather than accepting it from an untrusted request body.

### Request Authority and Execution Projections

A toolbox is a tenant-neutral catalog. Authority belongs to each `execute()` call through `requestContext`; do not bake principals, tenant credentials, or authorization decisions into a reusable toolbox. Armorer freezes the host identity before policy evaluation. A policy decision may return a `capabilities` subset to narrow authority, but it cannot grant capabilities the host did not provide.

General lifecycle snapshots never contain request authority or credentials. Trusted host code can use `executions.inspectPrivileged()` or `handle.privilegedSnapshot()` to read the effective context and its catalog, toolbox, tool-definition, policy, approval, and redaction revisions. Use `projectExecutionSnapshot()` for external output: its versioned projection enforces the requested audience and tenant and drops payloads, credentials, trace context, provider data, and every field without an explicit visibility classification.

## Agent Integration

Toolbox provides helpers to integrate with large language model providers like OpenAI.

```typescript
import {
  formatOpenAIToolResults,
  formatOpenAIToolResultsAsync,
  parseOpenAIToolCalls,
  toOpenAITools,
  type AnyToolbox,
} from 'armorer';
import OpenAI from 'openai';

declare const toolbox: AnyToolbox;
declare const conversation: OpenAI.Chat.ChatCompletionMessageParam[];
const openai = new OpenAI();

// 1. Export tools
const tools = toOpenAITools(toolbox);

// 2. Call model
const completion = await openai.chat.completions.create({
  model: 'gpt-4o',
  messages: conversation,
  tools,
});

// 3. Parse and execute (Armorer tools are function tools)
const toolCalls = parseOpenAIToolCalls(
  completion.choices[0]?.message.tool_calls?.filter((toolCall) => toolCall.type === 'function'),
);
const results = await toolbox.execute(toolCalls);

// 4. Format results
const messages = formatOpenAIToolResults(results);

// Use async formatter when any tool call uses { stream: true }
const streamingMessages = await formatOpenAIToolResultsAsync(results);
```

If you want the root package to stay adapter-light until you need it, use the lazy toolbox methods instead:

```typescript
import { createToolbox, type Toolbox } from 'armorer';

declare const toolbox: Toolbox;
declare function loadExecute(name: string, params: unknown): Promise<unknown>;

const tools = await toolbox.toOpenAITools();
const imported = await createToolbox.fromOpenAITools(tools, {
  getTool(configuration) {
    return async (params) => loadExecute(configuration.name, params);
  },
});
```

## Using with Conversationalist

Use `armorer` for tool schemas, provider tool definitions, tool-call parsing, and execution. Use `conversationalist` for the persistent conversation state and provider message history.

`conversationalist` depends on `armorer`, so the examples that use both packages live in Conversationalist's documentation. See [Using `armorer` with `conversationalist`](../conversationalist/documentation/armorer-integration.md) for complete OpenAI, Anthropic, and Gemini examples.

## Observability (OpenTelemetry)

Native instrumentation for distributed tracing.

```ts
import { createToolbox } from 'armorer';
import { instrument } from 'armorer';
import { context, trace } from '@opentelemetry/api';

const toolbox = createToolbox();
instrument(toolbox); // Auto-wires all tool calls to OpenTelemetry spans

const tracer = trace.getTracer('worker');
await tracer.startActiveSpan('temporal.activity', async (activitySpan) => {
  await toolbox.execute(
    { id: 'lookup-account', name: 'lookupAccount', arguments: { accountId: 'acct_123' } },
    {
      parentContext: trace.setSpan(context.active(), activitySpan),
      spanLinks: [{ context: activitySpan.spanContext() }],
    },
  );
});
```

Pass `parentContext` to nest tool spans under an existing OpenTelemetry context. Pass `links` to attach span links when the orchestrator prefers linked traces over a direct parent-child relationship.

### OTel GenAI semantic conventions

The tool span (`execute_tool {name}`, kind `INTERNAL`) follows the OTel GenAI ["Execute tool" span](https://github.com/open-telemetry/semantic-conventions-genai/blob/63f8200eee093730ce845d26ce2aafb621b0807e/docs/gen-ai/gen-ai-agent-spans.md#execute-tool-span) convention. See the pinned-version note and full mapping table in [`operative`'s README](../operative/README.md#otel-genai-semantic-conventions)—armorer's tool span is one row of that table.

| Attribute | Source |
| --- | --- |
| `gen_ai.operation.name` | Always `execute_tool` |
| `gen_ai.tool.name` | `tool.identity.name` |
| `gen_ai.tool.call.id` | `call.id` |
| `gen_ai.tool.description` | `tool.description`, when set |
| `error.type` | `errorCategory` (or `status`) when the call errored, was denied, or was cancelled |
| `armorer.tool.cancellation_category` | `errorCategory` (or `status`) when the call was cancelled |

`gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` are Opt-In under the OTel GenAI conventions precisely because they can carry privileged data—tool arguments and tool results. This package does not opt in: neither attribute is emitted, on any status, by any emission site (the `call` span, its `tool.started` event, or the `tool.finished` close). A tool error (cancelled, denied, or a thrown value that is not an `Error` instance) is likewise never serialized onto a span attribute, since it can itself carry argument or result content—only its non-privileged `error.type` category is attached, and for the `error`/`denied` statuses a genuine `Error` is recorded via the standard OTel `recordException` API rather than as an attribute.

The `cancelled` status is the one exception to `recordException`: the error there is derived from a caller-supplied abort reason, and OTel's `recordException` serializes an `Error` verbatim onto the exception event's `exception.message`/`exception.stacktrace` attributes—which would leak that reason. `recordException` is never called for a cancellation, on any error shape (`Error` instance or otherwise); only the non-privileged category is reported, duplicated onto both `error.type` and `armorer.tool.cancellation_category` so a cancellation is queryable without colliding with the `error`/`denied` `error.type` convention. `armorer.tool.input_digest`/`armorer.tool.output_digest` are the non-privileged correlation handles for the omitted arguments/result.

The same sanitization applies on the toolbox-level `error` event fallback—the emission site reached instead of `tool.finished` when a tool is created without `telemetry: true`. A cancellation there sets a fixed `status.message` of `Cancelled` and the same `error.type`/ `armorer.tool.cancellation_category` pair, rather than the caller's `result.error.message`.

Non-standard fields (duration, digests, internal status) are namespaced under `armorer.tool.*` rather than `gen_ai.*`, since the conventions do not define them and squatting the reserved `gen_ai.*` vocabulary would confuse a generic OTel GenAI backend.

## Middleware

Batteries-included middleware for production needs.

```ts
import { createToolbox } from 'armorer';
import {
  createCacheMiddleware,
  createRateLimitMiddleware,
  createTruncationMiddleware,
  createUntrustedOutputFencingMiddleware,
} from 'armorer';

const toolbox = createToolbox([], {
  middleware: [
    createCacheMiddleware({ ttlMs: 60000 }),
    createRateLimitMiddleware({ limit: 100, windowMs: 60000 }),
    createUntrustedOutputFencingMiddleware(),
    createTruncationMiddleware({ maxCharacters: 2000 }),
  ],
});
```

### Truncation

Prevent oversized tool results from blowing up context windows. The truncation utilities safely handle UTF-16 surrogate pairs and strip base64 data. When a tool returns a streaming result (an object with `stream` or `result` fields containing an `AsyncIterable`), the middleware wraps the streams so chunks are yielded until the character limit is reached, then a truncation marker is emitted and iteration stops.

```ts
import { createToolbox, type Tool } from 'armorer';
import { truncateToolResultContent } from 'armorer';
import { createTruncationMiddleware } from 'armorer';

declare const longResult: string;
declare const tools: Tool[];

// Standalone usage
const truncated = truncateToolResultContent(longResult, {
  maxCharacters: 4000,
  isError: false,
});

// As middleware (handles both string results and streaming results)
const toolbox = createToolbox(tools, {
  middleware: [createTruncationMiddleware({ maxCharacters: 4000 })],
});
```

For large tool outputs that are stored separately, use the structured head-and-tail helper:

```ts
import { truncateToolResultContentStructured } from 'armorer';

declare const toolOutput: string;

const excerpt = truncateToolResultContentStructured(toolOutput, {
  maxBytes: 8000,
});

if (excerpt.truncated) {
  console.log(`${excerpt.head}\n... omitted ${excerpt.omittedBytes} bytes ...\n${excerpt.tail}`);
}
```

The structured result is `{ head, tail, originalSize, omittedBytes, truncated }`. Byte counts use UTF-8 size after base64 payload replacement, and the excerpts avoid splitting UTF-16 surrogate pairs.

### Untrusted Tool Output

Tools that return third-party text can carry prompt-injection instructions inside otherwise useful data. Mark those tools with `risk.untrustedOutput: true`, then add the fencing middleware before truncation so the model receives a clear data boundary.

```ts
import { createToolbox, createTool } from 'armorer';
import { createUntrustedOutputFencingMiddleware } from 'armorer';
import { queryTools } from 'armorer';
import { z } from 'zod';

const fetchPage = createTool({
  name: 'web.fetch',
  description: 'Fetch a web page',
  input: z.object({ url: z.string().url() }),
  risk: { untrustedOutput: true },
  async execute({ url }) {
    return await fetch(url).then((response) => response.text());
  },
});

const toolbox = createToolbox([fetchPage], {
  middleware: [createUntrustedOutputFencingMiddleware()],
});

const untrustedTools = queryTools(toolbox, {
  risk: { untrustedOutput: true },
});
```

The middleware leaves unflagged tools unchanged. For flagged tools, string results and object `content` fields are wrapped in configurable delimiters with a preamble that tells the model to treat the fenced text as data, not instructions. The risk flag is also queryable, so consumers can write tests that every web, browser, or document-ingestion tool carries `risk.untrustedOutput: true`.

## Idempotency

Use the idempotency helpers when a tool might be retried by an at-least-once executor. The cache records four outcomes:

- `fresh`: this process executed the tool and recorded the result.
- `deduped`: a completed result already existed and was returned.
- `unknown-outcome`: execution started earlier, but no result was recorded.
- `authorization-required`: a completed result exists, but it was recorded under another policy revision and must not be returned without reauthorization.

```ts
import {
  createToolbox,
  type IdempotencyResolutionReceipt,
  type LegacyIdempotencyResolutionReceipt,
  type Tool,
} from 'armorer';
import { createToolResultCache, withToolboxIdempotency } from 'armorer';

// Host-owned storage, identities, and operator signing.
declare const processLocalKeyValueStore: Parameters<typeof createToolResultCache>[0]['store'];
export declare const chargeCardTool: Tool;
export declare const currentTenant: { id: string };
declare const operator: { principalId: string; ownerId: string; authorizationRevision: string };
declare const temporalWorkflowRunId: string;
export declare const temporalToolCallId: string;
export declare function verifyOperatorSignature(receipt: IdempotencyResolutionReceipt): boolean;
declare function verifyLegacyOperatorSignature(
  receipt: LegacyIdempotencyResolutionReceipt,
): boolean;
declare function signResolutionReceipt(
  receipt: Omit<IdempotencyResolutionReceipt, 'authorization'>,
): IdempotencyResolutionReceipt;
declare function signLegacyResolutionReceipt(
  receipt: Omit<LegacyIdempotencyResolutionReceipt, 'authorization'>,
): LegacyIdempotencyResolutionReceipt;

// This adapter is atomic only among instances sharing this store object in one process.
export const cache = createToolResultCache({ store: processLocalKeyValueStore });
const toolbox = createToolbox([chargeCardTool]);
export const requestContext = {
  authority: {
    principalId: operator.principalId,
    tenantId: currentTenant.id,
    ownerId: operator.ownerId,
    capabilities: ['tools:execute'],
    authorizationRevision: operator.authorizationRevision,
  },
  audience: 'operator',
  agentId: 'billing-agent',
  runId: temporalWorkflowRunId,
} as const;
export const idempotentToolbox = withToolboxIdempotency(toolbox, {
  cache,
  tenantId: currentTenant.id,
  verifyResolutionReceipt: (receipt) => verifyOperatorSignature(receipt),
  verifyLegacyResolutionReceipt: (receipt) => verifyLegacyOperatorSignature(receipt),
});

export const call = {
  id: 'provider-call-1',
  name: 'charge-card',
  arguments: { cents: 2500 },
};
const result = await idempotentToolbox.execute(call, {
  idempotencyKey: temporalToolCallId,
  requestContext,
});

if (result.idempotency?.outcome === 'unknown-outcome') {
  if (result.idempotency.attemptId && result.idempotency.inputDigest) {
    const signedOperatorReceipt = signResolutionReceipt({
      version: 1,
      key: result.idempotency.key,
      attemptId: result.idempotency.attemptId,
      inputDigest: result.idempotency.inputDigest,
      tenantId: currentTenant.id,
      toolRevision: chargeCardTool.id,
      decision: 'retry',
      evidence: 'Operator confirmed the provider did not perform the side effect.',
      authorizedAt: Date.now(),
      authorizedBy: operator.principalId,
      nonce: crypto.randomUUID(),
    });

    await idempotentToolbox.execute(call, {
      idempotencyKey: temporalToolCallId,
      resolutionReceipt: signedOperatorReceipt,
      requestContext,
    });
  } else if (result.idempotency.legacyStartedAt !== undefined) {
    const signedLegacyReceipt = signLegacyResolutionReceipt({
      version: 1,
      key: result.idempotency.key,
      tenantId: currentTenant.id,
      toolRevision: chargeCardTool.id,
      toolName: result.toolName,
      legacyStartedAt: result.idempotency.legacyStartedAt,
      decision: 'retry',
      evidence: 'Operator confirmed the provider did not perform the side effect.',
      authorizedAt: Date.now(),
      authorizedBy: operator.principalId,
      nonce: crypto.randomUUID(),
    });

    await idempotentToolbox.execute(call, {
      idempotencyKey: temporalToolCallId,
      legacyResolutionReceipt: signedLegacyReceipt,
      requestContext,
    });
  } else {
    throw new Error('Cannot resolve an unknown idempotency attempt.');
  }
}
```

An expired lease is still an unknown outcome—it is never evidence that the side effect did not happen. After an authorized operator verifies the external system, retry with a typed resolution receipt bound to the tenant, full tool revision, cache key, and fenced attempt:

```ts
import type {
  AnyToolbox,
  IdempotencyResolutionReceipt,
  ToolCallInput,
  ToolRequestContext,
} from 'armorer';

declare const idempotentToolbox: AnyToolbox;
declare const call: ToolCallInput;
declare const temporalToolCallId: string;
declare const signedOperatorReceipt: IdempotencyResolutionReceipt;
declare const requestContext: ToolRequestContext;

await idempotentToolbox.execute(call, {
  idempotencyKey: temporalToolCallId,
  resolutionReceipt: signedOperatorReceipt,
  requestContext,
});
```

The direct `withIdempotency()` wrapper uses the same fenced recovery rule. Configure `verifyResolutionReceipt`, then pass the signed receipt through the wrapped tool's typed `execute()` options after the lease expires. The cache atomically replaces only the attempt named by the verified receipt:

```ts
import {
  withIdempotency,
  type IdempotencyResolutionReceipt,
  type Tool,
  type ToolRequestContext,
  type ToolResultCache,
} from 'armorer';

declare const chargeCardTool: Tool;
declare const cache: ToolResultCache;
declare const currentTenant: { id: string };
declare const call: { arguments: { cents: number } };
declare const requestContext: ToolRequestContext;
declare const signedOperatorReceipt: IdempotencyResolutionReceipt;
declare function verifyResolutionReceipt(receipt: IdempotencyResolutionReceipt): boolean;

const idempotentCharge = withIdempotency(chargeCardTool, {
  cache,
  tenantId: currentTenant.id,
  verifyResolutionReceipt,
});

await idempotentCharge.execute(call.arguments, {
  requestContext,
  resolutionReceipt: signedOperatorReceipt,
});
```

If you do not pass `idempotencyKey`, `withToolboxIdempotency()` uses each tool's configured `idempotencyKey` function. Tools without an `idempotencyKey` are not deduped by default; set `requireExplicitKey: false` to use `fullInputKey` for those tools. Every cache key includes the tenant, full tool revision, tool name, and caller or derived key, so one tenant or tool revision cannot consume another's result.

The operation cache key intentionally excludes request-instance authority fields such as principal, owner, run ID, authorization revision, audience, agent, and capabilities. Those fields can change across a legitimate logical retry. Cache access still requires current request authority, and Armorer rejects request contexts whose tenant does not match the idempotency tenant before reading or returning cached state. Completed toolbox cache hits are also bound to the `policyRevision` that authorized recording the result. If the current policy revision matches, Armorer re-runs the current `beforeExecute` policy before returning the cached result. If the current policy revision differs, Armorer returns `authorization-required` without repeating the side effect.

Legacy stores may contain `started` entries that predate attempt fencing. Those entries surface as `unknown-outcome` with `legacyStartedAt` instead of `attemptId`. Resolve them only with `legacyResolutionReceipt`, verified by `verifyLegacyResolutionReceipt`; the receipt is bound to the same key, tenant, full tool revision, tool name, and decoded legacy `startedAt`, so a stale legacy receipt cannot replay against a later marker. A normal fenced `resolutionReceipt` never authorizes legacy migration, and a legacy receipt never replaces a fenced current entry.

`createToolResultCache()` is deliberately process-local: it serializes claims only among cache instances in the same JavaScript process that share one store object. Distributed hosts must implement the complete `ToolResultCache` contract with storage-native compare-and-set operations for `claimStarted()`, `renewStarted()`, `completeStarted()`, `deleteStarted()`, `replaceUnknownStarted()`, and `replaceLegacyStarted()`. Attempt identifiers fence late completions and cleanup, active work renews a bounded lease up to an absolute deadline, and an authorized retry atomically replaces only the exact unknown attempt named by its receipt. Legacy migration must atomically replace only a still-unfenced started marker that matches the authorized legacy receipt.

### Fuzzy Tool Name Resolution

LLMs sometimes mangle tool names (wrong case, dots instead of hyphens). Enable resolution to auto-correct:

```ts
import { createToolbox, type Tool } from 'armorer';

declare const tools: Tool[];

const toolbox = createToolbox(tools, {
  resolution: true,
});

toolbox.addEventListener('name-resolved', (event) => {
  console.log(`Resolved ${event.originalName} → ${event.resolvedName} (${event.tier})`);
});
```

Resolution tiers (in order): exact → case-insensitive → normalized (dot/slash/underscore → hyphen) → suffix (last segment). Ambiguous matches return not-found for safety.

### Loop Detection

Catch stuck models that repeat the same tool call in a loop:

```ts
import { createToolbox, type Tool } from 'armorer';

declare const tools: Tool[];

const toolbox = createToolbox(tools, {
  loopDetection: true, // or { warningThreshold: 5, blockThreshold: 10 }
});

toolbox.addEventListener('loop-warning', (event) => {
  console.warn(event.message);
});

toolbox.addEventListener('loop-blocked', (event) => {
  console.error(event.message);
  // Tool call was blocked and returned an error result
});
```

Detectors: simple repeat (same call N times) and ping-pong (alternating between two calls).

## Testing

Utilities for testing tools and agent logic.

```ts
import { createMockTool, createTestRegistry } from 'armorer/testing';

const mock = createMockTool({ name: 'weather' });
mock.mockResolve({ temp: 72 });

const toolbox = createTestRegistry([mock]);

await toolbox.execute({ name: 'weather', arguments: {} });
console.log(toolbox.history[0]?.call.name); // 'weather'
```

## Safety, Policy, and Metadata

Toolbox supports registry-level policy hooks and per-tool policy for centralized guardrails. You can also tag tools as mutating or read-only and enforce those tags at the registry. See the [Registry documentation](documentation/registry.md) for details on querying, searching, and middleware.

```ts
import { createToolbox, createTool } from 'armorer';
import { z } from 'zod';

const writeFile = createTool({
  name: 'fs.write',
  description: 'Write a file',
  input: z.object({ path: z.string(), content: z.string() }),
  metadata: { mutates: true },
  async execute() {
    return { ok: true };
  },
});

const toolbox = createToolbox([writeFile], {
  readOnly: true,
  policy: {
    beforeExecute({ toolName, metadata }) {
      if (metadata?.mutates) {
        return { allow: false, reason: `${toolName} is mutating` };
      }
      return { allow: true };
    },
  },
  telemetry: true,
});
```

Metadata keys with built-in enforcement:

- `metadata.mutates: true` marks a tool as mutating
- `metadata.readOnly: true` marks a tool as read-only
- `metadata.dangerous: true` marks a tool as dangerous
- `metadata.concurrency: number` sets a per-tool concurrency limit

Metadata keys for display, which no enforcement reads:

- `metadata.shortDescription: string` is one static line for a person, shown where a screen lists tools in place of the model-facing `description`. `readToolShortDescription(tool.metadata)` returns it, or `undefined` when the tool declares none.
- `metadata.summary: string` is the per-call template `renderToolSummary` fills in, such as `Refund order {orderId} for {cents:usd-cents}`.

Risk flags with built-in query and tag support:

- `risk.untrustedOutput: true` marks a tool whose output may contain third-party instructions and adds the `untrusted-output` tag

Registry options for enforcement:

- `readOnly: true` denies mutating tools automatically
- `allowMutation: false` denies mutating tools automatically
- `allowDangerous: false` denies dangerous tools automatically

Execution tracing events (opt-in via `telemetry: true`):

- `tool.started` with `startedAt`
- `tool.finished` with `status` and `durationMs`

Per-tool concurrency:

```ts
import { createTool } from 'armorer';
import { z } from 'zod';

createTool({
  name: 'git.status',
  description: 'status',
  metadata: { concurrency: 1 },
  input: z.object({}),
  async execute() {
    return { ok: true };
  },
});
```

## Creating Tools

### Overview

Define tools with Zod schemas, validation, and typed execution contexts. For advanced patterns like chaining tools together, see [Tool Composition](documentation/composition.md).

### Basic Tool

```typescript
import { createTool } from 'armorer';
import { z } from 'zod';

const greetUser = createTool({
  name: 'greet-user',
  description: 'Greet a user by name',
  input: z.object({
    name: z.string(),
    formal: z.boolean().optional(),
  }),
  async execute({ name, formal }) {
    return formal ? `Good day, ${name}.` : `Hey ${name}!`;
  },
});
```

Tools are callable. `await tool(params)` and `await tool.execute(params)` are equivalent. If you need a `ToolResult` object instead of throwing on errors, use `tool.execute(toolCall)` or `tool.executeWith(...)`.

`executeWith(...)` lets you supply params plus `callId`, `timeout` (milliseconds), `signal`, and `stream` in a single call, returning a `ToolResult` instead of throwing. `rawExecute(...)` invokes the underlying implementation with a full `ToolContext` when you need precise control over dispatch/meta or to bypass the `ToolCall` wrapper.

Tool schemas must be object schemas (`z.object(...)` or a plain object shape). Tool calls always pass a JSON object for `arguments`, so wrap primitives inside an object (for example, `z.object({ value: z.number() })`).

### Runtime Availability

Use `availability` when a tool can only run in the current platform or runtime environment. The hook is evaluated lazily against the toolbox context, so boot-time checks such as `process.platform`, an optional local binary probe, or a service health flag can decide whether the tool should be shown to a model.

```typescript
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

declare function hasCommand(command: string): Promise<boolean>;
declare function runRipgrep(query: string): Promise<string[]>;

const toolbox = createToolbox([], {
  context: {
    platform: process.platform,
    ripgrepAvailable: await hasCommand('rg'),
  },
});

const searchFiles = createTool({
  name: 'search-files',
  description: 'Search local files with ripgrep',
  input: z.object({ query: z.string() }),
  availability(context) {
    return context['ripgrepAvailable'] === true;
  },
  async execute({ query }) {
    return runRipgrep(query);
  },
});
```

`await toolbox.getAvailable()` returns only tools whose hook passes. The toolbox provider exporters use the same filter, so unavailable tools are excluded from model manifests. If a caller still tries to execute an unavailable tool by name, `toolbox.execute(...)` returns a structured `ToolError` with category `unavailable` and code `TOOL_UNAVAILABLE`; it does not call the tool implementation.

Availability is not secrets configuration. A tool with an optional API key can still be available without the key if the key only raises limits or unlocks a higher quota. Use `availability` for platform/runtime capability, not for hiding keyless tools that can still run.

You can use `isTool(obj)` to check if an object is a tool:

```typescript
import { isTool } from 'armorer';

declare const value: unknown;

if (isTool(value)) {
  // TypeScript knows value is a Tool here
  console.log(value.name);
}
```

### Reading Toolbox Context

`createTool` takes a single options object; register the tool by passing it to `createToolbox` (or `toolbox.extend()`). At run time the toolbox merges its `context` into each tool's execute context. The execute context's type does not carry those keys, so narrow it where you read them, or use [`withContext`](#tool-with-context) when the tool should own typed context:

```typescript
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

const tool = createTool({
  name: 'my-tool',
  description: 'A tool with toolbox context',
  input: z.object({ input: z.string() }),
  async execute({ input }, context) {
    // context includes toolbox.context at run time
    const { userId } = context as typeof context & { userId?: string };
    console.log('User:', userId);
    return input.toUpperCase();
  },
});

const toolbox = createToolbox([tool], {
  context: { userId: 'user-123', apiKey: 'secret' },
});
```

### Tool Without Inputs

If your tool accepts no input arguments, omit `input` (it defaults to `z.object({})`):

```typescript
import { createTool } from 'armorer';

const healthCheck = createTool({
  name: 'health-check',
  description: 'Verify service is alive',
  async execute() {
    return 'ok';
  },
});
```

### Tool with Metadata

Metadata is a lightweight, out-of-band descriptor for things that should not be part of the tool's input schema. It is useful for discovery and routing (filter/query by tier, cost, capabilities, auth requirements), for UI grouping, or for analytics and policy checks without changing the tool signature.

```typescript
import { createTool } from 'armorer';
import { z } from 'zod';

const fetchWeather = createTool({
  name: 'fetch-weather',
  description: 'Get current weather for a location',
  input: z.object({
    city: z.string(),
    units: z.enum(['celsius', 'fahrenheit']).optional(),
  }),
  tags: ['weather', 'api', 'external'],
  metadata: {
    requiresAuth: true,
    rateLimit: 100,
    capabilities: ['read'],
  },
  async execute({ city, units = 'celsius' }) {
    // ... fetch weather data
    return { temp: 22, conditions: 'sunny' };
  },
});
```

### Tool with Context

Use `withContext` to inject shared context into tools:

```typescript
import { withContext } from 'armorer';
import { z } from 'zod';

const createToolWithContext = withContext({ userId: 'user-123', apiKey: 'secret' });

const userTool = createToolWithContext({
  name: 'get-user-data',
  description: 'Fetch user data',
  input: z.object({}),
  async execute(_params, context) {
    // Access context.userId and context.apiKey
    return { userId: context.userId };
  },
});
```

### Lazy-Loaded Execute Functions

You can supply `execute` as a promise that resolves to a function. To avoid `import()` starting immediately, wrap the dynamic import with `lazy` so it only loads on first execution:

```typescript file=heavy-tool.ts
export async function execute({ input }: { input: string }): Promise<string> {
  return `processed ${input}`;
}
```

```typescript
import { createTool, lazy } from 'armorer';
import { z } from 'zod';

const heavyTool = createTool({
  name: 'heavy-tool',
  description: 'Runs an expensive workflow',
  input: z.object({ input: z.string() }),
  execute: lazy(async () => (await import('./heavy-tool.ts')).execute),
});
```

If the promise rejects or resolves to a non-function, `tool.execute(toolCall)` returns a `ToolResult` with `error` set, and `tool.execute(params)` or calling the tool directly throws an `Error` with the same message.

### Tool Events

Listen to tool execution lifecycle events:

```typescript
import { createTool } from 'armorer';
import { z } from 'zod';

const tool = createTool({
  name: 'my-tool',
  description: 'A tool with events',
  input: z.object({ input: z.string() }),
  async execute({ input }, { progress }) {
    progress({ percent: 50, message: 'Processing...' });
    return input.toUpperCase();
  },
});

tool.addEventListener('execute-start', (event) => {
  console.log('Starting:', event.params);
});

tool.addEventListener('execute-success', (event) => {
  console.log('Result:', event.result);
});

tool.addEventListener('execute-error', (event) => {
  console.error('Error:', event.error);
});

tool.addEventListener('progress', (event) => {
  if (event.percent !== undefined) {
    console.log(`${event.percent}%: ${event.message ?? ''}`);
  } else {
    console.log(event.message ?? 'Progress update');
  }
});
```

`ToolSettledEvent` and `ToolboxSettledEvent` expose `status` using the existing tool-finished status vocabulary. An invocation returning `action_required` emits one `settled` event with `status: 'paused'`, unchanged call/execution/owner identity, and its `callbackCompletion` promise. The tool callback has not run. Approved resumption keeps the logical call ID, creates a new execution ID, and settles that execution separately. When manually constructing either settled event, omitted `status` defaults to `error` when `error` is present and `success` otherwise.

Every per-call event—one fired for a specific execution, as opposed to a toolbox-wide event like `query` or `search`—carries `executionId`, a fresh id armorer mints for every execution, plus an `ownerId` field that echoes back whatever `ownerId` (or `requestContext.authority.ownerId`) the caller supplied to `execute()`, verbatim. `ownerId` stays `undefined` when nothing was supplied—it is never fabricated from armorer's own internal bookkeeping default. A caller sharing one `Tool`/`Toolbox` across more than one concurrent owner (a runtime that reuses a toolbox across separate agent runs, for instance) uses `ownerId` (or `executionId`, for finer-grained scoping) to attribute its own accounting and bubble events to just its own calls, since the provider-supplied `ToolCall.id` is not guaranteed unique across owners.

| Event | Per call? | Carries `executionId`/`ownerId` |
| --- | --- | --- |
| `execute-start`, `progress`, `settled` | Yes | Yes (AB-290) |
| `validate-success`, `validate-error`, `execute-success`, `execute-error`, `policy-denied`, `tool.started`, `tool.finished` | Yes | Yes (AB-318) |
| `stream-start`, `stream-chunk`, `stream-end`, `stream-error`, `output-chunk`, `log`, `cancelled`, `status-update`/`status:update` | Yes | Yes (AB-318) |
| Toolbox `complete`, `error` | Yes | Yes (AB-318)—`undefined` on the admission-path `error` emits below, which fire before this call's identity is minted |
| `call`, `not-found`, `budget-exceeded`, `loop-warning`, `loop-blocked`, `name-resolved` | Fires before identity exists | No—these fire during tool resolution or admission, before this call's `executionId` is minted |
| `query`, `search` | No—toolbox-wide | No |
| `policy-action-required` | Tool-level only | No—never bubbled onto a `Toolbox`'s event map |

A caller sharing one `Tool`/`Toolbox` across more than one concurrent owner scopes its own listeners like this:

```typescript
import type { Toolbox, ToolCallInput } from 'armorer';

declare const toolbox: Toolbox;
declare const toolCall: ToolCallInput;
declare const myRunId: string;

const result = await toolbox.execute(toolCall, { ownerId: myRunId });

toolbox.addEventListener('settled', (event) => {
  if (event.ownerId !== myRunId) return; // another owner's call on this shared toolbox
  // ...
});
```

### Execution Lifetime

Tools and toolboxes expose the lifetime of work they own. `activeExecutions` counts admitted calls, `executionSignal` aborts that work when the owner completes, and `whenIdle()` resolves once all admitted calls have reached a terminal or explicitly unknown-effect state. `complete()` is idempotent, closes admission, requests cancellation for active work, and returns a promise you can await during shutdown:

```typescript
import type { Toolbox } from 'armorer';

declare const toolbox: Toolbox;

const pending = toolbox.execute({ name: 'my-tool', arguments: {} });
await toolbox.complete();
await toolbox.whenIdle();
console.log(toolbox.completed, toolbox.activeExecutions); // true, 0
await pending; // resolves with the normal cancelled ToolResult
```

`executions` exposes immutable, monotonically revisioned snapshots for queued, active, waiting, streaming, abort-requested, cleanup-pending, terminal, and unknown-effect work. Each general snapshot includes stable execution, call, tool, and owner identifiers plus queue, capacity, deadline, activity, result, and cleanup details when available. Use `inspect()` or `subscribe()` for tenant-neutral observation, `inspectPrivileged()` for the effective request authority and revision context, `locate()` for a stable execution handle, and toolbox `abort()` for scoped cancellation.

Caller cancellation, execution deadlines, and owner shutdown are composed into the signal exposed through `context.signal`; Armorer never aborts the caller-owned signal itself. Cancellation is a request, not proof that an external effect stopped. If a callback ignores cancellation, the execution remains `cleanup-pending` until the callback settles. A cleanup outcome of `unresolved` becomes `unknown-effect` so shutdown reports do not claim an unverified cleanup.

For controlled shutdown, call `closeAdmission()` to reject new toolbox work, then `shutdown({ policy: 'drain' })` to await admitted executions or `shutdown({ policy: 'abort' })` to request cancellation before awaiting them. The returned cleanup report distinguishes terminal executions, unknown effects, and cleanup failures.

### Streaming Output

Tools that return an `AsyncIterable` support two execution modes:

- default (`stream` omitted/`false`): Armorer **collects** chunks into an array and returns that array as `result`.
- `stream: true`: Armorer returns a live stream on `ToolResult.stream` (and `ToolResult.result`), and you consume it incrementally.

```typescript
import { createTool } from 'armorer';
import { z } from 'zod';

const streamTool = createTool({
  name: 'stream-tool',
  description: 'Emits tokens',
  input: z.object({}),
  async execute() {
    return {
      async *[Symbol.asyncIterator]() {
        yield 'hello';
        yield 'world';
      },
    };
  },
});

// Collect fallback (default)
const collected = await streamTool.execute({
  id: 'collect-1',
  name: 'stream-tool',
  arguments: {},
});
console.log(collected.result); // ['hello', 'world']

// Live stream mode
const live = await streamTool.execute(
  { id: 'live-1', name: 'stream-tool', arguments: {} },
  { stream: true },
);

for await (const chunk of live.stream!) {
  console.log('chunk', chunk);
}
```

Stream lifecycle events are emitted for both modes: `stream-start`, `stream-chunk`, `stream-end`, and `stream-error`. `output-chunk` continues to be emitted for compatibility.

### Dispatching Progress Events

To report progress from inside a tool, call `progress` on the `ToolContext` (second argument to `execute`)—a typed wrapper over `dispatch` that constructs and dispatches the same `progress` event, so you no longer hand-construct the event yourself. Pass an optional `percent` number (0–100), an optional `message`, and an optional `checkpoint` of any shape, forwarded verbatim for a downstream consumer (such as an activity-backed execution's heartbeat forwarder) to read without reconstructing it from `percent`/`message`:

```typescript file=long-task.ts
import { createTool } from 'armorer';
import { z } from 'zod';

export const longTask = createTool({
  name: 'long-task',
  description: 'Does work in phases',
  input: z.object({ input: z.string() }),
  async execute({ input }, { progress }) {
    progress({ percent: 10, message: 'Queued' });
    // ... do work
    progress({ percent: 50, message: 'Halfway', checkpoint: { phase: 'processing' } });
    // ... do more work
    progress({ percent: 100, message: 'Done' });
    return input.toUpperCase();
  },
});
```

`progress` is a no-op once the tool call has completed or been aborted, and it never resets or extends an explicit `timeout`. You can still dispatch the event by hand—`dispatch(new ToolProgressEvent({ percent: 50, message: 'Processing...' }))`—the two are equivalent.

Then subscribe to `progress` on the tool:

```typescript
import { longTask } from './long-task.ts';

longTask.addEventListener('progress', (event) => {
  console.log(`${event.percent}%: ${event.message ?? ''}`);
});
```

## Search Tool for Agentic Workflows

Toolbox includes a pre-configured search tool that lets agents discover available tools dynamically. This is useful when you have many tools and want the large language model to find the right one for a task.

```typescript
import { createToolbox, createTool } from 'armorer';
import { createSearchTool } from 'armorer';
import { z } from 'zod';

const sendEmail = createTool({
  name: 'send-email',
  description: 'Send an email to recipients',
  input: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
  tags: ['communication'],
  async execute({ to, subject, body }) {
    return { sent: true };
  },
});

const tools = createToolbox([sendEmail]);

// The search tool searches the toolbox you pass it; extend that toolbox to expose it
const toolbox = tools.extend(createSearchTool(tools));

// Agents can now search for tools via toolbox.execute()
const result = await toolbox.execute({
  name: 'search-tools',
  arguments: { query: 'contact someone' },
});

console.log(result.result);
// [{ name: 'send-email', description: '...', tags: ['communication'], score: 1 }]
```

The search tool:

- **Searches the toolbox you pass it** - toolboxes are immutable, so add the search tool with `extend()` and build it from the toolbox whose tools it should find
- **Respects availability** - it searches `toolbox.getAvailable()` at call time, so tools whose availability hook fails are left out
- **Works with provider adapters** - included in `toOpenAITools(toolbox)`, `toAnthropicTools(toolbox)`, and `toGeminiTools(toolbox)`
- **Supports semantic search** when embeddings are configured on the toolbox

See [Search Tool documentation](documentation/search-tool.md) for filtering by tags, configuration options, and agentic workflow examples.

## Coding Toolbox (Read-Only)

The coding toolbox is a first-party, read-only tool set for inspecting a codebase: `read-file`, `grep`, and `glob`, all constrained to a single root directory by a path jail.

```typescript
import { createToolbox } from 'armorer';
import { createCodingTools } from 'armorer/coding';

const { readFile, grep, glob, jail } = createCodingTools({ root: process.cwd() });
const toolbox = createToolbox([readFile, grep, glob]);

// Or skip the intermediate object and get the three tools as an array:
// const toolbox = createToolbox(createCodingToolbox({ root: process.cwd() }));
```

- **`root` is mandatory.** Every path the three tools touch is resolved through a jail anchored to `root`. Absolute paths, `..` traversal, and symlinks (at any path segment, including the leaf) that dereference outside `root` are rejected with a `PathTraversalError`.
- **`read-file`** supports `offset`/`limit` line windows and caps the underlying read at `maxBytes` (default 256 KiB), reporting `truncated`/`truncatedReason` rather than silently dropping data.
- **`grep`** runs an in-process regular expression (never `child_process` or a system `grep`) against files enumerated by `Bun.Glob`, optionally narrowed with a `glob` filter, and caps matches at `maxMatches` (default 200).
- **`glob`** accepts repository-relative glob patterns only and caps results at `maxResults` (default 500).
- All three report an explicit `truncated: boolean` marker whenever a cap was hit.
- All three carry `metadata: { readOnly: true, mutates: false, dangerous: false }` and a `readonly` tag.

**Non-goal:** this toolbox is deliberately read-only. It does not include write, edit, or shell/bash tools—those are gated on the sandboxing decision tracked as AB-42, and will land as a separate toolbox once that decision is made.

## TypeScript

### Overview

TypeScript inference guidance and type-level patterns. For a complete list of exported types, see the [API Reference](documentation/api-reference.md).

Toolbox is written in TypeScript and provides full type inference:

```typescript
import { createTool } from 'armorer';
import { z } from 'zod';

const tool = createTool({
  name: 'typed-tool',
  description: 'A typed tool',
  input: z.object({
    count: z.number(),
    name: z.string().optional(),
  }),
  async execute(params) {
    // params is typed as { count: number; name?: string }
    return params.count * 2;
  },
});

// Return type is inferred
const result = await tool({ count: 5 }); // number
```

## Documentation

Longer-form docs live in `documentation/`:

- [Common Patterns](documentation/patterns/) - Circuit breakers, session management, request deduplication, resource pooling, fallback tools, audit trails, cost tracking, and more
- [Toolbox Registry](documentation/registry.md) - Registration, execution, querying, searching, middleware, and serialization
- [Searching Tools](documentation/searching-tools.md) - Discover tools with `queryTools`
- [Secrets](documentation/secrets.md) - `acceptsSecrets`, `{ secretRef }` substitution, `context.resolveSecret`, and the `secretResolver` toolbox option
- [Eventing](documentation/eventing.md) - Tool and toolbox events, streaming APIs, and progress/status patterns
- [Context and withContext](documentation/context.md) - Shared toolbox context, tool-local context injection, and runtime execution context
- [Tool Composition](documentation/composition.md) - `pipe`, `bind`, `tap`, `when`, `parallel`, `retry`, `preprocess`, `postprocess`
- [Embeddings & Semantic Search](documentation/embeddings.md) - Vector embeddings with OpenAI and Pinecone
- [Host-owned integrations](documentation/integrations/) - Bring-your-own Pinecone, LanceDB, and Chroma examples built on the generic embedder registry
- [Pinecone integration](documentation/integrations/pinecone.md) - Host-side managed vector retrieval
- [LanceDB integration](documentation/integrations/lancedb.md) - Host-side local or cloud vector retrieval
- [Chroma integration](documentation/integrations/chroma.md) - Host-side vector retrieval with Chroma embedding functions
- [Search Tool](documentation/search-tool.md) - Pre-configured tool for semantic tool discovery in agentic workflows
- [AbortSignal Support](documentation/about-signal.md) - Cancellation and timeout handling
- [Testing Utilities](documentation/testing.md) - `createMockTool` and `createTestRegistry` for test workflows
- [JSON Schema Output](documentation/json-schema.md) - Export tools as JSON Schema
- [Provider Adapters](documentation/provider-adapters.md) - OpenAI, Anthropic, and Gemini integrations
- [MCP Server](documentation/mcp.md) - Expose tools over Model Context Protocol
- [Agent SDK Integrations](documentation/agent-sdk-integrations.md) - OpenAI Agents SDK usage via MCP
- [OpenAI Agents SDK](documentation/openai-agents-sdk.md) - Integration with `@openai/agents` including tool gating
- [Public API Reference](documentation/api-reference.md) - Complete API reference with all exports and types
- [Runtime contracts across Corvidae](../../documentation/runtime-contracts.md) - Cross-package provider, steering, ownership, and cleanup boundaries

## Roadmap

See the Corvidae [migration inventory](../../MIGRATION.md) for workspace ownership and verification evidence.

Browser applications can expose selected tools through [WebMCP page tools](documentation/webmcp.md).
