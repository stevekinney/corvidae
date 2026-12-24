/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import type { ReportRecord } from './theme-check-types.ts';
import { editableState } from './theme-draft-types.ts';
import ThemeRemediationControl from './theme-remediation-control.svelte';
import { familyRepair } from './theme-remediation-family.ts';
import { failure } from './theme-remediation-proposal.ts';
import { findingSubject, type RemediationSubject } from './theme-remediation-subject.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

/**
 * A contrast finding with no automatic fix, in a palette family the author changed, offers
 * Cinder's family back in plain words (UX audit A2) instead of ending at "edit by hand".
 */

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  document.body.replaceChildren();
});

const color = (l: number) => ({
  $type: 'color',
  $value: { colorSpace: 'oklch', components: [l, 0.1, 250] },
});

async function started(): Promise<ThemeBuilderController> {
  const controller = new ThemeBuilderController({
    workbench: new ThemeWorkbenchState(),
    evaluator,
    persistence: null,
  });
  await controller.start();
  for (const [scope, path, l] of [
    ['light', 'accent.solid.$root', 0.85],
    ['dark', 'accent.text.$root', 0.3],
  ] as const) {
    await controller.commit({
      kind: 'edit',
      label: path,
      edit: { kind: 'set-override', scope, path, node: color(l) },
    });
  }
  return controller;
}

const record = (tokenPaths: string[]) => ({ tokenPaths }) as unknown as ReportRecord;

describe('the family repair for a finding with no automatic fix', () => {
  test('names the family and the changed, unlocked colors in it', async () => {
    const controller = await started();
    expect(familyRepair(controller, record(['accent.contrast', 'accent.solid']))).toEqual({
      name: 'accent',
      paths: ['accent.text', 'accent.solid'],
    });
    // A label the contrast fit wrote goes with the family.
    await controller.commit({
      kind: 'edit',
      label: 'label',
      edit: { kind: 'set-override', scope: 'dark', path: 'accent.contrast', node: color(0.2) },
    });
    expect(familyRepair(controller, record(['accent.contrast', 'accent.solid']))?.paths).toEqual([
      'accent.text',
      'accent.solid',
      'accent.contrast',
    ]);
    await controller.setLocked('accent.text', true);
    expect(familyRepair(controller, record(['accent.solid']))?.paths).toEqual(['accent.solid']);
    // Nothing to offer outside a palette family.
    expect(familyRepair(controller, record(['surface.base']))).toBeUndefined();
  });

  test('Reset the accent colors brings Cinder’s back as one undoable step', async () => {
    const controller = await started();
    const fixed: string[] = [];
    const subject: RemediationSubject = {
      id: 'finding',
      buttonLabel: 'Review a fix',
      buttonName: 'Review a fix: Accent label, dark/default',
      propose: async () => ({
        ...failure('The change would introduce 2 new findings.', {
          manual: 'Edit accent.contrast by hand in dark/default.',
        }),
        family: { name: 'accent', paths: ['accent.solid', 'accent.text'] },
      }),
      recompute: async () => null,
    };
    const target = document.createElement('div');
    document.body.append(target);
    mounted = mount(ThemeRemediationControl, {
      target,
      props: {
        controller,
        subject,
        inputsKey: 'srgb',
        onfixed: (_id: string, message: string) => fixed.push(message),
      },
    });
    flushSync();
    const press = async (name: string) => {
      const button = [...target.querySelectorAll('button')].find(
        (node) => node.textContent?.trim() === name,
      );
      if (button === undefined) throw new Error(`no ${name}`);
      button.click();
      await tick();
    };
    await press('Review a fix');
    await waitUntil(() => target.querySelector('[data-testid="remediation-family"]') !== null, {
      message: 'the family repair',
    });
    expect(target.querySelector('[data-testid="remediation-family"]')?.textContent).toContain(
      'no longer go together',
    );
    const entries = controller.history!.entries.length;
    await press('Reset the accent colors');
    await waitUntil(() => fixed.length === 1, { message: 'the reset to land' });
    expect(controller.draft!.envelope.overrides.light).toEqual({});
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
    expect(controller.history!.entries).toHaveLength(entries + 1);
    expect(fixed[0]).toContain('Undo brings yours back');
  });
});

describe('a theme that arrived with colors of its own', () => {
  test('offers no family reset until the person changes one of them', async () => {
    const controller = await started();
    // What a ready-made theme does: its colors land as the starting transaction.
    const state = editableState(controller.draft!.envelope);
    await controller.commit({
      kind: 'edit',
      label: 'label',
      edit: { kind: 'set-override', scope: 'dark', path: 'accent.contrast', node: color(0.2) },
    });
    await controller.commit({
      kind: 'edit',
      label: 'Start from Paperback',
      edit: {
        kind: 'replace',
        state: { ...state, overrides: { ...state.overrides, dark: {} } },
      },
    });
    expect(familyRepair(controller, record(['accent.solid']))).toBeUndefined();
    const suggestion = {
      id: 'suggestion',
      severity: 'advisory',
      outcome: 'fail',
      context: 'light/default',
      pairingId: null,
      stack: [],
      tokenPaths: ['accent.solid'],
    } as unknown as ReportRecord;
    const offered = () =>
      findingSubject(controller, suggestion, 'A suggestion', evaluator, 'srgb').available;
    expect(offered()).toBe(false);
    // A copy carries its colors with it, and they are still not ones the person just set.
    await controller.duplicateTheme(controller.draft!.envelope.id);
    expect(familyRepair(controller, record(['accent.solid']))).toBeUndefined();
    await controller.commit({
      kind: 'edit',
      label: 'mine',
      edit: { kind: 'set-override', scope: 'light', path: 'accent.solid.$root', node: color(0.6) },
    });
    expect(familyRepair(controller, record(['accent.solid']))?.paths).toEqual(['accent.solid']);
  });
});

describe('a finding nothing can fix', () => {
  test('draws no fix button', async () => {
    const controller = new ThemeBuilderController({
      workbench: new ThemeWorkbenchState(),
      evaluator,
      persistence: null,
    });
    await controller.start();
    const suggestion = {
      id: 'suggestion',
      severity: 'advisory',
      outcome: 'fail',
      context: 'light/default',
      pairingId: null,
      stack: [],
      tokenPaths: ['accent.solid'],
    } as unknown as ReportRecord;
    const subject = findingSubject(controller, suggestion, 'A suggestion', evaluator, 'srgb');
    expect(subject.available).toBe(false);
    const target = document.createElement('div');
    document.body.append(target);
    mounted = mount(ThemeRemediationControl, {
      target,
      props: { controller, subject, inputsKey: 'srgb', onfixed: () => {} },
    });
    flushSync();
    expect(target.querySelector('button')).toBeNull();
  });
});
