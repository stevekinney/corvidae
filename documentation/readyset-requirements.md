# Readyset requirements

Readyset is a hosted service where coding agents submit visual work for human review, and humans send structured feedback back to them. Over time, the feedback is distilled into design rules that future agent sessions receive up front.

This document covers requirements only. It makes no technology choices.

## Guiding principle: controls, not intelligence

All agent logic lives in the user's harness. The Readyset server is a set of controls that the user's agent drives: storage, state machines, authorization, deterministic queries, and event delivery. The server never calls a model, never interprets feedback, and never decides on an agent's behalf. Anything that needs judgment is the agent's job, such as these three:

- Classifying a feedback item.
- Deciding whether a review is relevant to the current work.
- Proposing a design rule.

The server stores the result, and records which client and session produced it.

As a consequence, the server's behavior is fully specified by its controls. Every rule about state comes with an explicit server-side check. For example:

- A claim is exclusive.
- Draft feedback is invisible to agents.
- A rule is served to agents only after the owner accepts it.

What the agent does with the controls is up to the harness, plus the skills and instructions Readyset ships for it.

## The loop

Two loops run at once:

- **Review loop**: an agent submits a round of artifacts. The owner annotates them and sends the round back. An agent receives the round, applies the feedback, and submits the next round. This repeats until the owner accepts the work.
- **Learning loop**: feedback items accumulate per repository. An agent, asked by the owner or prompted by the shipped skill, reads the feedback history and proposes design rules backed by recurring feedback. The owner approves them, and agents working in that repository receive them.

## Concepts

- **Owner**: the GitHub-authenticated user who owns reviews. In v1, the owner is the only human who sees or comments on a review.
- **Review**: one body of work under review, tied to a repository and the agent context that produced it. It holds an ordered list of rounds.
- **Round**: one submission from an agent, plus the feedback the owner sends back on it. Round numbers increase monotonically.
- **Artifact**: a screenshot, video walkthrough, or DOM snapshot. Each artifact has a stable **artifact key** (for example `checkout/mobile`) chosen by the agent, and one or more **versions**, one per round in which it was submitted.
- **Feedback item**: one piece of feedback anchored to an artifact version. It might be a drawn annotation, a DOM element comment, a video timestamp comment, or a general comment on the review.
- **Agent context**: the metadata an agent supplies so that it, or another agent, can judge whether a review belongs to its current work (see Routing).
- **Listener**: a live agent session registered to receive Readyset events, through a Claude Code channel, a Codex integration, or a webhook.
- **Claim**: an agent session's exclusive declaration that it is applying a round's feedback.
- **Design rule**: an approved, repository-scoped statement of design intent, with citations to the feedback items that support it.
- **Style guide**: the rendered, reviewable collection of a repository's approved rules.

## Accounts and access

- Users sign in with GitHub OAuth. The identity model must allow adding other providers later without changing how records are owned.
- v1 is single-user per review. Every record still carries an owner and an author, so collaborators can be added later without migrating data.
- Agents authenticate in one of two ways:
  - Through the remote MCP server's OAuth flow, approved once in the browser.
  - The plugin hooks call MCP tools, so they use the same MCP authorization and need no credential of their own.
  - Through a device authorization flow, run by the Claude Code channel shim the first time it runs. The shim prints a link and a short code, the owner approves it in the browser, and the shim stores a scoped token in the OS credential store. The shim can't use the harness's MCP OAuth token, because the harness never exposes it.
  - With scoped personal API tokens, used by the optional capture helper, CI, and headless runs where no one can approve a device code.
- Each connected client is listed by name, harness, and last use, and can be revoked individually.
- Tokens are scoped at minimum to read reviews, submit rounds, read rules, and receive events. Repository-restricted tokens are desirable.

## Setup

Setup is per person and per machine. A repository needs no configuration, because the server identifies it from Git: its remotes and root commit.

- **Account**: the owner signs in with GitHub.
- **Plugin**: the owner installs the Readyset plugin in each harness they use. In Codex, the plugin is installed manually and each hook is trusted once, because Codex runs plugin hooks only under those conditions.
- **Authorization**: one browser approval, the remote MCP server's OAuth sign-in, which the harness triggers. The hooks ride on it. Turning on the optional live channel adds a second approval, the channel shim's device code.
- **Live delivery in Claude Code (optional)**: while channels are a research preview, a session reacts live only when it's started with the channel enabled (`--channels`), the plugin is allowed, and the organization's `channelsEnabled` is on. The channel also needs Node or Bun. Without any of that, the hooks deliver at the next turn, with no further setup. The skill tells the owner which path is active and how to turn on the live one.
- **Capture prerequisites**: the agent needs a browser tool it can drive (any browser MCP or built-in browser) and a running application to capture. Video and CI use the optional capture helper, which drives a browser that's already installed.
- **Runtime**: none for the default path. Only the optional Claude Code channel shim needs Node or Bun on the PATH, because a channel has to be a local subprocess and neither harness exposes a runtime of its own. Claude Code's native installer is a single compiled binary, and Codex's standalone install is a Rust binary. When the channel can't start, the session falls back to hooks.
- **Optional settings**: everything else has a working default and lives in the web interface. That covers notification preferences, repository-restricted tokens, session locks, webhook targets, and turning MCP Apps on or off.

## Reviews list

- After sign-in, the owner sees their reviews, newest activity first.
- Each row shows:
  - Title, repository, branch, and harness.
  - Current round and review state.
  - The count of open feedback items.
  - Whether a new round is waiting for the owner.
  - Whether a live listener is attached.
- The list can be filtered by repository, branch, and state, and searched by title.
- The list has an empty state for a new account that explains how to connect an agent.

## Review states

A review moves through these states:

- **Draft**: created by an agent, but its first round is not yet complete. Uploads may still be in progress.
- **Awaiting review**: a round has been submitted and the owner hasn't sent feedback yet.
- **Changes requested**: the owner has sent the round's feedback, and no agent has claimed it.
- **In progress**: an agent holds a claim on the latest feedback.
- **Accepted**: the owner has marked the work done. No further rounds are expected.
- **Closed**: abandoned, without acceptance.

The server enforces these transitions and rejects any transition not listed here.

An empty review (one with no artifacts) is a valid state, and the interface renders it with guidance. An agent can submit a round that contains only general comments or context.

## Artifacts

### Screenshots

- Each screenshot carries its artifact key and an optional label. It also carries capture metadata: the URL or route, the viewport size, the device pixel ratio, the color scheme, and a free-text state description (for example "cart with three items, coupon applied").
- The annotation tools are arrow, rectangle, ellipse, freehand, text label, and numbered pin. Each drawn annotation becomes, or attaches to, a feedback item with text.
- The owner can compare two versions of the same artifact key side by side, and also as an overlay or slider.

### Video walkthroughs

- One video per round is the norm. More than one is allowed.
- The owner can play a video, scrub through it, and leave comments pinned to a timestamp.
- An agent may attach chapter markers (timestamp plus label) for orientation.
- Drawing on video frames is out of scope for v1.

### DOM snapshots

- A DOM snapshot is a static, script-free serialization of a component or a full page, with its styles and assets inlined. It renders in a sandboxed frame.
- The owner can hover and click elements to select them, and see each element's selector, its box, and its key computed styles.
- A comment on an element records:
  - A stable selector, plus fallbacks: a test ID, the role and accessible name, and a structural path.
  - The element's text excerpt and bounding box.
  - The component name and source file location, when the capture supplied them.
- The owner can re-render a snapshot at a different viewport width only if the capture included responsive styles. Otherwise it renders at its captured width.
- Scripts in submitted snapshots never execute.

## Feedback

- Comments are drafts until the owner submits the round ("Send to agent"). The server never returns draft feedback to agents.
- The owner can also write a round-level summary comment.
- Each feedback item has:
  - An anchor: an artifact version plus a region, an element, or a timestamp, or else the review as a whole.
  - Text.
  - A category: spacing, color, typography, copy, layout, behavior, accessibility, or other.
  - A severity: must fix or suggestion.
  - A status.
  - The round it was opened in, and the round in which it was addressed.
- Classification is done by the agent, not the server. When an agent reads a round, the shipped skill instructs it to set the category and severity on each unclassified item.
- Each classification records whether an agent or the owner set it. An owner's classification always wins and is never overwritten by an agent.
- The owner can set or correct a category or severity in one action. Corrections are kept as history, so an agent proposing rules can see them.
- A feedback item moves through these statuses:
  - **Open**: sent to the agent.
  - **Addressed**: the agent says it handled the item, with a required note and optionally a pointer to the new artifact version.
  - **Won't fix**: the agent declined, with a required reason.
  - **Accepted**: the owner confirmed the fix.
  - **Reopened**: the owner rejected the fix. The item returns to the agent in the next round.
- The owner can mark the whole review accepted. Doing so leaves any unresolved items visible, with an explicit prompt asking what to do with them.
- Accepting a review emits an event and nothing else. Readyset makes no outward change of its own, such as a pull request comment, a status check, or a merge. The agent or a webhook consumer decides what acceptance means downstream.

## Rounds and carry-forward

- Submitting round N+1 includes, for each artifact key, one of three choices:
  - A new version.
  - "Unchanged" (carry the previous version forward).
  - "Removed".
- Artifacts the agent omits entirely default to unchanged, and the interface labels them as such.
- Open and addressed items anchored to a superseded version stay attached to that version. The interface shows them next to the new version so the owner can verify the fix.
- When a new version arrives, DOM element anchors are re-resolved against it by exact selector match, using the fallback selectors in order. This is a deterministic lookup, not a judgment. When no selector resolves, the item is flagged "anchor lost" rather than moved. The agent may re-anchor it explicitly when it submits.
- For each round, the interface shows what changed: new, updated, unchanged, and removed artifacts, along with the agent's per-item responses.

## Routing and agent context

The question "Is this review related to what I'm working on?" is answered by the agent. The server's job is to store enough context and expose deterministic queries so the agent can answer it well.

Every submission records the following agent context:

- Repository identity:
  - Normalized remote URLs.
  - A remote-independent fingerprint, so repositories without remotes still match. The repository's root commit is one candidate.
- Branch name, head commit, base branch, and merge base.
- Whether the tree was dirty, and the list of files changed relative to the base.
- Worktree path and a host identifier. These are hashed or otherwise privacy-preserving, and are used only to tell apart concurrent sessions on one machine.
- Harness name and version, and the session ID, plus a parent or thread ID when the harness has one.
- Optional task references: an issue ID or URL, and a pull request URL.
- The agent's own summary of what it built and why, and what it wants reviewed.
- Per artifact: route or URL, viewport, state description, and, where known, component names and source files.

Queries and claims work as follows:

- **Exact filters**: the server answers exact-match queries over stored context. Filters include repository identity, branch, session ID, task reference, review state, and "has unclaimed feedback".
- **Candidate facts**: for each candidate, the server returns the raw facts: the stored context, the round, and the open item count. An agent can then compare commits reachable from its own head and overlapping changed files, locally, and decide.
- **Claiming**: only a claim lets an agent act on a round's feedback. Claiming is a compare-and-set on the round. A claim is exclusive and records the claiming session's context.
- **Claim expiry**: a claim expires after a fixed inactivity window, and the claiming session can renew it. The owner can release a claim from the interface.
- **Orphaned feedback**: by default, any authenticated agent session for the same owner can claim a round. Whether a session should claim it is the agent's decision.
- **Session lock**: the owner can lock a single review so that only its originating session may claim it, for example while parallel branches are in flight. The server enforces the lock. The owner can lift it, which is how work moves on when that session is gone.

## Harness integration and delivery

Delivery has one source of truth, and several ways to tell a session to look at it:

- **Source of truth**: pull. Every agent can always list reviews, read a round, claim, respond, and submit through the remote MCP server or the HTTP API.
- **Event notifications**: these only tell a session that something happened. An event carries identifiers and routing facts (review ID, round, repository, branch, originating session ID, and event type), never feedback content.

Events are emitted when:

- The owner sends a round.
- The owner releases a claim.
- The owner accepts or closes a review.
- The owner accepts, edits, or rejects a rule proposal.

### Local footprint: plugins only

Readyset installs nothing on the user's machine except a plugin for each harness. There is no standalone CLI and no background process.

The default path runs no local code at all:

- **MCP tool hooks**, for Claude Code and Codex. Each plugin hook is an `mcp_tool` hook: the harness calls a Readyset tool on the already-connected remote MCP server, with arguments filled in from the hook's input, and treats the tool's result as the hook's output. The hooks use the harness's existing MCP authorization, so they need no credential, no script and no runtime. Readyset's tool returns the hook's JSON output, computed on the server.
- **Matching without Git**: a hook can pass only what its input carries, such as the session ID and working directory, not the repository or branch. The server matches pending work by session ID and by the hashed worktree path recorded on each submission. Feedback for a session that's gone, picked up from a new worktree, goes through the agent instead. The skill has the agent register its session's repository and branch with one MCP call when it starts review-related work, and from then on the hooks match on that.

Optional local pieces, each of which needs Node or Bun:

- **Channel shim**, Claude Code only. Claude Code requires a channel to be a local stdio subprocess, so this is a small, dependency-free script vendored in the plugin. It signs in with its own device code, opens a WebSocket straight to the owner's Durable Object for as long as the session lives, and emits each event as a channel notification. Hibernating WebSockets keep an idle session's connection close to free.
- **Codex app-server shim**: the same kind of script, used only by the app-server path in the Codex section below.

A shim runs only while its session runs, talks to Readyset over an outbound WebSocket, so it needs no inbound port, and contains no agent logic.

The server is the only store of undelivered work, so a machine that was asleep or offline loses nothing. A round with unclaimed feedback is a query, not a queued message.

When a channel shim connects, it registers a listener with its harness, its session ID, its repository, and its branch. The registration lasts while the connection is open, so the interface can show which sessions are listening. A session that has only hooks shows as "picks up on next turn", once it has called a Readyset tool.

### Claude Code

- **Distribution**: Readyset ships a Claude Code plugin that bundles three things:
  - The remote MCP server configuration.
  - The `mcp_tool` hook definitions, and the optional channel shim, declared as a channel (`claude/channel` capability).
  - A skill that teaches the review loop.
- **Primary path, a live channel**: the channel shim emits each event as a channel notification. The event's routing facts become tag attributes, so the agent can decide whether the event concerns its work before it pulls anything.
- **One-way channel**: replies go through the ordinary MCP tools, so the channel needs no reply tool. The channel shim never declares permission relay. Readyset never approves tool use in the user's session.
- **Fallback when channels don't register**: channels are a research preview. They don't register when the plugin isn't on the allowlist or the organization's `allowedChannelPlugins`, when `channelsEnabled` is off, when Node or Bun is missing, or when the session runs non-interactively (`-p` or the Agent SDK). In those cases the plugin's `mcp_tool` hooks ask the server for pending work instead:
  - Claude Code skips `mcp_tool` hooks on the `SessionStart` that launches or resumes a session, and shows a "hook failed" banner when it does. The plugin's `SessionStart` hook therefore uses the `clear|compact` matcher. It runs after `/clear` and `/compact`, and re-injects pending feedback and the accepted rules. Pending feedback at launch arrives with the first prompt instead.
  - At `UserPromptSubmit`, the hook injects pending feedback for the session, and anything new since the last turn.
  - Verified on Claude Code 2.1.331 against a local streamable-HTTP MCP server, in `-p` and the interactive interface:
    - The hook names the server `plugin:readyset:<server>`. The bare key fails as "not connected".
    - The output must be a JSON object in the tool result's text. Plain text, `structuredContent` alone and `isError: true` deliver nothing.
    - `Stop` with `decision: "block"` continues the turn, up to eight continuations, and `stop_hook_active` reports it.
    - Templates substitute every field the docs list. A field the event lacks becomes `""`, and every value arrives as a string, so the hook tool parses `"true"` and `"false"`.
    - A server that's down at launch or refuses authorization makes every hook fail visibly, with no automatic reconnect. `/mcp` reconnects it, and `/reload-plugins` doesn't.
  - At `Stop`, it can continue the turn when the session has an active claim and new feedback has arrived.
- **Last resort**: the skill tells the agent to check Readyset with the MCP tools at the start of review-related work.
- **Tracking the path**: the interface shows which delivery path each listener is using (channel, hooks, or pull only), so the owner knows whether a session will react on its own.

### Codex

- **Distribution**: Readyset ships a Codex plugin that bundles three things:
  - The remote MCP server configuration.
  - The `mcp_tool` hook definitions. Codex runs plugin hooks only from manually installed desktop plugins, after the user trusts each one.
  - A skill.
- **Live path, through the local app-server daemon** (verified on `codex-cli` 0.171.0, 2026-11-25): a plain interactive `codex` session attaches to the managed app-server daemon on its own, with no `--remote`. Any client on the daemon's unix socket (`~/.codex/app-server-control/app-server-control.sock`, WebSocket-framed JSON-RPC, no token or pairing) can address any loaded thread. The thread ID equals the hook input's `session_id`. With Node or Bun, the app-server shim holds the WebSocket to the owner's Durable Object and acts on each event:
  - `turn/start` starts a turn on an idle thread, and steers the running turn on a busy one.
  - `thread/inject_items` adds an informational event as context without starting a turn. The model sees it on the next prompt, and the interface shows nothing.
  - A thread that isn't loaded returns "thread not found" until `thread/resume` (with `excludeTurns: true`) loads it.
  - `codex exec` runs its own embedded server, so the daemon can't see or drive its threads. Those sessions use hooks.
  - `codex queue --thread <id> --message <text>` does the same job without protocol code, but it's a local queue drained by the attached client: a freshly resumed session doesn't drain it until a turn completes, and a message queued during `codex exec` was lost. Readyset doesn't use it.
  - The shim is the plugin's stdio MCP server (verified end to end on 2026-11-25: an event made the shim start a turn on its own thread, and the interactive interface showed it live).
    - The daemon starts one server process per thread, lazily, at the thread's first prompt. `codex exec` starts its own, which exits with it.
    - Codex passes no thread ID in the environment, so `mcp_tool` hooks on `SessionStart` and `UserPromptSubmit` call an idempotent `bind_session` tool. Every call carries the thread ID in `_meta.threadId`.
    - The shim opens its WebSocket only once it's bound. The ChatGPT desktop app's own app-server can launch the plugin's server briefly with no thread.
    - It exits on stdin EOF, when the daemon unloads an idle thread with no client after about a minute, and on SIGTERM, when the thread is archived. It outlives the interface quitting until that unload. A turn started meanwhile still runs in the daemon, so the shim doesn't start turns on a thread with no attached client.
    - No sandbox denial occurred under full access or `workspace-write`. Read-only and network-restricted profiles are untested.
- **Default path, using `mcp_tool` hooks** (verified on `codex-cli` 0.171.0 against a local streamable-HTTP MCP server, in both `codex exec` and the interactive interface):
  - `SessionStart` injects pending feedback and the accepted rules. The interactive interface fires it with the first prompt, not at launch.
  - `UserPromptSubmit` injects pending feedback and anything new.
  - `Stop` continues the turn with new feedback when the session holds an active claim. `decision: "block"` continues it, and `stop_hook_active` is true on the next call, so the server can avoid a loop.
  - The hook's output must be a JSON object in the tool result's text content. Codex ignores `structuredContent`, and `Stop` rejects plain text.
  - An argument template may use only fields the event carries. An unresolved placeholder fails the hook, and the tool is never called. `session_id`, `cwd`, `transcript_path`, `hook_event_name`, `model` and `permission_mode` are on every event; `turn_id` is missing on `SessionStart`, and `prompt` exists only on `UserPromptSubmit`. The plugin writes one template per event.
  - Plugin hooks live in `hooks/hooks.json`, referenced from the manifest, and name the plugin's server by its plain key in the plugin's `.mcp.json`. Trust is recorded per hook hash. Untrusted hooks are skipped silently in `codex exec`.
  - Codex never reconnects an MCP server that failed at launch, so every later hook in that session fails. The hook timeout also covers the wait for a server that's still connecting, so `SessionStart` gets a generous timeout.
  - Hooks can't wake an idle session. The interface shows such listeners as "picks up on next turn".
- **Pending upstream**: Codex has open proposals to route MCP notifications into a live session ([openai/codex#15299](https://github.com/openai/codex/issues/15299), [openai/codex#17543](https://github.com/openai/codex/issues/17543)). If one ships, the plugin adopts it as the primary path, and the hook fallback stays as it is.

### Other harnesses and automation

- **Webhooks**: the owner can register webhook targets per repository or per review, for CI and custom orchestration. A webhook delivers the same identifier-only event payload, signed and retried.
- **Pull only**: any MCP-capable harness without channel or hook support still works in pull-only mode.

### Delivery fallbacks

Every session lands on the best path its environment supports, and each path below works when the ones above it are off. Nothing in a lower path depends on a higher one, so a session never ends up with no delivery at all.

| Path | Harness | Requires | Delivers | Off when |
| --- | --- | --- | --- | --- |
| Live channel | Claude Code | Node or Bun, `--channels`, plugin allowed, interactive session, MCP signed in, channel device code approved | Wakes an idle session as soon as the round is sent | Any requirement is missing |
| Live app-server | Codex | Node or Bun, the managed daemon running, an interactive session on the daemon, MCP signed in, the shim's device code approved | Wakes an idle session, steers a busy one, adds informational context without a turn | Any requirement is missing, or the session is `codex exec` |
| `mcp_tool` hooks | Both | MCP signed in and connected at launch; in Codex, each hook trusted | Pending feedback on the next prompt, a `Stop` continuation while a claim is active, rules after compaction | MCP not signed in or failed at launch, or hooks untrusted or disabled |
| Skill pull | Any MCP harness | MCP signed in | The agent checks Readyset when it starts review-related work | MCP not signed in |
| Webhook | Any automation | A webhook target | The identifier-only event, for CI and custom orchestration | No target registered |
| Owner nudge | None | An account, and email turned on (it's off by default) | The reviews list flags a sent round nobody has claimed, and, if the owner turned it on, an email after a threshold | Email: until the owner turns it on |

Each failure degrades visibly:

- **Each listener's path**: the interface shows which path every session is on (live, next prompt, pull only), and says when a round's repository has no listening session at all.
- **Live path is off**: the plugin's first hook output tells the agent which live-path requirement is missing, so it can tell the user once, without retrying on every prompt.
- **MCP isn't signed in**: hooks can't start OAuth. Codex fails them quietly, and Claude Code shows a failure banner on each prompt. The skill's first step is a cheap MCP call, and when that fails the agent asks the user to sign in through `/mcp`.
- **MCP server unreachable at launch**: neither harness reconnects on its own. In Claude Code, `/mcp` reconnects it, and in Codex only a new session does. Pending work waits on the server and arrives in the next session or the next successful hook.
- **Shim connection drops**: the channel and app-server shims reconnect with backoff. Hooks cover the gap, and nothing is lost, because a pending round is a query, not a queued message.
- **Unsupported protocol version**: the server refuses it with a message telling the user to update the plugin. The refusal is the hook's output, so the agent sees it.
- **Upstream changes**: if Claude Code exposes a runtime to plugins, or Codex ships MCP notification delivery ([openai/codex#15299](https://github.com/openai/codex/issues/15299)), a new top row replaces a shim, and the rows below it stay as they are.

### Feedback payload

When an agent reads a round, the server returns each item as structured data, with no prose generated by the server:

- Anchors, selectors and fallbacks, and source hints.
- Category and severity, with their provenance.
- Crops of annotated regions, rendered deterministically from the stored annotation geometry.
- Status history.
- Any accepted rules the item cites.

## Capture

Agents capture with the browser tooling their harness already has, such as Playwright MCP, Claude in Chrome, or a Playwright script the agent writes. Readyset supplies the pieces that keep artifacts consistent:

- **DOM serializer**: an MCP capability returns a versioned script that the agent evaluates in the page. It returns a DOM snapshot in Readyset's format, including:
  - selectors and their fallbacks;
  - computed styles;
  - inlined assets;
  - component and source-file hints, when the application exposes development-mode metadata.
- **Capture schema**: the metadata each artifact carries, as listed under Artifacts, published as a JSON Schema the agent fills in.
- **Upload targets**: presigned R2 URLs from "get the upload targets for a round". The agent uploads bytes with `curl` or its own HTTP tooling. Large binaries never travel through MCP messages. Videos use multipart upload, so an interrupted upload can resume.

The agent decides what to capture, at which viewports, and with which keys.

Readyset also publishes an optional capture helper, run on demand with `npx` or `bunx`, never installed as a service. It drives Playwright against the user's installed browser, and collects repository, branch and commit context itself. It exists for two cases where an agent's own tooling falls short:

- **Recorded video walkthroughs**, which need a recording browser context.
- **CI**, where no interactive harness is present.

The helper is mechanical, and it uses the same serializer, schema and upload targets as everything else.

## Design rules and style guide

- Rules are scoped to a repository.
- Rule proposals are written by an agent, never by the server. The server provides the controls the agent needs:
  - Queries over a repository's feedback history, filtered by category, severity, status, owner corrections, and date.
  - A create-proposal control that requires citations to feedback items.
- The shipped skill tells the agent when to consider proposing a rule, for example after a round in which a category recurs.
- The owner can accept, edit, merge, or reject a proposal in the interface.
- Rejected proposals are stored with their citations and their rejection. When an agent queries proposals, the server includes the rejected ones, so the agent can avoid re-proposing them.
- The server serves only accepted rules to agents. Each rule has a stable ID, so feedback and agent responses can cite "rule R-12".
- Rules can be retired. The style guide keeps a change history.
- Readyset is the single source of truth for rules. Agents fetch a repository's accepted rules through MCP, and the plugin's hooks inject a compact form of them on the first prompt and after compaction.
- Rules can be exported as Markdown suitable for an instruction file. The rules page offers exactly two exports, Copy as Markdown and Download (a Markdown file); there is no JSON export or shareable link. An agent writes the export into the repository when the owner asks. Readyset never reads an export back, and edits to the file don't flow into Readyset.
- The style guide page renders accepted rules grouped by category, with an example drawn from the cited feedback.

## Remote MCP surface

The MCP server exposes capabilities (named here as capabilities, not final tool names):

- Query reviews by exact filters, and return candidate facts.
- Create a review.
- Get the DOM serializer script and the capture schema.
- Get the upload targets for a round.
- Submit a round.
- Read a round's feedback.
- Claim, renew, and release a round.
- Classify feedback items.
- Respond to feedback items.
- Query feedback history.
- Create rule proposals and list proposals.
- Get the accepted rules for a repository.
- Register a session's repository and branch, and register a listener.
- Hook tools, one per lifecycle event, called by the plugins' `mcp_tool` hooks. Each takes the hook's session ID and working directory and returns the hook's JSON output: pending feedback, new items, a `Stop` continuation, or nothing.

Every capability is also available through a plain HTTP API, for the shims, the capture helper, and clients that don't support MCP. The MCP server exposes tools, data and MCP App resources only. It doesn't sample or call models through the client.

### MCP Apps

Hosts that render MCP Apps get small in-conversation interfaces. As of late 2026 that means Claude, Claude Desktop, VS Code with GitHub Copilot, and Goose. Claude Code in the terminal and Codex render none. An App is progressive enhancement, like channels: every tool still returns complete structured content, an App adds an interface only where the host can show it, and the web app stays the full surface.

v1 ships three Apps, each a `ui://` resource linked from one tool:

- **Round card**, opened by "submit a round". It shows:
  - the round number and artifact thumbnails;
  - what changed (new, updated, unchanged, removed);
  - the open item count;
  - a link to the round in the web app.
- **Feedback triage**, opened by "read a round's feedback". It shows each item with its annotated crop, category, severity, and the agent's response. The owner can accept or reopen each addressed item inline.
- **Rule approval**, opened by "create rule proposals". It shows each proposal with its cited feedback thumbnails. The owner can accept, edit, merge or reject it inline.

How the Apps behave:

- An App calls the same operations as every other client, through the host bridge, over the session's existing MCP authorization. There's no separate sign-in.
- An App can never send draft feedback or bypass a server check.
- An App's tool calls share the MCP authorization the agent uses, so the server can't tell an App from the model. Owner decisions made through an App are therefore exposed only as App-only tools, marked `visibility: ["app"]` so compliant hosts hide them from the model. These decisions are accepting or reopening an item, and accepting, editing or rejecting a rule. Each decision records that it came through an App, and in which client. The owner can turn App decisions off, so that acceptance happens only in the web app.
- Each App is a self-contained page built from Cinder, served with its content digest and a declared CSP. That CSP lists only Readyset's API and artifact-media origins.
- An App adopts the host's theme tokens where the host provides them.
- Annotating screenshots and DOM snapshots inside the conversation is out of scope for v1. It's planned next, as an in-chat reviewer.

## Notifications to the owner

- The owner is notified when an agent submits a round, when every item is marked addressed, and when a rule is proposed.
- At minimum, the reviews list shows unread rounds and pending proposals. Email is optional and off by default.

## Non-functional requirements

- Artifacts may contain secrets or unreleased work. They are private to the owner, served only through authenticated, expiring access, and never indexed.
- Submitted DOM snapshots are treated as untrusted content and rendered in isolation from the application's origin.
- Text that agents submit is treated as data. This includes summaries, notes, and rule proposals, and it is never executed or rendered as active content.
- Event payloads carry no feedback text. A leaked or misrouted event reveals only identifiers and routing facts.
- Uploads must cover realistic sizes: multi-minute screen recordings and full-page DOM snapshots with inlined assets.
- Every agent action (create, submit, claim, classify, respond, propose) is recorded with the client and session that performed it.
- The owner can delete a review, and its artifacts are deleted with it.

## Out of scope for v1

- Collaborators, organizations, and share links.
- Drawing on video frames.
- Interactive, script-executing DOM replays.
- Readyset launching agent sessions itself.
- Any model calls or agent reasoning on the server.
- Channel permission relay.
- Annotation inside an MCP App: drawing on screenshots and commenting on DOM snapshots in the conversation.
- Login providers other than GitHub.

## Risks and dependencies

- **App-only tools depend on the host**: the server can't verify that an App, not the model, made an owner decision. A host that ignores `visibility: ["app"]` would let an agent accept its own fixes. Mitigations:
  - provenance on every App decision;
  - the owner setting that turns App decisions off;
  - a per-host allowlist of clients whose App decisions are honored.

- **Distribution**: Readyset publishes its own marketplace, one `.claude-plugin/marketplace.json` that both hosts read. A Codex plugin with hooks can't be listed in Codex's public directory, so Codex users install it manually and trust its hooks once. Readyset applies for Anthropic's channel allowlist when the channel ships.
- **MCP sign-in from the command-line hosts**: Corvidae's issuer has been proven against hosted Claude and ChatGPT, including their registration methods and callbacks. It hasn't been tried with Claude Code's or Codex's own MCP OAuth clients, which use loopback callbacks. Every delivery path depends on that sign-in, so the host contract suite covers it first.
- **Host contract drift**: the delivery design rests on behavior verified on specific host versions. Some of it is undocumented, or contradicts the documentation. The host contract suite reruns those checks on every new host version, and a failure there blocks the plugin release that would depend on it.
- **Claude Code channels allowlist**: channels are a research preview. A custom channel plugin registers only if it is on Anthropic's allowlist or the organization's `allowedChannelPlugins`, or if the user starts the session with the development-channels flag. Until Readyset is allowlisted, most users get the hook fallback. The fallback has to be good enough to stand on its own.
- **Codex app-server driving**: verified on `codex-cli` 0.171.0, but the app-server protocol and the daemon are marked experimental and may change. The shim's network access under read-only or network-restricted sandbox profiles is untested.
- **Session identity**: the hooks need a reliable session ID in their input, to scope pending-work queries. Both harnesses' `mcp_tool` templates read `session_id` and `cwd` on every event (verified). They differ on a missing field: Codex fails the hook, and Claude Code sends `""`. Claude Code gives `/clear` a new `session_id`, so the server ties the new ID to the old one through the hashed working directory. Where a channel subprocess can't see the session ID, the agent registers the session through an MCP call.
- **`mcp_tool` hooks**: the default delivery path rests on a recent hook type. It's verified in both harnesses, from plugin hooks, on `UserPromptSubmit` and `Stop`, and on `SessionStart` with the limits above. Neither harness starts an OAuth flow for a hook, so a session that hasn't signed in to the MCP server gets nothing from hooks until it does. In Claude Code, those failures show as a banner on every prompt, so the skill has to make signing in the obvious first step.
- **The working directory leaves the machine**: an `mcp_tool` hook can't hash anything locally, so the server receives the raw working directory, hashes it on arrival, and never stores it.
- **A JavaScript runtime for the optional pieces**: the channel shim and the Codex app-server shim need Node or Bun. Without one, those paths stay off, and hooks deliver instead.

## Retention and limits

- Artifact versions that an open review still uses are kept until the owner deletes them.
- Superseded versions, and the artifacts of accepted or closed reviews, expire after a configurable window. The default is 90 days.
- The interface shows when each expiring artifact will be removed.
- Feedback text, anchors, status history, and rule citations are kept permanently, with a small thumbnail of each anchored region. Pruning artifacts therefore never breaks the evidence behind a rule.
- v1 has no payments.
- The server enforces per-account quotas on total storage, the number of open reviews, and video length and size. When a submission would exceed a quota, the server rejects it with a specific error and doesn't accept it partially.
- Quotas are configuration, so paid plans can be layered on later without changing server behavior.
