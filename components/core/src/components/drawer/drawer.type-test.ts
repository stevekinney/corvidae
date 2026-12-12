import type { Snippet } from 'svelte';

import type { DrawerProps } from './drawer.svelte';

declare const snippet: Snippet;

// @ts-expect-error - a snippet title requires plain text for labelling and the peek bar
const missingTitleText = { title: snippet, children: snippet } satisfies DrawerProps;
void missingTitleText;

const snippetTitle = {
  title: snippet,
  titleText: 'Event 12',
  children: snippet,
} satisfies DrawerProps;
void snippetTitle;
