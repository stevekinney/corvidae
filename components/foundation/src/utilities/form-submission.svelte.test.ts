/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { createFormSubmission } = await import('./form-submission.svelte.ts');

beforeEach(() => jest.useFakeTimers());

afterEach(() => {
  jest.useRealTimers();
  document.body.replaceChildren();
});

type Submission = ReturnType<typeof createFormSubmission>;
type Listener = (event: Event) => void;

/** A form in the document, inside a parent, with the guard attached as a component attaches it. */
function formFor(submission: Submission, key: string, before?: Listener): HTMLFormElement {
  const parent = document.createElement('div');
  const form = document.createElement('form');
  if (before) form.addEventListener('submit', before);
  form.addEventListener('submit', submission.onsubmit(key) as Listener);
  parent.append(form);
  document.body.append(parent);
  return form;
}

/** Submits the form and reports whether the submission was cancelled. */
function submit(form: HTMLFormElement): boolean {
  const event = new Event('submit', { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  return event.defaultPrevented;
}

const cancel: Listener = (event) => event.preventDefault();

/** Runs the check the guard queued on submit. */
const runQueuedCheck = () => jest.runAllTimers();

const restored = { persisted: true } as PageTransitionEvent;

describe('createFormSubmission', () => {
  test('lets a form be sent once', () => {
    const submission = createFormSubmission();
    const form = formFor(submission, 'pro');
    expect(submit(form)).toBe(false);
    expect(submit(form)).toBe(true);
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(true);
    expect(submit(form)).toBe(true);
  });

  test('refuses every other form while one is being sent', () => {
    const submission = createFormSubmission();
    const pro = formFor(submission, 'pro');
    const team = formFor(submission, 'team');
    expect(submit(pro)).toBe(false);
    expect(submit(team)).toBe(true);
    expect(submit(pro)).toBe(true);
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(true);
    expect(submission.isPending('team')).toBe(false);
    expect(submission.isBlocked('team')).toBe(true);
    expect(submission.isBlocked('pro')).toBe(false);
  });

  test('marks nothing when the form’s own earlier handler cancelled', () => {
    const submission = createFormSubmission();
    submit(formFor(submission, 'pro', cancel));
    expect(submission.isPending('pro')).toBe(false);
    expect(submission.isBlocked('team')).toBe(false);
  });

  test('clears the mark when an ancestor cancels, and lets the next press through', () => {
    const submission = createFormSubmission();
    const form = formFor(submission, 'pro');
    const parent = form.parentElement!;
    parent.addEventListener('submit', cancel);
    submit(form);
    // Until the event has finished, a quick second press is still refused.
    expect(submission.isPending('pro')).toBe(true);
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(false);
    expect(submission.isBlocked('team')).toBe(false);

    parent.removeEventListener('submit', cancel);
    expect(submit(form)).toBe(false);
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(true);
  });

  test('is usable again when the back button restores the page', () => {
    const submission = createFormSubmission();
    const form = formFor(submission, 'pro');
    submit(form);
    runQueuedCheck();
    submission.onpageshow(restored);
    expect(submission.isPending('pro')).toBe(false);
    expect(submit(form)).toBe(false);
  });

  test('the check of a cancelled submission does not clear a later one', () => {
    const submission = createFormSubmission();
    const form = formFor(submission, 'pro');
    const parent = form.parentElement!;
    parent.addEventListener('submit', cancel);
    submit(form);
    parent.removeEventListener('submit', cancel);
    submission.onpageshow(restored);
    expect(submit(form)).toBe(false);
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(true);
  });

  test('survives its form being removed before the check runs', () => {
    const submission = createFormSubmission();
    const form = formFor(submission, 'pro');
    form.parentElement!.addEventListener('submit', cancel);
    submit(form);
    document.body.replaceChildren();
    runQueuedCheck();
    expect(submission.isPending('pro')).toBe(false);
  });
});
