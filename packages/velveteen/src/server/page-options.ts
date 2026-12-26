import type { ClientRouteEntry } from "../routing/manifest-types.ts";
import type { RuntimeRegistry } from "../data/contract.ts";
import { registryNode } from "../data/registry-node.ts";

export type PageOptions = {
  prerender: boolean | "auto";
  ssr: boolean;
  csr: boolean;
  trailingSlash: "always" | "never" | "ignore";
};

const defaults: PageOptions = {
  prerender: false,
  ssr: true,
  csr: true,
  trailingSlash: "never",
};

/** The path a page answers at. The server redirects its other spelling here. */
export const servedPathname = (
  pathname: string,
  trailingSlash: PageOptions["trailingSlash"],
  base: string,
): string => {
  if (trailingSlash === "always" && !pathname.endsWith("/"))
    return `${pathname}/`;
  if (
    trailingSlash === "never" &&
    pathname.endsWith("/") &&
    pathname !== `${base}/`
  )
    return pathname.slice(0, -1);
  return pathname;
};

const readModule = async (loader: (() => Promise<unknown>) | undefined) => {
  if (!loader) return {};
  const value: unknown = await loader();
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
};

const apply = (target: PageOptions, value: Record<string, unknown>) => {
  if ("prerender" in value) {
    if (![true, false, "auto"].includes(value.prerender as never))
      throw new TypeError("prerender must be true, false, or auto");
    target.prerender = value.prerender as PageOptions["prerender"];
  }
  for (const key of ["ssr", "csr"] as const)
    if (key in value) {
      if (typeof value[key] !== "boolean")
        throw new TypeError(`${key} must be a boolean`);
      target[key] = value[key];
    }
  if ("trailingSlash" in value) {
    if (!["always", "never", "ignore"].includes(value.trailingSlash as string))
      throw new TypeError("trailingSlash must be always, never, or ignore");
    target.trailingSlash = value.trailingSlash as PageOptions["trailingSlash"];
  }
};

/** The browser cannot read a server module, so its metadata would go stale on the first navigation. */
const applyServer = (
  target: PageOptions,
  value: Record<string, unknown>,
  route: ClientRouteEntry,
) => {
  if ("metadata" in value)
    throw new TypeError(
      `Route ${route.id} exports metadata from a server module; export it from +page.ts or +layout.ts`,
    );
  apply(target, value);
};

/** Resolve inherited route options from universal and server route modules. */
export async function resolvePageOptions(
  registry: RuntimeRegistry,
  route: ClientRouteEntry,
): Promise<PageOptions & { entries?: unknown }> {
  const result: PageOptions & { entries?: unknown } = { ...defaults };
  let entries: unknown;
  for (const index of route.ancestors) {
    const [server, universal] = await Promise.all([
      readModule(registryNode(registry, index).layoutServer),
      readModule(registryNode(registry, index).layoutUniversal),
    ]);
    applyServer(result, server, route);
    apply(result, universal);
  }
  if (route.leaf !== undefined) {
    const [server, universal] = await Promise.all([
      readModule(registryNode(registry, route.leaf).pageServer),
      readModule(registryNode(registry, route.leaf).pageUniversal),
    ]);
    applyServer(result, server, route);
    apply(result, universal);
    if ("entries" in universal) entries = universal.entries;
    if ("entries" in server) entries = server.entries;
  } else if (route.endpoint) {
    // An unmatched address has neither a page nor an endpoint, only the root layout's options.
    const endpoint = await readModule(
      registryNode(registry, route.node).endpoint,
    );
    apply(result, endpoint);
    if ("entries" in endpoint) entries = endpoint.entries;
  }
  if (entries !== undefined) result.entries = entries;
  return result;
}

/** Reject server actions, which need a live application, on static routes. */
export async function assertPrerenderable(
  registry: RuntimeRegistry,
  route: ClientRouteEntry,
): Promise<void> {
  if (route.leaf === undefined) return;
  const module = await readModule(
    registryNode(registry, route.leaf).pageServer,
  );
  if ("actions" in module)
    throw new Error(`Prerendered route ${route.id} cannot define actions`);
}
