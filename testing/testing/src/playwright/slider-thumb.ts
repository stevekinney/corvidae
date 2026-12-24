/**
 * The painted thumb of a native range input. The thumb is a pseudo-element in the input's
 * user-agent shadow tree, which page script cannot measure or style-query, so both come from the
 * Chrome DevTools Protocol: what the browser laid out and painted, not a guess from the value.
 */

import type { CDPSession, Locator } from '@playwright/test';

export type PaintedSliderThumb = {
  /** The thumb's border box, in the viewport coordinates `page.mouse` takes. */
  box: { x: number; y: number; width: number; height: number };
  /** The thumb's computed `box-shadow`, which carries its hover halo and focus ring. */
  boxShadow: string;
};

const PROBE = 'data-slider-thumb-probe';

type ShadowNode = {
  backendNodeId: number;
  attributes?: string[];
  children?: ShadowNode[];
  shadowRoots?: ShadowNode[];
};

/**
 * The node `::-webkit-slider-thumb` styles. Chromium marks it `id="thumb"` in the input's
 * user-agent shadow tree and gives it no `pseudo` attribute.
 */
function findThumb(node: ShadowNode): ShadowNode | undefined {
  // Attributes arrive as name, value, name, value.
  const attributes = node.attributes ?? [];
  if (attributes[attributes.indexOf('id') + 1] === 'thumb') return node;
  for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
    const found = findThumb(child);
    if (found) return found;
  }
  return undefined;
}

async function read(client: CDPSession): Promise<PaintedSliderThumb> {
  await client.send('DOM.enable');
  await client.send('CSS.enable');
  const { root } = await client.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await client.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: `[${PROBE}]`,
  });
  const { node } = await client.send('DOM.describeNode', { nodeId, depth: -1, pierce: true });
  const thumb = findThumb(node);
  if (!thumb) throw new Error('The range input has no -webkit-slider-thumb part.');

  const { nodeIds } = await client.send('DOM.pushNodesByBackendIdsToFrontend', {
    backendNodeIds: [thumb.backendNodeId],
  });
  const thumbId = nodeIds[0]!;
  const { model } = await client.send('DOM.getBoxModel', { nodeId: thumbId });
  const { computedStyle } = await client.send('CSS.getComputedStyleForNode', { nodeId: thumbId });
  // The border quad runs top-left, top-right, bottom-right, bottom-left.
  const [left = 0, top = 0, right = 0, , , bottom = 0] = model.border;
  return {
    box: { x: left, y: top, width: right - left, height: bottom - top },
    boxShadow: computedStyle.find((property) => property.name === 'box-shadow')?.value ?? '',
  };
}

/** The thumb's `box-shadow` alone, the thing a hover or focus check watches. */
export async function sliderThumbShadow(input: Locator): Promise<string> {
  const { boxShadow } = await paintedSliderThumb(input);
  return boxShadow;
}

/**
 * Measures the thumb of `input`, an `input[type="range"]`, where it is now: scroll it into view first
 * to point at it. Chromium only.
 */
export async function paintedSliderThumb(input: Locator): Promise<PaintedSliderThumb> {
  await input.evaluate((element, probe) => element.setAttribute(probe, ''), PROBE);
  const client = await input.page().context().newCDPSession(input.page());
  try {
    return await read(client);
  } finally {
    await client.detach();
    await input.evaluate((element, probe) => element.removeAttribute(probe), PROBE);
  }
}
