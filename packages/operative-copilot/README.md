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

Checked against `@microsoft/copilot-sdk` 2.0.16, runtime 1.0.129, on 2026-12-26. A new SDK or runtime version needs the check run again before these results apply to it. `bun run live-check <path to the installed SDK>` repeats it on a disposable machine with no account.

### What was checked

The question was whether the runtime, told `useLoggedInUser: false`, leaves alone a GitHub token it was not handed. The check started the real runtime with made-up, invalid tokens and compared two signals: whether the runtime wrote `home/.cache/copilot/copilot-user-cache.json`, and which network hosts it connected to, traced with `strace -f -e trace=connect,sendto,sendmsg,sendmmsg,recvfrom,recvmsg`, one case per run, three runs each.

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

## Supported deployments

| Supported | Refused |
| --- | --- |
| `local` and `customer-managed` runtimes | the `hosted` runtime |
| `user-installation` and `customer-worker` | the `saas` environment |
| `plan` mode with `plan` billing | API keys, BYOK, organization billing |
| owner `user` | organization and installation owners |
| purpose `agent-harness` | purpose `model-inference` |
| tokens starting `gho_`, `ghu_`, `github_pat_` | classic `ghp_`, installation and every other token |

No built-in tool, shell, file, MCP server or skill is granted, and every permission the runtime asks for is rejected. No quota is read: it is unknown.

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
- A lost host or runtime loses the turn; a host tool may already have run.
- Session state stays on disk until the host removes it.
- Host tool code is trusted: it runs in the host process.
- The SDK sends no event when the runtime exits in the middle of a turn. The runner sends the prompt with `sendAndWait` and learns of the loss from its rejection. This was read in the SDK's source and not run.
- At least one tool is required: what the runtime does with an empty tool allowlist was never observed.
- That a granted tool runs through this package's wrapper, and that the runtime honors `skipPermission`, is documented by the SDK and cannot be checked without a model call.
