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
