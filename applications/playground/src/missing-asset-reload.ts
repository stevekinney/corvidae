/**
 * Reloads a page whose stylesheets or scripts the server doesn't have.
 *
 * Every asset lives under `/assets/<build digest>/`, so a deploy moves them all. While it spreads,
 * a new page can reach a server that still holds the previous build, or an old page one that holds
 * the next, and the page then draws without its styles. A reload asks for a matching pair again.
 */

/** The seconds to wait before each reload. A deploy has been seen to take about 40 to settle. */
const RELOAD_DELAYS_IN_SECONDS = [1, 3, 8, 20];
const STORAGE_KEY = 'cinder-missing-asset-reloads';
/** Failures further apart than this belong to different deploys, so the count starts again. */
const RESET_AFTER_MILLISECONDS = 5 * 60 * 1000;

// Self-contained, because it runs inline before any module loads.
function installMissingAssetReload(
  delaysInSeconds: number[],
  storageKey: string,
  resetAfterMilliseconds: number,
) {
  let handled = false;

  /** The address of the asset a failed element loads; the page's start script imports it inline. */
  function assetAddress(target: EventTarget | null): string | undefined {
    const address =
      target instanceof HTMLLinkElement
        ? target.href
        : target instanceof HTMLScriptElement
          ? target.src || target.textContent.match(/"(\/assets\/[^"]+)"/)?.[1]
          : undefined;
    if (!address) return undefined;
    const url = new URL(address, location.href);
    return url.origin === location.origin && url.pathname.startsWith('/assets/')
      ? url.href
      : undefined;
  }

  /** Counts this reload and returns its delay, or `undefined` once the page has had them all. */
  function nextDelay(): number | undefined {
    try {
      const [count = 0, last = 0] = (sessionStorage.getItem(storageKey) ?? '')
        .split(',')
        .map(Number);
      const used = Date.now() - last < resetAfterMilliseconds ? count : 0;
      const delay = delaysInSeconds[used];
      if (delay !== undefined) sessionStorage.setItem(storageKey, `${used + 1},${Date.now()}`);
      return delay;
    } catch {
      // Without storage nothing would stop the reloads.
      return undefined;
    }
  }

  async function reloadWhenAnswered(address: string) {
    try {
      // Any answer means the server is there. A blocked or offline request rejects, and reloading
      // would not help it.
      await fetch(address, { cache: 'no-store' });
    } catch {
      return;
    }
    const delay = nextDelay();
    if (delay !== undefined) setTimeout(() => location.reload(), delay * 1000);
  }

  // An element's `error` doesn't bubble, so listen while it is captured.
  window.addEventListener(
    'error',
    (event) => {
      const address = handled ? undefined : assetAddress(event.target);
      if (address === undefined) return;
      handled = true;
      void reloadWhenAnswered(address);
    },
    true,
  );
}

export const MISSING_ASSET_RELOAD = `<script>(${installMissingAssetReload.toString()})(
  ${JSON.stringify(RELOAD_DELAYS_IN_SECONDS)}, ${JSON.stringify(STORAGE_KEY)}, ${RESET_AFTER_MILLISECONDS}
);</script>`;
