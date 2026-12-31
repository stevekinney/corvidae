type LinkClick = Pick<
  MouseEvent,
  "defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;
type LinkAnchor = Pick<HTMLAnchorElement, "target" | "hasAttribute">;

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

/** What a link asks of the navigation it starts. */
export interface LinkSettings {
  noScroll: boolean;
  keepFocus: boolean;
}

/**
 * Reads `data-velveteen-noscroll` and `data-velveteen-keepfocus` from the link or the nearest
 * element around it that has them, so a list can set either for links a component draws. The value
 * `off` restores the default for the links inside it.
 */
export function linkSettings(anchor: Pick<Element, "closest">): LinkSettings {
  const asks = (name: string) => {
    const value = anchor.closest(`[${name}]`)?.getAttribute(name);
    return value !== undefined && value !== null && value !== "off";
  };
  return {
    noScroll: asks("data-velveteen-noscroll"),
    keepFocus: asks("data-velveteen-keepfocus"),
  };
}
