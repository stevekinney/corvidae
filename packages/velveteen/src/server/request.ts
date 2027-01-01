import type { Fetch } from "../data/contract.ts";
import { loadRequest } from "../data/fetch.ts";
import type { ApplicationOptions, RequestEvent } from "./types.ts";
import {
  createCookie,
  decodeCookieValue,
  parseRequestCookies,
  parseSetCookie,
  serializeCookie,
  type ServerCookie,
} from "./cookies.ts";

export function createEvent(
  request: Request,
  url: URL,
  signal: AbortSignal,
  /** Answers a request for an own address. `crossSite` says that a foreign address led there. */
  dispatch: (
    input: RequestInfo | URL,
    init?: RequestInit,
    crossSite?: boolean,
  ) => Promise<Response>,
  options: ApplicationOptions,
  delivery: {
    /** The request as the host delivered it, which is what `getClientAddress` knows. */
    original: Request;
    waitUntil: RequestEvent["waitUntil"];
  },
) {
  const jar = parseRequestCookies(request.headers.get("cookie") ?? "");
  type CookieScope = {
    cookie: ServerCookie;
    /** What a nested request's `Cookie` header holds for it. */
    pair: string;
    path: string;
    secure: boolean;
    domain?: string | undefined;
    expires?: Date | undefined;
    expiresAt?: number | undefined;
  };
  /** The last state of each cookie, for the requests that follow. */
  const cookieScopes = new Map<string, CookieScope>();
  /** What the browser receives as `Set-Cookie`, in order. */
  let setCookies: { key: string; header: string; nested: boolean }[] = [];
  /** The headers behind the nested ones, as sent. A response the application returns holds them. */
  const received = new Set<string>();
  /** The headers of the nested responses whose cookies are not stored. */
  const dropped = new Set<string>();
  /** Which of the two a response is, because both kinds can hold the same header. */
  const isStored = new WeakMap<Response, boolean>();
  const headers = new Headers();
  const domainMatches = (domain: string | undefined, hostname: string) => {
    if (!domain) return true;
    const normalized = domain.toLowerCase().replace(/^\./, "");
    const host = hostname.toLowerCase();
    return host === normalized || host.endsWith(`.${normalized}`);
  };
  const pathMatches = (path: string, pathname: string) =>
    pathname === path ||
    pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
  const scopeKey = (name: string, path: string, domain?: string) =>
    JSON.stringify([name, domain?.toLowerCase().replace(/^\./, ""), path]);
  /** `Max-Age` outranks `Expires`, as in RFC 6265. */
  const isExpired = ({ expires, expiresAt }: CookieScope) => {
    const end = expiresAt ?? expires?.getTime();
    return end !== undefined && end <= Date.now();
  };
  /**
   * Every header of a nested response goes to the browser, which may refuse one and keep another.
   * One that the application gives takes the place of its own earlier one, unless a nested one for
   * the same cookie came between: it then goes last, so that it wins.
   */
  const addSetCookie = (key: string, header: string, nested: boolean) => {
    const last = setCookies.findLast((other) => other.key === key);
    if (!nested && last && !last.nested) {
      last.header = header;
      return;
    }
    if (!nested)
      setCookies = setCookies.filter(
        (other) => other.nested || other.key !== key,
      );
    setCookies.push({ key, header, nested });
  };
  /** Keeps a cookie for the requests that follow, and for the browser. */
  const storeCookie = (
    cookie: ServerCookie,
    source: URL,
    path: string,
    sent: { pair: string; header: string; nested: boolean },
  ) => {
    if (!domainMatches(cookie.domain, source.hostname)) return undefined;
    const scope: CookieScope = {
      cookie,
      pair: sent.pair,
      path,
      secure: cookie.secure ?? false,
      domain: cookie.domain,
      expires: cookie.expires,
      expiresAt:
        cookie.maxAge === undefined
          ? undefined
          : Date.now() + cookie.maxAge * 1000,
    };
    const key = scopeKey(cookie.name, path, cookie.domain);
    cookieScopes.set(key, scope);
    addSetCookie(key, sent.header, sent.nested);
    return scope;
  };
  const changeCookie = (cookie: ServerCookie, path: string) => {
    const stored = storeCookie(cookie, url, path, {
      pair: `${cookie.name}=${encodeURIComponent(cookie.value)}`,
      header: serializeCookie(cookie),
      nested: false,
    });
    if (stored)
      jar.set(cookie.name, isExpired(stored) ? undefined : cookie.value);
  };
  const event: RequestEvent = {
    request,
    url,
    signal,
    params: {},
    route: { id: null },
    locals: {},
    platform: options.platform as VelveteenPlatform,
    waitUntil: delivery.waitUntil,
    cookies: {
      get: (name) => jar.get(name) ?? undefined,
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name, value, attributes) => {
        const cookie = createCookie(
          name,
          value,
          attributes,
          url.protocol === "https:",
        );
        changeCookie(cookie, attributes.path);
      },
      delete: (name, attributes) => {
        const cookie = createCookie(
          name,
          "",
          { ...attributes, maxAge: 0 },
          url.protocol === "https:",
        );
        changeCookie(cookie, attributes.path);
      },
    },
    fetch: async (input, init) => {
      const initial = loadRequest(input, init, url.href, signal);
      const withOrigin = (candidate: Request) => {
        if (
          new URL(candidate.url).origin === url.origin &&
          !candidate.headers.has("origin")
        )
          candidate.headers.set("origin", url.origin);
        return candidate;
      };
      /**
       * Adds the person's headers to a request about to be sent, by the address it is sent to.
       * `ambient` names the headers added here, so that a redirect replaces only those.
       */
      const withPerson = (
        candidate: Request,
        credentials: RequestCredentials,
        ambient: Set<string>,
        previous?: Request,
      ) => {
        const target = new URL(candidate.url);
        if (previous) {
          for (const name of ambient) candidate.headers.delete(name);
          if (target.origin !== new URL(previous.url).origin)
            for (const name of [
              "cookie",
              "authorization",
              "proxy-authorization",
            ])
              candidate.headers.delete(name);
        }
        withOrigin(candidate);
        if (target.origin === url.origin && credentials !== "omit") {
          if (!candidate.headers.has("cookie")) {
            const scopedNames = new Set(
              [...cookieScopes.values()].map(({ cookie }) => cookie.name),
            );
            const ambientCookies = jar.received
              .filter(({ name }) => !scopedNames.has(name))
              .map(({ pair }) => pair);
            const scoped = [...cookieScopes.values()]
              .filter((scope) => {
                if (!pathMatches(scope.path, target.pathname)) return false;
                if (scope.secure && target.protocol !== "https:") return false;
                if (!domainMatches(scope.domain, target.hostname)) return false;
                return !isExpired(scope);
              })
              .toSorted((left, right) => right.path.length - left.path.length)
              .map(({ pair }) => pair);
            const value = [...scoped, ...ambientCookies].join("; ");
            if (value) {
              candidate.headers.set("cookie", value);
              ambient.add("cookie");
            }
          }
          if (
            !candidate.headers.has("authorization") &&
            request.headers.has("authorization")
          ) {
            candidate.headers.set(
              "authorization",
              request.headers.get("authorization")!,
            );
            ambient.add("authorization");
          }
        }
        return candidate;
      };
      const acceptCookies = (
        response: Response,
        responseURL: string,
        credentials: RequestCredentials,
      ) => {
        const stores =
          credentials !== "omit" && new URL(responseURL).origin === url.origin;
        isStored.set(response, stores);
        if (!stores) {
          for (const header of response.headers.getSetCookie())
            dropped.add(header);
          return;
        }
        for (const header of response.headers.getSetCookie()) {
          const cookie = parseSetCookie(header);
          if (!cookie) continue;
          const responseURLObject = new URL(responseURL);
          // A `Path` attribute ends at a semicolon, so the folder is taken from what precedes one.
          const [responsePath = ""] = responseURLObject.pathname.split(";");
          const defaultPath =
            responsePath.slice(0, responsePath.lastIndexOf("/")) || "/";
          const stored = storeCookie(
            cookie,
            responseURLObject,
            cookie.path ?? defaultPath,
            {
              pair: `${cookie.name}=${cookie.value}`,
              // The browser would read an absent path against the page's address instead.
              header:
                cookie.path === undefined
                  ? `${header}; Path=${defaultPath}`
                  : header,
              nested: true,
            },
          );
          if (!stored) continue;
          received.add(header);
          jar.set(
            cookie.name,
            isExpired(stored) ? undefined : decodeCookieValue(cookie.value),
          );
        }
      };
      const network: Fetch = async (networkInput, networkOptions) => {
        const loaded = loadRequest(
          networkInput,
          networkOptions,
          url.href,
          signal,
        );
        // A request built from another loses this field, so the call's own choice decides.
        let credentials: RequestCredentials =
          initial.credentials === "omit" ? "omit" : loaded.credentials;
        // After a hop to a foreign address, what follows by redirect counts as sent from there.
        let crossSite = false;
        const ambient = new Set<string>();
        let target = withPerson(loaded, credentials, ambient);
        for (let redirects = 0; ; redirects++) {
          target.signal.throwIfAborted();
          const hasBody = target.method !== "GET" && target.method !== "HEAD";
          const preservedBody = hasBody ? target.clone() : undefined;
          const isOwn = new URL(target.url).origin === url.origin;
          // Also for the own host over another scheme.
          const placed = new URL(target.url);
          placed.protocol = url.protocol;
          if (crossSite && placed.origin === url.origin) {
            target.headers.set("origin", "null");
            target.headers.set("sec-fetch-site", "cross-site");
          }
          const response = isOwn
            ? await dispatch(target, undefined, crossSite)
            : await globalThis.fetch(target, { redirect: "manual" });
          acceptCookies(response, target.url, credentials);
          if (!isOwn) {
            crossSite = true;
            credentials = "omit";
          }
          if (![301, 302, 303, 307, 308].includes(response.status)) {
            void preservedBody?.body?.cancel().catch(() => {});
            return response;
          }
          const location = response.headers.get("location");
          if (!location || target.redirect === "manual") {
            void preservedBody?.body?.cancel().catch(() => {});
            return response;
          }
          if (target.redirect === "error" || redirects >= 20) {
            void preservedBody?.body?.cancel().catch(() => {});
            await response.body?.cancel();
            throw new TypeError(
              target.redirect === "error"
                ? "Redirect encountered"
                : "Maximum redirect count exceeded",
            );
          }
          const nextUrl = new URL(location, target.url);
          const method =
            (response.status === 303 &&
              !["GET", "HEAD"].includes(target.method)) ||
            ((response.status === 301 || response.status === 302) &&
              target.method === "POST")
              ? "GET"
              : target.method;
          const body =
            method === "GET" || method === "HEAD"
              ? undefined
              : await preservedBody?.arrayBuffer();
          if (!body) void preservedBody?.body?.cancel().catch(() => {});
          await response.body?.cancel();
          const redirectedHeaders = new Headers(target.headers);
          if (method !== target.method)
            for (const name of [
              "content-type",
              "content-length",
              "content-encoding",
              "content-language",
              "content-location",
            ])
              redirectedHeaders.delete(name);
          if (!["http:", "https:"].includes(nextUrl.protocol))
            throw new TypeError("Invalid fetch redirect protocol");
          target = withPerson(
            loadRequest(
              nextUrl,
              {
                method,
                headers: redirectedHeaders,
                ...(body === undefined ? {} : { body }),
                credentials,
                redirect: target.redirect,
                signal: target.signal,
              },
              url.href,
              signal,
            ),
            credentials,
            ambient,
            target,
          );
        }
      };
      const response = await (options.hooks?.handleFetch?.({
        event,
        request: withOrigin(initial),
        fetch: network,
      }) ?? network(initial));
      return response;
    },
    setHeaders(values) {
      for (const [name, value] of Object.entries(values)) {
        if (name.toLowerCase() === "set-cookie")
          throw new Error("Use cookies.set for Set-Cookie");
        if (headers.has(name))
          throw new Error(`Duplicate response header: ${name}`);
        headers.set(name, value);
      }
    },
    getClientAddress() {
      if (!options.getClientAddress)
        throw new Error("Client address is unavailable");
      return options.getClientAddress(delivery.original);
    },
  };
  return {
    event,
    apply(response: Response) {
      // A WebSocket upgrade cannot be rebuilt: workerd accepts no other 101 response.
      if (response.status === 101) return response;
      const combined = new Headers(response.headers);
      // A nested response that the application returns, or a copy of it, holds cookies that are
      // stored here too: the stored ones take their place, between what surrounds them.
      const held = combined.getSetCookie();
      // A copy doesn't say which response it was, so it keeps a header that both kinds sent.
      const isNested = (header: string) =>
        received.has(header) &&
        (isStored.get(response) ?? !dropped.has(header));
      const last = held.findLastIndex(isNested);
      const end = last < 0 ? held.length : last;
      combined.delete("set-cookie");
      for (const header of [
        ...held.slice(0, end).filter((other) => !isNested(other)),
        ...setCookies.map((stored) => stored.header),
        ...held.slice(end + 1),
      ])
        combined.append("set-cookie", header);
      for (const [name, value] of headers) combined.set(name, value);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: combined,
      });
    },
  };
}
