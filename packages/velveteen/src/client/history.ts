const key = "__velveteen";
type Position = { x: number; y: number };
export type HistoryEntry = {
  index: number;
  view: string;
  entryKey: string;
  lineage: string;
  renderedUrl?: string | undefined;
  state?: Record<string, unknown> | undefined;
};

function newHistoryKey() {
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}

/** Own framework metadata while preserving application history keys. */
export function createHistory() {
  const previous = history.scrollRestoration;
  history.scrollRestoration = "manual";
  const read = (value: unknown): HistoryEntry | undefined => {
    if (!value || typeof value !== "object" || !(key in value)) return;
    const entry = value[key];
    if (
      entry &&
      typeof entry === "object" &&
      "index" in entry &&
      Number.isSafeInteger(entry.index) &&
      "view" in entry &&
      typeof entry.view === "string" &&
      "entryKey" in entry &&
      typeof entry.entryKey === "string" &&
      "lineage" in entry &&
      typeof entry.lineage === "string"
    )
      return entry as HistoryEntry;
  };
  const existing = read(history.state);
  let current: HistoryEntry = existing ?? {
    index: 0,
    view: newHistoryKey(),
    entryKey: newHistoryKey(),
    lineage: newHistoryKey(),
  };
  // A reload renders the visible URL. For a shallow entry that is another view
  // than the saved one, which is kept so traversal can still reactivate it. For
  // any other entry it is the same view, so Back from a shallow entry that was
  // added to it stays on the page instead of loading it again.
  let renderedView = existing?.renderedUrl ? newHistoryKey() : current.view;
  if (!existing) history.replaceState({ ...history.state, [key]: current }, "");
  const positions = new Map<number, Position>();
  const save = () => positions.set(current.index, { x: scrollX, y: scrollY });
  addEventListener("scroll", save, { passive: true });
  // The entry the browser is on. Back and Forward move it before their page has
  // loaded, so until then it is not `current`, whose page is still shown.
  let reached = current;
  let reverting = false;
  return {
    save,
    current: () => current,
    isRenderedView: (entry?: HistoryEntry) => entry?.view === renderedView,
    /** Follows a Back or Forward, whose entry is `pop`; other navigations stay. */
    follow(pop = reached) {
      reached = pop;
    },
    traversing: () => reached !== current,
    /**
     * Whether a navigation that asks to replace does. A shallow one belongs to the
     * page that is shown. While a Back or Forward is loading, the browser has left
     * that page's entry, so the shallow one is added and the entry that was reached
     * is kept, unless the address is the same. A full one always replaces: it is
     * often the answer to the load, such as a redirect to sign in.
     */
    replaces: (
      url: URL,
      {
        replace = false,
        shallow = false,
      }: { replace?: boolean; shallow?: boolean },
    ) =>
      replace &&
      (!shallow || reached === current || url.href === location.href),
    pop(value: unknown) {
      const target = read(value);
      if (reverting && target?.index === reached.index) {
        reverting = false;
        return null;
      }
      reverting = false;
      return (
        target ?? {
          index: reached.index,
          view: newHistoryKey(),
          entryKey: newHistoryKey(),
          lineage: newHistoryKey(),
        }
      );
    },
    revert(target: HistoryEntry) {
      if (target.index !== reached.index) {
        reverting = true;
        history.go(reached.index - target.index);
      }
    },
    commit(
      url: URL,
      options: {
        replace?: boolean;
        pop?: HistoryEntry;
        refresh?: boolean;
        renderedUrl?: string | undefined;
        state?: Record<string, unknown> | undefined;
      },
    ) {
      if (options.refresh) return;
      if (options.pop) {
        current = reached = options.pop;
        renderedView = current.view;
        return;
      }
      const entry: HistoryEntry = {
        index: reached.index + (options.replace ? 0 : 1),
        view: options.renderedUrl ? renderedView : newHistoryKey(),
        entryKey: options.replace ? reached.entryKey : newHistoryKey(),
        lineage: reached.lineage,
        renderedUrl: options.renderedUrl,
        state: options.state,
      };
      history[options.replace ? "replaceState" : "pushState"](
        { ...history.state, [key]: entry },
        "",
        url,
      );
      current = reached = entry;
      renderedView = entry.view;
      if (!options.replace) {
        for (const index of positions.keys())
          if (index >= entry.index) positions.delete(index);
      }
    },
    restore(
      url: URL,
      options: {
        pop?: HistoryEntry;
        noScroll?: boolean;
        keepFocus?: boolean;
        refresh?: boolean;
        /** What had the focus when the navigation began. */
        focused?: Element | null;
      },
    ) {
      if (options.refresh) return;
      if (!options.noScroll) {
        const saved =
          options.pop !== undefined
            ? positions.get(options.pop.index)
            : undefined;
        if (saved)
          scrollTo({ left: saved.x, top: saved.y, behavior: "instant" });
        else if (url.hash) {
          let id = url.hash.slice(1);
          try {
            id = decodeURIComponent(id);
          } catch {
            /* Literal fragment remains usable. */
          }
          const target = document.getElementById(id);
          // A pending browser scroll animation can outlive a Back traversal.
          if (target) target.scrollIntoView({ behavior: "instant" });
          else scrollTo({ left: 0, top: 0, behavior: "instant" });
        } else scrollTo({ left: 0, top: 0, behavior: "instant" });
      }
      // A person can move on while a Back or Forward loads. What they moved to
      // keeps the focus, or their next key goes nowhere.
      const { activeElement } = document;
      const movedOn =
        options.pop !== undefined &&
        options.focused !== undefined &&
        activeElement !== options.focused &&
        activeElement !== document.body;
      if (!options.keepFocus && !movedOn) {
        const old = document.body.getAttribute("tabindex");
        document.body.tabIndex = -1;
        document.body.focus({ preventScroll: true });
        if (old === null) document.body.removeAttribute("tabindex");
        else document.body.setAttribute("tabindex", old);
      }
    },
    dispose() {
      removeEventListener("scroll", save);
      history.scrollRestoration = previous;
      positions.clear();
    },
  };
}
