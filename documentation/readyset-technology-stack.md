# Readyset technology stack

This document records the stack decisions for Readyset, made against [the requirements](readyset-requirements.md). Each decision gives its reason, so a later change can tell what it would undo.

## Repository

Readyset lives in its own repository for now. Whether it moves into corvidae is undecided. Corvidae packages are consumed from npm. They publish from corvidae through the `npm library release` workflow (`.github/workflows/cinder-npm-release.yml`). A package not yet published is added to that workflow's package list.

The repository is a Bun workspace monorepo, with Bun as the package manager:

| Workspace | Contents |
| --- | --- |
| `applications/readyset` | The Velveteen application: Svelte pages, the service mounts, and the Worker entry that also exports the Durable Objects, the cron handler and the queue consumers. |
| `applications/polaroid` | Polaroid: the Worker on the separate sandbox origin that serves DOM snapshots from R2 under a sandboxing CSP. |
| `packages/protocol` | The Backchannel operation catalog, the wire schemas, and the generated TypeScript client. The application, the shims and the capture helper all share it. |
| `packages/dom-snapshot` | The in-page serializer, which the MCP server hands to agents as a script, and the format the viewer renders. Both sides are versioned together. |
| `packages/shims` | The optional shims: the Claude Code channel shim and the Codex app-server shim. Its build emits one dependency-free script per shim into each plugin. |
| `packages/capture` | The optional capture helper, published to npm and run with `npx` or `bunx` for video walkthroughs and CI. |
| `plugins/claude-code` | The Claude Code plugin: manifest, skill, hook definitions, remote MCP and channel configuration, and its vendored shims. |
| `plugins/codex` | The Codex plugin: manifest, skill, MCP configuration, hook definitions and its vendored shims. |

Turborepo is added only if the task graph needs caching.

### Corvidae packages

| Package | Use in Readyset | Published |
| --- | --- | --- |
| `@lostgradient/cinder` | Every interface component | Yes |
| `@lostgradient/skillset` | Parse and validate Claude Code and Codex hook inputs and outputs in the server's hook tools | Yes |
| `@lostgradient/velveteen` | Application framework: pages, routing, Fetch service mounts | Not yet |
| `@lostgradient/backchannel` | The operation catalog, served as REST, JSON-RPC and SSE, with generated clients and Svelte bindings | Not yet |
| `@lostgradient/backchannel-mcp` | The remote MCP mount over the same catalog | Not yet |
| `@lostgradient/mcp` | The OAuth 2.1 issuer for MCP clients | Not yet |
| `@lostgradient/credentials` | Browser sign-in and API-key verification | Not yet |
| `@lostgradient/api-key-settings`, `@lostgradient/connected-apps` | Settings pages, operations and bindings for personal tokens and MCP grants | Not yet |
| `@lostgradient/storage` | The storage contract API keys use | Not yet |

### Relationship to the Composable Backchannel, Armorer and Velveteen applications project

That project, P-COR-126, doesn't block Readyset. The milestones Readyset builds on are complete:

- Catalogs and generated clients.
- Velveteen hosting, including service mounts.
- Browser identity and account settings.

The "Remote MCP and OAuth" milestone is at 75%. Its remaining issues, COR-2629 and COR-2630, deploy the fixtures and verify Claude and ChatGPT linking against real hosts. Readyset can start without them, but shouldn't promise hosted connector sign-in until they land. The Interborough adoption milestones don't affect Readyset.

P-COR-126 also explicitly excludes two things Readyset needs, npm releases and Cloudflare. Readyset needs this corvidae work, none of which is in that project:

- **Velveteen on Workers**:
  - Replace `Bun.Cookie` and `Bun.CookieMap` in `packages/velveteen/src/server/request.ts` with a portable cookie implementation.
  - Serve built assets through the Workers static assets binding instead of the filesystem.
  - Emit a build output that a custom Worker entry can import.
- **D1 stores**: a D1 store for the `@lostgradient/mcp/oauth` issuer, whose only durable store today is PostgreSQL, and a D1 adapter for `@lostgradient/storage`, for API keys.
- **Workers verification**: confirm that `@lostgradient/credentials`, `@lostgradient/mcp/oauth` and `backchannel-mcp` run under workerd. A static scan found no Bun APIs in them, but nothing has run them there yet.
- **Publishing**: add the "Not yet" packages above to the npm library release workflow.

P-COR-129 tracks this work. Readyset doesn't use Bungalow, because there's no daemon. COR-2698, Bungalow on Bun and Node, is general Corvidae portability work, not a Readyset prerequisite.

## Hosting: Cloudflare

Cloudflare was chosen over Railway, Fly.io and AWS for three reasons:

- **Video egress**: walkthrough videos are replayed often, and R2 charges no egress fees.
- **Idle connections**: every live Claude Code session's channel shim holds an event connection open. A Durable Object with hibernating WebSockets keeps those connections open at near-zero cost while idle.
- **Claim fencing**: each Durable Object is a single writer, which is what the claim compare-and-set needs.

The cost is that server code runs on Workers, not Bun. Bun still runs the build and the tests.

Corvidae's Interborough deployment plan avoids Workers-native execution by running Bun in a Cloudflare Container behind a Worker. Readyset doesn't take that route. Porting Velveteen's small Bun surface costs less than an always-on container, and the container would sit beside the Durable Objects without replacing them.

| Concern | Service |
| --- | --- |
| Pages, HTTP API, remote MCP, OAuth issuer | One Worker running the Velveteen application |
| Records: reviews, rounds, artifacts, feedback, rules, tokens, listeners, OAuth grants | D1, one database |
| Claims, listener registry, event fan-out, per-owner timers | One Durable Object per owner, using its own SQLite and alarms |
| Artifacts (screenshots, video, DOM snapshots, crops) | R2 |
| Upload confirmation and quota enforcement | R2 event notifications into a Queue |
| Webhook delivery and optional email | Queues |
| Retention sweep | A Cron Trigger |
| Owner email (optional, off by default) | Cloudflare Email Service |
| Usage metering for dashboards | Workers Analytics Engine |
| Abuse throttling on public endpoints | The Rate Limiting binding |
| Logs and traces | Workers Logs |
| DOM snapshot rendering | A second Worker on a separate registrable domain |

### Details

- **D1 versus Durable Objects**: D1 holds everything a query reads across an owner's data. The per-owner Durable Object holds only live coordination, and records results in D1. One D1 database holds up to 10 GB with serialized writes, which is ample for v1. Splitting databases per tenant waits until a real ceiling shows up. When collaboration arrives, the per-owner object becomes a per-workspace object.
- **Durable Object alarms**: claim expiry and listener lease expiry run on the owner object's alarm, which reschedules itself from a work list stored in the object's SQLite. Each object has only one alarm.
- **Uploads**:
  - Agents get presigned R2 upload URLs. Videos use multipart upload, so an interrupted upload can resume, and bytes never pass through a Worker or an MCP message.
  - R2 presigned URLs can't bound an object's size. So quotas are enforced afterward: an R2 `object-create` event goes to a Queue, and the consumer records the real size. If an upload breaks a quota, the consumer deletes it and marks the artifact rejected. An artifact counts as uploaded only after that confirmation.
- **Retention**: R2 lifecycle rules only know an object's age, not whether it has been superseded. So a daily Cron Trigger deletes superseded and expired versions that D1 has marked. A lifecycle rule still aborts abandoned multipart uploads.
- **Video**: Playwright's WebM recordings are stored in R2 and played with a native `<video>` element. There's no transcoding. Cloudflare Stream would add adaptive bitrate, posters and signed playback, but it bills by minutes stored and delivered, so it waits for a real playback problem. Safari's WebM playback needs a check before launch.
- **Crops and thumbnails**: the client renders each annotated region's crop and thumbnail in the browser when the owner sends a round. The server never processes images, so the Images binding isn't used.
- **Authentication**:
  - GitHub is the upstream identity provider for browser sign-in through `@lostgradient/credentials`.
  - `@lostgradient/mcp/oauth` is the OAuth 2.1 authorization server for MCP clients, backed by D1, and owner consent goes through the same browser sign-in.
  - The Connected apps page lists and revokes MCP grants. The API Keys page manages personal tokens, which are stored as verifiers in D1.
- **Event transport**: channel shims connect to their owner's Durable Object over a hibernating WebSocket, one per live session. Hooks reach the server as MCP tool calls over the harness's existing MCP connection. Backchannel's SSE feed serves clients that can't hold a WebSocket. Webhook deliveries are queued with retries and signed.
- **Sandbox origin**: DOM snapshots render on their own registrable domain, not a subdomain of the application's, so cookies and storage can never be shared with the application. Each snapshot is served under a CSP that blocks scripts, and the application frames it with `sandbox`.

### Considered and not used

- **Agents SDK `createMcpHandler`**: `backchannel-mcp` already serves the catalog over MCP. The SDK's `McpAgent` is deprecated anyway.
- **`@cloudflare/workers-oauth-provider`**: it doesn't connect to the Connected apps page or the browser consent flow.
- **Browser Rendering and Containers**: capture runs on the user's machine, and the server runs no Bun.
- **Turnstile**: every write already sits behind GitHub sign-in or a token.
- **KV**: nothing needs it.
- **Secrets Store**: ordinary Worker secrets are enough.
- **Cloudflare for SaaS**: there are no customer domains in v1.

## Application

- Velveteen hosts the Svelte 5 pages and mounts the Backchannel catalog, the MCP endpoint, the OAuth issuer and browser sign-in as Fetch services under their paths, in one registration.
- The Worker entry wraps the Velveteen application's `fetch`. It also exports the owner Durable Object class, the `scheduled` handler and the `queue` handler.
- Every view sits behind sign-in, so pages load data in the browser through the generated Svelte bindings. Server rendering is used only where it is free.
- Components come from `@lostgradient/cinder`. Anything the design needs that Cinder lacks lands in Cinder first, not as a one-off in Readyset.
- The annotation layer is Readyset's own SVG overlay, built on Cinder controls. It offers arrow, rectangle, ellipse, freehand, text and pin. Geometry is stored in image coordinates, so annotations can be re-anchored and cropped without the server.
- Bun builds everything. There is no Vite.
- The three MCP Apps (round card, feedback triage, rule approval) are self-contained Svelte pages built from Cinder, each with its content digest and declared CSP. They're served as `ui://` resources through `backchannel-mcp`, whose `resources` and `toolMeta` options already serve resources and attach `_meta.ui` to tool listings (`packages/backchannel-mcp/src/operation-tools.ts:79-85`). The owner-decision tools are marked `visibility: ["app"]`. Interborough's panels are the precedent for the build, the CSP and the host theme bridge (`applications/interborough/src/host/panel-mounts.ts`, `applications/interborough/src/lib/mcp-host-context.ts`). Corvidae needs nothing new for this.

## Plugins and the local footprint

The owner decided on 2026-11-25 that Readyset installs only plugins: no standalone CLI and no daemon. The server holds every piece of undelivered work, so nothing has to be queued or kept running on the user's machine.

Each plugin carries a manifest, the review-loop skill, the remote MCP configuration, and hook definitions. The owner decided the same day that the hooks are `mcp_tool` hooks, so the default path needs no runtime on the user's machine:

- **Hooks**: each hook names a Readyset hook tool on the plugin's remote MCP server (in Claude Code, the scoped name `plugin:readyset:<server>`). It passes the session ID and working directory from the hook's input as arguments. The server computes the hook's JSON output, and `@lostgradient/skillset`'s hook schemas validate it there.
- **Optional shims**: `packages/shims` builds the Claude Code channel shim and the Codex app-server shim, each into one dependency-free JavaScript file with the generated protocol client bundled in. The files run under Node 22+ or Bun and are vendored into the plugins, because Codex can't install npm dependencies for a plugin.
- **Hook tools on the server**: one tool per lifecycle event, each with its own argument template, because some fields exist only on some events.
  - The tool returns the hook's output object as its result. Backchannel-mcp already serializes a result as JSON text content (`packages/backchannel-mcp/src/operation-tools.ts:455-482`), which is the only form both hosts read. Neither host reads `structuredContent`.
  - Claude Code sends every templated value as a string, and a missing field as `""`. The hook tools' input schemas accept strings and parse them, so one schema serves both hosts.
  - The tools stay idempotent. Codex re-fires `UserPromptSubmit` on a shim-started turn, and Claude Code's `/clear` issues a new `session_id`, which the server links to the old one through the hashed working directory.
  - `Stop` reads `stop_hook_active` and continues at most once per new round, so it never loops toward Claude Code's cap of eight continuations.
- **Hook definitions stay stable**: Codex records trust per hook hash, so a release that changes `hooks/hooks.json` asks every user to trust the hooks again. Behavior changes ship in the server's hook tools, and the hook file changes only when its events or templates must.
- **Server names differ by host**: Claude Code hooks name the server `plugin:readyset:<server>`, and Codex hooks use the plain key from the plugin's `.mcp.json`.
- **Timeouts and cold starts**: Codex never reconnects a server that failed at launch, and a hook's timeout also covers the wait for a still-connecting server. The `SessionStart` hook gets a generous timeout, and the Worker keeps MCP `initialize` free of storage reads, so a cold start doesn't lose the race.
- **Claude Code**: the channel is a stdio MCP server entry that runs the vendored channel shim with `${CLAUDE_PLUGIN_ROOT}`. The plugin's `SessionStart` hook uses the `clear|compact` matcher, because Claude Code skips `mcp_tool` hooks at launch and shows a failure banner when it does.
- **Codex app-server shim**: a stdio MCP server in the Codex plugin. The daemon starts one per thread, at the thread's first prompt.
  - It exposes one tool, `bind_session`. The `SessionStart` and `UserPromptSubmit` hooks call it, and it takes the thread ID from `_meta.threadId`.
  - It opens its WebSocket to the owner's Durable Object only once it's bound, because the ChatGPT desktop app launches plugin servers briefly with no thread.
  - It exits on stdin EOF, when the daemon unloads the thread, and on SIGTERM, when the thread is archived.
  - The shim needs a way to tell whether a client is attached before it starts a turn, so a turn doesn't run unseen after the user quits. The daemon's `thread/loaded/list` doesn't report clients, so finding that signal is the first implementation task.
- **Codex**:
  - Hooks work only in manually installed desktop plugins, each one needs the user's explicit trust, and a plugin with hooks can't be listed in the public directory.
  - Codex reads `.claude-plugin/marketplace.json` too, so one marketplace lists both plugins.
- **Version skew**: each hook and shim sends its protocol version on every request, and the server refuses an unsupported one with a message telling the user to update the plugin.

Capture is driven from the harness. The agent uses its own browser tooling, and gets the serializer script, the capture schema and the presigned upload URLs from MCP. The optional `packages/capture` helper is published to npm and run with `npx` or `bunx` when a video walkthrough or a CI run needs it. It uses `playwright-core` against the browser the user has installed, and downloads no browsers.

## Testing

- **Worker code**: tests use Miniflare's programmatic API (`new Miniflare(...)`, `dispatchFetch`, Durable Object storage access) driven from `bun test`. That combination isn't documented as supported, so the first task proves it with one Durable Object round trip. If it fails, the fallback is Cloudflare's Vitest integration, confined to the application workspace.
- **Everything else**: the protocol, DOM snapshot, shims, capture and plugin workspaces test with `bun test`. The built shim files are also run under Node 22 in CI, because users run them there.
- **Host contract suite**: the November 25 spikes found that Claude Code's documentation is wrong about plain-text hook output, and Codex's app-server and daemon are marked experimental. The spike harnesses therefore become a host contract suite: real Claude Code and Codex binaries, pinned by version, driving the installed plugins against a local Readyset. It asserts each verified behavior the delivery design relies on:
  - hook firing per event, and the output shapes each host reads;
  - template fields and types;
  - `Stop` continuation;
  - failure when the server is down;
  - Codex plugin server lifetime and `_meta.threadId` binding;
  - `turn/start` and `thread/inject_items` over the daemon socket.

  It runs locally on demand and whenever either host ships a new version, and the plugins declare the host versions it last passed on.
