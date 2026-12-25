/// <reference lib="dom" />
/**
 * Apply checks a value before it lands. What a person types into the same field during that check
 * is newer than what they applied, so it stays in the field, unapplied, in every kind of editor.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { setupHappyDom, waitUntil } from '@lostgradient/testing';

import { catalogueRowByPath } from './theme-builder-catalogue.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import { memoEvaluator } from './theme-remediation-test-support.ts';
import { editorForToken } from './theme-token-editors.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

beforeEach(() => {
  target = document.createElement('div');
  document.body.append(target);
});

afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  target.remove();
});

async function settle(): Promise<void> {
  // load-proof: the editors flush through Svelte and the in-memory evaluator, so the update settles inside the microtask queue
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
  await tick();
}

/** The editor for one token, over an evaluator that answers only while it is not held. */
async function open(path: string) {
  let held: Promise<void> | null = null;
  const evaluator: ThemeEvaluator = {
    async evaluate(source, revision, context) {
      await held;
      return memoEvaluator.evaluate(source, revision, context);
    },
  };
  const workbench = new ThemeWorkbenchState();
  const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
  await controller.start();
  const row = catalogueRowByPath(path)!;
  mounted = mount(editorForToken(row), { target, props: { controller, workbench, row } });
  await settle();
  return {
    controller,
    /** Hold every evaluation; the returned function lets them all answer. */
    hold(): () => void {
      const gate = Promise.withResolvers<void>();
      held = gate.promise;
      return () => {
        held = null;
        gate.resolve();
      };
    },
  };
}

const apply = () =>
  [...target.querySelectorAll('button')].find((each) => each.textContent?.trim() === 'Apply')!;

async function typeInto(field: () => HTMLInputElement, text: string): Promise<void> {
  field().value = text;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

const inputEndingWith = (suffix: string) => () =>
  target.querySelector<HTMLInputElement>(`input[id$="${suffix}"]`)!;

describe('a value typed while Apply is still checking', () => {
  test.each([
    ['a length', 'radius.medium', inputEndingWith('-amount'), '7', '9'],
    ['a color', 'accent.text', inputEndingWith('accent-text-text'), '#224466', '#884422'],
    ['a shadow', 'shadow.medium', inputEndingWith('layer-0-blur-amount'), '7', '9'],
  ])('%s keeps the newer text, unapplied', async (_kind, path, field, applied, newer) => {
    const { controller, hold } = await open(path);
    expect(field()).not.toBeNull();
    const release = hold();
    await typeInto(field, applied);
    apply().click();
    await settle();
    await typeInto(field, newer);
    release();
    await waitUntil(() => controller.history!.entries.length === 1);
    await settle();

    expect(controller.history!.entries).toHaveLength(1);
    expect(field().value).toBe(newer);
    expect(Object.keys(controller.draft!.inputBuffer)).toHaveLength(1);
    expect(apply().disabled).toBe(false);

    apply().click();
    await waitUntil(() => controller.history!.entries.length === 2);
    await settle();
    expect(controller.history!.entries).toHaveLength(2);
    expect(controller.draft!.inputBuffer).toEqual({});
    expect(field().value).toBe(newer);
  });
});
