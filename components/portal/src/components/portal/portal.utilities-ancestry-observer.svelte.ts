import { getShadowHost } from './portal.utilities-events.svelte.ts';

/**
 * Watches for a portal source moving to new ancestors without reading computed style.
 *
 * Every watched source shares one MutationObserver per root it sits in (the document and each
 * shadow root up its chain), so a page of many portals adds one observer per root, not one per
 * portal. A batch of tree changes calls each watcher once; the watcher decides whether its own
 * ancestry changed, which is a walk of parent pointers and never a style or layout read.
 */
type AncestryRoot = Document | ShadowRoot;

interface AncestryWatch {
  source: HTMLElement;
  onChange: () => void;
  roots: AncestryRoot[];
}

const watches = new Set<AncestryWatch>();
const observedRoots = new Map<AncestryRoot, { observer: MutationObserver; count: number }>();

function collectRoots(source: HTMLElement): AncestryRoot[] {
  const roots: AncestryRoot[] = [document];
  let current: HTMLElement | null = source;
  while (current) {
    const root = current.getRootNode();
    if (root instanceof ShadowRoot && !roots.includes(root)) roots.push(root);
    current = getShadowHost(current);
  }
  return roots;
}

function notifyWatches(): void {
  // A Set skips a watch deleted mid-loop, so a watcher that unmounts another is safe here.
  for (const watch of watches) {
    rebindRoots(watch);
    watch.onChange();
  }
}

function retainRoot(root: AncestryRoot): void {
  const existing = observedRoots.get(root);
  if (existing) {
    existing.count += 1;
    return;
  }
  const observer = new MutationObserver(notifyWatches);
  observer.observe(root, { childList: true, subtree: true });
  observedRoots.set(root, { observer, count: 1 });
}

function releaseRoot(root: AncestryRoot): void {
  const existing = observedRoots.get(root);
  if (!existing) return;
  existing.count -= 1;
  if (existing.count > 0) return;
  existing.observer.disconnect();
  observedRoots.delete(root);
}

function rebindRoots(watch: AncestryWatch): void {
  const next = collectRoots(watch.source);
  if (
    next.length === watch.roots.length &&
    next.every((root, index) => root === watch.roots[index])
  )
    return;
  for (const root of next) retainRoot(root);
  for (const root of watch.roots) releaseRoot(root);
  watch.roots = next;
}

export function observePortalSourceAncestry(source: HTMLElement, onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  const watch: AncestryWatch = { source, onChange, roots: [] };
  watches.add(watch);
  rebindRoots(watch);
  return () => {
    watches.delete(watch);
    for (const root of watch.roots) releaseRoot(root);
    watch.roots = [];
  };
}
