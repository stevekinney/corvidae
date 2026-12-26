import type {
  ApplicationOptions,
  FetchArrival,
  FetchService,
  ServerRegistry,
} from "./types.ts";

type Mounted = {
  path: string;
  root: boolean;
  checksOwnCallers: boolean;
  fetch: (
    request: Request,
    arrival?: FetchArrival,
  ) => Response | Promise<Response>;
  close?: (() => void | Promise<void>) | undefined;
};
const contains = (parent: string, child: string) =>
  child === parent || child.startsWith(`${parent}/`);
const canonicalSegment = (segment: string) => {
  const decoded = decodeURIComponent(segment);
  if (!decoded || decoded === "." || decoded === ".." || /[\\/]/.test(decoded))
    throw new TypeError("Invalid mount segment");
  return encodeURIComponent(decoded);
};
const canonicalPath = (path: string) =>
  path
    .split("/")
    .map((segment) => (segment ? canonicalSegment(segment) : ""))
    .join("/");

export function validateMounts(
  options: ApplicationOptions,
  registry: ServerRegistry,
  assets: Record<string, unknown>,
) {
  const base = canonicalPath(options.generation.manifest.basePath);
  const entries = Object.entries(options.mounts ?? {}).flatMap(
    ([key, declaration]) => {
      const paths = [
        { path: key, root: false },
        ...(typeof declaration === "function"
          ? []
          : declaration.rootPaths(base).map((path) => ({ path, root: true }))),
      ];
      return paths.map(({ path, root }) => {
        if (!/^\/(?:[^/?#\\]+)(?:\/[^/?#\\]+)*$/.test(path))
          throw new TypeError(`Invalid mount path: ${path}`);
        try {
          return { key, path: canonicalPath(path), root };
        } catch {
          throw new TypeError(`Invalid mount path: ${path}`);
        }
      });
    },
  );
  for (const [entryIndex, { path, root }] of entries.entries()) {
    const full = `${root ? "" : base}${path}`;
    if (
      entries.some(
        (other, otherIndex) =>
          otherIndex !== entryIndex &&
          (contains(full, `${other.root ? "" : base}${other.path}`) ||
            contains(`${other.root ? "" : base}${other.path}`, full)),
      )
    )
      throw new Error(`Overlapping mount: ${path}`);
    if (
      ["/_remote", "/_assets"].some(
        (protectedPath) =>
          contains(full, `${base}${protectedPath}`) ||
          contains(`${base}${protectedPath}`, full),
      )
    )
      throw new Error(`Protected mount path: ${path}`);
    if (
      Object.keys(assets).some(
        (asset) =>
          contains(full, canonicalPath(asset)) ||
          contains(canonicalPath(asset), full),
      )
    )
      throw new Error(`Mount conflicts with asset: ${path}`);
    for (const route of registry.manifest.routes) {
      if (root && base && !contains(base, path)) continue;
      const routePath = root ? path.slice(base.length) : path;
      const segments = route.id
        .split("/")
        .filter(Boolean)
        .filter((segment) => !/^\(.*\)$/.test(segment));
      const mountSegments = routePath.split("/").filter(Boolean);
      const common = Math.min(segments.length, mountSegments.length);
      const overlaps = mountSegments
        .slice(0, common)
        .every((segment, index) => {
          const routeSegment = segments[index];
          return (
            routeSegment !== undefined &&
            (encodeURIComponent(routeSegment) === segment ||
              routeSegment.includes("["))
          );
        });
      if (
        overlaps &&
        (segments.length >= mountSegments.length ||
          segments.some((segment) => segment.includes("...")))
      )
        throw new Error(`Mount conflicts with route: ${route.id}`);
    }
  }
  return entries.map((entry) => ({
    ...entry,
    mountPath: `${base}${canonicalPath(entry.key)}`,
  }));
}

export async function startMounts(
  options: ApplicationOptions,
  paths: ReturnType<typeof validateMounts>,
) {
  const { publicOrigin } = options;
  const mounts: Mounted[] = [];
  const services = new Map<string, FetchService>();
  try {
    for (const { key, path, root, mountPath } of paths) {
      let service = services.get(key);
      if (!service) {
        const declaration = options.mounts?.[key];
        if (declaration === undefined)
          throw new TypeError(`Unknown mount: ${key}`);
        const start =
          typeof declaration === "function" ? declaration : declaration.start;
        service = await start({ publicOrigin, mountPath });
        services.set(key, service);
      }
      const declared = options.mounts?.[key];
      const checksOwnCallers =
        typeof declared === "object" && declared.checksOwnCallers === true;
      mounts.push(
        typeof service === "function"
          ? { path, root, checksOwnCallers, fetch: service }
          : {
              path,
              root,
              checksOwnCallers,
              fetch: service.fetch.bind(service),
              close: root ? undefined : service.close?.bind(service),
            },
      );
    }
  } catch (error) {
    await Promise.allSettled(mounts.map(async (mount) => mount.close?.()));
    throw error;
  }
  let closing: Promise<void> | undefined;
  const active = new Set<AbortController>();
  return {
    mounts,
    active,
    get closed() {
      return closing !== undefined;
    },
    close() {
      if (closing) return closing;
      const completion = Promise.withResolvers<void>();
      closing = completion.promise;
      for (const controller of active)
        controller.abort(
          new DOMException("Application disposed", "AbortError"),
        );
      void Promise.all(mounts.map(async (mount) => mount.close?.())).then(
        () => completion.resolve(),
        completion.reject,
      );
      return closing;
    },
  };
}

/** The mount that answers `pathname`, if one does. */
export function findMount(mounts: Mounted[], base: string, pathname: string) {
  const rawSegments = pathname.split("/");
  return mounts.find(({ path, root }) => {
    const prefix = `${root ? "" : canonicalPath(base)}${path}`.split("/");
    if (root && rawSegments.length !== prefix.length) return false;
    if (rawSegments.length < prefix.length) return false;
    try {
      return prefix.every(
        (segment, index) =>
          !segment || canonicalSegment(rawSegments[index] ?? "") === segment,
      );
    } catch {
      return false;
    }
  });
}

export function dispatchMount(
  mounts: Mounted[],
  base: string,
  request: Request,
  signal: AbortSignal,
  closed: boolean,
  waitUntil: FetchArrival["waitUntil"],
) {
  const url = new URL(request.url);
  const mount = findMount(mounts, base, url.pathname);
  if (!mount) return undefined;
  if (closed) return new Response("Application disposed", { status: 503 });
  if (!mount.root) {
    const prefixLength = `${base}${mount.path}`.split("/").length;
    url.pathname = `/${url.pathname.split("/").slice(prefixLength).join("/")}`;
  }
  return mount.fetch(
    new Request(url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal,
      redirect: request.redirect,
      credentials: request.credentials,
      duplex: "half",
    } as RequestInit),
    { root: mount.root, waitUntil },
  );
}
