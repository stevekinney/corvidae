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

Checked against `@microsoft/copilot-sdk` 2.0.16, runtime 1.0.129, on 2026-12-26. `bun run live-check <path to the installed SDK>` repeats the check on a disposable machine with no account.

### What the check showed, and what it did not

Every case used invalid tokens, so no case authenticated, and `getAuthStatus` and `listModels` answered identically in all of them: not authenticated, with no `authType` and no login. The one difference observed was a file the runtime writes when it tries a token, `home/.cache/copilot/copilot-user-cache.json`:

- Written when a client token was passed, and when a token was planted in the child's environment with `useLoggedInUser: true` (the control).
- Not written when nothing was planted, when a token was planted in the parent process, or planted in the child's environment with `useLoggedInUser: false`, or with `useLoggedInUser: true` and nothing planted.

So the runtime did not try the planted token when told not to. That rests on this side effect alone, not on anything the SDK reports. Which of the two tokens was tried when both were present could not be determined. The check recorded no `authType` for a client token, so the runner requires an authenticated status, the host's login, and a source that is neither `user` nor `gh-cli`. It does not pin the source further, and relies on the replaced environment and the login match.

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
