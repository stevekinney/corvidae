import { runAction } from "../actions/server.ts";
import { resolvePageOptions, servedPathname } from "./page-options.ts";
import { dispatchRemote } from "../remote/server.ts";
import { runRemoteForm } from "../remote/forms.ts";
import { matchRoute } from "../routing/match.ts";
import type {
  Data,
  PagePayload,
  PublicError,
  ResolvedPage,
} from "../data/contract.ts";
import { dataMediaType } from "../data/contract.ts";
import { runUniversalLoads, resolveBranch } from "../data/loads.ts";
import { registryNode } from "../data/registry-node.ts";
import {
  createErrorPayload,
  error as httpError,
  getControl,
  LoadFailure,
  rootErrorNode,
  unmatchedRoute,
} from "../data/errors.ts";
import { createCapturedFetch } from "../data/fetch.ts";
import { metadataOrigin } from "../data/metadata.ts";
import { requestContext } from "./context.ts";
import { createEvent } from "./request.ts";
import { abortable, ownResponse } from "./lifetime.ts";
import { preparePage, runServerLoads } from "./loads.ts";
import { dataResponse, documentResponse } from "./responses.ts";
import { renderPage, resolveDeferred } from "./render.ts";
import { exposeSite } from "./site-files.ts";
import {
  gateKey,
  routedSpelling,
  type Exposure,
  type Gate,
  type Rule,
  type Target,
} from "./protect.ts";
import { createRequestTrace } from "./tracing.ts";
import {
  dispatchMount,
  findMount,
  startMounts,
  validateMounts,
} from "./mounts.ts";
import {
  addressRequest,
  allowsWrite,
  assertPublicOrigin,
  isRead,
  writeRefusal,
} from "./public-origin.ts";
import { remoteFailure } from "../remote/protocol.ts";
import type {
  AssetFetcher,
  AssetSource,
  ApplicationOptions,
  BackgroundContext,
  RequestEvent,
  ServerRegistry,
  ServerHooks,
} from "./types.ts";
export type {
  ApplicationOptions,
  AssetFetcher,
  AssetSource,
  RequestEvent,
  ServerHooks,
  ServerLoadEvent,
  FetchArrival,
  FetchHandler,
  FetchService,
  FetchServiceGroup,
  BackgroundContext,
  MountStart,
} from "./types.ts";
export type { RequestTraceSpan } from "./tracing.ts";
export { dataMediaType } from "../data/contract.ts";
export { staticPageDataPath } from "../data/static-page-data.ts";
export { getRequestEvent } from "./context.ts";
export { protect } from "./protect.ts";
export type { ProtectOptions } from "./protect.ts";
export { robots, sitemap } from "./site-files.ts";
export type {
  RobotsOptions,
  SitemapEntry,
  SitemapOptions,
} from "./site-files.ts";
export { error, redirect } from "../data/errors.ts";
export { fail } from "../actions/server.ts";
export type { ActionFailure } from "../actions/server.ts";
export type { ActionData } from "../data/contract.ts";

type ServerHandle = NonNullable<ServerHooks["handle"]>;
const adoptMounts = Symbol("adopt mounts");
type AssetRoutes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;
type Application = {
  /** `context` carries the host's `waitUntil` to `event.waitUntil` and to mounts. */
  fetch(request: Request, context?: BackgroundContext): Promise<Response>;
  routes: AssetRoutes;
  replaceGeneration(
    generation: ApplicationOptions["generation"],
    registry?: ServerRegistry,
  ): Promise<Application>;
  retire(): Promise<void>;
  dispose(): Promise<void>;
  [adoptMounts](): void;
};

/** Adapt a host's Fetch binding to Velveteen's production asset source. */
export const fetchAssetSource = (fetcher: AssetFetcher): AssetSource => ({
  get: (_url, request) => fetcher.fetch(request),
});

/** Compose server middleware in declaration order with nested post-processing. */
export function sequence(...handlers: ServerHandle[]): ServerHandle {
  if (handlers.length === 0) return ({ event, resolve }) => resolve(event);

  return ({ event, resolve }) => {
    const apply = async (
      index: number,
      current: RequestEvent,
    ): Promise<Response> => {
      const handle = handlers[index];
      if (handle === undefined) throw new RangeError("Unknown handler");
      return requestContext.run(current, () =>
        handle({
          event: current,
          resolve: (next = current) =>
            index + 1 < handlers.length
              ? apply(index + 1, next)
              : requestContext.run(next, () => resolve(next)),
        }),
      );
    };

    return apply(0, event);
  };
}

const dataRequest = (request: Request) =>
  request.headers
    .get("accept")
    ?.split(",")
    .some((type) => type.trim().split(";")[0] === dataMediaType) ?? false;

/**
 * How much a client wants HTML: the `q` of the most specific type in its `Accept` that covers
 * `text/html`, and whether nothing else ranks above it. Google's inspection tool, for one, sends a
 * wildcard among other types.
 */
const htmlPreference = (request: Request) => {
  const accept = request.headers.get("accept");
  if (accept === null) return { quality: 1, preferred: true };
  const types = accept.split(",").map((entry) => {
    const [type = "", ...parameters] = entry
      .split(";")
      .map((part) => part.trim().toLowerCase());
    const weight = parameters.find((parameter) => parameter.startsWith("q="));
    const quality = weight === undefined ? 1 : Number(weight.slice(2));
    return { type, quality: Number.isNaN(quality) ? 0 : quality };
  });
  const quality =
    ["text/html", "text/*", "*/*"]
      .map((covering) => types.find(({ type }) => type === covering))
      .find((entry) => entry !== undefined)?.quality ?? 0;
  return {
    quality,
    preferred: quality > 0 && types.every((entry) => entry.quality <= quality),
  };
};
const htmlRequest = (request: Request) => htmlPreference(request).quality > 0;

/**
 * Whether a request for an address no route matches is after a page, which the root layout's loads
 * run for. A missing script or file, or a stray write, gets the bare error page and runs nothing.
 */
const pageRequest = (request: Request, url: URL, base: string) => {
  if (request.method === "OPTIONS" || !isRead(request)) return false;
  if (dataRequest(request)) return true;
  if (url.pathname.startsWith(`${base}/_assets/`) || !htmlRequest(request))
    return false;
  const destination = request.headers.get("sec-fetch-dest");
  return (
    (destination === null && htmlPreference(request).preferred) ||
    ["document", "iframe", "frame"].includes(destination ?? "") ||
    !!request.headers.get("accept")?.includes("text/html")
  );
};

/**
 * Whether a `cache-control` value keeps a response out of shared caches: one of its directives is
 * `private` or `no-store`, with no argument. Read by directive, so that `x-private`, a quoted
 * string and `private="set-cookie"` do not count.
 */
const keptFromSharedCaches = (value: string) => {
  const unquoted = value.replaceAll(/"(?:[^"\\]|\\.)*"/g, '""');
  return unquoted
    .split(",")
    .some((directive) => /^\s*(private|no-store)\s*$/i.test(directive));
};

/** What Fastly, Akamai and nginx read over `cache-control`, under names of their own. */
const surrogateHeaders = [
  "surrogate-control",
  "edge-control",
  "x-accel-expires",
];

/**
 * The headers of this response that a shared cache reads over `cache-control`. RFC 9213 names one
 * for each cache by the suffix, such as `Netlify-CDN-Cache-Control`. `X-Accel-Expires: 0` is left
 * out: nginx takes a number of seconds, and zero keeps the response out even where nginx is
 * configured to ignore `cache-control`.
 */
const targetedCacheHeaders = (headers: Headers) =>
  [...headers.keys()].filter(
    (name) =>
      name.endsWith("-cache-control") ||
      (surrogateHeaders.includes(name) &&
        (name !== "x-accel-expires" || headers.get(name)?.trim() !== "0")),
  );

/** Whether any header tells a shared cache something that does not keep the response out of it. */
const offeredToSharedCaches = (headers: Headers) =>
  ["cache-control", ...targetedCacheHeaders(headers)].some((name) => {
    const declared = headers.get(name);
    return declared !== null && !keptFromSharedCaches(declared);
  });

/**
 * A response `protect` did not clear for everyone must not be stored by a shared cache, and a
 * refusal by no cache, or it would outlive signing in.
 */
const keepPrivate = (response: Response, exposure: Exposure | undefined) => {
  if (!exposure || response.status === 101) return response;
  const declared = response.headers.get("cache-control") ?? "";
  if (exposure === "refused" || !keptFromSharedCaches(declared))
    response.headers.set("cache-control", "private, no-store");
  for (const name of targetedCacheHeaders(response.headers))
    response.headers.delete(name);
  return response;
};

/** A root layout's `cache-control` is meant for pages, and must not make a 404 cacheable. */
const uncached = (event: RequestEvent): RequestEvent => ({
  ...event,
  setHeaders: (headers) =>
    event.setHeaders(
      Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => name.toLowerCase() !== "cache-control",
        ),
      ),
    ),
});

/** The host owns its listener and injected ModuleGraph; the application owns requests until their bodies finish. */
export async function createApplication(options: ApplicationOptions) {
  const mounts =
    options.mounts &&
    Object.fromEntries(
      Object.entries(options.mounts).map(([path, declaration]) => [
        path,
        typeof declaration === "function" ? declaration : { ...declaration },
      ]),
    );
  return createGeneration({
    ...options,
    mounts,
  });
}

async function createGeneration(
  options: ApplicationOptions,
  inherited?: Awaited<ReturnType<typeof startMounts>>,
): Promise<Application> {
  const { generation, hooks, publicOrigin } = options;
  assertPublicOrigin(publicOrigin);
  const origin =
    options.origin === undefined ? undefined : metadataOrigin(options.origin);
  const suppliedRegistry = options.registry;
  const suppliedAssets = options.assets;
  let registry: ServerRegistry = suppliedRegistry as ServerRegistry;
  if (!suppliedRegistry) {
    const path = await import("node:path");
    registry = await import(
      path.join(generation.directory, generation.manifest.server.file)
    );
  }
  let filesystemAssets: AssetRoutes | undefined;
  if (!suppliedAssets) {
    const serving = await import("../build/serving.ts");
    filesystemAssets = serving.createProductionAssetRoutes(generation);
  }
  const assets: AssetSource = suppliedAssets ?? {
    get: (url, request) => filesystemAssets![url.pathname]?.(request),
  };
  const assetUrls = new Set(
    generation.manifest.assets.map((asset) => asset.url),
  );
  const assetPaths = Object.fromEntries(
    generation.manifest.assets.map((asset) => [asset.url, true]),
  );
  const paths = validateMounts(options, registry, assetPaths);
  const owner = inherited ?? (await startMounts(options, paths));
  let ownsMounts = !inherited;
  let replacing = false;
  const active = new Set<AbortController>();
  let disposed = false;
  let retirement: PromiseWithResolvers<void> | undefined;
  try {
    await hooks?.init?.();
  } catch (error) {
    if (ownsMounts) await owner.close().catch(() => {});
    throw error;
  }
  const dispatch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
    // Set only by `event.fetch`: the application's own request, which the write rule exempts
    // unless a foreign address led to it.
    parent?: AbortController,
    background?: BackgroundContext,
    // For `event.fetch`: tells the request that made this one that it used a private route, and
    // answers whether that request's response can still be kept out of shared caches.
    reachParent?: () => boolean,
    crossSite = false,
  ): Promise<Response> => {
    const received =
      input instanceof Request && !init ? input : new Request(input, init);
    if (disposed) return new Response("Application disposed", { status: 503 });
    const base = generation.manifest.basePath;
    const misdirected = () =>
      new Response(
        `Misdirected Request: this application answers only at ${publicOrigin}`,
        { status: 421 },
      );
    const addressed = addressRequest(received, publicOrigin);
    if (!addressed) return misdirected();
    const requestUrl = addressed.url;
    if (addressed.foreign) {
      // A page a person is looking for, decided without running any application code.
      const { pathname, search } = requestUrl;
      const page =
        received.method === "GET" &&
        isRead(received) &&
        received.headers.get("accept")?.includes("text/html") &&
        !assetUrls.has(pathname) &&
        !pathname.startsWith(`${base}/_remote/`) &&
        !pathname.startsWith(`${base}/_assets/`) &&
        !findMount(owner.mounts, base, pathname);
      return page
        ? new Response(null, {
            status: 307,
            headers: {
              // Joined as text, so a path such as `//other.test` stays a path.
              location: `${publicOrigin}${pathname}${search}`,
              "cache-control": "no-store",
            },
          })
        : misdirected();
    }
    const request = addressed.request;
    if ((!parent || crossSite) && !allowsWrite(request, publicOrigin)) {
      const refusal = writeRefusal(publicOrigin);
      return requestUrl.pathname.startsWith(`${base}/_remote/`)
        ? remoteFailure(403, refusal)
        : new Response(refusal, { status: 403 });
    }
    if (assetUrls.has(requestUrl.pathname)) {
      const asset = await assets.get(requestUrl, request);
      if (asset) return asset;
    }
    if (retirement && (!parent || !active.has(parent)))
      return new Response("Application retiring", { status: 503 });
    const controller = new AbortController();
    active.add(controller);
    const abort = () => controller.abort(request.signal.reason);
    if (request.signal.aborted) abort();
    else request.signal.addEventListener("abort", abort, { once: true });
    // The request stays active until it is answered and its background work has settled, so
    // `retire` waits for both.
    let answered = false;
    let pending = 0;
    const settle = () => {
      if (!answered || pending > 0) return;
      active.delete(controller);
      owner.active.delete(controller);
      if (active.size === 0) retirement?.resolve();
    };
    const release = () => {
      answered = true;
      request.signal.removeEventListener("abort", abort);
      settle();
    };
    const reportBackground = async (cause: unknown) => {
      try {
        if (!hooks?.handleError)
          console.error("Unhandled background error", cause);
        await hooks?.handleError?.({
          event: context.event,
          error: cause,
          status: 500,
          message: "Internal Error",
        });
      } catch (hookFailure) {
        console.error(
          "handleError failed",
          hookFailure,
          "while handling",
          cause,
        );
      }
    };
    const waitUntil = (work: Promise<unknown>) => {
      pending++;
      active.add(controller);
      const kept = Promise.resolve(work)
        .then(() => undefined, reportBackground)
        .finally(() => {
          pending--;
          settle();
        });
      // A host may pass something else second, as `Bun.serve` passes itself.
      if (typeof background?.waitUntil === "function")
        background.waitUntil(kept);
    };
    const url = requestUrl;
    const context = createEvent(
      request,
      url,
      controller.signal,
      (internalInput, internalOptions, fromForeign) =>
        dispatch(
          internalInput,
          internalOptions,
          controller,
          background,
          () => expose("private"),
          fromForeign,
        ),
      options,
      { original: received, waitUntil },
    );
    exposeSite(context.event, { registry, basePath: base, origin });
    const trace = createRequestTrace(options.onTrace, context.event);
    let payload: PagePayload = {
      version: 1,
      url: url.href,
      basePath: base,
      stylesheets: generation.manifest.unmatchedStylesheets ?? [],
      routeId: null,
      params: {},
      status: 404,
      error: { message: "Not Found" },
      options: { ssr: true, csr: true },
      nodes: [],
      // A URL no route matches renders the application's root +error.svelte when it has one.
      branch: [{ node: rootErrorNode(registry.manifest), role: "error" }],
      fetched: [],
    };
    const reroutedEvents = new WeakSet<RequestEvent>();
    // What `protect` needs of this request: its rules, what they passed and where events route.
    const rules: Rule[] = [];
    let exposure: Exposure | undefined;
    // Set once a response that a shared cache may store has been handed to the host.
    let sentToSharedCaches = false;
    const expose = (next: Exposure): boolean => {
      if (sentToSharedCaches) return false;
      if (exposure !== "refused") exposure = next;
      return reachParent?.() ?? true;
    };
    const checked = new WeakMap<
      RequestEvent,
      { href: string; request: Request; rules: number }
    >();
    const routedPaths = new WeakMap<RequestEvent, string>();
    let page: ResolvedPage | undefined;
    const isData = dataRequest(request);
    // Without a `handleError` hook this is the only trace an unexpected failure leaves.
    const logUnhandled = (cause: unknown) => {
      if (cause !== controller.signal.reason && !getControl(cause))
        console.error("Unhandled server error", cause);
    };
    const deferredError = hooks?.handleError
      ? undefined
      : (cause: unknown) => {
          logUnhandled(cause);
          return { message: "Internal Error" };
        };
    const publicError = async (
      cause: unknown,
      event: RequestEvent,
    ): Promise<{ status: number; error: PublicError }> => {
      const control = getControl(cause);
      if (control?.kind === "error")
        return { status: control.status, error: control.error };
      if (!hooks?.handleError) logUnhandled(cause);
      try {
        const reported = await hooks?.handleError?.({
          event,
          error: cause,
          status: 500,
          message: "Internal Error",
        });
        return {
          status: 500,
          error: reported ?? { message: "Internal Error" },
        };
      } catch (hookFailure) {
        console.error(
          "handleError failed",
          hookFailure,
          "while handling",
          cause,
        );
        return { status: 500, error: { message: "Internal Error" } };
      }
    };
    const respond = async (event: RequestEvent) => {
      if (isData)
        return dataResponse(payload, {
          signal: controller.signal,
          transport: registry.transport,
          onError: deferredError,
        });
      if (!htmlRequest(request))
        return new Response("Not Acceptable", { status: 406 });
      let rendered = { body: "", head: "" };
      if (payload.options.ssr) {
        if (!payload.options.csr) {
          for (const node of payload.nodes)
            node.data = (await resolveDeferred(node.data)) as Data;
          page = undefined;
        }
        page ??= await runUniversalLoads(registry, payload, {
          fetch: createCapturedFetch(
            event.fetch,
            event.url.href,
            payload.fetched,
            {
              signal: controller.signal,
              filterHeader: options.filterSerializedResponseHeaders,
            },
          ),
          signal: controller.signal,
          setHeaders: event.setHeaders,
          observeLoad: trace?.loads("universal.load", event),
        });
        rendered = renderPage(registry, page);
      }
      return documentResponse({
        payload,
        rendered: options.transformPageHead
          ? {
              body: rendered.body,
              head: options.transformPageHead(rendered.head),
            }
          : rendered,
        template: options.template,
        registryUrl: generation.manifest.client.url,
        staticData: options.staticData,
        documentFallback: options.documentFallback,
        transport: registry.transport,
        signal: controller.signal,
        onError: deferredError,
      });
    };
    const failed = async (
      failure: unknown,
      event: RequestEvent,
    ): Promise<Response> => {
      const cause = failure instanceof LoadFailure ? failure.cause : failure;
      const control = getControl(cause);
      if (control?.kind === "redirect") {
        const destination = new URL(control.location, event.url);
        if (!["http:", "https:"].includes(destination.protocol))
          throw new TypeError("Invalid redirect protocol");
        if (!isData)
          return new Response(null, {
            status: control.status,
            headers: { location: destination.href },
          });
        return dataResponse(
          {
            ...payload,
            status: control.status,
            redirect: destination.href,
            nodes: [],
            branch: [],
          },
          { signal: controller.signal, transport: registry.transport },
        );
      }
      const report = await publicError(cause, event);
      if (!isData && !htmlRequest(request))
        return Response.json(report.error, { status: report.status });
      payload = createErrorPayload(
        payload,
        registry.manifest,
        report.status,
        report.error,
        failure instanceof LoadFailure ? failure : undefined,
      );
      page =
        failure instanceof LoadFailure && failure.partial.length
          ? await resolveBranch(registry, payload, failure.partial)
          : undefined;
      try {
        return await respond(event);
      } catch {
        // A broken error component cannot recursively select itself.
        payload = {
          ...payload,
          status: 500,
          error: { message: "Internal Error" },
          stylesheets: [],
          nodes: [],
          branch: [{ node: null, role: "error" }],
        };
        page = await resolveBranch(registry, payload, []);
        return respond(event);
      }
    };
    const findRoute = async (event: RequestEvent) => {
      let pathname = event.url.pathname;
      const rerouted = await hooks?.reroute?.({
        url: new URL(event.url),
        fetch: event.fetch,
      });
      if (rerouted !== undefined) {
        const target = new URL(rerouted, event.url);
        if (target.origin !== url.origin)
          throw new TypeError("Reroute must remain on the same origin");
        if (target.pathname !== pathname) reroutedEvents.add(event);
        pathname = target.pathname;
      }
      if (base && pathname !== base && !pathname.startsWith(`${base}/`))
        return null;
      const spelled = routedSpelling(pathname.slice(base.length) || "/");
      if (spelled !== undefined) routedPaths.set(event, spelled);
      try {
        return matchRoute(
          registry.manifest,
          pathname.slice(base.length) || "/",
          registry.matchers,
        );
      } catch (cause) {
        if (cause instanceof URIError) httpError(400, "Malformed URL");
        throw cause;
      }
    };
    /** The root error page inside the root layout, loaded and styled as a route's page is. */
    const unmatched = async (event: RequestEvent) => {
      const route = {
        id: "/",
        pattern: "",
        params: [],
        node: 0,
        ...unmatchedRoute(registry.manifest),
      };
      const prepared = await preparePage(registry, route, event, base, {
        stylesheets: payload.stylesheets,
      });
      payload = {
        ...prepared.payload,
        routeId: null,
        status: 404,
        error: { message: "Not Found" },
        branch: [...prepared.payload.branch, ...payload.branch],
      };
      if (origin !== undefined) payload.origin = origin;
      if (isData || payload.options.ssr)
        await runServerLoads(
          payload,
          prepared.modules,
          event,
          undefined,
          trace?.loads("server.load", event),
        );
      return respond(event);
    };
    let preparedMatch: Awaited<ReturnType<typeof findRoute>>;
    const routed = new WeakMap<
      RequestEvent,
      { href: string; match: typeof preparedMatch }
    >();
    // Why the request's own address could not be routed. `handle` still runs, and `resolve`
    // throws it for that address. `answered` says whether it ever did.
    let unroutable:
      { cause: unknown; href: string; answered: boolean } | undefined;
    /** One event and address is routed once, so what `protect` checked is what runs. */
    const routeFor = async (event: RequestEvent) => {
      if (event === context.event) return preparedMatch;
      const known = routed.get(event);
      if (known?.href === event.url.href) return known.match;
      const match = await findRoute(event);
      routed.set(event, { href: event.url.href, match });
      return match;
    };
    const isAction = (
      route: NonNullable<Awaited<ReturnType<typeof findRoute>>>["route"],
      event: RequestEvent,
    ) =>
      request.method === "POST" &&
      route.leaf !== undefined &&
      (event.url.searchParams.has("/remote") ||
        htmlRequest(request) ||
        request.headers.get("x-velveteen-action") === "true");
    const servesEndpoint = (
      route: NonNullable<Awaited<ReturnType<typeof findRoute>>>["route"],
      event: RequestEvent,
    ) =>
      !!route.endpoint &&
      !isAction(route, event) &&
      (route.leaf === undefined ||
        !["GET", "HEAD"].includes(request.method) ||
        (!isData && !htmlRequest(request)));
    /** What `resolve` would dispatch this event to, in its order: mount, remote, route. */
    const describeTarget = async (event: RequestEvent): Promise<Target> => {
      // One test for a matched route and an unknown address, so a refusal does not tell them apart.
      const readsPage = pageRequest(request, event.url, base);
      const routedPath = async (path: string) => {
        if (!hooks?.reroute) return undefined;
        const address = {
          ...context.event,
          url: new URL(`${base}${path}`, url),
        };
        try {
          await findRoute(address);
        } catch (cause) {
          // Not knowing where the sign-in address leads must not turn a refusal into a failure.
          await publicError(cause, context.event);
          return undefined;
        }
        return routedPaths.get(address);
      };
      const nowhere = {
        kind: "route" as const,
        base,
        routeId: null,
        path: undefined,
        forms: [],
        isRouteId: (value: string) =>
          registry.manifest.routes.some((route) => route.id === value),
        routedPath,
      };
      if (
        unroutable &&
        (event === context.event || event.url.href === unroutable.href)
      )
        return { ...nowhere, readsPage };
      const mounted = findMount(
        owner.mounts,
        base,
        new URL(event.request.url).pathname,
      );
      if (mounted)
        return {
          kind: "mount",
          base,
          readsPage: false,
          checksOwnCallers: mounted.checksOwnCallers,
        };
      if (event.url.pathname.startsWith(`${base}/_remote/`))
        return { kind: "remote", base, readsPage: false };
      const matched = await routeFor(event);
      if (!matched)
        return {
          ...nowhere,
          path: matched === null ? undefined : routedPaths.get(event),
          readsPage,
        };
      // `allow` sees the route that would answer.
      event.params = matched.params;
      event.route = { id: matched.route.id };
      const { route } = matched;
      return {
        ...nowhere,
        routeId: route.id,
        path: routedPaths.get(event),
        forms: isAction(route, event)
          ? event.url.searchParams.getAll("/remote")
          : [],
        readsPage:
          readsPage &&
          route.leaf !== undefined &&
          !servesEndpoint(route, event),
      };
    };
    /** Run every `protect` rule that has not passed this event at this address. */
    const enforce = async (event: RequestEvent) => {
      if (!rules.length) return undefined;
      const passed = checked.get(event);
      // A rule added since this event passed has not seen it.
      if (
        passed?.href === event.url.href &&
        passed.request === event.request &&
        passed.rules === rules.length
      )
        return undefined;
      const target = await describeTarget(event);
      for (const rule of rules) {
        const refusal = await rule.refusal(event, target, expose);
        if (refusal) return refusal;
      }
      checked.set(event, {
        href: event.url.href,
        request: event.request,
        rules: rules.length,
      });
      return undefined;
    };
    const gate: Gate = {
      async protect(rule, event) {
        rules.push(rule);
        return enforce(event);
      },
    };
    Object.assign(context.event, { [gateKey]: gate });
    const permits = async (
      names: readonly string[],
      event: RequestEvent,
    ): Promise<boolean> => {
      for (const rule of rules)
        if (!(await rule.permits(event, names, expose))) return false;
      return true;
    };
    const resolve = async (
      event: RequestEvent = context.event,
    ): Promise<Response> => {
      try {
        // Ahead of the mounts, which an address that cannot be routed never reaches.
        // A copy of the event is the same address; one given another URL is routed afresh.
        if (
          unroutable &&
          (event === context.event || event.url.href === unroutable.href)
        ) {
          unroutable.answered = true;
          throw unroutable.cause;
        }
        // A handler after `protect` may have changed where this goes.
        const refusal = await enforce(event);
        if (refusal) return refusal;
        const mounted = dispatchMount(
          owner.mounts,
          base,
          event.request,
          controller.signal,
          owner.closed,
          event.waitUntil,
        );
        if (mounted !== undefined) {
          owner.active.add(controller);
          return await mounted;
        }
        if (event.url.pathname.startsWith(`${base}/_remote/`)) {
          return dispatchRemote(options.remotes ?? {}, request, event, {
            publicError,
            admitted: true,
            permits: rules.length
              ? (names) => permits(names, event)
              : undefined,
          });
        }
        const matched = await routeFor(event);
        if (matched === null) return new Response("Not Found", { status: 404 });
        if (!matched) {
          if (!pageRequest(event.request, event.url, base))
            return respond(event);
          const restricted = uncached(event);
          // Also what `getRequestEvent` answers in those loads.
          event = restricted;
          return await requestContext.run(restricted, () =>
            unmatched(restricted),
          );
        }
        event.params = matched.params;
        event.route = { id: matched.route.id };
        const route = matched.route;
        const routeOptions = await resolvePageOptions(registry, route);
        const pathname = event.url.pathname;
        const canonical = servedPathname(
          pathname,
          routeOptions.trailingSlash,
          base,
        );
        if (canonical !== pathname) {
          const destination = new URL(event.url);
          destination.pathname = canonical;
          return new Response(null, {
            status: 308,
            headers: { location: destination.href },
          });
        }
        const hasRemoteForm = event.url.searchParams.has("/remote");
        const action = isAction(route, event);
        if (servesEndpoint(route, event)) {
          const module = await registryNode(registry, route.node).endpoint!();
          const methods = Object.keys(module).filter((name) =>
            /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name),
          );
          if (methods.includes("GET") && !methods.includes("HEAD"))
            methods.push("HEAD");
          if (!methods.includes("OPTIONS")) methods.push("OPTIONS");
          const handler =
            module[request.method] ??
            (request.method === "HEAD" ? module.GET : undefined);
          if (request.method === "OPTIONS" && !handler)
            return new Response(null, {
              status: 204,
              headers: { allow: methods.join(", ") },
            });
          if (typeof handler !== "function")
            return new Response("Method Not Allowed", {
              status: 405,
              headers: { allow: methods.join(", ") },
            });
          const result: unknown = await handler(event);
          if (!(result instanceof Response))
            throw new TypeError("Endpoint must return a Response");
          return result;
        }
        if (!["GET", "HEAD"].includes(request.method) && !action)
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { allow: "GET, HEAD" },
          });
        const prepared = await preparePage(
          registry,
          route,
          event,
          base,
          generation.manifest.routes[route.id],
        );
        payload = prepared.payload;
        if (options.prerendering) payload.prerendered = true;
        if (origin !== undefined) payload.origin = origin;
        if (action) {
          const submit = async () => {
            if (hasRemoteForm)
              return runRemoteForm(options.remoteForms ?? {}, event);
            const module = await registryNode(
              registry,
              route.leaf!,
            ).pageServer?.();
            return runAction(module?.actions, event);
          };
          const result = await (trace ? trace.action(event, submit) : submit());
          payload.form = result.data ?? null;
          payload.status = result.status;
        }
        if (isData || payload.options.ssr) {
          let selection: string[] | undefined;
          if (isData && request.headers.has("x-velveteen-loads")) {
            try {
              const parsed: unknown = JSON.parse(
                request.headers.get("x-velveteen-loads")!,
              );
              if (
                !Array.isArray(parsed) ||
                !parsed.every((key) => typeof key === "string")
              )
                throw new TypeError();
              if (!reroutedEvents.has(event)) {
                if (
                  parsed.some(
                    (key) => !payload.nodes.some((node) => node.key === key),
                  )
                )
                  throw new TypeError();
                selection = parsed;
              }
            } catch {
              return new Response("Invalid load selection", { status: 400 });
            }
          }
          await runServerLoads(
            payload,
            prepared.modules,
            event,
            selection,
            trace?.loads("server.load", event),
          );
        }
        return await respond(event);
      } catch (error) {
        return failed(error, event);
      }
    };
    try {
      const response = await abortable(
        requestContext.run(context.event, async () => {
          try {
            try {
              preparedMatch = context.event.url.pathname.startsWith(
                `${base}/_remote/`,
              )
                ? null
                : await findRoute(context.event);
            } catch (cause) {
              const { href } = context.event.url;
              unroutable = { cause, href, answered: false };
              // Its error page stays `private, no-store`, whatever `handle` declares.
              context.event.setHeaders = uncached({
                ...context.event,
              }).setHeaders;
            }
            if (preparedMatch) {
              context.event.params = preparedMatch.params;
              context.event.route = { id: preparedMatch.route.id };
            }
            try {
              return await (hooks?.handle?.({
                event: context.event,
                resolve: (event = context.event) =>
                  requestContext.run(event, () => resolve(event)),
              }) ?? resolve());
            } finally {
              // A hook that answered by itself would otherwise leave the failure unreported.
              if (
                unroutable &&
                !unroutable.answered &&
                !getControl(unroutable.cause)
              )
                await publicError(unroutable.cause, context.event);
            }
          } catch (error) {
            return failed(error, context.event);
          }
        }),
        controller.signal,
      );
      const owned = keepPrivate(context.apply(response), exposure);
      sentToSharedCaches =
        offeredToSharedCaches(owned.headers) &&
        ["GET", "HEAD"].includes(request.method);
      const status =
        isData && owned.headers.get("content-type")?.startsWith(dataMediaType)
          ? payload.status
          : owned.status;
      return ownResponse(
        owned,
        controller,
        release,
        request.method === "HEAD",
        trace && ((outcome) => trace.finish(outcome, status, payload.routeId)),
      );
    } catch (error) {
      const canceled = controller.signal.aborted;
      controller.abort(error);
      trace?.finish(
        canceled ? "canceled" : "error",
        undefined,
        payload.routeId,
      );
      release();
      throw error;
    }
  };
  return {
    fetch: (request: Request, context?: BackgroundContext) =>
      dispatch(request, undefined, undefined, context),
    routes: filesystemAssets ?? {},
    async replaceGeneration(
      nextGeneration: ApplicationOptions["generation"],
      nextRegistry?: ServerRegistry,
    ) {
      if (!ownsMounts || disposed || retirement || replacing)
        throw new Error("Application cannot replace generation");
      replacing = true;
      try {
        const next = await createGeneration(
          { ...options, generation: nextGeneration, registry: nextRegistry },
          owner,
        );
        if (disposed || retirement)
          throw new Error("Application cannot replace generation");
        ownsMounts = false;
        next[adoptMounts]();
        return next;
      } finally {
        replacing = false;
      }
    },
    [adoptMounts]() {
      ownsMounts = true;
    },
    retire() {
      retirement ??= Promise.withResolvers<void>();
      if (active.size === 0) retirement.resolve();
      return retirement.promise;
    },
    async dispose() {
      disposed = true;
      for (const controller of active)
        controller.abort(
          new DOMException("Application disposed", "AbortError"),
        );
      if (ownsMounts) await owner.close();
    },
  };
}
