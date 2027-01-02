/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, expect, test } from 'bun:test';

setupHappyDom();
const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: Careers } = await import('./examples/careers.example.svelte');

afterEach(() => cleanup());

test('filters grouped careers and offers recovery from an empty department', async () => {
  render(Careers);
  expect(screen.getByRole('link', { name: 'Product designer' }).getAttribute('href')).toBe(
    '#product-designer',
  );
  expect(screen.getByRole('link', { name: 'Open application' }).getAttribute('href')).toBe(
    'https://example.com/careers',
  );
  expect(screen.getByRole('list', { name: 'Engineering' })).toBeDefined();
  await fireEvent.click(screen.getByRole('radio', { name: 'Design' }));
  expect(screen.getByRole('link', { name: 'Product designer' })).toBeDefined();
  expect(screen.queryByRole('link', { name: 'Frontend engineer' })).toBeNull();
  await fireEvent.click(screen.getByRole('radio', { name: 'Operations' }));
  expect(screen.getByText('No open positions')).toBeDefined();
  await fireEvent.click(screen.getByRole('radio', { name: 'All' }));
  expect(screen.getByRole('link', { name: 'Frontend engineer' })).toBeDefined();
});
