/// <reference lib="dom" />
import type { Locator } from '@playwright/test';

/**
 * How far a turning glyph's strokes reach from the middle of its still `svg`, as a share of the
 * distance to the nearest edge. Turning keeps every point's distance from the middle, so a reach
 * of 1 or less stays drawn at every angle, and more is cut off somewhere in a turn. An overflow
 * reading can't see that: the clipped part scrolls nothing.
 */
export function turningReach(svg: Locator): Promise<number> {
  return svg.evaluate((element) => {
    const { x, y, width, height } = (element as SVGSVGElement).viewBox.baseVal;
    const middle = { x: x + width / 2, y: y + height / 2 };
    const shapes = [...element.querySelectorAll('path, line, polyline, circle, rect')];
    let reach = 0;
    for (const shape of shapes as SVGGeometryElement[]) {
      const stroke = Number.parseFloat(getComputedStyle(shape).strokeWidth) || 0;
      const length = shape.getTotalLength();
      for (let step = 0; step <= 400; step += 1) {
        const point = shape.getPointAtLength((step / 400) * length);
        reach = Math.max(reach, Math.hypot(point.x - middle.x, point.y - middle.y) + stroke / 2);
      }
    }
    return reach / (Math.min(width, height) / 2);
  });
}
