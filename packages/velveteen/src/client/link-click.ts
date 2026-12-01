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
