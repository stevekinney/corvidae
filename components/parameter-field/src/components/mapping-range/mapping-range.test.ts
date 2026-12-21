/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
setupHappyDom();
const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
afterEach(cleanup);
const { default: MappingRange } = await import('./mapping-range.svelte');
describe('MappingRange', () => {
  test('retains base and caller classes', () => {
    const { container } = render(MappingRange, { start: 0, end: 1, class: 'custom' });
    expect(container.querySelector('fieldset')?.classList.contains('cinder-mapping-range')).toBe(
      true,
    );
    expect(container.querySelector('fieldset')?.classList.contains('custom')).toBe(true);
  });
  test('preserves reversed endpoints when editing source minimum', async () => {
    const changes: unknown[] = [];
    const { getByLabelText } = render(MappingRange, {
      start: 0.8,
      end: 0.2,
      onValueChange: (value) => changes.push(value),
    });
    await fireEvent.change(getByLabelText('Source minimum'), { target: { value: '0.9' } });
    expect(changes).toEqual([{ start: 0.9, end: 0.2 }]);
  });
  test('does not send empty or out-of-range input', async () => {
    const changes: unknown[] = [];
    const { getByLabelText } = render(MappingRange, {
      start: 0.5,
      end: 0.5,
      onValueChange: (value) => changes.push(value),
    });
    await fireEvent.change(getByLabelText('Source maximum'), { target: { value: '' } });
    await fireEvent.change(getByLabelText('Source maximum'), { target: { value: '2' } });
    expect(changes).toEqual([]);
  });
});
