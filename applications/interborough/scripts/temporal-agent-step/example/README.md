# Operative on ordinary Temporal

Copy this directory outside the Corvidae checkout. The example installs Operative, Armorer and the official Temporal TypeScript SDK from the public registry. It uses synthetic input and a local Temporal server, so it needs no model credentials.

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

The example limits each Activity to one attempt. An Activity may lose its completion after its tool runs, so choose retry behavior using durable operation receipts or provider idempotency. Keep the previous definition and compatible Worker available while executions using that revision or their histories can still be replayed. Qualify a replacement Worker by replaying the original History first. This example uses two whole steps on a single Temporal Workflow Run. Bureau ownership, approvals, schedules, cross-engine capability checks and moving an in-flight Weft run between engines have separate support boundaries.

The development-server fixture and SDK have been verified with Temporal CLI 1.10.2, Temporal Server 1.32.3 and TypeScript SDK 1.26.0. [Worker SDK](https://docs.temporal.io/develop/typescript/workers) [Activity retries and timeouts](https://docs.temporal.io/develop/typescript/activities/timeouts)
