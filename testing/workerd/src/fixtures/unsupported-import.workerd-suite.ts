import { setSystemTime, test } from 'bun:test';

test('never registered', () => {
  setSystemTime(new Date(0));
});
