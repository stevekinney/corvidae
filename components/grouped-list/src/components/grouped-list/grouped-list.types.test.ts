import { expect, test } from 'bun:test';

import type { GroupedListProps } from './grouped-list.types.ts';

const posting: GroupedListProps = { action: '/tasks', name: 'task' };

// @ts-expect-error a row that posts natively needs a name, or its text is not submitted.
const unnamed: GroupedListProps = { action: '/tasks' };

test('GroupedList props require a name with an action', () => {
  expect(posting.name).toBe('task');
  expect(unnamed.action).toBe('/tasks');
});
