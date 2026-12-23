import { render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';

import StorageValueDisplay from './storage-value-display.svelte';

describe('StorageValueDisplay', () => {
  test('draws only the first 64 KB of a large value and says Copy value copies all of it', () => {
    const line = '2026-11-02 09:00:02 server started\n';
    const bytes = new TextEncoder().encode(line.repeat(70_000));
    const { getByText, getByTestId } = render(StorageValueDisplay, { props: { value: bytes } });

    expect(getByText('Value, text, 2.3 MB')).not.toBeNull();
    expect(getByTestId('storage-text-note').textContent).toBe(
      'Showing the first 64\u00a0KB. Copy value copies all 2.3\u00a0MB. This value isn’t JSON, so there is no Fields or JSON switch.',
    );
    const drawn =
      getByTestId('storage-text-value').querySelector('.cinder-code-block')?.textContent;
    expect(drawn?.length ?? 0).toBeLessThanOrEqual(64 * 1024 + 64);
    expect(drawn?.length ?? 0).toBeGreaterThan(60 * 1024);
  });
});
