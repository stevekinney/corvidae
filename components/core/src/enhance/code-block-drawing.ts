/**
 * Draws a code block onto a canvas as the page has laid it out. It reads computed styles and text
 * positions and paints them itself, so it needs no inline style, no `eval` and no image loaded from
 * a `data:` URL, all of which a strict content security policy refuses.
 */

/** What is on screen beside the code and is not part of the picture. */
const LEFT_OUT = '.cinder-code-block__copy-slot, .cinder-sr-only, [role="tooltip"]';
/** The most pixels a side of a canvas holds in every engine. */
const LARGEST_SIDE = 16_384;

type Offset = { x: number; y: number };
type Painter = CanvasRenderingContext2D;

const pixels = (value: string): number => Number.parseFloat(value) || 0;

function setFont(context: Painter, style: CSSStyleDeclaration): number {
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = style.color;
  context.textBaseline = 'alphabetic';
  context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  return context.measureText('M').fontBoundingBoxAscent;
}

/** A pseudo-element positioned against a side of its element: a highlighted line's bar. */
function paintBar(context: Painter, element: Element, box: DOMRect, offset: Offset): void {
  const style = getComputedStyle(element, '::after');
  if (style.content === 'none' || style.position !== 'absolute') return;
  const width = pixels(style.width);
  if (width === 0 || width >= box.width) return;
  const left = style.right === '0px' && style.left !== '0px' ? box.right - width : box.left;
  context.fillStyle = style.backgroundColor;
  context.fillRect(left + offset.x, box.top + offset.y, width, box.height);
}

/** A line's number, which is generated content and so has no text node. */
function paintLineNumber(context: Painter, line: Element, box: DOMRect, offset: Offset): void {
  const style = getComputedStyle(line, '::before');
  if (!style.content.startsWith('counter(')) return;
  const lines = line.parentElement?.querySelectorAll(':scope > .cinder-code-block__line');
  const number = String(Array.from(lines ?? []).indexOf(line) + 1);
  const ascent = setFont(context, style);
  const descent = context.measureText('M').fontBoundingBoxDescent;
  const lineStyle = getComputedStyle(line);
  const rowHeight = pixels(lineStyle.lineHeight) || box.height;
  const width = pixels(style.width);
  const rtl = lineStyle.direction === 'rtl';
  const end = rtl ? box.right - pixels(style.right) : box.left + pixels(style.left) + width;
  context.textAlign = 'right';
  context.fillText(
    number,
    end + offset.x,
    box.top + (rowHeight - ascent - descent) / 2 + ascent + offset.y,
  );
  context.textAlign = 'left';
}

/** A note's icon, drawn from its paths and circles in the icon's 24-unit grid. */
function paintIcon(context: Painter, svg: Element, box: DOMRect, offset: Offset): void {
  context.save();
  context.translate(box.left + offset.x, box.top + offset.y);
  context.scale(box.width / 24, box.height / 24);
  context.strokeStyle = getComputedStyle(svg).color;
  context.lineWidth = 2;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const shape of svg.querySelectorAll('path, circle')) {
    const path = new Path2D(shape.getAttribute('d') ?? '');
    if (shape.tagName === 'circle') {
      const radius = Number(shape.getAttribute('r'));
      path.arc(
        Number(shape.getAttribute('cx')),
        Number(shape.getAttribute('cy')),
        radius,
        0,
        Math.PI * 2,
      );
    }
    context.stroke(path);
  }
  context.restore();
}

/** Each run of characters where the page put it, one run at a time, and a broken run by letter. */
function paintText(context: Painter, node: Text, parent: Element, offset: Offset): void {
  const style = getComputedStyle(parent);
  const ascent = setFont(context, style);
  const range = document.createRange();
  const shown = (text: string): string =>
    style.textTransform === 'uppercase' ? text.toUpperCase() : text;
  const paint = (start: number, end: number): number => {
    range.setStart(node, start);
    range.setEnd(node, end);
    const boxes = Array.from(range.getClientRects()).filter((box) => box.width > 0);
    const [box] = boxes;
    if (box && boxes.length === 1) {
      context.fillText(
        shown(node.data.slice(start, end)),
        box.left + offset.x,
        box.top + ascent + offset.y,
      );
    }
    return boxes.length;
  };
  for (const run of node.data.matchAll(/\S+/g)) {
    if (paint(run.index, run.index + run[0].length) <= 1) continue;
    let start = run.index;
    for (const letter of run[0]) {
      paint(start, start + letter.length);
      start += letter.length;
    }
  }
}

/**
 * What the picture holds beyond the block's own width, and how much of that lies to its left: all of
 * it when the code runs right to left, so overflows that way.
 */
type Widening = { scrolled: number; origin: number };

/**
 * A note sticks to the start of the code on screen, as wide as what is on screen. The picture holds
 * all of the code, so this is the note where it stands unscrolled, as wide as the lines around it.
 */
function unstuck(note: Element, box: DOMRect, style: CSSStyleDeclaration): DOMRect {
  const code = note.parentElement!.getBoundingClientRect();
  const left = code.left + pixels(style.marginLeft);
  const right = code.right - pixels(style.marginRight);
  return new DOMRect(left, box.top, right - left, box.height);
}

/**
 * How far a part of the header moves in a picture wider than the block: to the side of the picture
 * it stood against. A language label beside a filename, or floating, stands before the buttons, so
 * moves to the block's padding, past where they were left out.
 */
function headerShift(element: Element, box: DOMRect, { scrolled, origin }: Widening): number {
  const meta = element.parentElement;
  if (!meta?.matches('.cinder-code-block__meta')) return 0;
  const bar = meta.getBoundingClientRect();
  if (
    element.matches('.cinder-code-block__language') &&
    meta.querySelector(':scope > .cinder-code-block__copy-slot')
  ) {
    const style = getComputedStyle(meta);
    const afterName = element.previousElementSibling?.matches('.cinder-code-block__filename');
    // A label alone in its header stands at the start, and stays there.
    if (!afterName && !meta.closest('.cinder-code-block--floating-meta')) {
      return style.direction === 'rtl' ? scrolled - origin : -origin;
    }
    // The bar's padding is physical: its left is the code's padding in either direction.
    const padding = pixels(style.paddingLeft);
    if (style.direction === 'rtl') return bar.left + padding - box.left - origin;
    return bar.right - padding - box.right + scrolled - origin;
  }
  const leftHalf = box.left + box.width / 2 < bar.left + bar.width / 2;
  return leftHalf ? -origin : scrolled - origin;
}

function paintElement(
  context: Painter,
  element: Element,
  offset: Offset,
  widening: Widening,
): void {
  if (element.matches(LEFT_OUT)) return;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return;
  const shown = element.getBoundingClientRect();
  if (element.tagName === 'svg') {
    paintIcon(context, element, shown, offset);
    return;
  }
  const note = element.matches('.cinder-code-block__annotation');
  const box = note ? unstuck(element, shown, style) : shown;
  // What a note holds moves back with it.
  const back = style.direction === 'rtl' ? box.right - shown.right : box.left - shown.left;
  context.fillStyle = style.backgroundColor;
  // Whole canvas pixels: two boxes that meet on a fraction of one would show a seam between them.
  const { a: scale } = context.getTransform();
  const snap = (value: number): number => Math.round(value * scale) / scale;
  const left = snap(box.left + offset.x);
  const top = snap(box.top + offset.y);
  context.fillRect(left, top, snap(box.right + offset.x) - left, snap(box.bottom + offset.y) - top);
  if (element.matches('.cinder-code-block__line')) {
    paintLineNumber(context, element, box, offset);
  }
  // A scrolled viewport's content is drawn from its start, at its full size.
  const viewport = element.matches('.cinder-code-block__viewport');
  const inner = viewport
    ? { x: offset.x + element.scrollLeft, y: offset.y + element.scrollTop }
    : offset;
  const own = { x: inner.x + back + headerShift(element, box, widening), y: inner.y };
  context.save();
  // A header part cut with an ellipsis is cut here too. The code's own boxes clip nothing.
  if (style.overflowX === 'hidden') {
    const clip = new Path2D();
    clip.rect(box.left + own.x, box.top + offset.y, box.width, box.height);
    context.clip(clip);
  }
  // A floating header stands over the code, so it is painted after it.
  const floating = element.matches('.cinder-code-block--floating-meta')
    ? element.querySelector(':scope > .cinder-code-block__meta')
    : null;
  for (const child of element.childNodes) {
    if (child === floating) continue;
    if (child instanceof Element) paintElement(context, child, own, widening);
    else if (child instanceof Text) paintText(context, child, element, own);
  }
  if (floating) paintElement(context, floating, own, widening);
  context.restore();
  paintBar(context, element, box, offset);
}

/** The color behind the block, for the corners its radius leaves. */
function backgroundBehind(block: Element): string {
  for (let element = block.parentElement; element; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color;
  }
  return getComputedStyle(block).getPropertyValue('color-scheme').trim() === 'dark'
    ? 'black'
    : 'white';
}

/** The block as a PNG, at no less than two pixels to each CSS pixel. */
export async function drawCodeBlock(block: Element): Promise<Blob> {
  await document.fonts?.ready;
  const box = block.getBoundingClientRect();
  const viewport = block.querySelector('.cinder-code-block__viewport');
  // What a scrolled block holds beyond its own box.
  const scrolled = {
    x: viewport ? viewport.scrollWidth - viewport.clientWidth : 0,
    y: viewport ? viewport.scrollHeight - viewport.clientHeight : 0,
  };
  const width = box.width + scrolled.x;
  const height = box.height + scrolled.y;
  const scale = Math.min(
    Math.max(2, window.devicePixelRatio || 1),
    LARGEST_SIDE / Math.max(width, height, 1),
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser draws no canvas.');
  context.scale(scale, scale);
  // All of the canvas, which holds whole pixels: a part of one left unpainted would show as a line.
  const whole = { width: canvas.width / scale, height: canvas.height / scale };
  context.fillStyle = backgroundBehind(block);
  context.fillRect(0, 0, whole.width, whole.height);
  const style = getComputedStyle(block);
  const outline = new Path2D();
  outline.roundRect(0, 0, whole.width, whole.height, pixels(style.borderTopLeftRadius));
  context.clip(outline);
  context.fillStyle = style.backgroundColor;
  context.fillRect(0, 0, whole.width, whole.height);
  // Right-to-left code overflows to the left, so the block stands that much further along.
  const rtl = viewport !== null && getComputedStyle(viewport).direction === 'rtl';
  const origin = rtl ? scrolled.x : 0;
  const widening = { scrolled: scrolled.x, origin };
  paintElement(context, block, { x: origin - box.left, y: -box.top }, widening);
  // The block's hairline, which it draws as an inset shadow over its content.
  const edge = /^(?:rgb|rgba|color|oklab|oklch|lab|lch|hsl)\([^)]*\)/.exec(
    getComputedStyle(block, '::after').boxShadow,
  )?.[0];
  if (edge) {
    context.strokeStyle = edge;
    context.lineWidth = 2;
    context.stroke(outline);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be encoded.'))),
      'image/png',
    );
  });
}
