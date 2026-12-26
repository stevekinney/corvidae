/**
 * Whether what the open tab of How it ran holds has the whole pane to itself, with a way back of its
 * own: a step open on a phone, where the list and the step take turns. The tabs then draw no select
 * over it, so the way back is the only control above the step's name.
 */
import { getContext, hasContext, setContext } from 'svelte';

const KEY = Symbol('how-it-ran-pane');

export class HowItRanPane {
  filled = $state(false);
}

/** Called by the tabs, for what they hold. */
export function provideHowItRanPane(): HowItRanPane {
  return setContext(KEY, new HowItRanPane());
}

/** The pane around the calling component, or `undefined` outside the tabs. */
export function howItRanPane(): HowItRanPane | undefined {
  return hasContext(KEY) ? getContext<HowItRanPane>(KEY) : undefined;
}
