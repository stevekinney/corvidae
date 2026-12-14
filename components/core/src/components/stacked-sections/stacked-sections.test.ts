/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom, waitUntil } from '@lostgradient/testing';

// setupHappyDom() must run before @testing-library/svelte reads the document.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: StackedSections } = await import('./stacked-sections.svelte');
const { createRawSnippet } = await import('svelte');

type Chapter = { title: string };

const chapters: Chapter[] = [{ title: 'Plan' }, { title: 'Build' }, { title: 'Review' }];

const sectionSnippet = createRawSnippet(
  (chapter: () => Chapter, context: () => { index: number; count: number }) => ({
    render: () =>
      `<section data-testid="chapter-${context().index}">${chapter().title} ${context().index + 1}/${context().count}</section>`,
  }),
);

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['reducedMotion'];
  delete document.documentElement.dataset['cinderReducedMotion'];
});

function cardsOf(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.cinder-stacked-sections__card'));
}

function scaleOf(card: HTMLElement | undefined): string {
  return (
    card
      ?.querySelector<HTMLElement>('.cinder-stacked-sections__content')
      ?.style.getPropertyValue('--_cinder-stacked-sections-scale') ?? ''
  );
}

/** Places each card on screen: `tops[i]` is card i's top edge, every card 400 by 640 pixels. */
function placeCards(cards: HTMLElement[], tops: number[]): void {
  for (const [index, card] of cards.entries()) {
    const top = tops[index] ?? 0;
    card.getBoundingClientRect = () => new DOMRect(0, top, 640, 400);
    const content = card.querySelector<HTMLElement>('.cinder-stacked-sections__content');
    if (content) Object.defineProperty(content, 'offsetWidth', { configurable: true, value: 640 });
  }
}

describe('StackedSections', () => {
  test('renders one pinned card per item, passing each its place in the stack', () => {
    const { container, getByTestId } = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
    });

    const cards = cardsOf(container);
    expect(cards).toHaveLength(3);
    expect(
      cards.map((card) => card.style.getPropertyValue('--_cinder-stacked-sections-index')),
    ).toEqual(['0', '1', '2']);
    expect(getByTestId('chapter-2').textContent).toBe('Review 3/3');
  });

  test('names the stack as a region only when it is given a label', () => {
    const unlabeled = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
    });
    expect(
      unlabeled.container.querySelector('.cinder-stacked-sections')?.getAttribute('role'),
    ).toBeNull();
    cleanup();

    const labeled = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
      label: 'How we work',
    });
    expect(labeled.getByRole('region', { name: 'How we work' })).toBeTruthy();
  });

  test('steps a section in by the inset as the next one rises and marks it covered once pinned', async () => {
    const { container } = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
      inset: '20px',
    });
    const cards = cardsOf(container);

    // Two sections will cover the first: each pulls both 640 pixel edges in by 20 pixels.
    placeCards(cards, [0, 200, 600]);
    document.dispatchEvent(new Event('scroll'));
    await waitUntil(() => scaleOf(cards[0]) === '0.9375', {
      message: 'the first section is halfway to 0.875 while the second is halfway up',
    });
    expect(cards[0]?.hasAttribute('data-cinder-covered')).toBe(false);

    placeCards(cards, [0, 0, 400]);
    document.dispatchEvent(new Event('scroll'));
    await waitUntil(() => cards[0]?.hasAttribute('data-cinder-covered') === true, {
      message: 'the first section is covered once the second is pinned',
    });
    expect(Number(scaleOf(cards[0]))).toBeCloseTo(0.875);
    expect(scaleOf(cards[2])).toBe('');
  });

  test('adds no room after the stack unless the runway is "auto"', async () => {
    const { container } = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
    });
    placeCards(cardsOf(container), [0, 0, 400]);
    document.dispatchEvent(new Event('scroll'));
    await waitUntil(() => cardsOf(container)[0]?.hasAttribute('data-cinder-covered') === true, {
      message: 'the stack has measured',
    });

    expect(
      container
        .querySelector<HTMLElement>('.cinder-stacked-sections')
        ?.style.getPropertyValue('--_cinder-stacked-sections-tail'),
    ).toBe('');
  });

  test('with runway "auto", leaves just enough room for the last section to pin', async () => {
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    document.body.append(scroller);
    try {
      const { container } = render(StackedSections<Chapter>, {
        target: scroller,
        props: { items: chapters, section: sectionSnippet, runway: 'auto' },
      });
      const cards = cardsOf(container);
      for (const card of cards) {
        Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 200 });
      }
      document.dispatchEvent(new Event('scroll'));
      const root = container.querySelector<HTMLElement>('.cinder-stacked-sections');

      // A 600 pixel container less the last section's 200 pixels leaves 400 pixels of room.
      await waitUntil(
        () => root?.style.getPropertyValue('--_cinder-stacked-sections-tail') === '400px',
        { message: 'the tail fills the container below the pinned last section' },
      );
    } finally {
      scroller.remove();
    }
  });

  test('keeps marking covered sections but clears the scale when scaling is turned off', async () => {
    const { container, rerender } = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
    });
    const cards = cardsOf(container);
    placeCards(cards, [0, 0, 400]);
    document.dispatchEvent(new Event('scroll'));
    await waitUntil(() => scaleOf(cards[0]) !== '', { message: 'the first section scales' });

    await rerender({ scaleCovered: false });

    expect(scaleOf(cards[0])).toBe('');
    expect(cards[0]?.hasAttribute('data-cinder-covered')).toBe(true);
    expect(
      container.querySelector('.cinder-stacked-sections')?.hasAttribute('data-cinder-scaling'),
    ).toBe(false);
  });

  test('marks covered sections without scaling when the reader asks for reduced motion', async () => {
    document.documentElement.dataset['reducedMotion'] = 'on';
    await waitUntil(() => document.documentElement.dataset['cinderReducedMotion'] === 'true', {
      message: 'the reduced-motion preference reaches Cinder',
    });

    const { container } = render(StackedSections<Chapter>, {
      items: chapters,
      section: sectionSnippet,
    });
    const cards = cardsOf(container);
    placeCards(cards, [0, 0, 400]);
    document.dispatchEvent(new Event('scroll'));
    await waitUntil(() => cards[0]?.hasAttribute('data-cinder-covered') === true, {
      message: 'the first section is marked covered under reduced motion',
    });

    expect(
      container.querySelector('.cinder-stacked-sections')?.hasAttribute('data-cinder-scaling'),
    ).toBe(false);
    expect(scaleOf(cards[0])).toBe('');
  });
});
