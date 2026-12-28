/// <reference lib="dom" />
import { expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent } = await import('@testing-library/svelte');
const { default: DisclosureTrigger } =
  await import('@lostgradient/disclosure-trigger/components/disclosure-trigger/disclosure-trigger.svelte');

const text = (value: string) => createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

test("a region trigger runs the caller's onclickcapture and still opens", async () => {
  let captured = 0;
  const { container } = render(DisclosureTrigger, {
    children: text('Next sync'),
    region: text('At 09:00'),
    onclickcapture: () => (captured += 1),
  });
  await fireEvent.click(container.querySelector('summary')!);
  expect(captured).toBe(1);
  expect(container.querySelector('details')!.open).toBe(true);
});
