# Bureau client

The Bureau SDK connects browser, Bun and Node applications to a Bureau host. The root entry exposes the generated catalog, input and output types, and `CatalogClientError`. The `fetch` entry binds the catalog to JSON-RPC over Fetch and connects the host's SSE feeds. Use `reviews` for the validated Reviews client with a supplied transport.

## Install the client

```sh
npm install @lostgradient/bureau-sdk@0.1.0
```

The published package exposes the catalog at the root, the Fetch client at `/fetch`, and the validated Reviews client at `/reviews`. Corvidae applications also use the SDK as a source workspace.

## Read the caller identity or a review

Supply the Bureau base URL, such as `https://host.example/bureau`, and the headers your host uses to authenticate the caller. Each request accepts an optional abort signal. The host decides which reviews the caller can see.

```typescript
import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';

export function bureauReads(baseUrl: string, headers: Readonly<Record<string, string>>) {
  const client = createBureauClientWithFetch({ baseUrl, headers });
  return {
    principal: (signal?: AbortSignal) => client['weft.system.principal']({}, { signal }),
    review: (id: string, signal?: AbortSignal) => client['bureau.reviews.get']({ id }, { signal }),
  };
}
```

## Submit a session input

Supply your host's Bureau base URL and its authentication headers. Keep the input ID with the submitted payload so an uncertain reply can be retried with the same identity.

```typescript
import type { BureauInput } from '@lostgradient/bureau-sdk';
import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';

export function submitInput(
  baseUrl: string,
  apiKey: string,
  contextId: string,
  inputId: string,
  message: string,
) {
  const client = createBureauClientWithFetch({ baseUrl, headers: { 'x-api-key': apiKey } });
  const request: BureauInput<'bureau.contexts.input'> = {
    contextId,
    input: { id: inputId, payload: message },
  };
  return client['bureau.contexts.input'](request);
}
```

The response carries the command's admission receipt. Its state distinguishes a queued input from one promoted in a committed step. A JSON-RPC fault throws `CatalogClientError`, which carries the operation name, JSON-RPC code and fault data. The host decides whether the caller may see or change a resource.

## Upgrade a Weft-backed host

Keep the host URL and authentication configuration when upgrading the client. Carry command IDs, session IDs and task references across the upgrade. Use the host's supported saved-session recovery procedure and re-read the task or context to confirm its current state after an interruption. The host owns its engine and saved sessions. [Bureau host migration and recovery](https://github.com/stevekinney/corvidae/blob/main/packages/bureau/README.md)

Corvidae's source workspace also includes Svelte bindings under `svelte` and `reviews/svelte`, with approval controls under `reviews/ui`. Generate the client with `bun run --cwd packages/bureau-sdk generate` and run its tests with `bun run --cwd packages/bureau-sdk test`.
