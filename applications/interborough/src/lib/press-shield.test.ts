/** The time after the page took a question away, in which a press hits nothing (COR-3748). */
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';

import { shieldPresses } from './press-shield.ts';

let frames: FrameRequestCallback[] = [];
let stopHoldingFrames = (): void => {};

/** Runs what waits for the next frame, as a browser does when it draws one. */
function drawFrame(): void {
  for (const callback of frames.splice(0)) callback(performance.now());
}

beforeEach(() => {
  jest.useFakeTimers();
  frames = [];
  const asked = spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) =>
    frames.push(callback),
  );
  stopHoldingFrames = () => asked.mockRestore();
});

afterEach(() => {
  // The shield listens until the first press after its end.
  drawFrame();
  jest.advanceTimersByTime(1000);
  document.body.dispatchEvent(pointer('click'));
  stopHoldingFrames();
  jest.useRealTimers();
  document.body.replaceChildren();
});

/** A button, and each event it hears. */
function button(): { press: (event: Event) => boolean; heard: string[] } {
  const element = document.createElement('button');
  document.body.append(element);
  const heard: string[] = [];
  for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup']) {
    element.addEventListener(type, () => heard.push(type));
  }
  return { press: (event) => element.dispatchEvent(event), heard };
}

const pointer = (type: string) =>
  new window.Event(type, { bubbles: true, cancelable: true }) as never;
const key = (name: string, type = 'keydown', repeat = false) =>
  new window.KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true }) as never;

test('swallows a click, Enter and Space until a moment after the thing is gone, however long that takes', () => {
  const { press, heard } = button();
  const gone = shieldPresses();

  jest.advanceTimersByTime(5000);
  expect(press(pointer('click'))).toBe(false);
  expect(press(key('Enter'))).toBe(false);
  expect(press(key(' '))).toBe(false);
  expect(heard).toEqual([]);
  expect(press(key('Tab'))).toBe(true);
  expect(heard).toEqual(['keydown']);
  press(key(' ', 'keyup'));

  gone();
  drawFrame();
  jest.advanceTimersByTime(299);
  expect(press(pointer('click'))).toBe(false);
  jest.advanceTimersByTime(1);
  expect(press(pointer('click'))).toBe(true);
  expect(press(key('Enter'))).toBe(true);
  expect(heard).toEqual(['keydown', 'click', 'keydown']);
});

test('swallows a press that began before the end to its own end, and lets the next one through', () => {
  const { press, heard } = button();
  const gone = shieldPresses();
  gone();
  drawFrame();
  press(pointer('pointerdown'));
  jest.advanceTimersByTime(1000);
  press(pointer('pointerup'));
  press(pointer('click'));
  expect(heard).toEqual([]);
  press(pointer('pointerdown'));
  press(pointer('pointerup'));
  press(pointer('click'));
  expect(heard).toEqual(['pointerdown', 'pointerup', 'click']);
});

test('swallows a key held from before the end until it is let go', () => {
  const { press, heard } = button();
  const gone = shieldPresses();
  press(key('Enter'));
  gone();
  drawFrame();
  jest.advanceTimersByTime(300);
  press(key('Enter', 'keydown', true));
  press(key('Enter', 'keyup'));
  expect(heard).toEqual([]);
  press(key('Enter'));
  expect(heard).toEqual(['keydown']);
});

test('counts from the first frame drawn without the thing, and a press from when it was made', () => {
  const { press, heard } = button();
  const gone = shieldPresses();
  gone();
  jest.advanceTimersByTime(2000);
  expect(press(pointer('click'))).toBe(false);
  drawFrame();
  const made = pointer('click');
  jest.advanceTimersByTime(2000);
  expect(press(made)).toBe(false);
  expect(press(pointer('click'))).toBe(true);
  expect(heard).toEqual(['click']);
});

test('counts from the first time it is told that the thing is gone', () => {
  const { press, heard } = button();
  const gone = shieldPresses();
  gone();
  drawFrame();
  jest.advanceTimersByTime(200);
  gone();
  jest.advanceTimersByTime(100);
  press(pointer('click'));
  expect(heard).toEqual(['click']);
});
