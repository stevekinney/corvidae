import { matchRoute } from "../routing/match.ts";
import type { RuntimeRegistry } from "../data/contract.ts";

export type LinkClick = Pick<
  MouseEvent,
  "defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;
export type LinkAnchor = Pick<HTMLAnchorElement, "target" | "hasAttribute">;

/**
 * Whether the router takes over a click on `anchor`. A click another handler prevented, any
 * button but the primary one, a modifier key, a `target`, a `download` or
 * `data-velveteen-reload` leaves it to the browser, so a new tab, a new window, a download or a
 * full load happens exactly as it would without the router.
 */
export function routerTakesClick(
  event: LinkClick,
  anchor: LinkAnchor,
): boolean {
  return !(
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    anchor.target ||
    anchor.hasAttribute("download") ||
    anchor.hasAttribute("data-velveteen-reload")
  );
}

export function listenNavigation(input: {
  registry: RuntimeRegistry;
  base: string;
  inside: (url: URL) => boolean;
  link: (url: URL) => Promise<void>;
  pop: (state: unknown) => Promise<void>;
  preloadData: (url: string) => Promise<unknown>;
  preloadCode: (id: string) => Promise<void>;
  report: (error: unknown) => void;
}) {
  const { registry, base, inside, preloadData, preloadCode, report } = input;
  const onClick = (event: MouseEvent) => {
    const element =
      event.target instanceof Element
        ? event.target
        : event.target instanceof Node
          ? event.target.parentElement
          : null;
    const anchor = element?.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || !routerTakesClick(event, anchor)) return;
    const url = new URL(anchor.href);
    if (!inside(url)) return;
    event.preventDefault();
    void input.link(url).catch(report);
  };
  const onPop = (event: PopStateEvent) => {
    void input.pop(event.state).catch(report);
  };
  const onPreload = (event: Event) => {
    const anchor =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>("a[href]")
        : null;
    if (!anchor) return;
    if (anchor.hasAttribute("data-velveteen-preload-data"))
      void preloadData(anchor.href);
    else if (anchor.hasAttribute("data-velveteen-preload-code"))
      void (async () => {
        const url = new URL(anchor.href);
        if (!inside(url)) return;
        const matched = matchRoute(
          registry.manifest,
          url.pathname.slice(base.length) || "/",
          registry.matchers,
        );
        if (matched) await preloadCode(matched.route.id);
      })().catch(report);
  };
  document.addEventListener("click", onClick);
  addEventListener("popstate", onPop);
  document.addEventListener("pointerover", onPreload);
  document.addEventListener("touchstart", onPreload, { passive: true });
  return () => {
    document.removeEventListener("click", onClick);
    removeEventListener("popstate", onPop);
    document.removeEventListener("pointerover", onPreload);
    document.removeEventListener("touchstart", onPreload);
  };
}
