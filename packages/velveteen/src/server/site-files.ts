import type { RuntimeRegistry } from "../data/contract.ts";
import {
  declaredMetadata,
  metadataFields,
  metadataOrigin,
} from "../data/metadata.ts";
import { entryPath } from "../prerender/entries.ts";
import type { ClientRouteEntry } from "../routing/manifest-types.ts";
import { matchRoute } from "../routing/match.ts";
import { resolvePageOptions } from "./page-options.ts";
import type { RequestEvent } from "./types.ts";

type Site = {
  registry: RuntimeRegistry;
  basePath: string;
  origin: string | undefined;
};
// A route's bundle carries its own copy of this module, so the key must be shared by name. An
// enumerable property also survives a hook that resolves with a copied event.
const siteKey = Symbol.for("velveteen.site");
export function exposeSite(event: RequestEvent, site: Site): void {
  Object.assign(event, { [siteKey]: site });
}
function siteOf(event: RequestEvent): Site {
  const site = (event as RequestEvent & { [siteKey]?: Site })[siteKey];
  if (!site)
    throw new Error(
      "sitemap() and robots() must handle a Velveteen route's request event",
    );
  return site;
}

type Declared = { origin?: string; canonical?: string; noindex?: boolean };
/**
 * Read what a route declares without a request. A metadata function's result is unknown here, so
 * inherited values stand, unless `named`: then the entry decides what the page's function may change.
 */
async function staticMetadata(
  registry: RuntimeRegistry,
  route: ClientRouteEntry,
  named = false,
): Promise<Declared> {
  const nodes = route.ancestors.map((node) => ({
    node,
    role: "layout" as const,
  }));
  const page =
    route.leaf === undefined
      ? []
      : [{ node: route.leaf, role: "page" as const }];
  const result: Declared = {};
  for (const node of [...nodes, ...page]) {
    const declared = await declaredMetadata(registry, node);
    if (declared === undefined) continue;
    if (typeof declared === "function") {
      if (named && node.role === "page") {
        delete result.noindex;
        delete result.canonical;
      }
      continue;
    }
    const { origin, canonical, noindex } = metadataFields(declared);
    if (origin !== undefined) result.origin = origin;
    if (canonical !== undefined) result.canonical = canonical;
    if (noindex !== undefined) result.noindex = noindex;
  }
  return result;
}

async function siteOrigin(
  { registry, origin }: Site,
  event: RequestEvent,
): Promise<string> {
  if (origin !== undefined) return origin;
  const route = registry.manifest.routes.find(
    ({ id }) => id === event.route.id,
  );
  const declared = route && (await staticMetadata(registry, route));
  if (declared?.origin === undefined)
    throw new Error(
      "The sitemap needs the site's address: export metadata as an object with an origin from the root +layout.ts, or pass origin to createApplication",
    );
  return metadataOrigin(declared.origin);
}

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

export type SitemapOptions = {
  /**
   * Root-relative paths of pages whose routes take parameters, or whose metadata function overrides
   * a layout's `noindex`. A `noindex` or `canonical` in the page's own metadata object still applies.
   */
  entries?: (
    event: RequestEvent,
  ) => readonly string[] | Promise<readonly string[]>;
  /** Root-relative paths to leave out, for pages whose metadata function decides `noindex`. */
  exclude?: readonly string[];
};

/** Answer with every page that takes no parameters, except `noindex` ones, and the given entries. */
export function sitemap({ entries, exclude = [] }: SitemapOptions = {}) {
  return async (event: RequestEvent): Promise<Response> => {
    const site = siteOf(event);
    const { registry, basePath } = site;
    const origin = await siteOrigin(site, event);
    const urls = new Set<string>();
    const add = async (
      route: ClientRouteEntry,
      href: string,
      named = false,
    ) => {
      const { noindex, canonical } = await staticMetadata(
        registry,
        route,
        named,
      );
      // A page that names another as canonical is a duplicate, which a sitemap must not list.
      if (
        !noindex &&
        (canonical === undefined || new URL(canonical, origin).href === href)
      )
        urls.add(href);
    };
    for (const route of registry.manifest.routes) {
      if (route.leaf === undefined || route.params.length) continue;
      const { trailingSlash } = await resolvePageOptions(registry, route);
      const pathname = basePath + entryPath(registry.manifest, route);
      const { href } = new URL(
        trailingSlash === "always" && !pathname.endsWith("/")
          ? `${pathname}/`
          : pathname,
        origin,
      );
      await add(route, href);
    }
    for (const path of (await entries?.(event)) ?? []) {
      if (!path.startsWith("/") || path.startsWith("//"))
        throw new TypeError(
          `Sitemap entry must be a root-relative path, not ${path}`,
        );
      const { href, pathname } = new URL(path, origin);
      const matched =
        pathname === basePath || pathname.startsWith(`${basePath}/`)
          ? matchRoute(
              registry.manifest,
              pathname.slice(basePath.length) || "/",
              registry.matchers,
            )
          : undefined;
      // A mount or a static file may serve an address that no route matches.
      if (matched) await add(matched.route, href, true);
      else urls.add(href);
    }
    for (const path of exclude) urls.delete(new URL(path, origin).href);
    const locations = [...urls].map(
      (url) => `  <url><loc>${escapeXml(url)}</loc></url>\n`,
    );
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locations.join("")}</urlset>\n`,
      { headers: { "content-type": "application/xml; charset=utf-8" } },
    );
  };
}

export type RobotsOptions = {
  /** Root-relative path prefixes crawlers should skip. */
  disallow?: readonly string[];
};

/** Allow every path not disallowed, and name the sitemap when there is a `/sitemap.xml` route. */
export function robots({ disallow = [] }: RobotsOptions = {}) {
  return async (event: RequestEvent): Promise<Response> => {
    const site = siteOf(event);
    const { registry, basePath } = site;
    // Paths are allowed by default, and an explicit `Allow: /` would win over `Disallow: /`.
    const rules = disallow.length
      ? disallow.map((path) => `Disallow: ${path}`)
      : ["Allow: /"];
    const lines = ["User-agent: *", ...rules];
    const hasSitemap = registry.manifest.routes.some(
      (route) =>
        route.endpoint &&
        !route.params.length &&
        entryPath(registry.manifest, route) === "/sitemap.xml",
    );
    if (hasSitemap)
      lines.push(
        "",
        `Sitemap: ${await siteOrigin(site, event)}${basePath}/sitemap.xml`,
      );
    return new Response(`${lines.join("\n")}\n`, {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  };
}
