import { SecretProviderError } from '@lostgradient/bungalow';
import type { HostAuthority } from './host-authority.ts';
import { HostMutationError } from './host-mutation-context.ts';
/**
 * The host's routes for the model providers (`provider-manager.ts`):
 *
 * - `GET /host/providers` reports each provider, whether it is configured and has a key, and the
 *   catalog edits. It never carries a key.
 * - `PUT /host/providers/<name>` with `{ "apiKey": "...", "models": ["..."] }` connects a
 *   provider, or replaces its key. `models` is optional, and `null` clears the allowlist.
 * - `DELETE /host/providers/<name>` removes the provider's key, so its models leave the catalog.
 *   Its allowlist and the catalog edits stay for a later connect.
 * - `POST /host/providers/<name>/test` with `{ "apiKey": "..." }` asks the provider whether it
 *   accepts the key, with one request of one token, and stores nothing. It answers 200 with
 *   `{ "ok": true, "models": 3 }` or `{ "ok": false, "status": 401 }`: a refused key is an answer.
 *   The request's own abort stops the call to the provider.
 * - `PUT /host/catalog` with `{ "edits": [...], "base": [...] }` replaces the catalog edits. `base`
 *   is optional: the edits the caller read before it changed them. When it is given and the stored
 *   edits are not equal to it, nothing is written and the answer is 409 with `error: "conflict"`
 *   and the stored edits as `catalog`.
 * - `POST /host/providers/reload` reads the configuration and the keys again.
 *
 * Every answer is JSON. A change answers 200 with the providers now offered and the catalog's
 * revision; a refusal because the home is remote answers 403 with `reason: "deployment"`; a
 * request or configuration that cannot be used answers 400 naming the field; anything else
 * answers 500 with a message that names no value. No answer holds an API key, and neither does a
 * log line: the request body is read once, handed to the manager, and dropped.
 *
 * @module provider-routes
 */

import { unexpectedJsonRouteFailure } from './json-route-failure.ts';
import { ProviderConfigurationError } from './provider-configuration-error.ts';
import {
  ProviderConflictError,
  ProviderInputError,
  ProviderWriteLockedError,
  type ProviderManager,
} from './provider-manager.ts';

/** The route that reports the provider configuration. */
export const HOST_PROVIDERS_ROUTE = '/host/providers';

/** The route that edits the catalog. */
export const HOST_CATALOG_ROUTE = '/host/catalog';

/** The route that reads the configuration and the keys again. */
export const HOST_PROVIDERS_RELOAD_ROUTE = '/host/providers/reload';

/** The route that connects, or disconnects, the provider it names. */
const HOST_PROVIDER_ROUTE = `${HOST_PROVIDERS_ROUTE}/:name`;

/** The route that asks a provider whether it accepts a key, without storing it. */
const HOST_PROVIDER_TEST_ROUTE = `${HOST_PROVIDERS_ROUTE}/:name/test`;

/** The largest request body the host's configuration routes read. */
const MAXIMUM_BODY_BYTES = 256 * 1024;

type Refuse = (request: Request) => Response | undefined;

/** A request body that is not JSON of the expected shape. The message names the body, never its contents. */
export class BodyError extends Error {}

/** Read the request body as a JSON object of at most {@link MAXIMUM_BODY_BYTES}, or throw a {@link BodyError} that names no content. */
export async function readObject(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAXIMUM_BODY_BYTES) throw new BodyError('The request body is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BodyError('The request body is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BodyError('The request body must be a JSON object.');
  }
  return Object.fromEntries(Object.entries(parsed));
}

/** Run `work` and answer with its result, or with the refusal its error stands for. */
async function respond(
  work: () => Promise<unknown>,
  method: string,
  route: string,
  log?: (message: string) => void,
): Promise<Response> {
  try {
    return Response.json(await work());
  } catch (error) {
    if (error instanceof HostMutationError)
      return Response.json(
        { error: error.code, message: error.message },
        { status: error.code === 'forbidden' ? 403 : error.code === 'conflict' ? 409 : 400 },
      );
    if (error instanceof SecretProviderError) {
      const status =
        error.code === 'rejected'
          ? 400
          : error.code === 'read-only'
            ? 403
            : error.code === 'conflict'
              ? 409
              : 503;
      return Response.json(
        {
          error: 'failed',
          reason: error.code,
          message: 'The secret provider could not complete the operation.',
        },
        { status },
      );
    }
    if (error instanceof ProviderWriteLockedError) {
      return Response.json(
        { error: 'locked', reason: error.reason, message: error.message },
        { status: 403 },
      );
    }
    if (error instanceof ProviderConflictError) {
      return Response.json(
        { error: 'conflict', message: error.message, catalog: error.catalog },
        { status: 409 },
      );
    }
    if (error instanceof ProviderInputError) {
      return Response.json(
        { error: 'invalid', field: error.field, message: error.message },
        { status: 400 },
      );
    }
    if (error instanceof ProviderConfigurationError) {
      return Response.json(
        { error: 'invalid', field: error.field, message: error.message },
        { status: 400 },
      );
    }
    if (error instanceof BodyError) {
      return Response.json(
        { error: 'invalid', field: 'body', message: error.message },
        { status: 400 },
      );
    }

    // Nothing from the failure is repeated: it may hold a path or, from a provider, a value.
    return unexpectedJsonRouteFailure({
      log,
      method,
      route,
      message: 'The provider configuration could not be changed.',
    });
  }
}

/** The routes to merge into the host's `routes`. Each runs the guard first. */
export function providerRoutes(
  manager: Omit<ProviderManager, 'snapshot'> & {
    /** Told which request asked, for a host that answers its callers differently. */
    readonly snapshot: (request: Request) => ReturnType<ProviderManager['snapshot']>;
  },
  refuse: Refuse,
  authority: Pick<HostAuthority, 'mutation'>,
  log?: (message: string) => void,
) {
  return {
    [HOST_PROVIDERS_ROUTE]: {
      GET: (request: Request) =>
        refuse(request) ??
        respond(() => manager.snapshot(request), 'GET', HOST_PROVIDERS_ROUTE, log),
    },
    [HOST_PROVIDER_ROUTE]: {
      PUT: (request: Bun.BunRequest<typeof HOST_PROVIDER_ROUTE>) =>
        refuse(request) ??
        respond(
          async () => {
            const body = await readObject(request);
            const mutation = await authority.mutation(request, body);
            return manager.connect(
              {
                provider: request.params.name,
                apiKey: body['apiKey'],
                models: body['models'],
              },
              mutation,
            );
          },
          'PUT',
          HOST_PROVIDER_ROUTE,
          log,
        ),
      DELETE: (request: Bun.BunRequest<typeof HOST_PROVIDER_ROUTE>) =>
        refuse(request) ??
        respond(
          async () => {
            const mutation = await authority.mutation(request, await readObject(request));
            return manager.disconnect(request.params.name, mutation);
          },
          'DELETE',
          HOST_PROVIDER_ROUTE,
          log,
        ),
    },
    [HOST_PROVIDER_TEST_ROUTE]: {
      POST: (request: Bun.BunRequest<typeof HOST_PROVIDER_TEST_ROUTE>) =>
        refuse(request) ??
        respond(
          async () => {
            const body = await readObject(request);
            return manager.testKey(
              { provider: request.params.name, apiKey: body['apiKey'] },
              request.signal,
            );
          },
          'POST',
          HOST_PROVIDER_TEST_ROUTE,
          log,
        ),
    },
    [HOST_PROVIDERS_RELOAD_ROUTE]: {
      POST: (request: Request) =>
        refuse(request) ??
        respond(() => manager.reload(), 'POST', HOST_PROVIDERS_RELOAD_ROUTE, log),
    },
    [HOST_CATALOG_ROUTE]: {
      PUT: (request: Request) =>
        refuse(request) ??
        respond(
          async () => {
            const body = await readObject(request);
            return manager.editCatalog(
              body['edits'],
              body['base'],
              await authority.mutation(request, body),
            );
          },
          'PUT',
          HOST_CATALOG_ROUTE,
          log,
        ),
    },
  };
}
