import { test } from 'bun:test';

test('never registered', () => undefined);

throw new Error('suite failed while loading');
