# Operative on ordinary Temporal

Copy this directory outside the Corvidae checkout. The example installs Operative, Armorer, `sempiternal-web` and the official Temporal TypeScript SDK from the public registry. It uses synthetic input and a local Temporal server, so it needs no model credentials.

## Build and run

Use Bun to install and build, Node.js 22.3 or later to run the Worker and client, and the Temporal CLI to start the local server.

```sh
bun install --ignore-scripts
bun run build
temporal server start-dev --ip 127.0.0.1
```

Start the Worker in a second terminal, then run the client in a third.

```sh
node dist/worker.js 127.0.0.1:7233 default corvidae-agent-example
node dist/run.js 127.0.0.1:7233 default corvidae-agent-example
```

Use the same Temporal address, namespace and task queue for both commands. The client prints JSON containing the application session ID, exact Workflow and Run IDs, definition revision, and `Resumed with stored:example`. Stop the Worker and local server with Ctrl-C. The example connects to an unsecured local server. Configure the official SDK connection options for the credentials and TLS on your deployment.

## Execution boundary

`whole-step.ts` runs one complete Operative generate-and-tools step inside an Activity. Temporal commits its result before the next Activity rebuilds the agent from the versioned conversation snapshot. The Worker resolves the pinned definition before either Activity runs. A missing revision or unsupported checkpoint version reports a non-retryable failure.

The example limits each Activity to one attempt. An Activity may lose its completion after its tool runs, so choose retry behavior using durable operation receipts or provider idempotency. Keep the previous definition and compatible Worker available while executions using that revision or their histories can still be replayed. Qualify a replacement Worker by replaying the original History first. This example uses two whole steps on a single Temporal Workflow Run. Bureau ownership, schedules, cross-engine capability checks and moving an in-flight Weft run between engines have separate support boundaries.

## Approve the exact call

`runApprovedAgent` gates the same tool behind the open-source exact-action approval protocol in `sempiternal-web`. The first step parks on the proposed call, the Workflow opens one approval request for it, and only an `approved` decision for that revision and action digest sends the call. A second Activity sends it through Operative's `createMediatedOperation`, which reserves budget first and dispatches each reservation at most once, then a second step resumes the agent with the result.

The approval flow needs two things the flow above doesn't:

- A PostgreSQL database for the budget, named by `EXAMPLE_POSTGRES_URL` in the Worker's environment. The connection string must point at the primary.
- A provider that records each effect under the operation ID it is given. It answers `POST <base>/operations/<operation ID>` with a receipt (`operationId`, `receiptId` and `result`), and `GET` on the same address with that receipt or 404. The example doesn't ship one, and the body it posts is the approved `{"tool":...,"arguments":...}` text.

Start the approval Worker on its own task queue, then the client.

```sh
EXAMPLE_POSTGRES_URL=postgresql://localhost:5432/postgres node dist/approval-worker.js 127.0.0.1:7233 default corvidae-agent-approval http://127.0.0.1:8080
node dist/run-approval.js 127.0.0.1:7233 default corvidae-agent-approval
```

The client prints the Workflow and Run IDs and waits. Read the open request with `decide.js`, then decide on its `approvalId`, `revision` and `actionDigest` with a command ID of your own.

```sh
node dist/decide.js 127.0.0.1:7233 default <workflow ID> <run ID> <reviewer>
node dist/decide.js 127.0.0.1:7233 default <workflow ID> <run ID> <reviewer> '{"approvalId":"<approval ID>","revision":1,"actionDigest":"<digest>","outcome":"approved","commandId":"<command ID>"}'
```

`decide.js` trusts whoever runs it to name the reviewer and allows every operation. A host that serves other people authenticates the reviewer and authorizes the execution itself. The protocol also assumes no other caller can write to the Namespace.

| What happens | Workflow result | Budget |
| --- | --- | --- |
| Rejected, expired or withdrawn before a decision | `rejected`, `expired` or `withdrawn` | Nothing reserved |
| The Workflow is canceled before a decision | Ends canceled | Nothing reserved |
| Approved, but the approval expires before the call is admitted | `refused` with reason `approval` | Nothing reserved |
| The call reports no outcome after budget was reserved for it | `needs-reconciliation` | Marked uncertain and held, unless it had already settled |
| The Workflow is canceled during the approved call | Ends canceled | Anything reserved stays held, or settled; a dispatched call with no receipt is marked uncertain |
| The provider holds a receipt | `completed` | Settled |
| The call may have reached the provider and it holds no receipt | `needs-reconciliation` | Marked uncertain and held |

The `reviseApproval` Signal replaces the arguments under the next revision, which makes a decision on an earlier revision stale. A revision takes effect once it is published, so a decision accepted before then settles the earlier one. The `withdrawApproval` Signal closes an undecided request. A revision the tool would refuse, including a value over 1,000 characters, is ignored. A request the protocol can't open fails the Run.

The approved call's Activity has two attempts and a heartbeat timeout. Each attempt asks the provider for a receipt before it dispatches, so a replacement Worker settles a recorded effect without sending the call again. This is not an exactly-once claim: the provider receipt is what makes the effect recoverable, and an unknown outcome stays unknown until someone reconciles it. The budget's single use holds across processes; the approval binding's single use is checked in process, behind that durable claim. The decision is stamped by the Temporal server, so the Worker never reads its own clock as earlier than that stamp: a Worker whose clock runs behind still admits a fresh approval, and expiry is judged as before. Approver policy, contested reviewers and unbound commands are witnessed in the `sempiternal` repository and not repeated here.

The development-server fixture and SDK have been verified with Temporal CLI 1.10.2, Temporal Server 1.32.3 and TypeScript SDK 1.26.0. [Worker SDK](https://docs.temporal.io/develop/typescript/workers) [Activity retries and timeouts](https://docs.temporal.io/develop/typescript/activities/timeouts)
