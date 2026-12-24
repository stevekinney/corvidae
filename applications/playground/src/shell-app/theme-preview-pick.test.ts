import { afterEach, describe, expect, it } from 'bun:test';

import { startThemePreviewFrame } from './theme-preview-frame.ts';
import {
  createPickedMessage,
  createPickMessage,
  MAX_PICKED_PROPERTIES,
  validateFrameMessage,
  validateParentMessage,
} from './theme-preview-message.ts';
import { startPickMode } from './theme-preview-pick.ts';
import { PUBLIC_THEME_PROPERTIES } from './theme-preview-properties.ts';

const ORIGIN = 'https://playground.local';
const BUILDER = { name: 'builder window' };
const FRAME = { name: 'frame window' };

const fromBuilder = (data: unknown) => ({ source: BUILDER, origin: ORIGIN, data });
const fromFrame = (data: unknown) => ({ source: FRAME, origin: ORIGIN, data });
const parentOptions = {
  expectedSource: BUILDER,
  expectedOrigin: ORIGIN,
  lastRevision: 3,
  allowedProperties: PUBLIC_THEME_PROPERTIES,
};
const frameOptions = {
  expectedSource: FRAME,
  expectedOrigin: ORIGIN,
  expectedRevision: 3,
  expectedContext: { colorMode: 'light', motion: 'default' } as const,
};

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('pick messages', () => {
  it('accepts pick on and off, whatever revision the frame last applied', () => {
    for (const active of [true, false]) {
      const result = validateParentMessage(fromBuilder(createPickMessage(active)), parentOptions);
      expect(result).toMatchObject({ status: 'accepted', message: { active } });
    }
    const vague = { ...createPickMessage(true), active: 'yes' };
    expect(validateParentMessage(fromBuilder(vague), parentOptions).status).toBe('rejected');
  });

  it('accepts a pick that names public properties once each, and a cancel', () => {
    const picked = createPickedMessage({
      properties: ['--cinder-accent-solid', '--cinder-space-0'],
      description: 'Button “Sign up”',
    });
    expect(validateFrameMessage(fromFrame(picked), frameOptions)).toMatchObject({
      status: 'accepted',
      message: { properties: ['--cinder-accent-solid', '--cinder-space-0'], cancelled: false },
    });
    const cancel = createPickedMessage({ properties: [], description: '', cancelled: true });
    expect(validateFrameMessage(fromFrame(cancel), frameOptions)).toMatchObject({
      status: 'accepted',
      message: { cancelled: true },
    });
  });

  it('rejects a pick naming anything but a public property, twice, or too many', () => {
    const base = createPickedMessage({ properties: [], description: 'x' });
    for (const properties of [
      ['color'],
      ['--other-accent'],
      ['--cinder-accent-solid', '--cinder-accent-solid'],
      Array.from({ length: MAX_PICKED_PROPERTIES + 1 }, (_, index) => `--cinder-space-${index}`),
      'not a list',
    ]) {
      const result = validateFrameMessage(fromFrame({ ...base, properties }), frameOptions);
      expect(result.status).toBe('rejected');
    }
    const unsure = { ...base, cancelled: 'maybe' };
    expect(validateFrameMessage(fromFrame(unsure), frameOptions).status).toBe('rejected');
  });
});

describe('reading what a part uses', () => {
  function stage(css: string, html: string): HTMLElement {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    document.body.innerHTML = `<main class="stage">${html}</main>`;
    return document.querySelector('main.stage')!;
  }

  it('names the public properties the matching rules read, from the part up to its control', () => {
    const root = stage(
      `.cinder-card { background: var(--cinder-surface-raised); }
       .cinder-button { color: var(--cinder-accent-contrast); background: var(--cinder-accent-solid, red); }
       .cinder-button .label { padding: var(--cinder-space-0); margin: var(--private-thing); }
       @media (min-width: 1px) { .cinder-button { border-color: var(--cinder-border); } }
       .unrelated { color: var(--cinder-danger-solid); }`,
      `<div class="cinder-card"><button class="cinder-button"><span class="label">Go</span></button></div>`,
    );
    const picks: string[][] = [];
    const picking = startPickMode({
      document,
      allowed: PUBLIC_THEME_PROPERTIES,
      onPicked: ({ properties }) => picks.push(properties),
      onCancel: () => undefined,
    });
    picking.set(true);
    (root.querySelector('.label') as HTMLElement).click();
    picking.dispose();
    expect(picks).toHaveLength(1);
    expect(picks[0]).toEqual([
      '--cinder-space-0',
      '--cinder-border',
      '--cinder-accent-contrast',
      '--cinder-accent-solid',
    ]);
  });

  it('names what a variant paints before the plain fill it replaces', () => {
    const root = stage(
      `.cinder-button { background: var(--cinder-button-background); }
       .cinder-button.primary { background: var(--cinder-accent-solid); }`,
      `<button class="cinder-button primary">Go</button>`,
    );
    const picks: string[][] = [];
    const picking = startPickMode({
      document,
      allowed: PUBLIC_THEME_PROPERTIES,
      onPicked: ({ properties }) => picks.push(properties),
      onCancel: () => undefined,
    });
    picking.set(true);
    root.querySelector('button')!.click();
    picking.dispose();
    expect(picks[0]?.slice(0, 2)).toEqual(['--cinder-accent-solid', '--cinder-button-background']);
  });
});

describe('what a pick can reach', () => {
  // Cinder portals a popover to the body, outside the stage, so its panel and buttons could be
  // neither named nor kept from acting while Find a token was on.
  it('names a part of an overlay portaled to the body, and keeps it from acting', () => {
    const style = document.createElement('style');
    style.textContent = '.cinder-popover button { background: var(--cinder-accent-solid); }';
    document.head.append(style);
    document.body.innerHTML = `<div id="app"><main class="stage"><p>Page</p></main></div>
      <div class="cinder-popover"><button type="button">Edit profile</button></div>
      <script type="application/json">{}</script>`;
    const picks: string[] = [];
    const picking = startPickMode({
      document,
      allowed: PUBLIC_THEME_PROPERTIES,
      onPicked: ({ properties, description }) =>
        picks.push(`${description}: ${properties.join(', ')}`),
      onCancel: () => undefined,
    });
    picking.set(true);
    let acted = false;
    const button = document.querySelector('.cinder-popover button') as HTMLButtonElement;
    button.addEventListener('click', () => (acted = true));
    button.click();
    (document.querySelector('#app') as HTMLElement).click();
    picking.dispose();
    expect(picks).toEqual(['Button “Edit profile”: --cinder-accent-solid']);
    expect(acted).toBe(false);
  });
});

describe('pick mode in the frame', () => {
  it('names a clicked part instead of acting on it, and stops on Escape', () => {
    document.head.innerHTML =
      '<style>.cinder-button { color: var(--cinder-accent-contrast); }</style>';
    document.body.innerHTML =
      '<main class="stage"><button class="cinder-button">Sign up</button></main>';
    const posted: unknown[] = [];
    type Listener = (event: MessageEvent) => void;
    const listeners: Listener[] = [];
    const parent = { postMessage: (message: unknown) => posted.push(message) };
    const frameWindow = {
      document,
      parent,
      location: { origin: ORIGIN },
      addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
      removeEventListener: () => undefined,
    } as unknown as Window;
    const frame = startThemePreviewFrame({
      window: frameWindow,
      allowedProperties: PUBLIC_THEME_PROPERTIES,
      onScene: () => undefined,
    });
    const send = (data: unknown) =>
      listeners.forEach((listener) =>
        listener({ data, source: parent, origin: ORIGIN } as unknown as MessageEvent),
      );
    const button = document.querySelector('button')!;
    let pressed = 0;
    button.addEventListener('click', () => (pressed += 1));

    send(createPickMessage(true));
    button.click();
    expect(pressed).toBe(0);
    expect(posted.at(-1)).toMatchObject({
      type: 'theme-preview:picked',
      properties: ['--cinder-accent-contrast'],
      description: 'Button “Sign up”',
    });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(posted.at(-1)).toMatchObject({ type: 'theme-preview:picked', cancelled: true });

    send(createPickMessage(false));
    button.click();
    expect(pressed).toBe(1);
    frame.dispose();
  });
});
