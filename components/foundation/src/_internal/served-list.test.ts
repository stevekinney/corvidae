/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { readServedChoice, revealChosenOption, servedRadioHasFocus, whenPanelReady } =
  await import('./served-list.ts');

const radio = (value: string, attributes = '') =>
  `<input type="radio" name="choice" class="cinder-_option-radio" value="${value}" ${attributes}>`;

/** A field as the server draws it: "a" is chosen, unless `radios` says otherwise. */
function serve({ button = 'data-cinder-unhydrated', panel = '', radios = '' } = {}) {
  document.body.innerHTML = `<button id="field" ${button}></button>
    <div id="field-panel" class="cinder-popover" popover ${panel}><div id="content">
      ${radios || radio('a', 'checked') + radio('b')}</div></div>`;
  return {
    panel: document.querySelector('#field-panel')!,
    content: document.querySelector('#content')!,
    choose(value: string) {
      document.querySelector<HTMLInputElement>(`[value="${value}"]`)!.checked = true;
    },
  };
}

/** Lets a `MutationObserver` report. */
const observed = () => new Promise<void>((resolve) => queueMicrotask(resolve));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('readServedChoice', () => {
  test('is the option chosen since the server drew the list', () => {
    const list = serve();
    expect(readServedChoice('field')).toBeUndefined();
    list.choose('b');
    expect(readServedChoice('field')).toBe('b');
  });

  test('is never read from a field that has mounted, or is not there', () => {
    serve({ button: '' }).choose('b');
    expect(readServedChoice('field')).toBeUndefined();
    expect(readServedChoice('other')).toBeUndefined();
  });

  test("leaves out the choice of a field inside this one's panel", () => {
    const list = serve({
      radios: `${radio('a', 'checked')}<div popover>${radio('inner').replace('choice', 'inner')}</div>`,
    });
    list.choose('inner');
    expect(readServedChoice('field')).toBeUndefined();
  });
});

test('servedRadioHasFocus is about the radios, not the rest of the panel', () => {
  const { content } = serve({ radios: `${radio('a')}<a href="#all">All</a>` });
  expect(servedRadioHasFocus(content)).toBe(false);
  content.querySelector('input')!.focus();
  expect(servedRadioHasFocus(content)).toBe(true);
  content.querySelector('a')!.focus();
  expect(servedRadioHasFocus(content)).toBe(false);
  expect(servedRadioHasFocus(null)).toBe(false);
});

describe('whenPanelReady', () => {
  test('waits for the panel to be placed, and for the act to succeed, then stops', async () => {
    const { panel, content } = serve();
    const answers = [false, true, true];
    let calls = 0;
    whenPanelReady(content, () => answers[calls++]!);
    expect(calls).toBe(0);
    panel.setAttribute('data-cinder-position-ready', 'false');
    await observed();
    expect(calls).toBe(0);
    panel.setAttribute('data-cinder-position-ready', 'true');
    await observed();
    expect(calls).toBe(1);
    panel.setAttribute('data-cinder-position-ready', 'true');
    await observed();
    expect(calls).toBe(2);
    panel.setAttribute('data-cinder-position-ready', 'true');
    await observed();
    expect(calls).toBe(2);
  });

  test('gives up when it is told to', async () => {
    const { panel, content } = serve();
    let calls = 0;
    whenPanelReady(content, () => ++calls > 0)();
    panel.setAttribute('data-cinder-position-ready', 'true');
    await observed();
    expect(calls).toBe(0);
  });
});

describe('revealChosenOption', () => {
  test('starts from the top of a list the script opened', () => {
    const { content } = serve({ panel: 'data-cinder-position-ready="true"' });
    content.scrollTop = 40;
    let from = -1;
    revealChosenOption(content, () => (from = content.scrollTop));
    expect(from).toBe(0);
  });

  test('starts from where a person scrolled a list they opened before the script', () => {
    const { content } = serve({ panel: 'data-cinder-served' });
    content.scrollTop = 40;
    let from = -1;
    revealChosenOption(content, () => (from = content.scrollTop));
    expect(from).toBe(40);
  });
});
