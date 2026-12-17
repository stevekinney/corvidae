import type { Locator } from '@playwright/test';

/**
 * Visible text inside `scope` whose font size is not a step of Cinder's type scale. A size
 * computed from `em` (0.9em of a 13px cell is 11.7px) lands between steps and adds another
 * size to the page's type hierarchy.
 */
export async function offScaleText(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const steps = ['2xs', 'xs', 'sm', 'base', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl'];
    const probe = document.createElement('span');
    document.body.append(probe);
    const scale = new Set(
      steps.map((step) => {
        probe.style.fontSize = `var(--cinder-text-${step})`;
        return getComputedStyle(probe).fontSize;
      }),
    );
    probe.remove();
    const found: string[] = [];
    for (const element of root.querySelectorAll('*')) {
      if (!element.getClientRects().length || element.closest('.sr-only, .cinder-sr-only'))
        continue;
      const hasText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      );
      const size = getComputedStyle(element).fontSize;
      if (hasText && !scale.has(size)) {
        found.push(
          `${element.tagName.toLowerCase()} ${size} "${element.textContent?.trim().slice(0, 30)}"`,
        );
      }
    }
    return found;
  });
}

/**
 * The distinct font-size and font-weight pairs of visible text inside `scope`, each with a sample
 * of its text. UI-024 allows a page at most 11.
 */
export async function typePairs(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const pairs = new Map<string, string>();
    for (const element of [root, ...root.querySelectorAll('*')]) {
      if (!element.getClientRects().length || element.closest('.sr-only, .cinder-sr-only'))
        continue;
      const hasText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      );
      if (!hasText) continue;
      const style = getComputedStyle(element);
      const pair = `${style.fontSize} ${style.fontWeight}`;
      if (!pairs.has(pair)) pairs.set(pair, element.textContent?.trim().slice(0, 30) ?? '');
    }
    return [...pairs].map(([pair, sample]) => `${pair} "${sample}"`);
  });
}
