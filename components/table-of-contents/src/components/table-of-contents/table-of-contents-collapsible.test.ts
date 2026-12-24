/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import {
  cleanup,
  createEntry,
  createHeading,
  FakeIntersectionObserver,
  originalIntersectionObserver,
  render,
  TableOfContents,
  waitFor,
} from './table-of-contents-test-helpers.ts';

beforeEach(() => {
  FakeIntersectionObserver.records = [];
  globalThis.IntersectionObserver = FakeIntersectionObserver;
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  globalThis.IntersectionObserver = originalIntersectionObserver;
});

describe('TableOfContents collapsible', () => {
  test('a section scrolled to while closed is current when the list is opened', async () => {
    const first = createHeading('first', 'First');
    const second = createHeading('second', 'Second');
    document.body.append(first, second);

    const { container } = render(TableOfContents, {
      props: {
        collapsible: true,
        open: false,
        items: [
          { id: 'first', label: 'First' },
          { id: 'second', label: 'Second' },
        ],
      },
    });
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);

    const [record] = FakeIntersectionObserver.records;
    record?.callback([createEntry(second, 24, true)], new FakeIntersectionObserver(() => {}));
    details.open = true;

    await waitFor(() => {
      expect(details.querySelector('a[aria-current="location"]')?.getAttribute('href')).toBe(
        '#second',
      );
    });
  });
});
