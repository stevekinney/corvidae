import { describe, expect, test } from 'bun:test';

import { awakeTurns, quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { catalogueRowByPath } from './theme-builder-catalogue.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { bus, evaluator, tab } from './theme-builder-test-support.ts';
import type { ThemeEvaluation, ThemeEvaluator } from './theme-draft-evaluation.ts';
import { THEME_RECORD_VERSION } from './theme-draft-record.ts';
import { domError, memoryThemeStore } from './theme-draft-test-support.ts';
import type { JsonValue } from './theme-draft-types.ts';
import { getNode } from './theme-override-tree.ts';
import { authoredValueOf, buildEdit, followsFormula } from './theme-token-edit.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
const setRadius = (value: number, scope: 'shared' | 'dark' = 'shared') => ({
  kind: 'edit' as const,
  label: 'Edit radius',
  edit: { kind: 'set-override' as const, scope, path: 'radius.medium', node: px(value) },
});

describe('starting', () => {
  test('leaving during initial evaluation cancels the preview work', async () => {
    const began = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<ThemeEvaluation>();
    const controller = new ThemeBuilderController({
      workbench: new ThemeWorkbenchState(),
      persistence: null,
      evaluator: {
        evaluate() {
          began.resolve();
          return pending.promise;
        },
      },
    });

    const startup = controller.start();
    await began.promise;
    controller.stop();
    pending.reject(new Error('The theme evaluator was closed'));
    await startup;

    expect(controller.draftValues.size).toBe(0);
    expect(controller.evaluationError).toBeNull();
  });

  test('leaving during the shipped-token comparison releases pending work', async () => {
    const pending = Promise.withResolvers<ThemeEvaluation>();
    const controller = new ThemeBuilderController({
      workbench: new ThemeWorkbenchState(),
      persistence: null,
      evaluator: {
        evaluate(source, revision, context) {
          return source.id === 'shipped'
            ? pending.promise
            : evaluator.evaluate(source, revision, context);
        },
      },
    });

    await controller.start();
    controller.stop();
    pending.reject(new Error('The theme evaluator was closed'));
    await quietFor(0);

    expect(controller.shippedValues.size).toBe(0);
    expect(controller.evaluationError).toBeNull();
  });

  test('a commit still being checked reads as not saved until it lands and is written', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    await controller.flush();
    expect(workbench.saveStatus).toBe('saved');

    // Nothing of the commit is in the draft yet, so a reload here would lose it.
    const committing = controller.commit(setRadius(3));
    expect(workbench.saveStatus).toBe('unsaved');
    await committing;
    await controller.flush();
    expect(workbench.saveStatus).toBe('saved');

    // A commit that changes nothing leaves nothing waiting.
    await controller.commit(setRadius(3));
    expect(workbench.saveStatus).toBe('saved');
  });

  test('creates a default theme, saves it, and a second start restores it', async () => {
    const store = memoryThemeStore();
    const first = tab(store);
    await first.controller.start();
    await first.controller.flush();
    expect(first.controller.active?.draft.envelope.name).toBe('Cinder default');
    expect(first.workbench.saveStatus).toBe('saved');

    await first.controller.commit(setRadius(3));
    await first.controller.flush();

    const second = tab(store);
    await second.controller.start();
    expect(second.controller.active?.draft.envelope.overrides.shared).toEqual({
      radius: { medium: px(3) },
    });
    expect(second.controller.draftValues.get('--cinder-radius-md')).toBe('3px');
    expect(second.workbench.saveStatus).toBe('saved');
  });

  test('storage that refuses keeps the draft in memory and offers a download', async () => {
    const store = memoryThemeStore();
    store.failAlways = domError('SecurityError');
    const { controller, workbench } = tab(store);
    await controller.start();
    await controller.commit(setRadius(5));
    await controller.flush();
    expect(controller.active?.draft.envelope.overrides.shared).toEqual({
      radius: { medium: px(5) },
    });
    expect(workbench.saveStatus).toBe('unsaved');
    expect(workbench.storageNotice?.actions).toContain('download');
  });
});

describe('a record from a newer version', () => {
  const futureRecord = {
    recordVersion: THEME_RECORD_VERSION + 1,
    id: 'future',
    name: 'From the future',
    payload: { unknown: true },
  };

  test('can be deleted permanently only after this tab downloaded it', async () => {
    const store = memoryThemeStore();
    store.seed('themes', 'future', futureRecord);
    const { controller } = tab(store);
    await controller.start();
    const problem = controller.problems.find((candidate) => candidate.id === 'future');
    if (problem === undefined) throw new Error('the future-version record was not reported');
    expect(problem.kind).toBe('future-version');
    expect(controller.canDeleteProblem(problem)).toBe(false);

    const early = await controller.deleteFutureVersionProblem(problem);
    expect(early.ok).toBe(false);
    expect(store.data.themes.get('future')).toEqual(futureRecord);

    controller.downloadProblem(problem);
    expect(controller.canDeleteProblem(problem)).toBe(true);
    const removal = await controller.deleteFutureVersionProblem(problem);
    expect(removal.ok).toBe(true);
    expect(store.data.themes.has('future')).toBe(false);
    expect(controller.problems.some((candidate) => candidate.id === 'future')).toBe(false);
  });
});

describe('committing', () => {
  test('a superseded in-flight commit preserves newer input and does not change history', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let holding = false;
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({
      workbench,
      persistence: null,
      evaluator: {
        async evaluate(source, revision, context) {
          if (holding && source.overrides.shared['radius']) {
            started.resolve();
            await release.promise;
          }
          return evaluator.evaluate(source, revision, context);
        },
      },
    });
    await controller.start();
    const inputKey = 'radius.medium@source';
    controller.setInputBuffer(inputKey, { text: '9px', error: null });
    holding = true;
    const committing = controller.commit({
      ...setRadius(9),
      inputKey,
      isCurrent: () => controller.draft?.inputBuffer[inputKey]?.text === '9px',
    });
    await started.promise;
    controller.setInputBuffer(inputKey, { text: '10px', error: null });
    release.resolve();
    expect(await committing).toMatchObject({ ok: false });
    expect(controller.draft!.inputBuffer[inputKey]?.text).toBe('10px');
    expect(controller.draft!.envelope.overrides.shared).toEqual({});
    expect(controller.history!.entries).toHaveLength(0);
  });

  test('an earlier autosave cannot report a pending Apply as saved', async () => {
    const store = memoryThemeStore();
    const { workbench, persistence } = tab(store);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const controller = new ThemeBuilderController({
      workbench,
      persistence,
      evaluator: {
        async evaluate(source, revision, context) {
          if (source.overrides.shared['radius']) {
            started.resolve();
            await release.promise;
          }
          return evaluator.evaluate(source, revision, context);
        },
      },
    });
    await controller.start();
    const inputKey = 'radius.medium@source';
    controller.setInputBuffer(inputKey, { text: '9px', error: null });
    const apply = controller.commit({ ...setRadius(9), inputKey });
    await started.promise;
    await controller.flush();
    const during = workbench.saveStatus;
    release.resolve();
    expect(await apply).toEqual({ ok: true, changed: true });
    await controller.flush();
    expect(during).toBe('unsaved');
    expect(workbench.saveStatus).toBe('saved');
    const restored = tab(store);
    await restored.controller.start();
    expect(restored.workbench.properties[0]?.value).toBe('9px');
  });

  test('one edit is one history transaction, one revision, and one preview map', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    const before = controller.draft!.revision;
    const revision = workbench.revision;
    const outcome = await controller.commit(setRadius(4));
    expect(outcome).toEqual({ ok: true, changed: true });
    expect(controller.draft!.revision).toBe(before + 1);
    expect(controller.history!.entries).toHaveLength(1);
    expect(workbench.properties).toEqual([{ name: '--cinder-radius-md', value: '4px' }]);
    expect(workbench.revision).toBe(revision + 1);
  });

  test('a literal equal to a formula’s fallback stays, because it turns the formula off', async () => {
    const { controller } = tab(memoryThemeStore());
    await controller.start();
    const light = { colorMode: 'light', motion: 'default' } as const;
    const set = async (path: string, $value: JsonValue) => {
      const type = path.startsWith('radius') ? 'dimension' : 'color';
      const outcome = await controller.commit({
        kind: 'edit',
        label: path,
        edit: { kind: 'set-override', scope: 'light', path, node: { $type: type, $value } },
      });
      expect(outcome).toMatchObject({ ok: true });
      return getNode(controller.draft!.envelope.overrides.light, path);
    };
    const { envelope } = controller.draft!;
    expect(followsFormula(envelope, light, 'surface.hover')).toBe(true);
    const fallback = authoredValueOf(envelope, light, 'surface.hover')!;
    await set('surface.hover', { colorSpace: 'oklch', components: [0.6, 0.1, 250] });
    expect(await set('surface.hover', fallback)).toMatchObject({ $value: fallback });
    // Without a formula, the shipped value is no change.
    expect(await set('radius.medium', { value: 9, unit: 'px' })).toBeDefined();
    const shipped = authoredValueOf(envelope, light, 'radius.medium')!;
    expect(await set('radius.medium', shipped)).toBeUndefined();
  });

  test('a value the runtime rejects changes nothing and reports its path', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    await controller.commit(setRadius(4));
    // A save that lands later replaces the draft with one marked saved.
    await controller.flush();
    const snapshot = controller.draft;
    const outcome = await controller.commit({
      kind: 'edit',
      label: 'bad',
      edit: {
        kind: 'set-override',
        scope: 'shared',
        path: 'radius.medium',
        node: { $type: 'dimension', $value: { value: 1, unit: 'furlong' } },
      },
    });
    expect(outcome).toMatchObject({ ok: false, path: 'radius.medium' });
    expect(controller.draft).toBe(snapshot);
    expect(controller.history!.entries).toHaveLength(1);
    expect(workbench.properties).toEqual([{ name: '--cinder-radius-md', value: '4px' }]);
    expect(controller.rejection?.path).toBe('radius.medium');
  });

  test('a typed value previews without committing, and Apply or a clear ends the preview', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    const revision = controller.draft!.revision;
    const overrides = controller.draft!.envelope.overrides;
    expect(await controller.previewEdit(setRadius(9).edit)).toBe(true);
    expect(workbench.livePreview).toBe(true);
    expect(workbench.properties).toEqual([{ name: '--cinder-radius-md', value: '9px' }]);
    expect(controller.draft!.revision).toBe(revision);
    expect(controller.draft!.envelope.overrides).toEqual(overrides);
    expect(controller.history!.entries).toHaveLength(0);

    await controller.previewEdit(null);
    expect(workbench.livePreview).toBe(false);
    expect(workbench.properties).toEqual([{ name: '--cinder-radius-md', value: '0.5rem' }]);

    await controller.previewEdit(setRadius(9).edit);
    await controller.commit(setRadius(9));
    expect(workbench.livePreview).toBe(false);
    expect(controller.history!.entries).toHaveLength(1);
  });

  test('Apply after a typed preview reuses its evaluation instead of queueing another', async () => {
    const workbench = new ThemeWorkbenchState();
    let evaluations = 0;
    const counted: ThemeEvaluator = {
      evaluate(source, revision, context) {
        if (source.id !== 'shipped') evaluations += 1;
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: counted,
      persistence: null,
    });
    await controller.start();
    const previewing = controller.previewEdit(setRadius(9).edit);
    const committing = controller.commit(setRadius(9));
    await previewing;
    expect(await committing).toEqual({ ok: true, changed: true });
    await waitUntil(() => workbench.properties.some((property) => property.value === '9px'), {
      message: 'the committed radius',
    });
    const afterCommit = evaluations;
    // A different value is evaluated afresh.
    await controller.previewEdit(setRadius(10).edit);
    expect(evaluations).toBe(afterCommit + 1);
    expect(afterCommit).toBe(2);
  });

  test('a value cleared while its preview is still being evaluated never paints', async () => {
    const workbench = new ThemeWorkbenchState();
    let hold: Promise<void> | null = null;
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (hold !== null) {
          const waiting = hold;
          hold = null;
          began.resolve();
          await waiting;
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: held,
      persistence: null,
    });
    await controller.start();
    const committed = workbench.properties;
    hold = release.promise;
    const previewing = controller.previewEdit(setRadius(9).edit);
    await began.promise;
    await controller.previewEdit(null);
    release.resolve();
    expect(await previewing).toBe(false);
    expect(workbench.livePreview).toBe(false);
    expect(workbench.properties).toEqual(committed);
  });

  test('partial input stays in the buffer and marks the preview as the last valid revision', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    controller.setInputBuffer('radius.medium@source', { text: '{"val', error: 'Not valid JSON.' });
    expect(workbench.previewIsLastValid).toBe(true);
    expect(controller.draft!.inputBuffer['radius.medium@source']?.text).toBe('{"val');
    expect(controller.draft!.revision).toBe(1);
    controller.clearInputBuffer('radius.medium@source');
    expect(workbench.previewIsLastValid).toBe(false);
  });

  // Apply checks the value first, and what changed during the check was put back as it had been.
  describe('while Apply is still checking', () => {
    const key = 'radius.medium@source';
    const typed = (text: string) => ({ text, error: null });

    /** A builder whose next evaluation waits for `release`. */
    async function applying(change: (controller: ThemeBuilderController) => void) {
      let holding = false;
      const began = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const { controller } = tab(memoryThemeStore(), null, {
        async evaluate(source, revision, context) {
          if (holding) {
            holding = false;
            began.resolve();
            await release.promise;
          }
          return evaluator.evaluate(source, revision, context);
        },
      });
      await controller.start();
      controller.setInputBuffer(key, typed('6px'));
      controller.setInputBuffer('space.4@source', typed('1rem'));
      holding = true;
      const committing = controller.commit({ ...setRadius(6), inputKey: key });
      await began.promise;
      change(controller);
      release.resolve();
      expect(await committing).toEqual({ ok: true, changed: true });
      return controller;
    }

    test('a newer value in the same field stays, unapplied', async () => {
      const controller = await applying((current) => current.setInputBuffer(key, typed('9px')));
      expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(6) } });
      expect(controller.draft!.inputBuffer[key]).toEqual(typed('9px'));
      expect(controller.undoLabel).toBe('Edit radius');
      await controller.undo();
      expect(controller.canUndo).toBe(false);
    });

    test('a value typed in another field stays, and one cleared there stays cleared', async () => {
      const controller = await applying((current) => {
        current.setInputBuffer('radius.small@source', typed('3px'));
        current.clearInputBuffer('space.4@source');
      });
      expect(controller.draft!.inputBuffer).toEqual({ 'radius.small@source': typed('3px') });
    });

    test('a new name stays, and the saved theme has both', async () => {
      const controller = await applying((current) => {
        expect(current.renameTheme(current.draft!.envelope.id, 'Harbor').ok).toBe(true);
      });
      expect(controller.draft!.envelope.name).toBe('Harbor');
      await controller.flush();
      expect(controller.conflict).toBeNull();
      expect(controller.draft!.savedRevision).toBe(controller.draft!.revision);
    });

    test('another tab saving meanwhile is a conflict, never overwritten', async () => {
      const store = memoryThemeStore();
      const join = bus();
      const release = Promise.withResolvers<void>();
      const began = Promise.withResolvers<void>();
      let holding = false;
      const first = tab(store, join(), {
        async evaluate(source, revision, context) {
          if (holding) {
            holding = false;
            began.resolve();
            await release.promise;
          }
          return evaluator.evaluate(source, revision, context);
        },
      });
      await first.controller.start();
      await first.controller.flush();
      const second = tab(store, join());
      await second.controller.start();

      holding = true;
      const committing = first.controller.commit(setRadius(6));
      await began.promise;
      await second.controller.commit(setRadius(9, 'dark'));
      await second.controller.flush();
      const theirs = second.controller.draft!.revision;
      await waitUntil(() => first.controller.draft!.revision === theirs, {
        message: "the other tab's save",
      });
      release.resolve();
      await committing;
      await first.controller.flush();

      expect(second.controller.draft!.envelope.overrides.dark).toEqual({
        radius: { medium: px(9) },
      });
      expect(first.controller.conflict).not.toBeNull();
    });

    test('nothing typed meanwhile leaves the applied field clear', async () => {
      const controller = await applying(() => undefined);
      expect(controller.draft!.inputBuffer).toEqual({ 'space.4@source': typed('1rem') });
    });
  });

  test('a commit or an undo that changes a token drops the unapplied draft typed against it', async () => {
    const { controller } = tab(memoryThemeStore());
    await controller.start();
    const typed = { text: '9px', error: null };
    const dark = 'radius.medium@dark/default';
    const light = 'radius.medium@light/default';
    controller.setInputBuffer(dark, typed);
    controller.setInputBuffer(light, typed);
    // A dark-mode change leaves the light-mode draft standing.
    await controller.commit(setRadius(4, 'dark'));
    expect(controller.draft!.inputBuffer).toEqual({ [light]: typed });

    controller.setInputBuffer(dark, typed);
    await controller.undo();
    expect(controller.draft!.inputBuffer).toEqual({ [light]: typed });
  });
});

describe('history and reset', () => {
  test('undo and redo restore the state and the preview, one step each', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    await controller.commit(setRadius(4));
    await controller.commit(setRadius(6));
    await controller.undo();
    expect(workbench.properties[0]?.value).toBe('4px');
    expect(controller.canRedo).toBe(true);
    await controller.undo();
    expect(workbench.properties[0]?.value).toBe('0.5rem');
    expect(controller.canUndo).toBe(false);
    await controller.redo();
    await controller.redo();
    expect(workbench.properties[0]?.value).toBe('6px');
    expect(controller.history!.entries).toHaveLength(2);
  });

  test('reset at field, color mode, and theme scope are one transaction each and undoable', async () => {
    const { controller } = tab(memoryThemeStore());
    await controller.start();
    await controller.commit(setRadius(4));
    await controller.commit(setRadius(7, 'dark'));
    await controller.reset({ kind: 'color-mode', colorMode: 'dark' }, 'Reset dark mode');
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(4) } });
    await controller.reset({ kind: 'field', path: 'radius.medium' }, 'Reset radius.medium');
    expect(controller.changedPaths.size).toBe(0);
    expect(controller.history!.entries).toHaveLength(4);
    await controller.undo();
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(4) } });
    await controller.reset({ kind: 'theme' }, 'Reset theme');
    expect(controller.history!.entries.at(-1)?.kind).toBe('reset');
  });

  test('resetting the theme drops what was typed and never applied, and a narrower reset does not', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    const key = 'space.2@source';
    await controller.commit(setRadius(4));
    controller.setInputBuffer(key, { text: '9px', error: null });
    await controller.reset({ kind: 'field', path: 'radius.medium' }, 'Reset radius.medium');
    expect(Object.keys(controller.draft!.inputBuffer)).toEqual([key]);

    await controller.commit(setRadius(4));
    await controller.reset({ kind: 'theme' }, 'Reset theme');
    expect(controller.draft!.inputBuffer).toEqual({});
    expect(workbench.previewIsLastValid).toBe(false);

    // The same holds when the typed value is all there is to reset.
    controller.setInputBuffer(key, { text: '9px', error: null });
    await controller.reset({ kind: 'theme' }, 'Reset theme');
    expect(controller.draft!.inputBuffer).toEqual({});
  });

  test('switching context renders that context’s map and adds no history', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    await controller.commit(setRadius(4));
    await controller.commit(setRadius(9, 'dark'));
    const entries = controller.history!.entries.length;
    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    await controller.flush();
    // load-proof: the editors flush through Svelte and the in-memory evaluator, so the update settles inside the microtask queue
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(workbench.properties[0]?.value).toBe('9px');
    expect(workbench.context.colorMode).toBe('dark');
    expect(controller.history!.entries).toHaveLength(entries);
  });
});

describe('context changes made before the previous one has landed', () => {
  // The runtime evaluates in a worker, so a context change lands a moment after it is made.
  // A second change made in that moment must build on the first, not on the applied context.
  test('two quick changes land as one combined context', async () => {
    const workbench = new ThemeWorkbenchState();
    const slow: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: slow,
      persistence: null,
      newId: () => 'theme-quick',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    await controller.start();

    workbench.setContext({ ...workbench.requestedContext, colorMode: 'dark' });
    workbench.setContext({ ...workbench.requestedContext, motion: 'reduced' });
    expect(workbench.requestedContext).toEqual({ colorMode: 'dark', motion: 'reduced' });
    for await (const _ of awakeTurns()) {
      if (!(workbench.context.motion !== 'reduced')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(workbench.context).toEqual({ colorMode: 'dark', motion: 'reduced' });
    expect(workbench.requestedContext).toEqual(workbench.context);
  });

  // A first-time user typed a color, pressed Enter and switched to Dark at once: the switch's
  // evaluation superseded the edit's, and the edit was dropped with its text left unapplied.
  test('a context switched while an edit is being checked keeps the edit and lands the context', async () => {
    const workbench = new ThemeWorkbenchState();
    let holding = false;
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (holding && context.startsWith('light')) {
          holding = false;
          began.resolve();
          await release.promise;
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: held,
      persistence: null,
      newId: () => 'theme-held',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    await controller.start();

    holding = true;
    const committing = controller.commit(setRadius(6));
    await began.promise;
    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    release.resolve();

    expect(await committing).toEqual({ ok: true, changed: true });
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(6) } });
    for await (const _ of awakeTurns()) {
      if (workbench.context.colorMode === 'dark') break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(workbench.context).toEqual({ colorMode: 'dark', motion: 'default' });
    expect(workbench.requestedContext).toEqual(workbench.context);
    expect(workbench.properties[0]?.value).toBe('6px');
  });

  // A value typed the moment the builder became ready previewed through the gate and superseded
  // the first render, the only path that set the draft's values: the catalogue showed no values
  // and the inspector said "Draft: Not evaluated yet" until the next commit.
  test("a typed preview that supersedes the first render still loads the draft's values", async () => {
    const workbench = new ThemeWorkbenchState();
    let holding = true;
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (holding && source.id !== 'shipped') {
          holding = false;
          began.resolve();
          await release.promise;
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: held,
      persistence: null,
      newId: () => 'theme-early',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    const starting = controller.start();
    await began.promise;
    const previewing = controller.previewEdit(setRadius(9).edit);
    release.resolve();
    await starting;
    expect(await previewing).toBe(true);
    await waitUntil(() => controller.draftValues.size > 0, { message: "the draft's values" });
    expect(controller.draftValues.has('--cinder-radius-md')).toBe(true);
    // The typed value is still what the preview shows; the draft's values do not repaint it.
    expect(workbench.livePreview).toBe(true);
  });

  // An edit made while the stored draft was first evaluating superseded that render, and the
  // builder took the revision after the edit as the one it opened on: the edit did not count as
  // a change, so the phone's "Start with your brand color" line stayed up after it.
  test('an edit that supersedes the first render counts as a change after opening', async () => {
    const workbench = new ThemeWorkbenchState();
    let holding = true;
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (holding && source.id !== 'shipped') {
          holding = false;
          began.resolve();
          await release.promise;
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: held,
      persistence: null,
      newId: () => 'theme-opening',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    const starting = controller.start();
    await began.promise;
    const committing = controller.commit(setRadius(9));
    release.resolve();
    await starting;
    expect(await committing).toEqual({ ok: true, changed: true });
    expect(workbench.openedRevision).not.toBeNull();
    expect(workbench.revision).toBeGreaterThan(workbench.openedRevision!);
  });

  // An edit made the moment the builder became ready superseded the first render, which was the
  // only path that read the shipped values: the inspector said "Shipped: Not evaluated yet".
  test('an edit that supersedes the first render still loads the shipped values', async () => {
    const workbench = new ThemeWorkbenchState();
    let holding = true;
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (holding && source.id !== 'shipped') {
          holding = false;
          began.resolve();
          await release.promise;
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: held,
      persistence: null,
      newId: () => 'theme-early',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    const starting = controller.start();
    await began.promise;
    const committing = controller.commit(setRadius(6));
    release.resolve();
    await starting;
    expect(await committing).toEqual({ ok: true, changed: true });
    await waitUntil(() => controller.shippedValues.size > 0, { message: 'the shipped values' });
    expect(controller.shippedValues.has('--cinder-radius-md')).toBe(true);
  });

  test('a change that cannot be evaluated gives the request back to the applied context', async () => {
    const workbench = new ThemeWorkbenchState();
    const failing: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        if (context.startsWith('dark')) {
          return { revision, context, ok: false, diagnostics: [] };
        }
        return evaluator.evaluate(source, revision, context);
      },
    };
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: failing,
      persistence: null,
      newId: () => 'theme-failing',
      now: () => '2026-10-14T00:00:00.000Z',
    });
    await controller.start();
    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(workbench.context.colorMode).toBe('light');
    expect(workbench.requestedContext.colorMode).toBe('light');
  });
});

describe('the library', () => {
  test('create, rename with a conflict, duplicate, switch', async () => {
    const { controller } = tab(memoryThemeStore());
    await controller.start();
    const created = await controller.createTheme('Ocean');
    expect(created.ok).toBe(true);
    expect(controller.active?.draft.envelope.name).toBe('Ocean');
    const conflict = controller.renameTheme(controller.library.activeId!, '  cinder DEFAULT ');
    expect(conflict).toMatchObject({ ok: false });
    expect(controller.active?.draft.envelope.name).toBe('Ocean');
    const copy = await controller.duplicateTheme(controller.library.activeId!);
    expect(copy.ok).toBe(true);
    expect(controller.active?.draft.envelope.name).toBe('Ocean 2');
    const ids = controller.activeThemes.map((entry) => entry.draft.envelope.id);
    await controller.switchTheme(ids[0]!);
    expect(controller.library.activeId).toBe(ids[0]!);
  });

  test('delete moves to Trash, restore brings it back, permanent delete removes the record', async () => {
    const store = memoryThemeStore();
    const { controller } = tab(store);
    await controller.start();
    const second = await controller.createTheme('Second');
    if (!second.ok) throw new Error('create failed');
    await controller.deleteTheme(second.id);
    await controller.flush();
    expect(controller.library.entries[second.id]?.trashed).not.toBeNull();
    expect(controller.activeThemes.map((entry) => entry.draft.envelope.name)).toEqual([
      'Cinder default',
    ]);
    expect(store.data.themes.has(second.id)).toBe(true);

    await controller.restoreTheme(second.id);
    await controller.flush();
    expect(controller.library.entries[second.id]?.trashed).toBeNull();

    await controller.deleteTheme(second.id);
    await controller.flush();
    expect(controller.permanentDeleteCopy(second.id)).toContain('leaves this browser for good');
    await controller.permanentlyDeleteTheme(second.id);
    expect(controller.library.entries[second.id]).toBeUndefined();
    expect(store.data.themes.has(second.id)).toBe(false);
  });
});

describe('two tabs', () => {
  async function pair() {
    const store = memoryThemeStore();
    const open = bus();
    const one = tab(store, open());
    const two = tab(store, open());
    await one.controller.start();
    await one.controller.flush();
    await two.controller.start();
    return { store, one, two };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  test('a clean tab reloads the newer revision and announces it', async () => {
    const { one, two } = await pair();
    await one.controller.commit(setRadius(8));
    await one.controller.flush();
    await settle();
    expect(two.controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(8) } });
    expect(two.controller.announcement).toContain('another tab');
    expect(two.controller.conflict).toBeNull();
  });

  test('partial input that was already autosaved still counts as unsaved work in a conflict', async () => {
    const { one, two } = await pair();
    two.controller.setInputBuffer('radius.medium@source', { text: '{"va', error: null });
    await two.controller.flush();
    expect(two.workbench.saveStatus).toBe('saved');
    await one.controller.commit(setRadius(8));
    await one.controller.flush();
    await settle();
    expect(two.controller.conflict).not.toBeNull();
    expect(two.controller.draft!.inputBuffer['radius.medium@source']?.text).toBe('{"va');
  });

  test('a dirty tab is never overwritten and can reload the stored version or save a copy', async () => {
    const { one, two } = await pair();
    two.controller.setInputBuffer('radius.medium@source', { text: '{"va', error: null });
    await one.controller.commit(setRadius(8));
    await one.controller.flush();
    await settle();
    expect(two.controller.conflict).not.toBeNull();
    expect(two.controller.draft!.inputBuffer['radius.medium@source']?.text).toBe('{"va');

    await two.controller.reloadStoredVersion();
    expect(two.controller.conflict).toBeNull();
    expect(two.controller.draft!.inputBuffer).toEqual({});
    expect(two.controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(8) } });

    two.controller.setInputBuffer('radius.medium@source', { text: 'x', error: null });
    await one.controller.commit(setRadius(9));
    await one.controller.flush();
    await settle();
    expect(two.controller.conflict).not.toBeNull();
    const copy = await two.controller.saveConflictAsCopy();
    expect(copy.ok).toBe(true);
    expect(two.controller.active?.draft.envelope.name).toBe('Cinder default 2');
    expect(two.controller.conflict).toBeNull();
  });
});

describe('what counts as a change', () => {
  test('setting a token to the value it already has changes nothing', async () => {
    const { controller } = tab(memoryThemeStore());
    await controller.start();
    await controller.commit(setRadius(11));
    await controller.commit({
      kind: 'reset',
      label: 'Reset radius',
      edit: { kind: 'remove-override', scope: 'shared', path: 'radius.medium' },
    });
    const stock = authoredValueOf(
      controller.draft!.envelope,
      { colorMode: 'light', motion: 'default' },
      'radius.medium',
    );
    await controller.commit({
      kind: 'edit',
      label: 'Edit radius',
      edit: {
        kind: 'set-override',
        scope: 'shared',
        path: 'radius.medium',
        node: { $type: 'dimension', $value: stock! },
      },
    });
    expect(controller.changedPaths.size).toBe(0);
  });

  test.each(['space.2', 'accent.solid'])(
    'the editors’ own edit of %s back to its value changes nothing',
    async (path) => {
      const { controller } = tab(memoryThemeStore());
      await controller.start();
      const context = { colorMode: 'light', motion: 'default' } as const;
      const row = catalogueRowByPath(path)!;
      const scope = path === 'space.2' ? 'shared' : 'light';
      const stock = authoredValueOf(controller.draft!.envelope, context, path);
      const type = async (value: unknown) => {
        const built = buildEdit(
          row,
          controller.draft!.envelope,
          context,
          scope,
          JSON.stringify(value),
        );
        if (!built.ok) throw new Error(built.message);
        const outcome = await controller.commit({
          kind: 'edit',
          label: `Edit ${path}`,
          edit: built.edit,
          inputKey: path,
        });
        expect(outcome.ok).toBe(true);
      };
      await type(stock);
      expect(controller.changedPaths.size).toBe(0);
    },
  );

  test('only an edit to a token is measured for outlines', async () => {
    const { controller, workbench } = tab(memoryThemeStore());
    await controller.start();
    const silent = (): boolean => workbench.revision === workbench.restoredRevision;
    await controller.commit(setRadius(11));
    expect(silent()).toBe(false);
    await controller.undo();
    expect(silent()).toBe(false);
    await controller.commit(setRadius(13));
    await controller.reset({ kind: 'theme' }, 'Reset theme');
    expect(silent()).toBe(true);
    await controller.undo();
    expect(silent()).toBe(true);
    await controller.createTheme('Second');
    expect(silent()).toBe(true);
  });
});
