/**
 * How a page learns that the server it came from has a live-reload stream.
 *
 * A dev server that is watching its sources writes a `cinder-live-reload` `<meta>`
 * tag into the head of the pages it renders (the Velveteen route head), and the page subscribes to the address the tag names. A page
 * rendered without a live server, which is every page the static export writes,
 * carries no tag, so it opens no stream: a static host has nothing to answer one
 * with.
 */

/** The `name` of the `<meta>` tag that advertises the stream. */
const LIVE_RELOAD_META_NAME = 'cinder-live-reload';

/** The address of the live-reload stream `doc` advertises, or `null` when it advertises none. */
export function readAdvertisedLiveReloadUrl(doc: Document): string | null {
  const url = doc.querySelector(`meta[name="${LIVE_RELOAD_META_NAME}"]`)?.getAttribute('content');
  if (url === null || url === undefined || url === '') return null;
  const revision = doc.querySelector('meta[name="cinder-live-revision"]')?.getAttribute('content');
  if (!revision || !/^(?:0|[1-9]\d*)$/.test(revision) || !Number.isSafeInteger(Number(revision)))
    return url;
  const hash = url.indexOf('#');
  const base = hash < 0 ? url : url.slice(0, hash);
  const suffix = hash < 0 ? '' : url.slice(hash);
  return `${base}${base.includes('?') ? '&' : '?'}revision=${revision}${suffix}`;
}
