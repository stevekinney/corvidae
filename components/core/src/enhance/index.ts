/**
 * `@lostgradient/cinder/enhance`: copy buttons for Cinder markup that will not hydrate.
 *
 * It imports no Svelte, loads each behavior only when the page has something for it, and works
 * under `script-src 'self'; style-src 'self'`. The page brings Cinder's stylesheets. It is for
 * static HTML: a page Svelte hydrates already has the buttons, and adding to it before hydration
 * would break the hydration.
 */
import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';

/** A behavior takes the elements it matched and returns what removes its additions. */
type Behavior = (elements: Element[]) => () => void;

const behaviors: readonly {
  selector: string;
  wanted?: (element: Element) => boolean;
  load: () => Promise<Behavior>;
}[] = [
  {
    selector: '.cinder-code-block[data-cinder-copy]',
    load: () => import('./code-copy.ts').then((module) => module.addCodeCopy),
  },
  {
    selector: '.cinder-code-block[data-cinder-copy]',
    wanted: () =>
      typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function',
    load: () => import('./code-image.ts').then((module) => module.addCodeImage),
  },
  {
    selector: 'table.cinder-table',
    // A visually hidden table (a chart's data) has no place for a button anyone could see.
    wanted: (table) => !table.closest('.cinder-sr-only, [hidden]'),
    load: () => import('./table-copy.ts').then((module) => module.addTableCopy),
  },
];

/**
 * Adds copying to the code blocks rendered with `copyable` and to the visible tables under `root`,
 * and returns a function that removes what it added.
 */
export function enhance(root: Element | Document): () => void {
  let disposed = false;
  const cleanups: (() => void)[] = [];
  for (const { selector, wanted, load } of behaviors) {
    const elements = [
      ...(root instanceof Element && root.matches(selector) ? [root] : []),
      ...root.querySelectorAll(selector),
    ].filter((element) => wanted?.(element) ?? true);
    if (elements.length === 0) continue;
    void (async () => {
      try {
        const add = await load();
        if (!disposed) cleanups.push(add(elements));
      } catch (error) {
        devWarn('[cinder/enhance] could not add a copy button:', String(error));
      }
    })();
  }
  return () => {
    disposed = true;
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
}
