/// <reference lib="dom" />
/**
 * COR-3672: what a person answered in the server's HTML is entered once, and nothing makes up
 * focus or blur to enter it, since the field may still be being typed in.
 */
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: SchemaForm } = await import('./schema-form.svelte');

const sourcePath = new URL('./schema-form.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);

const object = (v: Record<string, unknown>) => ({ type: 'object', properties: { v } }) as const;
const forms = {
  switch: { id: 'switch', schema: object({ type: 'boolean' }), value: { v: false } },
  tags: {
    id: 'tags',
    schema: object({ type: 'array', items: { type: 'string' } }),
    value: { v: ['one'] },
  },
  json: { id: 'json', schema: object({}), value: { v: { a: 0 } } },
  number: { id: 'number', schema: object({ type: 'number' }), value: { v: 5 } },
  duration: {
    id: 'duration',
    schema: { type: 'object', properties: { timeoutMs: { type: 'integer' } } },
    value: { timeoutMs: 60_000 },
  },
  dated: {
    id: 'dated',
    schema: object({ type: 'string', format: 'date' }),
    value: { v: '2026-02-30' },
  },
} as const;
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = Object.fromEntries(
  await Promise.all(
    Object.entries(forms).map(
      async ([name, props]) => [name, await renderSvelteOnServer(sourcePath, props)] as const,
    ),
  ),
) as Record<keyof typeof forms, string>;

/** Hydrates a form a person answered first, and reads what it reported. */
async function answered(name: keyof typeof forms, answer: (field: HTMLElement) => void) {
  const drafts: unknown[] = [];
  const submitted: unknown[] = [];
  const invented: string[] = [];
  const note = (event: Event) => invented.push(event.type);
  const result = hydrateServerHtml(
    SchemaForm,
    html[name],
    {
      ...forms[name],
      onDraftChange: (draft: unknown) => drafts.push(draft),
      onSubmit: (value: unknown) => {
        submitted.push(value);
      },
    },
    (container) => {
      answer(container);
      for (const type of ['focus', 'blur', 'focusin', 'focusout']) {
        container.addEventListener(type, note, true);
      }
    },
  );
  await tick();
  await tick();
  return { ...result, drafts, invented, submitted };
}

const input = (root: ParentNode, selector: string) =>
  root.querySelector<HTMLInputElement>(selector)!;

describe('an early answer to SchemaForm', () => {
  test.each([
    ['switch', (root: HTMLElement) => input(root, 'input[type="checkbox"]').click(), { v: true }],
    [
      'tags',
      (root: HTMLElement) => {
        input(root, '.cinder-tag-input__input').value = 'two';
      },
      { v: ['one', 'two'] },
    ],
    [
      'json',
      (root: HTMLElement) => {
        root.querySelector('textarea')!.value = '{"a": 1}';
      },
      { v: { a: 1 } },
    ],
    [
      'number',
      (root: HTMLElement) => {
        input(root, '[role="spinbutton"]').value = '1.';
      },
      { v: 1 },
    ],
  ] as const)('is reported once by a %s field', async (name, answer, expected) => {
    const result = await answered(name, answer);
    try {
      expect(result.drafts).toEqual([expected]);
      expect(result.invented).toEqual([]);
    } finally {
      await result.cleanup();
    }
  });

  test('a number that cannot be read is held as typed, not replaced by the served one', async () => {
    const result = await answered('number', (root) => {
      input(root, '[role="spinbutton"]').value = '1,5x';
    });
    try {
      const field = input(result.container, '[role="spinbutton"]');
      expect(result.drafts).toEqual([{ v: '1,5x' }]);
      expect([field.value, field.getAttribute('aria-invalid')]).toEqual(['1,5x', 'true']);
    } finally {
      await result.cleanup();
    }
  });

  test.each([false, true])(
    'a number that cannot be read is never submitted without (focused: %p)',
    async (focused) => {
      const result = await answered('number', (root) => {
        const field = input(root, '[role="spinbutton"]');
        if (focused) field.focus();
        field.value = 'abc';
      });
      try {
        const field = input(result.container, '[role="spinbutton"]');
        const form = result.container.querySelector('form')!;
        // The second submit is the one that sent the form without the field.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          field.blur();
          form.requestSubmit();
          await tick();
          await tick();
        }
        expect(result.submitted).toEqual([]);
      } finally {
        await result.cleanup();
      }
    },
  );

  test('a duration that cannot be read is held as typed and flagged', async () => {
    const result = await answered('duration', (root) => {
      input(root, '[role="spinbutton"]').value = 'abc';
    });
    try {
      const field = input(result.container, '[role="spinbutton"]');
      expect(result.drafts).toEqual([{ timeoutMs: 'abc' }]);
      expect([field.value, field.getAttribute('aria-invalid')]).toEqual(['abc', 'true']);
    } finally {
      await result.cleanup();
    }
  });

  test('a date typed over an impossible served date is kept', async () => {
    const result = await answered('dated', (root) => {
      const field = input(root, 'input:not([type="hidden"])');
      field.focus();
      field.value = '2026-03-04';
    });
    try {
      expect(input(result.container, 'input[type="date"]').value).toBe('2026-03-04');
    } finally {
      await result.cleanup();
    }
  });
});
