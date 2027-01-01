/** The moment after the page took a question away, in which a press hits nothing (COR-3748). */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';

import { PRESS_SHIELD_MILLISECONDS, shieldPresses } from './press-shield.ts';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.runAllTimers();
  jest.useRealTimers();
  document.body.replaceChildren();
});

/** What reaches a button: each event it hears that was not prevented. */
function button(): { press: (event: Event) => boolean; heard: string[] } {
  const element = document.createElement('button');
  document.body.append(element);
  const heard: string[] = [];
  for (const type of ['pointerdown', 'click', 'keydown', 'keyup']) {
    element.addEventListener(type, () => heard.push(type));
  }
  return { press: (event) => element.dispatchEvent(event), heard };
}

const click = () => new window.Event('click', { bubbles: true, cancelable: true }) as never;
const key = (name: string) =>
  new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }) as never;

test('swallows a click, Enter and Space until it ends, and lets every other key through', () => {
  const { press, heard } = button();
  shieldPresses();

  expect(press(click())).toBe(false);
  expect(press(key('Enter'))).toBe(false);
  expect(press(key(' '))).toBe(false);
  expect(heard).toEqual([]);
  expect(press(key('Tab'))).toBe(true);
  expect(heard).toEqual(['keydown']);

  jest.advanceTimersByTime(PRESS_SHIELD_MILLISECONDS);
  expect(press(click())).toBe(true);
  expect(press(key('Enter'))).toBe(true);
  expect(heard).toEqual(['keydown', 'click', 'keydown']);
});
