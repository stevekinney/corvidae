/**
 * Finds a disclosure's trigger in a test. A Collapsible's trigger is a `summary`, which has no
 * role that `getByRole` can ask for.
 */

import { waitFor } from '@testing-library/svelte';

/** The `summary` named `name` (its `aria-label`, else its words), or null. */
export function queryDisclosure(container: ParentNode, name: string | RegExp): HTMLElement | null {
  return (
    [...container.querySelectorAll('summary')].find((summary) => {
      const label = summary.getAttribute('aria-label') ?? summary.textContent ?? '';
      const words = label.replace(/\s+/gu, ' ').trim();
      return typeof name === 'string' ? words === name : name.test(words);
    }) ?? null
  );
}

/** The `summary` whose words are `name`; fails when there is none. */
export function getDisclosure(container: ParentNode, name: string | RegExp): HTMLElement {
  const summary = queryDisclosure(container, name);
  if (summary === null) throw new Error(`No disclosure says ${String(name)}`);
  return summary;
}

/** The `summary` whose words are `name`, once the page has drawn it. */
export function findDisclosure(container: ParentNode, name: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => getDisclosure(container, name));
}

/** Whether the disclosure behind `summary` is open. */
export function isDisclosureOpen(summary: Element): boolean {
  return summary.closest('details')?.open === true;
}
