import type { RemoteDefinitions } from "../remote/server.ts";
import type { RemoteForms } from "../remote/forms.ts";
import type { Component } from "svelte";
import type { ProductionGeneration } from "../build/manifest-types.ts";
import type { RouteParameterValue } from "../routing/manifest-types.ts";
import type {
  Data,
  Fetch,
  PublicError,
  RootProps,
  RuntimeRegistry,
  UniversalLoadEvent,
} from "../data/contract.ts";
import type { RequestTraceSpan } from "./tracing.ts";

declare global {
  /** Application declarations can add fields to the request-local record. */
  interface VelveteenLocals {
    [key: string]: unknown;
  }
  /**
   * What `createApplication`'s `platform` option holds, such as a Worker's bindings. Applications
   * declare its members; reading one they have not declared is a type error.
   */
  // eslint-disable-next-line typescript-eslint/no-empty-object-type -- empty until an application declares it; an index signature would accept any name.
  interface VelveteenPlatform {}
}

export type CookieOptions = {
  path: string;
  domain?: string;
  expires?: Date;
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "strict" | "lax" | "none";
  partitioned?: boolean;
};
type Cookies = {
  get(name: string): string | undefined;
  getAll(): { name: string; value: string }[];
  set(name: string, value: string, options: CookieOptions): void;
  delete(name: string, options: CookieOptions): void;
};
export type RequestEvent = {
  request: Request;
  url: URL;
  params: Record<string, RouteParameterValue>;
  route: { id: string | null };
  locals: Partial<VelveteenLocals>;
  cookies: Cookies;
  /** The application's `platform` option, typed by what it declares on {@link VelveteenPlatform}. */
  platform: VelveteenPlatform;
  fetch: Fetch;
  setHeaders(this: void, headers: Record<string, string>): void;
  getClientAddress(): string;
  signal: AbortSignal;
  /**
   * Keep `work` alive after the response has been sent. With a {@link BackgroundContext} the work
   * goes to the host's `waitUntil`; without one the server holds it until it settles. A rejection
   * reaches `handleError` either way.
   */
  waitUntil(this: void, work: Promise<unknown>): void;
};
/**
 * The host's way to keep work alive after a response, passed as the second argument of an
 * application's `fetch`. A Cloudflare Worker passes the `ctx` of its `fetch` handler.
 */
export type BackgroundContext = {
  waitUntil(work: Promise<unknown>): void;
};
export type ServerLoadEvent = RequestEvent &
  Pick<UniversalLoadEvent, "parent" | "depends" | "untrack">;
type ServerLoad = (
  event: ServerLoadEvent,
) => Data | void | Promise<Data | void>;
export type ServerModule = { load?: ServerLoad; ssr?: boolean; csr?: boolean };
export type ServerHooks = {
  init?(): void | Promise<void>;
  /**
   * Runs for every request the application routes, including one whose address it cannot route,
   * such as broken percent-encoding. `event.route.id` is then `null`, `params` is empty, `url` is
   * as received, so decoding its pathname can throw, and `resolve()` answers with the failure.
   */
  handle?(input: {
    event: RequestEvent;
    resolve: (event?: RequestEvent) => Promise<Response>;
  }): Response | Promise<Response>;
  /**
   * Answers each `event.fetch` call. `request` holds the headers the call set. The person's
   * `cookie` and `authorization` headers are on `event.request`, and `fetch` adds them to a request
   * for one of the application's own addresses when it sends it.
   */
  handleFetch?(input: {
    event: RequestEvent;
    request: Request;
    fetch: Fetch;
  }): Response | Promise<Response>;
  handleError?(input: {
    event: RequestEvent;
    error: unknown;
    status: number;
    message: string;
  }): PublicError | void | Promise<PublicError | void>;
  reroute?(input: {
    url: URL;
    fetch: Fetch;
  }): string | void | Promise<string | void>;
};
export type ServerRegistry = RuntimeRegistry & {
  Root: Component<RootProps>;
  render(
    component: Component<RootProps>,
    options: { props: RootProps },
  ): { body: string; head: string };
};
/** How a request reached a mounted handler. */
export type FetchArrival = {
  /**
   * `true` when the request arrived on one of the mount's declared root paths with its public URL
   * unchanged; `false` when it arrived under the mount's application-relative path with the prefix
   * stripped.
   */
  root: boolean;
  /** The request's {@link RequestEvent.waitUntil}. */
  waitUntil(this: void, work: Promise<unknown>): void;
};
/** What a mount is told when it starts. */
export type MountStart = {
  /** The application's `publicOrigin`. */
  publicOrigin: string;
  /** The mount's full public path: the application's base path followed by the mount's path. */
  mountPath: string;
};
/**
 * Serves a request for a mount. The optional second argument says how the request arrived, so one
 * service shared between a mount and root paths can tell the two apart. A handler may ignore it.
 */
export type FetchHandler = (
  request: Request,
  arrival?: FetchArrival,
) => Response | Promise<Response>;
/** A host-owned source for the public assets named in a production manifest. */
export type AssetSource = {
  get(
    url: URL,
    request: Request,
  ): Response | undefined | Promise<Response | undefined>;
};
/** A host binding that can serve a Request, such as a Workers ASSETS binding. */
export type AssetFetcher = {
  fetch(request: Request): Response | Promise<Response>;
};
export type FetchService =
  FetchHandler | { fetch: FetchHandler; close?: () => void | Promise<void> };
/** One service with an application-relative mount and exact public root paths. */
export type FetchServiceGroup = {
  rootPaths: (this: void, basePath: string) => readonly string[];
  start: (
    this: void,
    mount: MountStart,
  ) => FetchService | Promise<FetchService>;
  /**
   * `true` when the service authorizes every request itself, so `protect` lets requests for the
   * mount and its root paths through. Without it they are private.
   */
  checksOwnCallers?: boolean;
};
export type ApplicationOptions = {
  /**
   * The one address the application answers at: exactly an HTTPS origin, or an HTTP loopback
   * origin (`localhost`, `*.localhost`, `127.0.0.0/8` or `[::1]`), as `new URL(value).origin`
   * writes it. Anything else throws when the application is created. A request for another host
   * is refused with 421, except that a `GET` for a page redirects here, and a write from another
   * site is refused with 403. A Worker usually passes its `PUBLIC_ORIGIN` variable, which
   * `velveteen dev` sets to the address it serves.
   */
  publicOrigin: string;
  mounts?:
    | Readonly<
        Record<
          string,
          | ((mount: MountStart) => FetchService | Promise<FetchService>)
          | FetchServiceGroup
        >
      >
    | undefined;
  prerendering?: boolean;
  /** The static host exposes prerendered page data under /_page-data/. */
  staticData?: boolean;
  /** Let client navigation fall back to a full document load. */
  documentFallback?: boolean;
  remotes?: RemoteDefinitions;
  remoteForms?: RemoteForms;
  generation: ProductionGeneration;
  registry?: ServerRegistry | undefined;
  assets?: AssetSource;
  hooks?: ServerHooks | undefined;
  template?: string | undefined;
  /** The public origin that canonical links, share images and the sitemap name, over the one route metadata declares. */
  origin?: string | undefined;
  /** Transform the rendered page head before it is inserted into the document template. */
  transformPageHead?: (head: string) => string;
  /** What the host gives every request as `event.platform`, such as a Worker's `env`. */
  platform?: unknown;
  getClientAddress?: (request: Request) => string;
  filterSerializedResponseHeaders?: (name: string, value: string) => boolean;
  onTrace?: (span: RequestTraceSpan) => void;
};
