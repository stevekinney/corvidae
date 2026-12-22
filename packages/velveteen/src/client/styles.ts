/** A route is committed only after its stylesheets can be applied. Existing document links are reused. */
export async function ensureStylesheets(
  urls: string[],
  signal: AbortSignal,
  before: string[] = [],
) {
  const links = new Map(
    [
      ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
    ].map((link) => [link.href, link] as const),
  );
  const absolute = urls.map((href) => new URL(href, location.href).href);
  await Promise.all(
    absolute.map(async (url, index) => {
      const existing = links.get(url);
      if (existing?.sheet) return;
      const link = existing ?? document.createElement("link");
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          link.removeEventListener("load", load);
          link.removeEventListener("error", error);
          signal.removeEventListener("abort", abort);
        };
        const load = () => {
          cleanup();
          resolve();
        };
        const error = () => {
          cleanup();
          link.remove();
          reject(new Error(`Stylesheet failed: ${urls[index]}`));
        };
        const abort = () => {
          cleanup();
          if (!existing) link.remove();
          reject(signal.reason);
        };
        link.addEventListener("load", load, { once: true });
        link.addEventListener("error", error, { once: true });
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) {
          abort();
          return;
        }
        if (!existing) {
          link.rel = "stylesheet";
          link.href = url;
          // A child may introduce a shared sheet ahead of an already loaded layout.
          // A later lazy sheet may already be present from a different feature.
          const next = absolute
            .slice(index + 1)
            .concat(before.map((href) => new URL(href, location.href).href))
            .map((href) => links.get(href))
            .find(Boolean);
          if (next) next.before(link);
          else document.head.append(link);
          links.set(url, link);
        }
      });
    }),
  );
}
