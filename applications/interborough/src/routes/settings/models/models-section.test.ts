/**
 * The Models table's filter (COR-2861): it shows once the list is longer than a page, and it goes
 * with its field. A catalog that shrinks to a page or less shows every model, not the ones an
 * unseen filter would keep.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { MODELS_COPY } from '~/src/application/copy/models.ts';
import type { ProviderModel } from '~/src/lib/host-providers.ts';
import { model } from './models-host.test-support.ts';
import ModelsSection from './models-section.svelte';

afterEach(() => cleanup());

const policy = { policyRevision: 1 } as never;

function catalog(count: number): ProviderModel[] {
  return Array.from({ length: count }, (_, index) =>
    model('openrouter', `vendor-${String(index)}/model-${String(index)}`),
  );
}

function props(models: ProviderModel[]) {
  return { models, policy, onRetry: () => undefined, onGoToProviders: () => undefined } as never;
}

describe('the filter of the Models table', () => {
  test('goes with its field: a catalog that shrinks to a page shows every model', async () => {
    const { container, getByLabelText, queryByLabelText, rerender } = render(
      ModelsSection,
      props(catalog(60)),
    );

    await fireEvent.input(getByLabelText(MODELS_COPY.models.filterLabel), {
      target: { value: 'vendor-5' },
    });
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(11));

    await rerender(props(catalog(20)));

    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(20));
    expect(queryByLabelText(MODELS_COPY.models.filterLabel)?.outerHTML ?? null).toBeNull();
  });
});
