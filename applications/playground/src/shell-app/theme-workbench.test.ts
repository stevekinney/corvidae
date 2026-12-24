/// <reference lib="dom" />
/**
 * DOM-level tests for the theme workbench shell: the app bar, the token list, the inspector, the
 * pinned preview, the selection contract (a scene change never changes the selected token), and
 * the phone layout's editor sheet. Pixel geometry and page overflow at 1440, 768, 390, and 320px
 * belong to the Playwright specs, which run in a real browser.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

import { rowsInGroup } from './theme-builder-catalogue.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import ThemeChecksDrawer from './theme-checks-drawer.svelte';
import { layoutForWidth } from './theme-workbench-layout.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';
import ThemeWorkbench from './theme-workbench.svelte';

setupHappyDom();

type HappyWindow = Window & {
  happyDOM?: { setViewport: (viewport: { width: number; height: number }) => void };
};

function setViewport(width: number): void {
  (window as HappyWindow).happyDOM?.setViewport({ width, height: 900 });
}

let mounted: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

async function render(workbench = new ThemeWorkbenchState()): Promise<ThemeWorkbenchState> {
  mounted = mount(ThemeWorkbench, { target, props: { workbench, previewPath: 'about:blank' } });
  flushSync();
  await tick();
  return workbench;
}

beforeEach(() => {
  setViewport(1440);
  target = document.createElement('div');
  document.body.append(target);
});

afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  target.remove();
  setViewport(1440);
});

const byTestId = (id: string): HTMLElement | null => target.querySelector(`[data-testid="${id}"]`);

/** The builder opens on the accent color, in the Colors category. */
const START = 'accent.solid';
/** A listed color other than the starting one. */
const otherColor = () => rowsInGroup('semantic').find((row) => row.path !== START)!;

function tokenButton(path: string): HTMLButtonElement {
  const button = target.querySelector<HTMLButtonElement>(`[data-token-path="${path}"]`);
  if (button === null) throw new Error(`no token row for ${path}`);
  return button;
}

/** One option of a segmented control, found by the control's id and the option's text. */
function radio(controlId: string, name: string): HTMLElement {
  const control = target.querySelector(`#${controlId}`);
  if (control?.getAttribute('role') !== 'radiogroup') throw new Error(`no radiogroup ${controlId}`);
  const options = [...control.querySelectorAll<HTMLElement>('[role="radio"]')];
  const match = options.find((option) => option.textContent?.trim() === name);
  if (match === undefined) throw new Error(`no ${name} option in ${controlId}`);
  return match;
}

describe('layout breakpoints', () => {
  test.each([
    [1440, 'desktop'],
    [1200, 'desktop'],
    [1199, 'tablet'],
    [768, 'tablet'],
    [767, 'mobile'],
    [390, 'mobile'],
    [320, 'mobile'],
  ] as const)('%ipx uses the %s layout', (width, layout) => {
    expect(layoutForWidth(width)).toBe(layout);
  });
});

describe('the workbench shell', () => {
  test('has one app bar with the heading, a way back, the checks button and Export', async () => {
    await render();
    const bar = target.querySelector('header[aria-label="Theme builder toolbar"]');
    expect(bar).not.toBeNull();
    expect(bar?.querySelector('h1')?.textContent).toBe('Theme builder');
    expect(byTestId('back-to-components')?.getAttribute('href')).toBe('/');
    // A document navigation: a client-side one paints the next page before its stylesheet.
    expect(byTestId('back-to-components')?.hasAttribute('data-velveteen-reload')).toBe(true);
    expect(byTestId('open-checks')?.textContent?.trim()).toBe('Checks');
    const exportButton = [...bar!.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Export',
    );
    expect(exportButton?.hasAttribute('disabled')).toBe(true);
  });

  test('the phone menu links back to a fully styled components document', async () => {
    setViewport(390);
    await render();
    const bar = target.querySelector('header[aria-label="Theme builder toolbar"]');
    bar!.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    flushSync();
    await tick();
    const inMenu = [...document.querySelectorAll('a[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === 'Back to the components',
    );
    expect(inMenu?.hasAttribute('data-velveteen-reload')).toBe(true);
    expect(inMenu?.getAttribute('href')).toBe('/');
  });

  test('keeps the reading order: app bar, token list, preview, inspector', async () => {
    await render();
    const order = [
      '#theme-builder-heading',
      '#catalogue-heading',
      '#preview-heading',
      '#editor-heading',
    ].map((selector) => {
      const node = target.querySelector(selector);
      if (node === null) throw new Error(`missing ${selector}`);
      return node;
    });
    for (let index = 1; index < order.length; index += 1) {
      const relation = order[index - 1]!.compareDocumentPosition(order[index]!);
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(byTestId('editor-slot')).not.toBeNull();
    expect(target.querySelector('iframe[title="Theme preview"]')).not.toBeNull();
  });

  test('shows the save state, the issue count, and the preview revision', async () => {
    const workbench = await render();
    expect(byTestId('save-state')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Saved locally');
    expect(byTestId('findings-count')).toBeNull();
    expect(byTestId('preview-pane')?.dataset['previewRevision']).toBe('0');
    workbench.saveStatus = 'unsaved';
    workbench.findingsCount = 2;
    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    flushSync();
    expect(byTestId('save-state')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Not saved locally',
    );
    expect(byTestId('open-checks')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Checks 2 issues',
    );
    expect(byTestId('findings-count')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('2 issues');
    expect(byTestId('preview-pane')?.dataset['previewRevision']).toBe('1');
    expect(byTestId('preview-pane')?.dataset['previewApplied']).toBe('false');
  });

  test('the checks button toggles the checks drawer state', async () => {
    const workbench = await render();
    const button = byTestId('open-checks')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    flushSync();
    expect(workbench.checksOpen).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  test('the preview has its own color mode and motion controls that drive the context', async () => {
    const workbench = await render();
    expect(radio('theme-builder-motion', 'Default').getAttribute('aria-checked')).toBe('true');
    radio('theme-builder-color-mode', 'Dark').click();
    radio('theme-builder-motion', 'Forced reduced').click();
    flushSync();
    expect(workbench.context).toEqual({ colorMode: 'dark', motion: 'forced-reduced-motion' });
    radio('theme-builder-motion', 'Reduced').click();
    flushSync();
    expect(workbench.context).toEqual({ colorMode: 'dark', motion: 'reduced' });
  });
});

describe('selection', () => {
  test('starts on the accent color, listed in the Colors category', async () => {
    const workbench = await render();
    expect(workbench.selectedTokenPath).toBe(START);
    expect(workbench.groupId).toBe('semantic');
    expect(byTestId('selected-token-path')?.textContent).toBe(START);
    expect(tokenButton(START).getAttribute('aria-current')).toBe('true');
  });

  test('a token row selects a token, and a scene change leaves it alone', async () => {
    const workbench = await render();
    const second = otherColor();
    tokenButton(second.path).click();
    flushSync();
    expect(workbench.selectedTokenPath).toBe(second.path);
    expect(byTestId('selected-token-name')?.textContent).toBe(second.name);

    const revisionBefore = workbench.revision;
    expect(workbench.sceneId).toBe('everything');
    target.querySelector<HTMLButtonElement>('#theme-builder-preview-show')!.click();
    flushSync();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (candidate) => candidate.textContent?.trim() === 'Select with an error',
    );
    expect(option).toBeDefined();
    // Combobox chooses on mousedown, before the search field's blur closes the list.
    option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    flushSync();
    expect(workbench.sceneId).toBe('forms/select-with-error');
    expect(workbench.revision).toBeGreaterThan(revisionBefore);
    expect(workbench.selectedTokenPath).toBe(second.path);
    expect(byTestId('selected-token-path')?.textContent).toBe(second.path);
  });

  test('the store keeps token, context, scene, and drawers independent', () => {
    const workbench = new ThemeWorkbenchState();
    const token = workbench.selectedTokenPath;
    workbench.selectScene('overlay/popover-basic');
    workbench.setContext({ colorMode: 'dark', motion: 'forced-reduced-motion' });
    workbench.checksOpen = true;
    workbench.selectGroup('semantic');
    expect(workbench.selectedTokenPath).toBe(token);
    expect(workbench.revision).toBe(2);
    const revision = workbench.revision;
    workbench.selectScene('overlay/popover-basic');
    workbench.setContext({ colorMode: 'dark', motion: 'forced-reduced-motion' });
    workbench.selectScene('not-a-scene');
    expect(workbench.revision).toBe(revision);
    workbench.setProperties([{ name: '--cinder-space-0', value: '1px' }]);
    expect(workbench.revision).toBe(revision + 1);
    expect(workbench.selectedTokenPath).toBe(token);
  });

  test('a category switch keeps a selection the category lists, and otherwise selects its starting token', () => {
    const workbench = new ThemeWorkbenchState();
    workbench.selectGroup('foundations');
    expect(workbench.selectedTokenPath).toBe('radius.medium');
    const second = rowsInGroup('foundations').find((row) => row.path !== 'radius.medium')!;
    workbench.selectToken(second.path);
    workbench.selectGroup('semantic');
    workbench.selectGroup('foundations');
    expect(workbench.selectedTokenPath).toBe('radius.medium');
    workbench.selectToken(second.path);
    workbench.selectGroup('foundations');
    expect(workbench.selectedTokenPath).toBe(second.path);
  });

  test('choosing a token closes the palette generator', () => {
    const workbench = new ThemeWorkbenchState();
    workbench.paletteOpen = true;
    workbench.selectToken(rowsInGroup('foundations')[1]!.path);
    expect(workbench.paletteOpen).toBe(false);
  });

  test('tracks preview acknowledgements and named rejections', () => {
    const workbench = new ThemeWorkbenchState();
    expect(workbench.previewIsStale).toBe(true);
    workbench.noteApplied(0);
    expect(workbench.previewIsStale).toBe(false);
    workbench.setProperties([]);
    expect(workbench.previewIsStale).toBe(true);
    workbench.noteRejected({ code: 'too-many-properties', message: 'too many' });
    expect(workbench.preview).toMatchObject({
      phase: 'error',
      appliedRevision: 0,
      error: { code: 'too-many-properties' },
    });
  });
});

describe('the token list', () => {
  test('switches categories and filters by text', async () => {
    const workbench = await render();
    radio('theme-builder-token-categories', 'Foundations').click();
    flushSync();
    const radius = rowsInGroup('foundations').filter((row) => row.path.includes('radius'));
    const filter = target.querySelector<HTMLInputElement>('#theme-builder-token-filter')!;
    filter.value = 'radius';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    // This category's matches come first; the count covers every row listed, the other
    // categories' matches below them included.
    const listed = [...target.querySelectorAll<HTMLElement>('[data-token-row-button]')].map(
      (node) => node.dataset['tokenPath'],
    );
    expect(new Set(listed.slice(0, radius.length))).toEqual(new Set(radius.map((row) => row.path)));
    expect(byTestId('catalogue-count')?.textContent?.trim()).toBe(`${listed.length} tokens`);
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    radio('theme-builder-token-categories', 'Components').click();
    flushSync();
    expect(workbench.groupId).toBe('components');
    expect(radio('theme-builder-token-categories', 'Components').getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  test('groups rows under section headings with readable names', async () => {
    await render();
    radio('theme-builder-token-categories', 'Foundations').click();
    flushSync();
    const headings = [...target.querySelectorAll('.tokens h3')].map((node) =>
      node.textContent?.trim(),
    );
    expect(headings[0]).toBe('Radius');
    const halfStep = target.querySelector('[data-token-path="space.0-5"]');
    expect(halfStep?.textContent).toContain('0.5');
  });

  test('selecting a token while a search matches nothing does not throw', async () => {
    const workbench = await render();
    const filter = target.querySelector<HTMLInputElement>('#theme-builder-token-filter')!;
    filter.value = 'no-token-is-called-this';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(target.querySelector('[data-token-row-button]')).toBeNull();
    const second = rowsInGroup('foundations')[1]!;
    expect(() => {
      workbench.selectToken(second.path);
      flushSync();
    }).not.toThrow();
    expect(byTestId('selected-token-path')?.textContent).toBe(second.path);
  });

  // UX audit B11: a search covers every category, the open one first.
  test('a search with no match here lists the matches in the other categories', async () => {
    const workbench = await render();
    const filter = target.querySelector<HTMLInputElement>('#theme-builder-token-filter')!;
    filter.value = 'corner';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(target.textContent).toContain('Nothing in Colors matches');
    expect(target.textContent).toContain('Foundations: Radius');
    tokenButton('radius.medium').click();
    flushSync();
    expect(workbench.groupId).toBe('foundations');
    expect(workbench.selectedTokenPath).toBe('radius.medium');
    expect(tokenButton('radius.medium').getAttribute('aria-current')).toBe('true');
  });

  test('a search with matches here lists the other categories’ matches after them', async () => {
    const workbench = await render();
    workbench.selectGroup('foundations');
    flushSync();
    const filter = target.querySelector<HTMLInputElement>('#theme-builder-token-filter')!;
    filter.value = 'radius';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const headings = [...target.querySelectorAll('.family > h3')].map((node) => node.textContent);
    expect(headings[0]).toBe('Radius');
    expect(headings.some((heading) => heading?.startsWith('Components: '))).toBe(true);
    expect(target.textContent).toContain('Also in other categories');
  });

  // UX audit B14: the focused row and the selected row never disagree.
  test('the arrow keys select the row they move to', async () => {
    const workbench = await render();
    const first = tokenButton(START);
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    flushSync();
    const focused = document.activeElement as HTMLElement;
    expect(focused.dataset['tokenPath']).not.toBe(START);
    expect(workbench.selectedTokenPath).toBe(focused.dataset['tokenPath']!);
    expect(focused.getAttribute('aria-current')).toBe('true');
  });

  // UX audit C4: Foundations opens on a token whose change shows, not Space 0.
  test('Foundations opens on radius.medium, at the top of its list', async () => {
    const workbench = await render();
    workbench.selectGroup('foundations');
    flushSync();
    expect(workbench.selectedTokenPath).toBe('radius.medium');
    expect(target.querySelector('.family > h3')?.textContent).toBe('Radius');
  });

  test('marks the selected row for assistive technology, not by color alone', async () => {
    await render();
    const selected = tokenButton(START);
    expect(selected.getAttribute('aria-current')).toBe('true');
    expect(selected.getAttribute('aria-describedby')).not.toBeNull();
  });
});

describe('the phone layout', () => {
  async function renderMobile(): Promise<ThemeWorkbenchState> {
    setViewport(390);
    return render();
  }

  test('puts the inspector in a sheet that opens when a token is chosen', async () => {
    const workbench = await renderMobile();
    expect(byTestId('preview-pane')?.dataset['layout']).toBe('mobile');
    expect(target.querySelector('.column--editor')).toBeNull();
    const frame = target.querySelector('iframe');
    const second = otherColor();
    tokenButton(second.path).click();
    flushSync();
    await tick();
    expect(workbench.selectedTokenPath).toBe(second.path);
    expect(workbench.editorSheetOpen).toBe(true);
    expect(target.ownerDocument.querySelector('[data-testid="editor-slot"]')).not.toBeNull();
    expect(target.querySelector('iframe')).toBe(frame);
  });

  test('expands and shrinks the preview strip without moving the iframe', async () => {
    const workbench = await renderMobile();
    const frame = target.querySelector('iframe');
    const toggle = byTestId('toggle-preview-size')!;
    expect(toggle.textContent?.trim()).toBe('Full preview');
    toggle.click();
    flushSync();
    expect(workbench.previewExpanded).toBe(true);
    expect(byTestId('preview-pane')?.dataset['expanded']).toBe('true');
    expect(toggle.textContent?.trim()).toBe('Shrink preview');
    toggle.click();
    flushSync();
    expect(workbench.previewExpanded).toBe(false);
    expect(target.querySelector('iframe')).toBe(frame);
  });

  test('the find hint and the picked tokens sit under the frame, never pushing it', async () => {
    const workbench = await renderMobile();
    byTestId('find-token')!.click();
    flushSync();
    workbench.picked = { description: 'Button', paths: [START] };
    flushSync();
    const picks = byTestId('pick-bar')!;
    const order = target.querySelector('iframe')!.compareDocumentPosition(picks);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const row = picks.querySelector<HTMLButtonElement>(`button[aria-label="${START}"]`)!;
    expect(row.textContent).toContain(START);
    expect(row.querySelector('.picked__swatch')).not.toBeNull();
    expect(picks.querySelector('.preview__pick-head')?.textContent).toContain('Done');
  });

  test('the checks open as a modal sheet, with one way to close them', async () => {
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
    await controller.start();
    setViewport(390);
    mounted = mount(ThemeChecksDrawer, {
      target,
      props: { workbench, controller, layout: 'mobile' as const },
    });
    workbench.checksOpen = true;
    flushSync();
    await tick();
    const dialog = document.querySelector('dialog')!;
    expect(dialog.querySelector('[data-testid="checks-panel"]')).not.toBeNull();
    expect(dialog.querySelectorAll('button[aria-label="Close drawer"]').length).toBe(1);
  });

  test('the wider layouts show the inspector beside the list and no size toggle', async () => {
    await render();
    expect(target.querySelector('.column--editor [data-testid="editor-slot"]')).not.toBeNull();
    expect(byTestId('toggle-preview-size')).toBeNull();
  });
});
