/** A `CopyButton` drawn without Svelte: its markup, its states and its announcements. */
import { COPY_FAILED_MESSAGE } from '@lostgradient/copy-button/components/copy-button/copy-messages.ts';

/** `CopyButton`'s default `confirmDuration`. */
const CONFIRM_DURATION = 1500;

/** The shapes of the Lucide icons, as path data. */
const icons = {
  copy: [
    'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z',
    'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  ],
  image: [
    'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z',
    'M12 10a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
  ],
  check: ['M20 6 9 17l-5-5'],
} as const;

const SVG = 'http://www.w3.org/2000/svg';

function drawIcon(paths: readonly string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  const attributes = {
    class: 'cinder-copy-button__icon',
    width: '16',
    height: '16',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  };
  for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value);
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export type CopyControl = {
  /** The button and its live region, for the caller to place. */
  nodes: [HTMLButtonElement, HTMLSpanElement];
  /** Takes both out of the page and drops what is pending. */
  remove: () => void;
};

/**
 * A copy button that runs `copy` on a press, shows a check and announces `copiedMessage` when it
 * resolves `true`, and announces that the copy failed otherwise.
 */
export function createCopyControl({
  kind,
  label,
  className,
  copiedMessage,
  copy,
}: {
  kind: 'code' | 'image' | 'table';
  label: string;
  className?: string;
  copiedMessage: string;
  copy: () => Promise<boolean>;
}): CopyControl {
  const idle = kind === 'image' ? icons.image : icons.copy;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className ? `cinder-copy-button ${className}` : 'cinder-copy-button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.setAttribute('data-cinder-icon-only', '');
  button.setAttribute('data-cinder-enhance', kind);
  button.append(drawIcon(idle));

  // In the page before there is anything to say, or the first message is not announced.
  const region = document.createElement('span');
  region.className = 'cinder-sr-only';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-atomic', 'true');

  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let removed = false;
  const clearTimers = (): void => {
    clearTimeout(announceTimer);
    clearTimeout(resetTimer);
  };
  const show = (copied: boolean): void => {
    button.toggleAttribute('data-cinder-copied', copied);
    button.replaceChildren(drawIcon(copied ? icons.check : idle));
  };

  async function press(): Promise<void> {
    let copied = false;
    try {
      copied = await copy();
    } catch {
      // Announced below.
    }
    if (removed) return;
    clearTimers();
    // As `CopyButton`: a failure changes nothing visible.
    if (copied) show(true);
    // Blank, then set on the next task, so a repeated message is announced again.
    region.textContent = '';
    announceTimer = setTimeout(() => {
      region.textContent = copied ? copiedMessage : COPY_FAILED_MESSAGE;
    }, 0);
    resetTimer = setTimeout(() => {
      show(false);
      region.textContent = '';
    }, CONFIRM_DURATION);
  }
  button.addEventListener('click', () => void press());

  return {
    nodes: [button, region],
    remove: () => {
      removed = true;
      clearTimers();
      button.remove();
      region.remove();
    },
  };
}
