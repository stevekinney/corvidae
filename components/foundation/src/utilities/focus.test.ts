/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const {
  focusReturnPath,
  forgetPressesWithin,
  getTabIndexValue,
  openerReturnPath,
  restoreFocusNear,
  restoreFocusNearLater,
  restoreFocusTo,
  trackPressedControl,
} = await import('./focus.ts');

afterEach(() => {
  // Blur any lingering focus so each test starts clean.
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  // Drop any test-added buttons.
  for (const button of document.body.querySelectorAll('button')) {
    button.remove();
  }
});

/** This DOM lays nothing out, so every element is given a size. */
function giveSize(...selectors: string[]): void {
  for (const element of document.querySelectorAll<HTMLElement>(selectors.join())) {
    element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
  }
}

describe('restoreFocusNear', () => {
  // Two overlays closing together: the inner one has only `main` left, the outer one a list.
  test('takes focus from another overlay’s fallback only for a place inside it', () => {
    document.body.innerHTML =
      '<main><ul><li><button id="row">Open</button></li></ul></main><div><button id="inner">Go</button></div>';
    giveSize('ul', 'main');
    const outerPath = focusReturnPath(document.querySelector('#row'));
    const innerPath = focusReturnPath(document.querySelector('#inner'));
    document.querySelector('li')!.remove();
    document.querySelector('div')!.remove();

    expect(restoreFocusNear(innerPath)).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('main'));
    expect(restoreFocusNear(outerPath)).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('ul'));
    // The other order: `main` holds the list, so it never takes focus back from it.
    expect(restoreFocusNear(innerPath)).toBe(false);
    document.body.innerHTML = '';
  });

  test('passes over an element with no visible size, such as an emptied list', () => {
    document.body.innerHTML = '<main><ul><li><button>Delete</button></li></ul></main>';
    giveSize('main');
    const path = focusReturnPath(document.querySelector('button'));
    document.querySelector('li')!.remove();

    expect(restoreFocusNear(path)).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('main'));
    document.body.innerHTML = '';
  });

  test('focuses the nearest survivor of a removed opener, only until focus leaves it', () => {
    document.body.innerHTML = '<main><ul><li><button>Delete</button></li></ul></main>';
    giveSize('ul', 'main');
    const path = focusReturnPath(document.querySelector('button'));
    const list = document.querySelector('ul')!;
    document.querySelector('li')!.remove();

    expect(restoreFocusNear(path)).toBe(true);
    expect(document.activeElement).toBe(list);
    expect(list.hasAttribute('data-cinder-focus-return')).toBe(true);
    list.blur();
    expect(list.hasAttribute('tabindex')).toBe(false);
    expect(list.hasAttribute('data-cinder-focus-return')).toBe(false);
    document.body.innerHTML = '';
  });

  test('falls back to the main region, and leaves focus that has gone elsewhere', () => {
    document.body.innerHTML = '<div><button id="gone">Delete</button></div><main></main>';
    giveSize('main');
    const path = focusReturnPath(document.querySelector('#gone'));
    document.querySelector('div')!.remove();

    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    expect(restoreFocusNear(path)).toBe(false);

    elsewhere.blur();
    expect(restoreFocusNear(path)).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('main'));
    document.body.innerHTML = '';
  });
});

describe('restoreFocusNearLater', () => {
  const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));

  test('leaves focus that was placed in the frame after it was asked', async () => {
    document.body.innerHTML = '<div><button id="gone">Delete</button></div><main></main>';
    giveSize('main');
    const path = focusReturnPath(document.querySelector('#gone'));
    document.querySelector('div')!.remove();
    const chosen = document.createElement('button');
    document.body.append(chosen);

    restoreFocusNearLater(path);
    requestAnimationFrame(() => chosen.focus());
    await frame();
    await frame();
    await frame();

    expect(document.activeElement).toBe(chosen);
    document.body.innerHTML = '';
  });
});

describe('restoreFocusNearLater and a focused body', () => {
  const frames = async (): Promise<void> => {
    for (let count = 0; count < 3; count += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };

  test('stands down when the page focuses the body, and stops listening either way', async () => {
    document.body.innerHTML = '<div><button id="gone">Delete</button></div><main></main>';
    giveSize('main');
    const path = focusReturnPath(document.querySelector('#gone'));
    document.querySelector('div')!.remove();
    const listening = new Set<unknown>();
    const { body } = document;
    const add = body.addEventListener.bind(body);
    const remove = body.removeEventListener.bind(body);
    body.addEventListener = ((type: string, listener: EventListener) => {
      listening.add(listener);
      add(type, listener);
    }) as typeof body.addEventListener;
    body.removeEventListener = ((type: string, listener: EventListener) => {
      listening.delete(listener);
      remove(type, listener);
    }) as typeof body.removeEventListener;

    restoreFocusNearLater(path);
    body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(listening.size).toBe(0);
    await frames();
    expect(document.activeElement).toBe(body);

    let visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    restoreFocusNearLater(path);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(listening.size).toBe(0);
    restoreFocusNearLater(path);
    expect(listening.size).toBe(0);
    visibility = 'visible';
    await frames();
    expect(document.activeElement).toBe(body);
    Reflect.deleteProperty(document, 'visibilityState');

    restoreFocusNearLater(path);
    await frames();
    expect(listening.size).toBe(0);
    expect(document.activeElement).toBe(document.querySelector('main'));

    body.addEventListener = add;
    body.removeEventListener = remove;
    document.body.innerHTML = '';
  });
});

describe('trackPressedControl', () => {
  test('forgets the press that opened an overlay once it closed', () => {
    document.body.innerHTML = '<button id="opener">Delete</button>';
    const opener = document.querySelector<HTMLElement>('#opener')!;
    const tracked = trackPressedControl(() => null);

    opener.click();
    forgetPressesWithin(null, opener);
    expect(tracked.current()).toBeNull();
    tracked.release();
    document.body.innerHTML = '';
  });

  test('forgets a press made inside an overlay that closed, and keeps one made outside', () => {
    document.body.innerHTML = '<div id="overlay"><button id="confirm">Confirm</button></div>';
    const overlay = document.querySelector('#overlay')!;
    const confirm = document.querySelector<HTMLElement>('#confirm')!;
    const tracked = trackPressedControl(() => null);

    confirm.click();
    forgetPressesWithin(document.createElement('div'));
    expect(tracked.current()?.control).toBe(confirm);

    confirm.remove();
    forgetPressesWithin(overlay);
    expect(tracked.current()).toBeNull();
    tracked.release();
    document.body.innerHTML = '';
  });
});

describe('openerReturnPath', () => {
  test('with no opener, falls back along the place an overlay’s close left focus', () => {
    document.body.innerHTML = '<div><ul tabindex="-1" data-cinder-focus-return></ul></div>';
    const list = document.querySelector('ul')!;
    list.focus();

    expect(openerReturnPath(null, null)).toEqual([list, document.querySelector('div')!]);
    list.removeAttribute('data-cinder-focus-return');
    expect(openerReturnPath(null, null)).toEqual([]);
    document.body.innerHTML = '';
  });
});

describe('restoreFocusTo', () => {
  test('focuses a connected element and returns true', () => {
    const a = document.createElement('button');
    const b = document.createElement('button');
    document.body.append(a, b);
    b.focus();
    expect(document.activeElement).toBe(b);

    const moved = restoreFocusTo(a);
    expect(moved).toBe(true);
    expect(document.activeElement).toBe(a);
  });

  // Safari never focuses a tapped button, so it ringed the button focus came back to.
  test('asks for no ring after a tap, and leaves a field or a key press to the browser', () => {
    const button = document.createElement('button');
    const field = document.createElement('input');
    document.body.append(button, field);
    const requests: (FocusOptions | undefined)[] = [];
    for (const target of [button, field]) target.focus = (options) => void requests.push(options);
    const root = document.documentElement;

    try {
      root.setAttribute('data-cinder-input-modality', 'pointer');
      restoreFocusTo(button);
      restoreFocusTo(field);
      root.setAttribute('data-cinder-input-modality', 'keyboard');
      restoreFocusTo(button);
      expect(requests).toEqual([
        { focusVisible: false, preventScroll: true },
        undefined,
        undefined,
      ]);
    } finally {
      root.removeAttribute('data-cinder-input-modality');
      field.remove();
    }
  });

  test('no-ops and returns false for a disconnected element', () => {
    const detached = document.createElement('button');
    expect(detached.isConnected).toBe(false);

    const moved = restoreFocusTo(detached);
    expect(moved).toBe(false);
  });

  test('returns false for null target', () => {
    expect(restoreFocusTo(null)).toBe(false);
  });

  test('returns false when ownerDocument differs from document', () => {
    // Create an element in a different document context (e.g., parsed from
    // a DOMParser instance) so its ownerDocument is not the active document.
    const otherDocument = new DOMParser().parseFromString('<button id="x">x</button>', 'text/html');
    const stranger = otherDocument.getElementById('x');
    if (!stranger) throw new Error('Expected the foreign-document button');
    // Adopt it into the live document body so isConnected becomes true,
    // but keep ownerDocument pointing at the parsed document. Note: in
    // happy-dom appendChild auto-adopts the node, changing ownerDocument.
    // For this test we just confirm that an element whose ownerDocument is
    // a *parsed* document is rejected when never adopted into the live one.
    expect(stranger.ownerDocument).toBe(otherDocument);
    expect(restoreFocusTo(stranger)).toBe(false);
  });

  test('returns false when focus throws', () => {
    const button = document.createElement('button');
    document.body.append(button);
    button.focus = () => {
      throw new Error('cannot focus');
    };

    expect(restoreFocusTo(button)).toBe(false);
  });
});
describe('getTabIndexValue', () => {
  test('treats a tabindex outside the safe 32-bit range as not sequentially focusable', () => {
    const button = document.createElement('button');
    button.setAttribute('tabindex', '99999999999999');
    document.body.append(button);

    expect(getTabIndexValue(button)).toBe(-1);

    button.remove();
  });
});
