import { describe, expect, it } from 'bun:test';

/**
 * A failing assertion about a DOM node must not print the window the node belongs to (COR-2781).
 * Without `tests/setup.ts`'s short description, the message below is several megabytes long, and
 * for a rendered Svelte view the formatting alone blocked a UI shard for tens of seconds.
 */
describe('a failing assertion about a DOM node', () => {
  function failureMessage(action: () => void): string {
    try {
      action();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('the assertion was expected to fail');
  }

  it('prints a short description of an element, not the document it sits in', () => {
    const element = document.createElement('section');
    element.className = 'drawer';
    for (let index = 0; index < 100; index += 1) {
      const child = document.createElement('p');
      child.textContent = `row ${index}`;
      element.append(child);
    }
    document.body.append(element);
    const message = failureMessage(() => expect(element).toBeNull());
    element.remove();
    expect(message.length).toBeLessThan(1_000);
    expect(message).toContain('<section class="drawer">');
    expect(message).toContain('characters)');
  });

  it('describes a node that has no markup by its type', () => {
    const message = failureMessage(() => expect(document.createTextNode('words')).toBeNull());
    expect(message.length).toBeLessThan(1_000);
    expect(message).toContain('#text');
  });
});
