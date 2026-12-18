import { afterEach, describe, expect, it } from 'bun:test';

import { createApplyMessage, validateParentMessage } from './theme-preview-message.ts';
import { PUBLIC_THEME_PROPERTIES } from './theme-preview-properties.ts';
import {
  readWebFonts,
  syncWebFontLinks,
  webFontImports,
  webFontList,
  writeWebFonts,
} from './theme-web-fonts.ts';

afterEach(() => {
  document.head.innerHTML = '';
});

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

describe('Google Fonts family names', () => {
  it('keeps names of letters, digits and single spaces, each once, at most eight', () => {
    expect(
      webFontList([
        'Inter',
        'IBM Plex Sans',
        'inter',
        'Comic Sans"); @import url(evil',
        'Roboto/../x',
        ' Leading',
        'Two  Spaces',
        7,
      ]),
    ).toEqual(['Inter', 'IBM Plex Sans']);
    const many = Array.from({ length: 12 }, (_, index) => `Font ${index}`);
    expect(webFontList(many)).toHaveLength(8);
  });

  it('asks Google for the four weights Cinder uses', () => {
    expect(webFontImports(['IBM Plex Sans'])).toBe(
      '@import url("https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap");\n',
    );
    expect(webFontImports(['Inter', 'not a "name'])).toBe(
      '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap");\n',
    );
  });
});

describe('the families a theme loads', () => {
  it('are kept per theme, and an empty list removes the record', () => {
    const storage = memoryStorage();
    expect(writeWebFonts('one', ['Inter', 'bad"name'], storage)).toEqual(['Inter']);
    expect(readWebFonts('one', storage)).toEqual(['Inter']);
    expect(readWebFonts('two', storage)).toEqual([]);
    writeWebFonts('one', [], storage);
    expect(storage.getItem('cinder-theme-builder:web-fonts:one')).toBeNull();
  });

  it('read nothing from a record that is not a list of names', () => {
    const storage = memoryStorage();
    storage.setItem('cinder-theme-builder:web-fonts:one', '{"not":"a list"}');
    expect(readWebFonts('one', storage)).toEqual([]);
    storage.setItem('cinder-theme-builder:web-fonts:one', 'not json');
    expect(readWebFonts('one', storage)).toEqual([]);
  });
});

describe('the stylesheet links', () => {
  it('match the list: one per family, added and removed', () => {
    const states: string[] = [];
    syncWebFontLinks(document, ['Inter', 'Lora'], (family, state) =>
      states.push(`${family} ${state}`),
    );
    const families = () =>
      [...document.head.querySelectorAll('link[data-web-font]')].map((link) =>
        link.getAttribute('data-web-font'),
      );
    expect(families()).toEqual(['Inter', 'Lora']);
    // Each family reports loading as its link goes in; this test DOM then fails the fetch.
    expect(states.filter((state) => state.endsWith('loading'))).toEqual([
      'Inter loading',
      'Lora loading',
    ]);
    syncWebFontLinks(document, ['Lora']);
    expect(families()).toEqual(['Lora']);
    expect(document.head.querySelector('link')?.getAttribute('href')).toBe(
      'https://fonts.googleapis.com/css2?family=Lora:wght@400;500;600;700&display=swap',
    );
  });

  // Opening another theme with the same family (Duplicate, or switching) keeps its link, and the
  // store forgets its states on open; a kept link that said nothing left the family "loading" in
  // the editor and out of the preview for good.
  it('say how a kept family stands, so a new listener hears it', () => {
    for (const link of document.head.querySelectorAll('link[data-web-font]')) link.remove();
    syncWebFontLinks(document, ['Inter', 'Lora']);
    const [inter] = document.head.querySelectorAll<HTMLLinkElement>('link[data-web-font]');
    inter!.dispatchEvent(new Event('error'));
    const heard: string[] = [];
    syncWebFontLinks(document, ['Inter', 'Lora'], (family, state) =>
      heard.push(`${family} ${state}`),
    );
    // Each kept family is heard once; Lora settles however this test DOM's fetch ends.
    expect(heard).toHaveLength(2);
    expect(heard[0]).toBe('Inter failed');
    expect(heard[1]).toMatch(/^Lora (loading|failed)$/);
  });
});

describe('fonts in the preview message', () => {
  const BUILDER = { name: 'builder' };
  const options = {
    expectedSource: BUILDER,
    expectedOrigin: 'https://playground.local',
    lastRevision: -1,
    allowedProperties: PUBLIC_THEME_PROPERTIES,
  };
  const message = (fonts: unknown) => ({
    source: BUILDER,
    origin: 'https://playground.local',
    data: {
      ...createApplyMessage({
        revision: 1,
        context: { colorMode: 'light', motion: 'default' },
        sceneId: 'everything',
        properties: [],
      }),
      fonts,
    },
  });

  it('accepts Google Fonts family names, each once, and nothing else', () => {
    expect(validateParentMessage(message(['Inter']), options)).toMatchObject({
      status: 'accepted',
      message: { fonts: ['Inter'] },
    });
    for (const fonts of [['Inter', 'Inter'], ['x"); background: url(y'], 'Inter', [3]]) {
      expect(validateParentMessage(message(fonts), options).status).toBe('rejected');
    }
  });
});
