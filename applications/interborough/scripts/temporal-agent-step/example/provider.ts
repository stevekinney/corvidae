import { z } from 'zod';

import type { ProviderReceipt } from './approval-contract';

const receiptSchema = z.strictObject({
  operationId: z.string().min(1),
  receiptId: z.string().min(1),
  result: z.string(),
});

/** A provider that records effects under an operation ID and can say whether it has one. */
export interface Provider {
  lookup(operationId: string, signal?: AbortSignal): Promise<ProviderReceipt | undefined>;
  perform(operationId: string, parameters: string, signal?: AbortSignal): Promise<ProviderReceipt>;
}

/** `GET` and `POST` on `<base>/operations/<operation ID>`. A `GET` answers 404 for no receipt. */
export function httpProvider(base: string): Provider {
  const address = (operationId: string) => `${base}/operations/${encodeURIComponent(operationId)}`;
  async function receipt(response: Response, operationId: string): Promise<ProviderReceipt> {
    if (!response.ok) throw new Error(`The provider answered ${response.status}.`);
    const parsed = receiptSchema.parse(await response.json());
    if (parsed.operationId !== operationId) {
      throw new Error('The provider returned a receipt for another operation.');
    }
    return parsed;
  }
  return {
    async lookup(operationId, signal) {
      const response = await fetch(address(operationId), { signal: signal ?? null });
      if (response.status === 404) return undefined;
      return receipt(response, operationId);
    },
    async perform(operationId, parameters, signal) {
      const response = await fetch(address(operationId), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: parameters,
        signal: signal ?? null,
      });
      return receipt(response, operationId);
    },
  };
}
