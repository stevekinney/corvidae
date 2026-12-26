/**
 * Private unless listed (COR-3530). `protect` holds the rule; the application says what a request
 * would reach, from the same matching it dispatches on, so no second matcher decides here.
 */
import { redirect } from "../data/errors.ts";
import { validRemoteName } from "../remote/protocol.ts";
import type { RequestEvent, ServerHooks } from "./types.ts";

/** What `protect` makes public, and what it does about everything else. */
export type ProtectOptions = {
  /**
   * What anyone may reach. A string that starts with `/` is a route id, such as `/blog/[slug]`, or
   * a path such as `/blog/hello`, without the base path. A path names the address the request is
   * served from, after `reroute`. Any other string is the name of a remote query, command or form.
   */
  public: readonly string[];
  /**
   * Whether this caller may reach what is not listed. Only `true` passes; anything else, a throw
   * included, refuses.
   */
  allow: (event: RequestEvent) => boolean | Promise<boolean>;
  /**
   * The path of the sign-in page, without the base path, query or fragment. That page is always
   * public. A refused `GET` or `HEAD` for a page or its data is redirected there, with the path
   * and query it asked for as `returnTo`.
   */
  signIn: string;
};

/** What a request would reach, as the application would dispatch it. */
export type Target = {
  base: string;
  /** Whether a refusal is a redirect to sign in rather than a 401. */
  readsPage: boolean;
} & (
  | { kind: "mount"; checksOwnCallers: boolean }
  /** `dispatchRemote` asks about the names, once it has read them. */
  | { kind: "remote" }
  | {
      kind: "route";
      routeId: string | null;
      /** The routed path, normalized; `undefined` when the request cannot be routed. */
      path: string | undefined;
      /** The remote forms the request would submit. */
      forms: readonly string[];
      isRouteId: (value: string) => boolean;
      /** The path another address of this application is routed to. */
      routedPath: (path: string) => Promise<string | undefined>;
    }
);
/** How much the response to this request has to be kept out of caches. */
export type Exposure = "private" | "refused";
/**
 * Records it. `false` when this request was made by one whose shared-cacheable response has
 * already gone out, so nothing private may be read for it.
 */
type Expose = (exposure: Exposure) => boolean;
export type Rule = {
  refusal(
    event: RequestEvent,
    target: Target,
    expose: Expose,
  ): Promise<Response | undefined>;
  /** Whether this caller may run every one of these remote functions. */
  permits(
    event: RequestEvent,
    names: readonly string[],
    expose: Expose,
  ): Promise<boolean>;
};
export type Gate = {
  /** Apply `rule` to this request from now on, and to this event now. */
  protect(rule: Rule, event: RequestEvent): Promise<Response | undefined>;
};
/** Symbol identity survives separately bundled application and host modules. */
export const gateKey = Symbol.for("velveteen.protection");
type Gated = RequestEvent & { [gateKey]?: Gate };

/** One spelling of a path, as route matching reads it: decoded, without a trailing slash. */
export function routedSpelling(pathname: string): string | undefined {
  try {
    const decoded = pathname.split("%25").map(decodeURI).join("%25");
    return decoded.length > 1 && decoded.endsWith("/")
      ? decoded.slice(0, -1)
      : decoded;
  } catch {
    return undefined;
  }
}

/** `//host`, a backslash and their encodings can name another site once a browser reads them. */
const onThisSite = (path: string) => /^\/(?![/\\]|%2f|%5c)/i.test(path);

/**
 * A `handle` hook that refuses everything `public` does not list, unless `allow` says this caller
 * may have it. It covers pages, page data, actions, endpoints, mounts and remote functions. A
 * prerendered page and a static asset are served without it.
 */
export function protect(
  options: ProtectOptions,
): NonNullable<ServerHooks["handle"]> {
  const { allow, signIn } = options;
  const signInPath = /^\/(?![/\\])[^?#\\]*$/.test(signIn)
    ? routedSpelling(signIn)
    : undefined;
  if (signInPath === undefined)
    throw new TypeError(`protect: signIn must be a path, not ${signIn}`);
  const addresses = new Set<string>();
  const paths = new Set<string>();
  const names = new Set<string>();
  for (const entry of options.public) {
    if (validRemoteName(entry)) names.add(entry);
    else {
      const path = entry.startsWith("/") ? routedSpelling(entry) : undefined;
      if (path === undefined)
        throw new TypeError(
          `protect: public takes route ids, paths and remote names, not ${entry}`,
        );
      addresses.add(entry);
      paths.add(path);
    }
  }

  /** An application written in JavaScript can answer with anything; only `true` passes. */
  const allows = async (event: RequestEvent) => {
    const answer: unknown = await allow(event);
    return answer === true;
  };
  const passes = async (event: RequestEvent, expose: Expose) => {
    if (!expose("private")) {
      expose("refused");
      return false;
    }
    let passed = false;
    try {
      passed = await allows(event);
    } finally {
      if (!passed) expose("refused");
    }
    return passed;
  };
  const isPublic = async (target: Target) => {
    if (target.kind === "mount") return target.checksOwnCallers;
    if (target.kind === "remote") return true;
    const { routeId, path, forms } = target;
    if (!forms.every((name) => names.has(name))) return false;
    if (routeId !== null && addresses.has(routeId)) return true;
    if (path === undefined) return false;
    // A route id in the list names that route alone, never another that a path spelled like it
    // reaches.
    if (paths.has(path) && !path.includes("[") && !target.isRouteId(path))
      return true;
    return (
      path === signInPath || path === (await target.routedPath(signInPath))
    );
  };
  const rule: Rule = {
    async refusal(event, target, expose) {
      if ((await isPublic(target)) || (await passes(event, expose)))
        return undefined;
      if (!target.readsPage)
        return new Response("Unauthorized", { status: 401 });
      const asked = `${event.url.pathname}${event.url.search}`;
      redirect(
        303,
        `${target.base}${signIn}${onThisSite(asked) ? `?returnTo=${encodeURIComponent(asked)}` : ""}`,
      );
    },
    async permits(event, requested, expose) {
      return (
        requested.every((name) => names.has(name)) || passes(event, expose)
      );
    },
  };

  return async ({ event, resolve }) => {
    const gate = (event as Gated)[gateKey];
    // Without the application's record nothing says what this is for, so it is private.
    if (!gate)
      return (await allows(event))
        ? resolve(event)
        : new Response("Unauthorized", {
            status: 401,
            headers: { "cache-control": "private, no-store" },
          });
    return (await gate.protect(rule, event)) ?? resolve(event);
  };
}
