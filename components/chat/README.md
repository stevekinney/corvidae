# @lostgradient/chat

`@lostgradient/chat` is the [Svelte](https://svelte.dev/) conversation surface for Corvidae. It stays separate from [Cinder](../core/README.md) so an application that only needs domain-neutral interface primitives does not also pull in conversation state, transport adapters, and tool-call presentation.

`Chat` and `ChatAdapter` own conversation state and transport. `ChatMessage` owns streaming presentation, adapter-provided metadata, and tool calls. Cinder's `Message` remains the smaller, domain-neutral primitive.

## Workspace usage

Declare `"@lostgradient/chat": "workspace:*"` in the consuming workspace's dependencies and run `bun install` from the Corvidae root. Shared external versions come from the root Bun catalog. Within the workspace the package exports its TypeScript and Svelte source; the application compiles it.

The npm package resolves the `svelte` and `browser` conditions to its `lib` directory: the same modules with their TypeScript stripped to JavaScript, and the Svelte components as authored. A Svelte-aware bundler such as Vite with `@sveltejs/vite-plugin-svelte` compiles it with no `optimizeDeps` or `ssr.noExternal` configuration. Node resolves the `default` condition to a server build in `dist`.

Chat declares its Cinder, Markdown, Conversationalist, and Svelte dependencies directly. Add an explicit dependency in your own workspace when you import one of those packages yourself. Import Chat's conversation surface and supported types from `@lostgradient/chat`; import headless conversation APIs from `conversationalist`.

## Components

- `Chat` provides the conversation surface, builders, model types, adapter types, message primitives, and export utilities.
- `ChatComposerPopover` provides slash-command and mention suggestions anchored to `ChatInput`.
- `ChatConversationHeader` provides the active-conversation title, metadata, and export controls.
- `ChatConversationList` and `ChatNavigationRail` provide conversation summaries, unread counts, navigation, and selection.

The package has one public entry point. It exports the supported components, types, schemas, variables, styles, and examples from `@lostgradient/chat`; the repository-only `components.json` manifest is not a package export.

## Connecting artifacts to messages

Store artifact data in `message.metadata['cinder:artifact']` using the exported `ChatArtifact` shape:

```ts
import type { MessageInput } from '@lostgradient/chat';

const result: MessageInput = {
  role: 'tool-result',
  content: '',
  metadata: {
    'cinder:artifact': {
      type: 'code',
      content: '{ "status": "ok" }',
      language: 'json',
      title: 'Tool report',
    },
  },
  toolResult: {
    callId: 'call-report',
    outcome: 'success',
    content: { status: 'ok' },
  },
};
```

`ChatArtifact` contains `type`, `content`, and optional `language` and `title` fields, matching the serializable `ArtifactViewer` props. `resolveMessageArtifact(message)` validates direct metadata access. Every `ChatRowContext` also exposes `artifact`; when a paired tool-result row is folded into its tool-call row, Chat resolves artifact metadata from the hidden result message automatically. Metadata on the visible message takes precedence when both messages define an artifact.

Use `messageActions` to open application-owned panel state, then render the selected descriptor with `ChatArtifactLayout` and `ArtifactViewer`. Chat does not open panels automatically because selection and close behavior belong to the containing application.

## Rendering Mermaid artifacts

`ArtifactViewer` renders HTML and SVG in sandboxed iframes. Code artifacts use Cinder's `CodeBlock` with the artifact language for lazy syntax highlighting; pass `codeRenderer` when an application needs a custom code viewer. Mermaid stays consumer-owned so applications can choose their Mermaid version, configuration, and security policy. Without a renderer, Mermaid artifacts show their source and an explicit fallback note.

The `codeRenderer` snippet receives `(content, 'code', language)` and is invoked only for code artifacts:

```svelte
{#snippet codeRenderer(source, _type, language)}
  <MyCodeViewer {source} {language} />
{/snippet}

<ArtifactViewer type="code" content={source} language="svelte" {codeRenderer} />
```

Pass a `mermaidRenderer` snippet to delegate only the Mermaid branch to an application component:

```svelte
<script lang="ts">
  import { ArtifactViewer } from '@lostgradient/chat';
  import MermaidDiagram from './mermaid-diagram.svelte';

  const content = 'graph TD; Request-->Response;';
</script>

{#snippet mermaidRenderer(source, contentType)}
  <MermaidDiagram {source} ariaLabel={`${contentType} diagram`} />
{/snippet}

<ArtifactViewer type="mermaid" {content} {mermaidRenderer} />
```

The Mermaid snippet has type `Snippet<[content: string, type: 'mermaid']>`. `ArtifactViewer` invokes it only when `type` is `mermaid`; HTML, SVG, and code continue through their built-in renderers unless a code snippet is supplied. The application-owned component is responsible for loading Mermaid, handling asynchronous rendering and errors, and applying its required content-safety policy.

## Attachments

`ChatInput` (and `Chat`, which forwards the props) takes files by picker, paste and drop. `maxFileSize` and `acceptedTypes` bound them, and a file that fails either shows as an `error` attachment, with the words from `formatAttachmentError`, and is never read or uploaded.

`uploadAttachment(file, { signal })` uploads each file as soon as it is attached and answers a reference (`{ id, mimeType? }`). The attachment is `uploading` until the hook settles, then `ready` (carrying the reference as `ChatAttachment.reference`) or `error` when it rejects; the preview's `data-state` says which, Send stays disabled while any attachment is `uploading`, and the signal aborts when the attachment is removed or the composer goes away. A promoted text paste is sent inline and is not uploaded. Chat reads neither field of the reference: the host's `adapter` receives the attachments, with their references, on submit. `capabilities.attachments` turns the picker, paste and drop off.

Attached files are one strip of chips above the text field: the glyph of the file's kind, its name (the stem shortens at its end, and the extension stays whole) and a remove control. The strip scrolls sideways when the chips do not fit; a chip cut by the trailing edge is the only sign of more. While a file uploads, a progress ring stands in the glyph's place.

A failed chip has a danger outline and a retry glyph where trying again can work, a warning glyph where it cannot. Only while a failure blocks Send, one line renders under the strip with its action at the trailing end: `"<name> didn't upload. Check your connection."` with Retry for a `network` failure, `"<name> is over the <limit> limit."` with Remove for a `too-large` one, `"<name> can't be attached."` with Remove for an `unsupported-type` one, `"<name> didn't upload."` with Retry for an `unknown` one, and `"<N> files didn't upload"` with Retry all (or Remove all failed when none can be retried) for several. With several failures, activating a failed chip makes the line speak of that file alone; activating it again goes back. An upload hook says why it failed by rejecting with a `ChatAttachmentUploadError(kind, { maxFileSize })`; a plain `TypeError` (what `fetch` rejects with) reads as `network` and anything else as `unknown`, and the attachment keeps the kind as `failureKind`.

Attachment, approval, and transcript-navigation words are supplied by the exported `ChatLabels` shape. `DEFAULT_CHAT_LABELS` provides the English defaults, and `resolveChatLabels` merges a host's partial labels with those defaults. Pass the resolved labels through the `labels` prop when a host needs localized or domain-specific wording; functions such as `attachmentFailureTooLarge(name, limit)` (Send's tooltip repeats the failure line, so no word is said twice), `removeAttachmentAccessible(name)`, and `jumpToNewMessages(count)` keep counts and filenames in the label rather than relying on visual context.

## Overriding built-in rendering

`Chat`'s per-row and per-part overrides (`row`, `messagePart`) are inversion-of-control snippets: each receives the thing being rendered plus a `renderDefault` snippet that renders Chat's own built-in output for it. Supplying an override wraps the built-in rendering rather than replacing it outright—a consumer adds markup around `renderDefault()`'s output, or conditionally calls it, but the built-in behavior stays reachable:

```svelte
{#snippet messagePart(part, renderDefault)}
  <div class="my-wrapper">
    {@render renderDefault(part)}
  </div>
{/snippet}
```

This is a deliberate difference from `@lostgradient/editor`'s `DiffViewer`, whose `toolbar` override is total replacement with no `renderDefault`—the [Editor README](../editor/README.md#diffviewer-toolbar-override) explains why. Message-part and row rendering carry built-in behavior (streaming state, tool-call presentation, artifact resolution) that most wrappers want to keep and only augment. That is what `renderDefault` is for.

### Showing a typed tool result

A consumer can present one tool's result its own way through the same `messagePart` seam, with no registry and no model SDK. The override receives the paired `tool-call` part, whose `pair.result` is the typed `ToolResult`. It reads the result with ordinary code it trusts, and delegates to `renderDefault` for everything it does not recognise, so a malformed result, a failure, an approval or input request, and every other tool keep Chat's built-in card. The recipe never runs a tool, never resolves an approval, and never registers a component.

This guard accepts a `lookup_inventory` result only when its outcome is `success`, it carries no structured `parts`, and its `content` is `{ item, available }` with a nonempty string `item` and a nonnegative integer `available`:

```ts
import type { ToolResult } from '@lostgradient/chat';

export type Inventory = { item: string; available: number };

export function readInventory(result: ToolResult | undefined): Inventory | undefined {
  if (result === undefined || result.outcome !== 'success') return undefined;
  if (result.parts !== undefined && result.parts.length > 0) return undefined;
  const value = result.content;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const item: unknown = Object.hasOwn(value, 'item') ? Reflect.get(value, 'item') : undefined;
  const available: unknown = Object.hasOwn(value, 'available')
    ? Reflect.get(value, 'available')
    : undefined;
  if (typeof item !== 'string' || item === '') return undefined;
  if (typeof available !== 'number' || !Number.isInteger(available) || available < 0) {
    return undefined;
  }
  return { item, available };
}
```

```svelte
<script lang="ts">
  import { Chat } from '@lostgradient/chat';
  import { Badge } from '@lostgradient/cinder';
  import { readInventory } from './inventory';
</script>

<Chat {conversation}>
  {#snippet messagePart(part, renderDefault)}
    {const inventory = $derived(
      part.type === 'tool-call' && part.pair.call.name === 'lookup_inventory'
        ? readInventory(part.pair.result)
        : undefined,
    )}
    {#if inventory}
      <Badge>{inventory.item}: {inventory.available} available</Badge>
    {:else}
      {@render renderDefault(part)}
    {/if}
  {/snippet}
</Chat>
```

`{ item: 'Notebook', available: 3 }` renders a Badge reading "Notebook: 3 available". `{ item: 'Notebook', available: '3' }` is not valid, so the default card renders. The result only exists once the tool has answered: while the call is pending, `pair.result` is `undefined` and the default card renders, then the Badge replaces it when a valid success arrives.

## MCP Apps

`McpApp` hosts an [MCP App](https://github.com/modelcontextprotocol/ext-apps) (`@modelcontextprotocol/ext-apps` 2.0) inline: a `ui://` page that a tool links to through `_meta.ui.resourceUri`. The component owns no MCP client and no credentials. The application supplies two callbacks, and everything the app can reach goes through them.

- `loadResource(uri, { signal })` fetches the `ui://` resource and returns `{ html, ui? }`, where `ui` is the resource's declared `_meta.ui` (its `csp` and `permissions`). It runs when `resourceUri` or `loadResource` changes, and an in-flight load is aborted when either changes again or the component unmounts.
- `onToolCall(params, { signal })` receives every `tools/call` the app makes and returns its `CallToolResult`. Without it, the host advertises no tool capability and such calls are rejected. A throw becomes a generic error result (`The host could not complete the tool call.`), so a failure never leaks a message from the host's backend into the page.

```ts
import type { McpAppResourceLoader, McpAppToolCallHandler } from '@lostgradient/chat';
import type { Client } from '@modelcontextprotocol/client';

declare const client: Client;

export const loadResource: McpAppResourceLoader = async (uri) => {
  const { contents } = await client.readResource({ uri });
  const content = contents.find((item) => item.uri === uri);
  if (content === undefined || !('text' in content)) throw new Error(`No HTML for ${uri}.`);
  const ui = content._meta?.['ui'];
  return { html: content.text, ...(typeof ui === 'object' && ui !== null ? { ui } : {}) };
};

// Forward only what the application means to expose: this is the app's whole reach.
export const onToolCall: McpAppToolCallHandler = (params, { signal }) =>
  client.callTool(params, { signal });
```

```svelte
<script lang="ts">
  import { McpApp } from '@lostgradient/chat';
  import { loadResource, onToolCall } from './mcp-host';

  let { resourceUri, toolInput, toolResult } = $props();
</script>

<McpApp
  {resourceUri}
  {loadResource}
  {onToolCall}
  {toolInput}
  {toolResult}
  title="Run inspector"
  onRequestTeardown={() => console.log('the app asked to be closed')}
/>
```

`toolInput` (the arguments of the call that produced the app) is sent once after the app's handshake; `toolResult` is sent after it and again whenever it changes.

### Lifecycle

1. `loadResource` runs; until it resolves the container is `data-state="loading"`.
2. The frame mounts with the page as its `srcdoc`, and the bridge starts listening in the same step, before the page's scripts run, so the app's first message is not missed.
3. The app sends `ui/initialize`; the host answers with its capabilities and a host context. `toolInput`, then `toolResult`, are sent only after `ui/notifications/initialized`.
4. The app reports its size and the frame follows it, never above `maxHeight` (default 600 pixels); with `fill` the frame ignores the report. Host context changes (`hostContext`, `maxHeight`) reach the app after initialization.
5. Teardown: unmounting asks the app to tear down, synchronously removes the window `message` listener, and aborts every in-flight app-initiated `tools/call`. The app can also ask: `onRequestTeardown` is called, and the application decides whether to unmount.

A failure to load the resource, connect the bridge, or keep the frame on its document sets `data-state="error"`, shows a Cinder `ErrorState` titled "Couldn’t open <title>" with a "Try again" button (and calls `onError`), and the wait for the resource is a Cinder `Skeleton` labelled "Loading <title>", so the failure and loading read the same in a chat, on a run's page and on a plugin's page. `errorDescription` words the failure (default "Nothing you did caused it.") and `errorAction` adds a second action beside "Try again". The frame remounts, and the app re-handshakes, when the permissions it would be granted, or whether `onToolCall` is set, changes.

A message body is shown as raw text first, so its markdown preview is `data-state="pending"` until the rendered HTML replaces that text, then `data-state="rendered"`; it stays `pending` if rendering fails. The swap replaces the text nodes and so collapses a selection made before it, so a caller that selects text waits for `rendered`.

### Full page and links

`fill` makes the frame take its container's height with no `maxHeight` cap: the container must have a height, the app scrolls inside itself, and the height it reports no longer resizes the frame (the host context carries no `containerDimensions.maxHeight`, and `displayMode` stays `inline`). With `fill`, `preloadedResource` is the page the caller already loaded, so the component draws no loading of its own and "Try again" after a failure loads afresh through `loadResource`.

`onOpenLink(path)` admits `ui/open-link` only for a link that stays inside the application: the address resolves to the page's own origin, and the callback gets its path, query and hash and returns whether it opened it. A foreign origin, an address that does not parse, a `false` return or a throw answers the app `{ isError: true }` and calls `onOpenLinkRefused` (which carries no address), so the host can say it blocked one. Without `onOpenLink`, `ui/open-link` is refused as before, and `ui/message` and `resources/read` are refused either way.

### Security boundary

- **Sandbox.** The iframe is `sandbox="allow-scripts"` and nothing else: no `allow-same-origin`, so the page has an opaque origin and no access to the host's cookies, storage, or DOM; no forms, popups, or top navigation. It has a `srcdoc` and no `src`.
- **Content-security policy.** The resource's declared `csp` becomes a `<meta http-equiv="Content-Security-Policy">` that comes before the app's first byte. With no declaration, the policy is deny-all apart from the document's own inline script and style and `data:`/`blob:` media: no network origin, no frames, no base URI, no plugins, no form submission. `connectDomains` opens `connect-src`; `resourceDomains` opens script, style, image, font, and media sources; `frameDomains` opens `frame-src`; `baseUriDomains` opens `base-uri`. Only well-formed `http`, `https`, `ws`, and `wss` sources survive; anything that could end the directive or smuggle in another source is dropped. `buildMcpAppContentSecurityPolicy` and `buildMcpAppDocument` are exported for tests.
- **Permissions.** Camera, microphone, geolocation, and clipboard-write reach the iframe's `allow` attribute only when the resource requests the permission and the application grants it in `grantedPermissions`. Both must say yes; a request nobody granted and a grant nobody requested are both denied.
- **Credentials.** The component has none to give. The bridge is built with no MCP client; the app can reach the host only through `ui/*` messages, and the only handler that reaches outside the page is `tools/call`, which goes to `onToolCall`. `ui/open-link` (unless `onOpenLink` is set, and then only for a link inside the application), `ui/message`, `resources/read`, sampling, and every other request get the protocol's method-not-found error. The host context offered to the app holds only what `hostContext` and the component's fixed display fields hold (`displayMode: 'inline'`, `availableDisplayModes: ['inline']`, `platform: 'web'`, the container height cap); do not put tokens in it.
- **Navigation.** If the frame loads a second document, the bridge closes, the app is marked failed, and `onError` is called, because that document would not carry the CSP.

### Unsupported

The host renders inline only: no fullscreen or picture-in-picture display mode. It opens a link only through `onOpenLink`, never sends messages to the conversation, read resources on the app's behalf, or serve any request except `tools/call`. It does not fetch `ui://` resources itself (use [`readUiResource`](../../packages/armorer/documentation/mcp.md#mcp-apps) from Armorer, or your own client) or decide which tool results deserve an app. `McpApp` is the only MCP Apps host in this repository.

## AG-UI transport

`createChatSessionController` can be driven by an [AG-UI](https://docs.ag-ui.com) 1.0 event stream without changing the native chat wire. `createAGUIChatTransport` returns a chat session transport that maps each event onto the version 3 wire, and `mapAGUIEventsToChatStream` is the same mapping over any iterable of events.

```ts
import {
  createAGUIChatTransport,
  createChatSessionController,
  type ConversationHistory,
} from '@lostgradient/chat';

declare function getConversation(): ConversationHistory;
declare function setConversation(conversation: ConversationHistory): void;
// Your agent endpoint, yielding AG-UI 1.0 events for this conversation.
declare function runAgent(
  conversation: ConversationHistory,
  signal: AbortSignal,
): AsyncIterable<unknown>;

const controller = createChatSessionController({
  executionOwner: 'server',
  getConversation,
  setConversation,
  transport: createAGUIChatTransport((request) => runAgent(request.conversation, request.signal)),
});
```

Every event is validated against the pinned `@ag-ui/core` schema, and an invalid or out-of-order one fails the run with an `AGUIChatTransportError`. `RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`, `STEP_*`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `REASONING_*`, and `MESSAGES_SNAPSHOT` are mapped. The types in `AG_UI_UNSUPPORTED_EVENT_TYPES` (state, activity, raw, custom, and subagent events) are validated and then ignored, as is any event that carries a `subagentRunId`.

`mapAGUIEventsToChatStream` takes an optional `onEventAccepted` callback. It is called once for each source event the mapper accepts, with the very object the source yielded, after the event has been validated and reduced whole and before any frame it produced is yielded. Skipped subagent events and ignored unsupported events count as accepted; an event the schema or the lifecycle rejects never does. A host that resumes a stream from a cursor commits the cursor here, so it never points past an event the transcript does not hold. An exception from the callback fails the stream, and the event's frames are not yielded.

The client's rows are authoritative. The terminal `run.completed` frame carries the history the run was asked from, grown by each `MESSAGES_SNAPSHOT` and then by the messages the run produced, merged by message id: a snapshot or a streamed message adds the rows the client lacks and never deletes or rewrites one it has, and a mid-run snapshot does not discard what the run had already produced. Messages land in the order they started, and the AG-UI message ids become the row ids, so a streamed assistant row keeps its wire `messageId`. That merge is row for row when the backend echoes the ids of the run input, as AG-UI backends do. A snapshot that shares no message with a thread the client already holds is not a copy of it: its earlier history is not merged a second time, but the messages after its last user message (all of it, when it holds none) are this turn's output and are kept. A message still streaming is left out of a snapshot because its whole row is written when it ends. A tool call is filed under the assistant message it names as its parent, so it gets the row id a snapshot of the same thread gives it. Messages that overlap are written to the wire one at a time, in the order they started, because a version 3 stream has one open step at a time. Text from another role (the user's own message echoed back, a system or developer message) is not added to history, and a `RUN_FINISHED` interrupt outcome completes the run without surfacing its interrupt details, which the resume flow will map to elicitation. A `RUN_ERROR` keeps the backend's code as `backendCode`. Use `executionOwner: 'server'`: the AG-UI backend runs the whole turn.

The transport does not read `ACTIVITY_SNAPSHOT`, so an A2UI surface a Bureau streams as one (activity type `a2ui-surface`) never reaches the chat history. A host that wants the surface reads those events from the same stream itself and renders them with [`A2uiSurface`](#a2ui-surfaces-experimental); [Bureau's interactive-surface contract](../../packages/bureau/documentation/interactive-surface.md#reconnecting-and-reconstructing-a-surface) shows the fold. The transport also has no path for a surface action: it sends nothing back to the backend, and Bureau serves no AG-UI route that takes one.

### Where a follow-up stands

A follow-up sent with `adapter.sendRunInput` is drawn at the end of the transcript when it is sent. When the host calls `markFollowUpsDelivered` for it, it moves once to stand after everything drawn so far (the reply it arrived during, and the result of a tool that was running) and before the answer to it. It does not move once an answer is being drawn, so call `markFollowUpsDelivered` before the first frame of the step that took the input. A run's final history then decides its place, and a message that history leaves out goes last. A host that never calls it leaves each follow-up where it was sent until the run's final history arrives. A run that fails keeps each follow-up behind the nearest row above it that survives.

With `retractRunInput`, a stream that breaks without a `run.error` does not end the run: its follow-ups wait for the run the host rejoins, and nothing is sent again meanwhile. A host that reads the thread and finds no run going marks a follow-up the thread lacks as failed; the person retries it or removes it, and it is not sent unasked. The AG-UI transport builds a run's final history without the follow-ups still being sent or not sent, so a run that ends without taking one is not read as having taken it. A host that reads its thread afterwards tells the controller what it holds with `markFollowUpsStored`, which marks and places those rows and touches no other. Removing a follow-up that reads as not sent asks `retractRunInput` first, and keeps the row, as sent, when the answer is `delivered`.

A host that is not ready to send, because it is still rejoining a run, draws the message first with `holdMessage`, which shows it as being sent, and sends that same row with `sendHeld` once it can, or marks it with `failHeld`. While a turn that cannot take the row is working (a hidden turn, or any turn without `sendRunInput`), `sendHeld` rejects and the row stays held, to be sent after it or removed. With `removeRunInput`, a message that reads "Not sent" has Remove beside Retry. `retractRunInput` is asked about it first, and a `delivered` answer keeps the row, marked sent. A host that can tell from its thread should check there before it forwards `removeRunInput`, and call `markFollowUpsStored`. A host that stops a turn before it knows the turn was taken marks its row with `markUnsent`, which gives it Retry and Remove, and calls `markSent` if the turn had gone out after all. A host whose request can outlive its turn names what it carries with `markCarried`, then calls `markTaken` when the thread takes it, or `markCarryEnded` when the request is over without that. Until one of the two, the message reads as sent and cannot be removed, even where the person stopped the turn. A message the thread holds is always on the page: `markTaken` gives a removed one its row back, and `isRemoved` says which rows the person removed and the thread has not been seen to hold, so a host that reads its thread knows what to name there.

### Approval deadlines

A pending tool approval stops holding the next turn back once its action's `expiresAt` passes, read on the host's clock (`now`) when it gave one; the expired row stays in the transcript. When the host learns a deadline the transcript does not carry, such as the server's review of an approval whose only deadline is its signed binding, it hands it to `reconcileApprovalExpiry`. The observation lands only on the call's current `action_required` approval whose action is structurally the one the host read before it asked, and only as a valid instant; it is rewritten in place as a canonical ISO time, and an identical one writes nothing. It returns whether the observation was accepted. It never decides the approval, and it fences the action, not a server round: check your own round and generation before calling it.

```ts
import {
  createChatSessionController,
  type ChatApprovalExpiryObservation,
  type ChatSessionTransport,
  type ConversationHistory,
} from '@lostgradient/chat';

declare function getConversation(): ConversationHistory;
declare function setConversation(conversation: ConversationHistory): void;
declare const transport: ChatSessionTransport;
// The approval action read from the controller's own result before the review was asked.
declare const expectedAction: ChatApprovalExpiryObservation['expectedAction'];

const controller = createChatSessionController({
  executionOwner: 'server',
  getConversation,
  setConversation,
  transport,
});

const accepted: boolean = controller.reconcileApprovalExpiry({
  toolCallId: 'call-1',
  expiresAt: '2026-11-02T16:46:00.000Z',
  expectedAction,
});
```

## Questions

A tool result with `outcome: 'action_required'` and an `input` action that carries a JSON Schema renders as a question, not as a plain result. Chat derives a `tool-input` message part from it, shows the action's `message` as the question, and draws the control the schema asks for in place (COR-1309, COR-1836). The question is the part's one visible heading and the accessible name of its region, ahead of the controls; the tool's name is not said there, because the expanded tool activity carries it. A request with no `message` falls back to "Input requested by" the tool's name. The schema is the answer's schema (draft 2020-12); the `x-` keywords are the ones Operative's `requestHumanInput` documents.

| Kind | Schema | Control |
| --- | --- | --- |
| Pick one | `enum` (labels from `x-labels`, optional descriptions from `x-descriptions`) | A full-width button per choice, its description wrapped under the label; a click answers |
| Pick one or something else | `anyOf` of an `enum` and a plain string, with `x-allowOther` | The choices, then one field below them to type your own answer (in a chat with a composer, the composer is the field) |
| Pick several | `type: 'array'` with `items.enum`, `minItems`, `maxItems` | Checkboxes (with `x-descriptions` as each one's description) and Send |
| Free text | `type: 'string'` | The composer when `answerInComposer` is on ("Answer below"), else a text field |
| Yes or no | `type: 'boolean'` | Yes and No buttons |
| Number | `type: 'number'` or `'integer'` | A number field |
| Date or time | `format: 'date'`, `'time'` or `'date-time'` | Date and time fields, answered as RFC 3339 |
| Rating | `type: 'integer'` with `x-kind: 'rating'` | A step per integer, labelled from `x-labels` |
| A few fields | `type: 'object'`, or any schema that matches no other kind | Cinder's [`SchemaForm`](../schema-form/src/components/schema-form/README.md) |
| Secret | `x-secret: true` | A password field; the answer is never rendered or kept |
| File | `x-asset: true` | A drop zone that uploads through `uploadAttachment` and answers the managed asset id |

```ts
import { ChatQuestionAnswerError, type ChatProps } from '@lostgradient/chat';

const onInputSubmit: ChatProps['onInputSubmit'] = async (toolCallId, value) => {
  const response = await fetch(`/inputs/${toolCallId}`, {
    method: 'POST',
    body: JSON.stringify(value),
  });
  if (response.status === 400) {
    // The host's own validation: each issue shows on the field its path names (relative to the answer).
    const issues = (await response.json()) as { path: (string | number)[]; message: string }[];
    throw new ChatQuestionAnswerError(issues);
  }
};
```

`onInputSubmit(toolCallId, value)` is called once per submit, with an answer that meets the whole schema (Cinder's `validateSchemaFormValue`, the check `SchemaForm` makes), whichever control or the composer gave it; an answer that does not is shown its issues and never sent. The `toolCallId` is the tool result's `callId`. If the promise rejects with a `ChatQuestionAnswerError`, the question stays open and each issue shows on the field its `path` names (a single-value question shows them on its control; a path that names no field shows on the form itself, so a refusal is never lost). Paths are relative to the answer: Bureau's `reviews.resolve` roots them at `answer` (`['answer', 'name']`), so a host strips that first segment before it builds the error. Any other rejection reads "The answer could not be sent. Try again." and the person can resubmit. When it resolves, the question collapses to "You answered …" with Change while the result still asks for input, which reopens it (pre-filled, except a secret, which is never kept) and sends a new answer. Without `onInputSubmit`, Chat shows the request's message and no control. The answered state lives in the view only: it is never written back to the transcript, and it survives the run resuming, when the result stops being `action_required` and becomes the tool's own output, which is not shown. A question whose run has resumed offers no Change and nothing that reopens it, because the host has already delivered the answer. A refused answer typed in the composer is put back in it. A file question accepts only the schema's `contentMediaType` (a file whose type the browser could not name is accepted, and `x-` names the same type) and files up to `maxFileSize` (10 MiB by default), and refuses anything else before it uploads. Answers belong to the conversation they were given in: switching conversations forgets them, and an answer still in flight is dropped. `recordAnswer` is exported for a host that keeps its own answered rows: it builds the record with secrets masked and left out.

`answerInComposer` is for the chat transcript: an open free-text question then reads "Answer below", the composer's placeholder reads "Answer", and sending from the composer calls `onInputSubmit` with the typed text instead of `onSubmit`. A host without a composer (a reviews inbox) leaves it off and gets a text field in the question. `ChatQuestion` is the same control without the transcript, for such a host: give it `schema`, `id` and `onSubmit`.

[Bureau's human-input forms](../../packages/bureau/documentation/interactive-surface.md#human-input-forms-cor-1487-and-cor-1309) are the server side of the same request: the host maps `onInputSubmit` onto the form's `answer` or `submit` action.

## A2UI surfaces (experimental)

> [!WARNING] Experimental, pinned to A2UI v0.9.1 `A2uiSurface` renders the A2UI **v0.9.1** basic catalog and nothing else. The pin is deliberate and may change until a stable A2UI 1.0 compatibility review. See [Bureau's adapter](../../packages/bureau/documentation/interactive-surface.md#the-adapter-experimental) for the producing side.

`A2uiSurface` renders one surface from its components and data model, using Cinder components, two-way data binding, the catalog's client functions, and actions delivered to the host (COR-1486). It renders data a host already holds; it opens no connection and folds no messages. The host folds A2UI's `createSurface`, `updateComponents`, and `updateDataModel` messages into `components` and `dataModel` itself (Bureau's example does it for the messages of an AG-UI `ACTIVITY_SNAPSHOT`), and passes the result in.

```ts
import type { A2uiAction, A2uiDiagnostic, A2uiSurfaceProps } from '@lostgradient/chat';

// What a client holds after folding a surface's snapshots: the shape of Bureau's `HeldSurface`.
declare const surface: {
  readonly surfaceId: string;
  readonly surfaceRevision: number;
  readonly components: readonly { readonly id: string; readonly component: string }[];
  readonly dataModel: A2uiSurfaceProps['dataModel'];
};
declare function send(action: A2uiAction): void;
declare function fetchAsset(url: string): Promise<string>;

// `surfaceRevision` is Bureau's `surfaceRevision` under the same name; the renderer echoes it on
// every action, and a server refuses an action whose revision is stale.
export const props: A2uiSurfaceProps = {
  surfaceId: surface.surfaceId,
  surfaceRevision: surface.surfaceRevision,
  components: surface.components,
  dataModel: surface.dataModel,
  // surfaceId, sourceComponentId, name, timestamp, a context resolved against the data model,
  // and the surfaceRevision the user acted on.
  onAction: (action) => send(action),
  onDiagnostic: (diagnostic: A2uiDiagnostic) => {
    console.warn(diagnostic.code, diagnostic.componentId, diagnostic.message);
  },
  resolveAssetUrl: fetchAsset,
};
```

Render it with `<A2uiSurface {...props} />`.

| Prop | Meaning |
| --- | --- |
| `surfaceId` | The surface's id, reported on every action. A new id starts a new surface: the data model copy and the reported diagnostics reset. |
| `surfaceRevision` | The revision the components and data model show. It is read when an action fires and reported as `action.surfaceRevision`, so an action taken after an update carries the updated revision. Bureau reads it as `metadata.a2uiSurfaceRevision` and refuses an action on a stale revision. |
| `components` | Every component the surface has received; a later entry replaces an earlier one with the same `id`. The component with id `root` is the tree's root, and nothing renders without one. A record without a string `id` and `component` is skipped with an `unsupported-value` diagnostic. |
| `dataModel` | The surface's data model. The surface keeps its own copy that input components write to; a new value from the host replaces it. |
| `onAction` | `(action, resolvedContext)`, called when a Button dispatches a server event. The context is resolved against the data model at that moment. The renderer sends nothing itself. |
| `onDataModelChange` | Called each time an input component writes to the data model. |
| `resolveAssetUrl` | Resolves every Image, Video, and AudioPlayer URL before a media element receives it, for example to a `blob:` URL the host fetched with its own credentials. Without it, assets render nothing and report an `asset-error`. |
| `releaseAssetUrl` | Called with a resolved URL once the surface no longer shows it, so the host can revoke it. |
| `onDiagnostic` | Hears each problem the renderer could not honor, once per distinct problem per surface. |
| `locale`, `timeZone` | Used by the formatting functions and by `DateTimeInput`. Pass the user's zone from a server-rendering host so the server's output and the hydrated page agree. |

A diagnostic has a `code` and, when the problem is on a component, its `componentId`. The codes are `unsupported-component` (a type outside the basic catalog), `unsupported-value` (an enumerated value the mapping does not list; it renders the default), `unknown-icon`, `missing-component` (a reference to an id the surface lacks), `component-cycle`, `function-error` (a function the catalog does not define, or one that failed), and `asset-error`. The renderer keeps rendering what it can and renders the failing component as nothing. Diagnostics report; they do not fail the surface.

**What it supports.** The 18 basic-catalog components (`A2UI_COMPONENT_TARGETS` in `src/lib/a2ui/catalog-mapping.ts` lists which Cinder component each maps to; it is not exported from the package) and the basic catalog's client functions, including `openUrl`, which opens only `http:` and `https:` URLs and only from a user-activated action. `TextField`'s `validationRegexp` runs under RE2, so a pattern needing backreferences or lookaround is reported and not enforced.

**What it does not.** It does not take a `catalogId` and renders no other catalog: a component from Cinder's A2UI catalog (`Meter`, `Rating`, and the rest) is an `unsupported-component` diagnostic and renders nothing. A Bureau offers its Cinder catalog only to a client that lists it in `supportedCatalogIds`, so a host using `A2uiSurface` declares `A2UI_SURFACE_CLIENT_CAPABILITIES`, which lists the basic catalog alone, as its `a2uiClientCapabilities`; a test keeps Cinder's catalog id out of it. It does not fold messages, apply `deleteSurface`, or honor a surface's `theme`. It does not apply `sendDataModel`; the host decides whether to send the data model back. It never contacts a server, so authorization is the host's: render only a surface the stream delivered to your authenticated connection.
