import { test } from 'bun:test';

test('settles', () => undefined);

test('never settles', () => new Promise<void>(() => undefined));
