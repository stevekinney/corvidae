/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
setupHappyDom();
const { render, cleanup } = await import('@testing-library/svelte');
afterEach(cleanup);
const { default: TransferCurve } = await import('./transfer-curve.svelte');
describe('TransferCurve', () => {
  test('retains base and caller classes', () => {
    const { container } = render(TransferCurve, { start: 0, end: 1, class: 'custom' });
    expect(container.querySelector('figure')?.classList.contains('cinder-transfer-curve')).toBe(
      true,
    );
    expect(container.querySelector('figure')?.classList.contains('custom')).toBe(true);
  });
  test('names a reversed sweep and midpoint without sorting endpoints', () => {
    const { container } = render(TransferCurve, { start: 1, end: 0, unit: 'V' });
    expect(container.querySelector('strong')?.textContent).toBe('Reversed sweep');
    expect(Array.from(container.querySelectorAll('p span'), (item) => item.textContent)).toEqual([
      'Source minimum 1 V',
      'Halfway 0.5 V',
      'Source maximum 0 V',
    ]);
  });
  test('shows a flat mapping', () => {
    const { container } = render(TransferCurve, { start: 0.5, end: 0.5 });
    expect(container.textContent).toContain('Flat');
    expect(container.querySelector('path.cinder-transfer-curve__line')?.getAttribute('d')).toBe(
      'M16 55 L204 55',
    );
  });
  test('does not draw invalid bounds', () => {
    const { container } = render(TransferCurve, { start: 1, end: 0, minimum: 1, maximum: 1 });
    expect(container.querySelector('svg')).toBeNull();
    expect(container.textContent).toContain('unavailable');
  });
});
