import { describe, expect, it } from 'bun:test';

import { withoutStaleInput } from './theme-draft-stale-input.ts';
import { richNode, testBase } from './theme-draft-test-support.ts';
import { inputKey, type ThemeDraft } from './theme-draft-types.ts';
import { applyEdit, createDraft, setInput } from './theme-draft.ts';
import { createEnvelope } from './theme-envelope.ts';

const fresh = (): ThemeDraft => createDraft(createEnvelope('t1', 'Theme', testBase()));
const typed = { text: 'oklch(0.7 0.2 145)', error: null };
const darkKey = inputKey('palette.accent', 'dark/default');

function edited(draft: ThemeDraft, scope: 'shared' | 'light' | 'dark'): ThemeDraft {
  const result = applyEdit(draft, {
    kind: 'set-override',
    scope,
    path: 'palette.accent',
    node: richNode,
  });
  if (!result.ok) throw new Error('edit refused');
  return result.draft;
}

describe('unapplied drafts after their token changes', () => {
  it('drops a dark-mode draft when the dark value changes underneath it', () => {
    const before = setInput(fresh(), darkKey, typed);
    const after = withoutStaleInput(before.envelope, edited(before, 'dark'));
    expect(after.inputBuffer).toEqual({});
  });

  it('drops it when a shared value that reaches dark mode changes', () => {
    const before = setInput(fresh(), darkKey, typed);
    const after = withoutStaleInput(before.envelope, edited(before, 'shared'));
    expect(after.inputBuffer).toEqual({});
  });

  it('keeps a dark-mode draft when only the light value changes', () => {
    const before = setInput(fresh(), darkKey, typed);
    const after = withoutStaleInput(before.envelope, edited(before, 'light'));
    expect(after.inputBuffer[darkKey]).toEqual(typed);
  });

  it('keeps drafts for tokens the transaction did not touch', () => {
    const otherKey = inputKey('palette.other', 'dark/default');
    const before = setInput(fresh(), otherKey, typed);
    const after = withoutStaleInput(before.envelope, edited(before, 'dark'));
    expect(after.inputBuffer[otherKey]).toEqual(typed);
  });
});
