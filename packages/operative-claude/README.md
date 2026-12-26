# @lostgradient/operative-claude

A supervised Claude Agent turn as an Operative `ExternalRunner`. It runs on an API key the host authorized, in one directory the host names, with file tools only, and a person approves every change. In any case not listed here it sends no prompt, allows no tool and has no other credential to fall back to.

```ts
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createClaudeConnectionBinding, createClaudeRunner } from '@lostgradient/operative-claude';

const binding = createClaudeConnectionBinding({
  admission,
  connection,
  request,
  account,
  readEpoch,
});
const runner = createClaudeRunner({
  binding,
  query,
  model,
  directory: '/work/project',
  stateDirectory: '/var/lib/host/claude',
  tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
});
```

## The host's code

- The host installs `@anthropic-ai/claude-agent-sdk` and passes `query` in. This package declares no dependency on it, so this repository installs and redistributes no binary.
- The host owns the connection records, the admission, the failure recorder, the authorization epoch and the approval gate.
- The turn's saved state is `{ sessionId, connectionId, account }`, carried by Operative's runner state. A later turn resumes it with the same connection and account; the transcripts stay in the state directory.
- Each turn is one query. There is no reattaching to a live turn, and a detached turn is stopped.

## Versions and dates

Checked against `@anthropic-ai/claude-agent-sdk` 0.3.358, which starts Claude Code 2.1.358, on 2026-12-26. `bun run live-check <path to the installed SDK>` repeats the check on a disposable machine with no account. On that date the real binary, given these options and a well-formed invalid key, answered initialization before any prompt with `apiKeySource: 'ANTHROPIC_API_KEY'` and `apiProvider: 'firstParty'`, and loaded no planted user or project settings, skills, commands, plugins or MCP servers, and no `CLAUDE.md` or `AGENTS.md`. The same run with user and project settings turned on loaded the planted settings, skills, commands, user plugin, MCP servers and `CLAUDE.md`.

The binary loads its own bundled plugins (`cc-plugin-agents-md`, `cc-plugin-telemetry`, `cc-plugin-privacy`, `cc-plugin-plugin-authoring`, `cc-plugin-flag-gate`, `cc-plugin-flag`, `cc-plugin-verbs`), commands and agent definitions whatever the options say. No tool that starts an agent or a skill is granted.

## Message text

The runtime reads a prompt for more than words: `@path` attaches that file and sends it to the provider, and `/name` runs a command, which may run shell commands, with no tool call, hook or approval. The runner therefore sends every message with `client_composed: true`, which delivers the text as written. Claude Code below 2.1.248 ignores the field, so a binary reporting an older or unreadable version gets no prompt.

Run on 2026-12-26 with SDK 0.3.358 and Claude Code 2.1.358 against a fake provider on the same machine, each case as the runner sends it and again with the field removed, with a marker file outside the directory:

| Text | Without the field | As the runner sends it |
| --- | --- | --- |
| `@` with an absolute, relative, home or quoted path | the outside file is sent | not sent |
| the same on a resumed turn, before a tool call or a later turn | the outside file is sent | not sent |
| `/security-review` | dispatched; Bash is not granted | sent as text |
| `/security-review` with Bash permitted by the check alone | `git` runs and its output is sent | sent as text |
| `@` and `/` text in a file the model reads | not expanded | not expanded |

The runner has no host tools and no MCP server, so no tool result but a file's and no `@server:resource` mention exists here; the SDK documents that the field stops resource mentions too, which was not run.

## Terms

Read on 2026-12-26 in Claude Code's "Legal and compliance" and "Agent SDK overview" pages:

- A product built on the Agent SDK uses API keys, and offers no Claude.ai sign-in or plan limits without Anthropic's approval.
- Running Claude Code in a product needs the Commercial Terms, an unmodified binary and each end user's own credential: no paying for, reselling or intermediating usage. A customer's own authorized users may use the customer's key.
- The same section says a product may not remove or restrict a sign-in method built into the binary. This package does not modify the binary, but it runs it with only an API key and refuses every other source. Whether that counts is not settled by anything read, so hosted use is refused here, and the question is to be settled with Anthropic before this package is published.

Present it as "Claude Agent", never "Claude Code".

## Supported deployments

| Supported                                 | Refused                                 |
| ----------------------------------------- | --------------------------------------- |
| `local` and `customer-managed` runtimes   | the `hosted` runtime                    |
| `user-installation` and `customer-worker` | the `saas` environment                  |
| `api-key` mode with `api-key` billing     | plan, workload identity, no credential  |
| purpose `agent-harness`                   | purpose `model-inference`               |
| keys starting `sk-ant-api`                | OAuth tokens and every other credential |

## What the session may do

Only the tools the host grants from `Read`, `Glob`, `Grep`, `Edit` and `Write`. There is no shell, web, MCP or subagent tool, so no command the model writes can read the key. Reads inside the directory need no approval; every change does, and no approval is remembered. A change that names a path outside the directory, a link pointing nowhere, a file with a second hard link, or a diff that cannot be built from the tool's input is refused without asking. So is a call with an input field its tool does not have in 0.3.358, and a pattern whose braces are not plain alternatives. In the path, diff and directory a person is shown, control, format and other unprintable characters are written as their code points, such as `⟨U+202E⟩`; what runs is the tool's own input.

## Failures

Errors are `ClaudeConnectionRefusedError` with a `reason` and, for a failed turn, a `failure` code. Neither carries a message from the SDK or the provider. Recorded failures reach the host's `FailureRecorder` through admission; which codes spend a selection is the host's rule, not this package's.

| Cause | `reason` | `failure` | Recorded |
| --- | --- | --- | --- |
| Admission refusal | the admission reason | none | no |
| Epoch changed (needs a new binding) | `epoch-changed` | none | no |
| Key without the prefix | `credential-format` | none | no |
| Initialization reports another source or provider | `credential-source-mismatch` | `account-changed` | yes |
| Initialization absent or unreadable, process lost, stream throws | `runtime-unavailable` | `runtime-unavailable` | no |
| Claude Code older than 2.1.248, or no readable version | `runtime-unavailable` | `runtime-unavailable` | no |
| `authentication_failed` | `provider-failure` | `reauthorize` | yes |
| `rate_limit`, `overloaded`, `server_error` | `provider-failure` | `transient` | yes |
| `billing_error` | `provider-failure` | `quota-exhausted` | yes |
| `oauth_org_not_allowed`, `account_on_hold`, `verification_required` | `provider-failure` | `operation-denied` | yes |
| Any other SDK error | `provider-failure` | `uncertain-completion` | no |
| A turn already running on the session | `session-busy` | none | no |
| Saved state for another connection or account | `state-mismatch` | none | no |
| Cancel | no error | none | no |

## Limits

- Managed policy settings and MDM on the machine are still read and cannot be turned off; they can add hooks, environment or endpoints, or disable this package's hook. The check on the initialization report catches a changed provider or key source, not the rest.
- The process starts, and may contact Anthropic, before the credential source is known. A refusal made before the process starts makes no call; a mismatched report means no prompt is sent.
- File confinement is a check in this package, not an OS sandbox. Another process swapping a link between check and use is not prevented.
- Anything readable in the directory, secrets included, can be sent to the provider.
- Session transcripts stay in the state directory until the host removes them.
- A lost host or process loses the turn; files may already be changed.
- That a `PreToolUse` denial stops a read inside the directory, and that `Edit` and `Write` reach `canUseTool`, is documented by the SDK; neither can be checked without a model call.
