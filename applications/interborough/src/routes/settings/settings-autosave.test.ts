/** What a save does when the settings changed elsewhere before it arrived (COR-3748). */
import { HttpClientError } from '@lostgradient/weft';
import { expect, test } from 'bun:test';

import type { SettingsSnapshot } from '~/src/lib/bureau-settings.ts';
import { SettingsAutosave } from './settings-autosave.svelte.ts';
import { SettingsForm } from './settings-form.svelte.ts';

const KEY = 'agent.name';

/** One text setting, edited to "Mine", whose first save meets settings `elsewhere` changed first. */
function savingOver(elsewhere: Record<string, unknown>) {
  let current: SettingsSnapshot = {
    values: { [KEY]: 'Theirs', other: 1 },
    effective: {},
    running: {},
    revision: 1,
    persisted: true,
    keys: {},
  };
  const form = new SettingsForm(
    new Map([[KEY, { kind: 'text', pattern: undefined }]]),
    () => false,
  );
  form.load(current);
  form.set(KEY, 'Mine');
  const sent: number[] = [];
  const autosave = new SettingsAutosave({
    form,
    read: () => Promise.resolve(current),
    update: (patch, expectedRevision) => {
      sent.push(expectedRevision);
      if (sent.length === 1) {
        current = { ...current, values: { ...current.values, ...elsewhere }, revision: 2 };
      }
      if (expectedRevision !== current.revision) {
        throw new HttpClientError(409, 'stale', {
          data: { weftCode: 'StaleRevision', currentRevision: current.revision },
        });
      }
      current = { ...current, values: { ...current.values, ...patch }, revision: 3 };
      return Promise.resolve({ revision: 3, pendingRestart: [] });
    },
  });
  return { autosave, form, sent, saved: () => current.values[KEY] };
}

test('goes once more when another setting was changed', async () => {
  const { autosave, sent, saved } = savingOver({ other: 2 });
  await autosave.commit(KEY);
  expect(sent).toEqual([1, 2]);
  expect(saved()).toBe('Mine');
});

test('does not go once more over a value somebody else chose, and keeps what was typed', async () => {
  const { autosave, form, sent, saved } = savingOver({ [KEY]: 'Chosen later' });
  await autosave.commit(KEY);
  expect(sent).toEqual([1]);
  expect(saved()).toBe('Chosen later');
  expect(autosave.stateOf(KEY)?.phase).toBe('failed');
  expect(form.draft(KEY)).toBe('Mine');
});
