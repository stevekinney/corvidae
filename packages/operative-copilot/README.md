# @lostgradient/operative-copilot

A GitHub Copilot SDK turn as an Operative `ExternalRunner`. It runs on one user's GitHub token, billed to that user's own Copilot subscription, with only the tools the host passes in, and a person approves every call. In any case not listed here it makes no session and no tool call, and it has no other identity, token or payer to fall back to.

```ts
import { CopilotClient } from '@microsoft/copilot-sdk';
import {
  createCopilotConnectionBinding,
  createCopilotRunner,
} from '@lostgradient/operative-copilot';

const binding = createCopilotConnectionBinding({
  admission,
  connection,
  request,
  account, // the GitHub login the runtime must report
  readEpoch,
  createClient: (options) => new CopilotClient(options),
  stateDirectory: '/var/lib/host/copilot',
});
const runner = createCopilotRunner({ binding, model, tools });
const discovery = await binding.listModels();
```

## The host's code

- The host installs `@microsoft/copilot-sdk` and passes a client factory in. This package declares no dependency on it, so this repository installs and redistributes no runtime binary.
- The host owns the connection records, the admission, the failure recorder, the authorization epoch and the approval gate.
- Each tool is the host's own code: `{ name, description, parameters, execute }`. It runs in the host process and is trusted.
- Each turn builds its own client with `mode: 'empty'`, a spawned runtime whose environment holds only `HOME`, its own base directory, and the token with `useLoggedInUser: false`. The directories are named by a hash of the connection and account.
- The turn's saved state is `{ sessionId, connectionId, account }`. A later turn resumes it with the same connection and account.

## Versions and dates

Checked against `@microsoft/copilot-sdk` 2.0.16, runtime 1.0.129, on 2026-12-26. A new SDK or runtime version needs the check run again before these results apply to it. `bun run live-check <path to the installed SDK>` repeats the runtime cases on a disposable machine with no account. It does not repeat the network trace, which was run by hand.

### What was checked

The question was whether the runtime, told `useLoggedInUser: false`, leaves alone a GitHub token it was not handed. The check started the real runtime with made-up, invalid tokens and compared two signals: whether the runtime wrote `home/.cache/copilot/copilot-user-cache.json`, and which network hosts it connected to. For the trace, a copy of the live-check script edited to run one named case was run by hand under `strace -f -xx -s 4096 -e trace=connect,sendto,sendmsg,sendmmsg,recvfrom,recvmsg`, three times for each case, and host names were read from the DNS traffic in the trace.

| Case | `useLoggedInUser` | Cache file | Connections per run to `api.github.com:443` |
| --- | --- | --- | --- |
| Nothing planted | `false` | absent | 0 |
| Token planted in the parent process | `false` | absent | 0 |
| Token planted in the child's environment | `false` | absent | 0 |
| Token planted in the child, as the control | `true` | written | 8 |
| Nothing planted | `true` | absent | 0 |
| Client token | `false` | written | 4 |
| Client token, and one planted in the child | `false` | written | 4 |

No other host was connected to. Both signals say the runtime used the planted token when allowed to and not when told not to.

### What it cannot show

Nothing was tested with a real account. No case authenticated, and `getAuthStatus` and `listModels` answered identically in all of them: not authenticated, with no `authType` and no login. The cache file is empty of anything naming a token, and the trace shows connections, not what was sent over them, so which token was tried when two were present is not known.

The check found no `authType` for a client token, so the runner uses a fallback rule: the status must be authenticated, the login must be the host's, and the source must be neither `user` nor `gh-cli`. It does not pin the source further, and relies on the replaced environment and the login match.

## Message text

The question was whether a prompt can act by itself: whether an `@` mention reads and sends a file, or a `/name` or `!` runs a command. In the run below, on SDK 2.0.16 and runtime 1.0.129 on 2026-12-26, it did neither. Every run used a model served by the SDK's own-provider settings: **a signed-in session on Copilot's own models is untested**, and may treat text differently. `bun run message-text-check <path to the installed SDK>` sends each prompt through the real runner to the real runtime, which uses the SDK's own-provider settings to call a fake provider on the same machine. The check claims the sign-in itself and leaves out the session's own `github` token, with which the runtime asks GitHub who the token belongs to before it opens any session; the runner never does either.

| Text | Result |
| --- | --- |
| `@` with an absolute, relative, home or quoted path, also on a resumed turn | sent as written; the file is not looked up, attached or sent |
| `/review`, `/security-review`, `/diff`, `/allow-all`, `/add-dir` and `!cat` | the typed message arrived exactly, with nothing else in the request different from a plain prompt's; no marker file looked up, no `git` or `cat` started |
| A host tool result holding an `@` mention | sent as written; the file is not looked up |
| Control: a file attached by hand | looked up and listed in the request by name, without its contents |

Lookups and started programs were read from an `strace` of the run, as the script's header says. The control shows that the trace and the request would have shown an attachment. The runner passes no attachments. A new SDK or runtime version needs this run again.

## Supported deployments

| Supported | Refused |
| --- | --- |
| `local` and `customer-managed` runtimes | the `hosted` runtime |
| `user-installation` and `customer-worker` | the `saas` environment |
| `plan` mode with `plan` billing | API keys, BYOK, organization billing |
| owner `user` | organization and installation owners |
| purpose `agent-harness` | purpose `model-inference` |
| tokens starting `gho_`, `ghu_`, `github_pat_` | classic `ghp_`, installation and every other token |

No built-in tool, shell, file, MCP server or skill is granted, and every permission the runtime asks for is rejected. No quota is read: it is unknown. GitHub logins ignore case, so the binding's `account` is kept in lower case. In the command a person is shown, control, format and other unprintable characters are written as their code points, such as `⟨U+202E⟩`; the tool gets the arguments as the model sent them.

## Failures

Errors are `CopilotConnectionRefusedError` with a `reason` and, for a failed call, a `failure` code. Neither carries a message from the SDK or GitHub. Recorded failures reach the host's `FailureRecorder` through admission; which codes spend a selection is the host's rule, not this package's.

| Cause | `reason` | `failure` | Recorded |
| --- | --- | --- | --- |
| Admission refusal | the admission reason | none | no |
| Epoch changed (needs a new binding) | `epoch-changed` | none | no |
| Token without an accepted prefix | `credential-format` | none | no |
| Not authenticated, or `authentication` | `provider-failure` | `reauthorize` | yes |
| Another login, `user` or `gh-cli` | `identity-mismatch` | `account-changed` | yes |
| Unreadable status, runtime fails to start or is lost | `runtime-unavailable` | `runtime-unavailable` | no |
| The session will not open | `provider-failure` | `uncertain-completion` | no |
| `quota` | `provider-failure` | `quota-exhausted` | yes |
| `rate_limit`, `capacity` | `provider-failure` | `transient` | yes |
| `authorization`, `policy` | `provider-failure` | `operation-denied` | yes |
| Any other error | `provider-failure` | `uncertain-completion` | no |
| A turn already running on the session | `session-busy` | none | no |
| Saved state for another connection or account | `state-mismatch` | none | no |
| Cancel | no error | none | no |

`listModels()` records only a rejected sign-in; a mismatched login found there is reported and left for the next turn to record. A `model-inference` request is refused.

## Limits

- The runtime may contact GitHub before the identity check.
- A missing seat or organization policy unknown to the host is found by GitHub after a client has started; the turn fails and nothing else is tried. "Zero starts" covers what admission knows.
- The token is in the child process environment.
- The SDK copies each line of the runtime's error output to the host process's own standard error, prefixed `[CLI subprocess]`. This package does not filter it.
- A canceled turn stops a client that is still starting at once, and again if its start settles.
- A lost host or runtime loses the turn; a host tool may already have run.
- Session state stays on disk until the host removes it.
- Host tool code is trusted: it runs in the host process.
- The SDK sends no event when the runtime exits in the middle of a turn. The runner sends the prompt with `sendAndWait` and learns of the loss from its rejection. This was read in the SDK's source and not run.
- At least one tool is required: what the runtime does with an empty tool allowlist was never observed.
- That a granted tool runs through this package's wrapper, and that the runtime honors `skipPermission`, is documented by the SDK and cannot be checked without a model call.
