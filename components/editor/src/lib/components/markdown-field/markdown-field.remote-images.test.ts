/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { pasteInto } from '@lostgradient/testing/content-editable';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const [{ default: Harness }, { cleanup, fireEvent, render }] = await Promise.all([
  import('./markdown-field-harness.fixture.svelte'),
  import('@testing-library/svelte'),
]);

/** Longer than Milkdown's listener debounce and the editor's own, together. */
const SETTLED_MILLISECONDS = 600;

/** Every source given to an `img` of the page's own document, which is what makes it request. */
let requested: string[] = [];
const restorers: { mockRestore: () => void }[] = [];

beforeEach(() => {
  requested = [];
  const setAttribute = Element.prototype.setAttribute;
  restorers.push(
    spyOn(Element.prototype, 'setAttribute').mockImplementation(function (
      this: Element,
      name: string,
      value: string,
    ) {
      const loads = name === 'src' || name === 'srcset';
      if (loads && this.localName === 'img' && this.ownerDocument === document) {
        requested.push(value);
      }
      setAttribute.call(this, name, value);
    }),
  );
});

afterEach(() => {
  cleanup();
  for (const restorer of restorers.splice(0)) restorer.mockRestore();
});

async function mount(props: Record<string, unknown> = {}) {
  const result = render(Harness, { props });
  await waitUntil(
    () =>
      result.container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') ===
      'true',
    { message: 'the editor is ready' },
  );
  const surface = () => {
    const element = result.container.querySelector<HTMLElement>('.ProseMirror');
    if (!element) throw new Error('The surface is not ready.');
    return element;
  };
  const press = async (key: string) => {
    const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    surface().dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
      }),
    );
    await tick();
  };
  return { ...result, surface, press };
}

const REMOTE = 'https://images.example/cat.png';
const SOURCE = `Before ![A cat](${REMOTE}) after.`;

/** The held-back notes the surface draws in place of images. */
function held(surface: HTMLElement): string[] {
  return [...surface.querySelectorAll('.markdown-editor-held-image')].map(
    (note) => note.textContent ?? '',
  );
}

describe('MarkdownField suppressRemoteImages', () => {
  test('loads remote images by default', async () => {
    const field = await mount({ initialValue: SOURCE });
    expect(requested).toContain(REMOTE);
    expect(held(field.surface())).toEqual([]);
  });

  test('holds back an image already in the value, and keeps it in the Markdown', async () => {
    const field = await mount({ initialValue: SOURCE, suppressRemoteImages: true });
    expect(held(field.surface())).toEqual(['Remote image blocked: A cat']);
    await field.press('a');
    await fireEvent.click(field.getByRole('button', { name: /^Bold/ }));
    await waitUntil(() => field.component.getValue().includes('**'), { message: 'the edit lands' });
    expect(field.component.getValue()).toContain(`![A cat](${REMOTE})`);
    expect(requested).toEqual([]);
  });

  test('holds back an image in a value set later', async () => {
    const field = await mount({ initialValue: '', suppressRemoteImages: true });
    field.component.setValue('![](//images.example/protocol-relative.png)');
    await waitUntil(() => held(field.surface()).length === 1, { message: 'the value renders' });
    expect(held(field.surface())).toEqual(['Remote image blocked']);
    expect(requested).toEqual([]);
  });

  test.each([
    ['HTML', { html: `<p><strong>a</strong><img src="${REMOTE}" srcset="${REMOTE} 2x"></p>` }],
    ['plain Markdown', { text: SOURCE }],
  ])('holds back an image pasted as %s', async (_, flavors) => {
    const field = await mount({ initialValue: '', suppressRemoteImages: true });
    await pasteInto(field.surface(), flavors);
    await waitUntil(() => held(field.surface()).length === 1, { message: 'the paste renders' });
    await waitUntil(() => field.component.getValue().includes(REMOTE), {
      message: 'the value keeps the image',
    });
    await quietFor(SETTLED_MILLISECONDS);
    expect(requested).toEqual([]);
  });

  // The Markdown flavor is read into a slice through DOM nodes, which must not be the page's own
  // whether or not the option is on.
  test.each([true, false])(
    'builds a pasted Markdown flavor without an image element of the page, suppressing %s',
    async (suppressRemoteImages) => {
      const field = await mount({ initialValue: '', suppressRemoteImages });
      const clipboardData = {
        items: [],
        files: [],
        types: ['text/markdown'],
        getData: (type: string) => (type === 'text/markdown' ? SOURCE : ''),
      };
      field
        .surface()
        .dispatchEvent(
          Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData }),
        );
      await waitUntil(() => field.component.getValue().includes(REMOTE), {
        message: 'the paste lands',
      });
      // Only the surface itself draws the image, once, and only when nothing holds it back.
      expect(requested).toEqual(suppressRemoteImages ? [] : [REMOTE]);
    },
  );

  test('still draws a relative image and a data image', async () => {
    const field = await mount({
      initialValue: '![a](/a.png) ![b](data:image/png;base64,AA==)',
      suppressRemoteImages: true,
    });
    expect(held(field.surface())).toEqual([]);
    // ProseMirror draws helper images of its own beside these, with no source.
    const drawn = [...field.surface().querySelectorAll('img[src]')];
    expect(drawn.map((image) => image.getAttribute('src'))).toEqual([
      '/a.png',
      'data:image/png;base64,AA==',
    ]);
  });

  test('follows the option when it changes after mounting', async () => {
    const field = await mount({ initialValue: SOURCE, suppressRemoteImages: true });
    await field.rerender({ initialValue: SOURCE, suppressRemoteImages: false });
    await waitUntil(() => held(field.surface()).length === 0, { message: 'the image draws' });
    expect(requested).toContain(REMOTE);
  });
});
