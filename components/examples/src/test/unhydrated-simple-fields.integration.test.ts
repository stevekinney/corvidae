/// <reference lib="dom" />
/**
 * What each simple field submits from the server's HTML and after hydration (COR-3459).
 *
 * The server HTML is rendered once, a "person" edits it before the script arrives, and the same
 * document is hydrated. `submitted` reads the form the way a browser serialises it; happy-dom's
 * `FormData` misses controls nested under wrappers. The real browser is covered by the
 * `unhydrated-simple-fields` Playwright spec.
 */

import { join } from 'node:path';

import { afterEach, describe, expect, mock, test } from 'bun:test';
import { hydrate, tick, unmount, type Component } from 'svelte';

import {
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const COMPONENTS = {
  numberInput: ['number-input', 'number-input'],
  timeField: ['time-field', 'time-field'],
  colorField: ['color-field', 'color-field'],
  slider: ['slider', 'slider'],
  rating: ['rating', 'rating'],
  toggle: ['toggle', 'toggle'],
  durationField: ['duration-field', 'duration-field'],
  // An unnamed DurationField inside a German LocaleProvider.
  germanDuration: ['', 'german-duration.fixture'],
} as const;

type Kind = keyof typeof COMPONENTS;

function sourceOf(kind: Kind): string {
  const [packageName, name] = COMPONENTS[kind];
  if (packageName === '') return join(import.meta.dir, `${name}.svelte`);
  return join(
    import.meta.dir,
    '..',
    '..',
    '..',
    packageName,
    'src',
    'components',
    name,
    `${name}.svelte`,
  );
}

const zones = ['UTC', 'Europe/Paris'];

/** One case per field and state. Each `props` is what both the server and the client render. */
const CASES = {
  number: ['numberInput', { id: 'f', name: 'n', value: 1234.5 }],
  numberPercent: [
    'numberInput',
    { id: 'f', name: 'n', value: 0.5, format: { style: 'percent' }, locale: 'en-US' },
  ],
  numberGerman: ['numberInput', { id: 'f', name: 'n', value: 1234.5, locale: 'de-DE' }],
  numberDisabled: ['numberInput', { id: 'f', name: 'n', value: 3, disabled: true }],
  time: ['timeField', { id: 'f', name: 't', value: '09:30', timezones: zones, timezone: 'UTC' }],
  timeDisabled: [
    'timeField',
    { id: 'f', name: 't', value: '09:30', timezones: zones, timezone: 'UTC', disabled: true },
  ],
  timeReadonly: [
    'timeField',
    { id: 'f', name: 't', value: '09:30', timezones: zones, timezone: 'UTC', readonly: true },
  ],
  color: ['colorField', { id: 'f', name: 'c', value: '#ff0000' }],
  colorDisabled: ['colorField', { id: 'f', name: 'c', value: '#ff0000', disabled: true }],
  colorReadonly: ['colorField', { id: 'f', name: 'c', value: '#ff0000', readonly: true }],
  slider: ['slider', { label: 'S', name: 's', value: 30 }],
  sliderRange: ['slider', { label: 'S', name: 's', mode: 'range', value: [20, 80] }],
  sliderDisabled: ['slider', { label: 'S', name: 's', value: 30, disabled: true }],
  sliderFreeTicks: [
    'slider',
    { label: 'S', name: 's', value: 37, ticks: [0, 50, 100], snapToTicks: false },
  ],
  sliderHiddenRange: ['slider', { label: 'S', name: 's', value: 37, rangeVisible: false }],
  rating: ['rating', { id: 'f', label: 'R', name: 'r', value: 3 }],
  ratingUnrated: ['rating', { id: 'f', label: 'R', name: 'r', value: 0 }],
  ratingDisabled: ['rating', { id: 'f', label: 'R', name: 'r', value: 3, disabled: true }],
  ratingReadonly: ['rating', { id: 'f', label: 'R', name: 'r', value: 3, readonly: true }],
  toggle: ['toggle', { id: 'f', label: 'T', name: 'g', value: 'yes', checked: true }],
  toggleOff: ['toggle', { id: 'f', label: 'T', name: 'g', value: 'yes', checked: false }],
  toggleDisabled: [
    'toggle',
    { id: 'f', label: 'T', name: 'g', value: 'yes', checked: true, disabled: true },
  ],
  toggleReadonly: [
    'toggle',
    { id: 'f', label: 'T', name: 'g', value: 'yes', checked: true, readonly: true },
  ],
  togglePending: [
    'toggle',
    { id: 'f', label: 'T', name: 'g', value: 'yes', checked: true, pending: true },
  ],
  duration: ['durationField', { id: 'f', name: 'd', value: 60_000 }],
  durationDisabled: ['durationField', { id: 'f', name: 'd', value: 60_000, disabled: true }],
  durationGerman: ['germanDuration', {}],
  numberUnnamed: ['numberInput', { id: 'f', value: 1, locale: 'en-US' }],
  numberNoLocale: ['numberInput', { id: 'f', name: 'n', value: 1 }],
} as const satisfies Record<string, readonly [Kind, Record<string, unknown>]>;

type Case = keyof typeof CASES;
type Entries = [string, string][];

/** [case, entries from the untouched server HTML, entries after hydration]. */
const TABLE: [Case, Entries, Entries][] = [
  ['number', [['n', '1234.5']], [['n', '1234.5']]],
  ['numberDisabled', [], []],
  [
    'time',
    [
      ['t', '09:30'],
      ['t-timezone', 'UTC'],
    ],
    [
      ['t', '09:30'],
      ['t-timezone', 'UTC'],
    ],
  ],
  ['timeDisabled', [], []],
  [
    'timeReadonly',
    [
      ['t', '09:30'],
      ['t-timezone', 'UTC'],
    ],
    [
      ['t', '09:30'],
      ['t-timezone', 'UTC'],
    ],
  ],
  ['color', [['c', '#ff0000']], [['c', '#ff0000']]],
  ['colorDisabled', [], []],
  ['colorReadonly', [['c', '#ff0000']], [['c', '#ff0000']]],
  ['slider', [['s', '30']], [['s', '30']]],
  [
    'sliderRange',
    [
      ['s.min', '20'],
      ['s.max', '80'],
    ],
    [
      ['s.min', '20'],
      ['s.max', '80'],
    ],
  ],
  ['sliderDisabled', [], []],
  ['sliderFreeTicks', [['s', '37']], [['s', '37']]],
  ['sliderHiddenRange', [['s', '37']], [['s', '37']]],
  ['rating', [['r', '3']], [['r', '3']]],
  ['ratingUnrated', [], []],
  ['ratingDisabled', [], []],
  ['ratingReadonly', [['r', '3']], [['r', '3']]],
  ['toggle', [['g', 'yes']], [['g', 'yes']]],
  ['toggleOff', [], []],
  ['toggleDisabled', [], []],
  ['toggleReadonly', [['g', 'yes']], [['g', 'yes']]],
  ['togglePending', [['g', 'yes']], [['g', 'yes']]],
  [
    'duration',
    [
      ['d', '1'],
      ['d.unit', 'min'],
    ],
    [
      ['d', '1'],
      ['d.unit', 'min'],
    ],
  ],
  ['durationDisabled', [], []],
];

await Promise.all(
  Object.keys(COMPONENTS).map((kind) => {
    const source = sourceOf(kind as Kind);
    return prepareSvelteServerSource(source);
  }),
);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const serverHtml = new Map<Case, string>(
  await Promise.all(
    (Object.keys(CASES) as Case[]).map(async (name) => {
      const [kind, props] = CASES[name];
      const source = sourceOf(kind);
      return [name, await renderSvelteOnServer(source, props)] as const;
    }),
  ),
);

const clientComponents = Object.fromEntries(
  await Promise.all(
    (Object.keys(COMPONENTS) as Kind[]).map(async (kind) => {
      const source = await import(sourceOf(kind));
      return [kind, source.default] as const;
    }),
  ),
) as Record<Kind, Component<Record<string, unknown>>>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The server's HTML in a form, before any script has run. */
function serve(name: Case): HTMLFormElement {
  const form = document.createElement('form');
  // The component hydrates into a `div`: happy-dom wraps a `form` in a proxy, which defeats
  // Svelte's event delegation and runs a handler once for each root that hears the event.
  const root = document.createElement('div');
  root.innerHTML = serverHtml.get(name)!;
  // happy-dom ignores a parsed `selected` attribute; a browser selects that option.
  for (const option of root.querySelectorAll('option[selected]')) {
    (option as HTMLOptionElement).selected = true;
  }
  form.append(root);
  document.body.append(form);
  cleanups.push(() => form.remove());
  return form;
}

async function start(
  name: Case,
  form: HTMLFormElement,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const [kind, props] = CASES[name];
  // `extra` may carry accessors, which a spread would flatten to their first value.
  const clientProps = Object.defineProperties(
    { ...props },
    Object.getOwnPropertyDescriptors(extra),
  );
  const target = form.firstElementChild as HTMLDivElement;
  const instance = hydrate(clientComponents[kind], { target, props: clientProps });
  cleanups.unshift(() => unmount(instance, { outro: false }));
  await tick();
}

/** The entries a browser would submit for this form. */
function submitted(form: HTMLFormElement): Entries {
  const entries: Entries = [];
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    'input, select, textarea',
  )) {
    if (!control.name || control.disabled || control.hasAttribute('form')) continue;
    if (
      control instanceof HTMLInputElement &&
      (control.type === 'checkbox' || control.type === 'radio') &&
      !control.checked
    ) {
      continue;
    }
    entries.push([control.name, control.value]);
  }
  return entries;
}

const byName = (entries: Entries): Entries =>
  [...entries].sort(([left], [right]) => left.localeCompare(right));

function control<Element extends HTMLElement = HTMLInputElement>(
  form: HTMLFormElement,
  selector: string,
): Element {
  const found = form.querySelector<Element>(selector);
  if (found === null) throw new Error(`No ${selector}`);
  return found;
}

describe('what each field submits', () => {
  test.each(TABLE)('%s', async (name, unhydrated, hydrated) => {
    const form = serve(name);
    expect(byName(submitted(form))).toEqual(byName(unhydrated));

    await start(name, form);
    expect(byName(submitted(form))).toEqual(byName(hydrated));
  });
});

describe('a value entered before hydration survives it', () => {
  test('NumberInput under a percent format reads a plain number and reports no change', async () => {
    const form = serve('numberPercent');
    const input = control(form, '.cinder-number-input__input');
    input.value = '0.25';
    const onValueChange = mock(() => {});

    await start('numberPercent', form, { onValueChange });

    expect(input.value).toBe('25%');
    expect(submitted(form)).toEqual([['n', '0.25']]);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('NumberInput in a German locale reads a plain number', async () => {
    const form = serve('numberGerman');
    const input = control(form, '.cinder-number-input__input');
    input.value = '2000.5';

    await start('numberGerman', form);

    expect(input.value).toBe('2.000,5');
    expect(submitted(form)).toEqual([['n', '2000.5']]);
  });

  test('TimeField keeps the typed time and the chosen zone', async () => {
    const form = serve('time');
    control(form, 'input.cinder-time-field__input').value = '17:45';
    control<HTMLSelectElement>(form, 'select').value = 'Europe/Paris';

    await start('time', form);

    expect(byName(submitted(form))).toEqual(
      byName([
        ['t', '17:45'],
        ['t-timezone', 'Europe/Paris'],
      ]),
    );
  });

  test('ColorField keeps the typed color and normalizes it', async () => {
    const form = serve('color');
    control(form, 'input.cinder-input').value = '#00FF00';

    await start('color', form);

    expect(submitted(form)).toEqual([['c', '#00ff00']]);
  });

  test('Slider keeps both thumbs a person moved', async () => {
    const form = serve('sliderRange');
    const [low, high] = [...form.querySelectorAll<HTMLInputElement>('input[type="range"]')];
    low!.value = '35';
    high!.value = '65';

    await start('sliderRange', form);

    expect(submitted(form)).toEqual([
      ['s.min', '35'],
      ['s.max', '65'],
    ]);
  });

  test('a Slider with free ticks keeps a value between ticks and steps on from it', async () => {
    const form = serve('sliderFreeTicks');
    const thumb = control(form, 'input[type="range"]');
    thumb.value = '63';

    await start('sliderFreeTicks', form);
    expect(submitted(form)).toEqual([['s', '63']]);

    thumb.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    await tick();
    expect(submitted(form)).toEqual([['s', '64']]);
  });

  test('Rating keeps the chosen star', async () => {
    const form = serve('rating');
    control(form, 'input[type="radio"][value="5"]').checked = true;

    await start('rating', form);

    expect(submitted(form)).toEqual([['r', '5']]);
    // Once mounted the CSS that followed the radio lets go, so script must already draw five.
    await tick();
    const fills = [...form.querySelectorAll<HTMLElement>('.cinder-rating__star-fill')];
    expect(fills.map((fill) => fill.style.getPropertyValue('--_cinder-rating-fill'))).toEqual(
      Array.from({ length: 5 }, () => '100%'),
    );
  });

  test('Toggle keeps the flipped state', async () => {
    const form = serve('toggleOff');
    control(form, 'input[role="switch"]').checked = true;

    await start('toggleOff', form);

    expect(submitted(form)).toEqual([['g', 'yes']]);
  });

  test('DurationField adopts the typed number and the chosen unit into its bindings', async () => {
    const form = serve('duration');
    control(form, '.cinder-number-input__input').value = '2';
    control<HTMLSelectElement>(form, 'select').value = 's';
    const written: { value?: unknown; unit?: unknown } = {};
    const onValueChange = mock(() => {});

    await start('duration', form, {
      get value() {
        return 'value' in written ? written.value : 60_000;
      },
      set value(next: unknown) {
        written.value = next;
      },
      get unit() {
        return written.unit;
      },
      set unit(next: unknown) {
        written.unit = next;
      },
      onValueChange,
    });

    expect(written).toEqual({ value: 2000, unit: 's' });
    expect(byName(submitted(form))).toEqual(
      byName([
        ['d', '2'],
        ['d.unit', 's'],
      ]),
    );
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('a unit changed before hydration keeps the stored duration', async () => {
    const form = serve('duration');
    control<HTMLSelectElement>(form, 'select').value = 's';
    const written: { value?: unknown; unit?: unknown } = {};
    await start('duration', form, {
      get value() {
        return 'value' in written ? written.value : 60_000;
      },
      set value(next: unknown) {
        written.value = next;
      },
      get unit() {
        return written.unit;
      },
      set unit(next: unknown) {
        written.unit = next;
      },
    });
    expect(written.value ?? 60_000).toBe(60_000);
    expect(written.unit).toBe('s');
    expect(byName(submitted(form))).toEqual(
      byName([
        ['d', '60'],
        ['d.unit', 's'],
      ]),
    );
  });

  test('an unnamed DurationField reads typed text in the locale its number input uses', async () => {
    const form = serve('durationGerman');
    control(form, '.cinder-number-input__input').value = '2,5';
    control<HTMLSelectElement>(form, 'select').value = 's';

    await start('durationGerman', form);

    expect(form.querySelector('output')?.textContent).toBe('2500');
  });
});

/** Focus stays in the field through hydration, and the person goes on typing. */
describe('a draft still being typed at hydration', () => {
  async function type(input: HTMLInputElement, text: string): Promise<void> {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
  }

  async function leave(input: HTMLInputElement): Promise<void> {
    input.blur();
    await tick();
  }

  const cases: [Case, string, string, string][] = [
    // [case, typed before hydration, typed on to, submitted after leaving]
    ['number', '1.', '1.2', '1.2'],
    ['number', '1.0', '1.05', '1.05'],
    ['number', '-', '-4', '-4'],
    ['numberPercent', '0.', '0.25', '0.25'],
    ['numberGerman', '1.', '1.5', '1.5'],
  ];

  test.each(cases)('%s keeps %s', async (name, typed, continued, expected) => {
    const form = serve(name);
    const input = control(form, '.cinder-number-input__input');
    input.focus();
    input.value = typed;
    const onValueChange = mock(() => {});

    await start(name, form, { onValueChange });
    expect(input.value).toBe(typed);
    expect(onValueChange).not.toHaveBeenCalled();

    await type(input, continued);
    // The spoken value comes from the same reading: `1.5` is not the German fifteen.
    const spoken = name === 'numberPercent' ? Number(expected) * 100 : Number(expected);
    expect(Number(input.getAttribute('aria-valuenow'))).toBe(spoken);
    await leave(input);

    expect(submitted(form)).toEqual([['n', expected]]);
  });

  test('an unnamed field keeps the draft in its own locale', async () => {
    const form = serve('numberUnnamed');
    const input = control(form, '.cinder-number-input__input');
    input.focus();
    input.value = '1.';
    const onValueChange = mock((_value: number | null) => {});

    await start('numberUnnamed', form, { onValueChange });
    expect(input.value).toBe('1.');
    await type(input, '1.2');
    await leave(input);

    expect(onValueChange.mock.calls.at(-1)).toEqual([1.2]);
  });

  test('a locale learned on mount does not rewrite the draft', async () => {
    const language = Object.getOwnPropertyDescriptor(navigator, 'language');
    Object.defineProperty(navigator, 'language', { configurable: true, value: 'de-DE' });
    cleanups.push(() => {
      if (language) Object.defineProperty(navigator, 'language', language);
      else Reflect.deleteProperty(navigator, 'language');
    });
    const form = serve('numberNoLocale');
    const input = control(form, '.cinder-number-input__input');
    input.focus();
    input.value = '1.';

    await start('numberNoLocale', form);
    expect(input.value).toBe('1.');
    await type(input, '1.5');
    await leave(input);

    expect(submitted(form)).toEqual([['n', '1.5']]);
  });

  test('an untouched focused field keeps its value when left', async () => {
    const form = serve('number');
    const input = control(form, '.cinder-number-input__input');
    input.focus();

    await start('number', form);
    await leave(input);

    expect(submitted(form)).toEqual([['n', '1234.5']]);
  });

  test('after Enter the field reads its own locale again', async () => {
    const form = serve('numberGerman');
    const input = control(form, '.cinder-number-input__input');
    input.focus();
    input.value = '1.5';

    await start('numberGerman', form);
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await tick();

    expect(input.value).toBe('1,5');
    expect(submitted(form)).toEqual([['n', '1.5']]);
  });
});
