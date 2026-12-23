<script lang="ts" module>
  export type { QrCodeErrorCorrectionLevel, QrCodeProps } from './qr-code.types.ts';
</script>

<script lang="ts">
  import QRCode from 'qrcode';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';

  import type { QrCodeProps } from './qr-code.types.ts';
  import './qr-code.css';

  let {
    value,
    label,
    size = 160,
    margin = 4,
    errorCorrectionLevel = 'M',
    class: customClassName,
    ...rest
  }: QrCodeProps = $props();

  const mergedClassName = $derived(classNames('cinder-qr-code', customClassName));
  const resolvedSize = $derived(Number.isFinite(size) && size > 0 ? size : 160);
  // The quiet zone is part of the symbol: scanners need four modules of blank around it (ISO/IEC
  // 18004), so a smaller `margin` is raised to four rather than drawing a code that does not scan.
  const MINIMUM_QUIET_ZONE_MODULES = 4;
  // A module narrower than this many pixels blurs on most screens and cameras.
  const MINIMUM_MODULE_PIXELS = 2;
  const resolvedMargin = $derived(
    Number.isFinite(margin) ? Math.max(MINIMUM_QUIET_ZONE_MODULES, Math.floor(margin)) : 4,
  );
  const safeLabel = $derived(
    typeof label === 'string' && label.trim().length > 0 ? label.trim() : 'QR code',
  );

  function svgCommand(command: string, x: number, y: number | undefined = undefined): string {
    return typeof y === 'number' ? `${command}${x} ${y}` : `${command}${x}`;
  }

  function qrModulesToPath(
    data: ArrayLike<boolean | number>,
    moduleSize: number,
    marginSize: number,
  ): string {
    let path = '';
    let moveBy = 0;
    let newRow = false;
    let lineLength = 0;

    for (let index = 0; index < data.length; index += 1) {
      const column = Math.floor(index % moduleSize);
      const row = Math.floor(index / moduleSize);

      if (!column && !newRow) newRow = true;

      if (data[index]) {
        lineLength += 1;

        if (!(index > 0 && column > 0 && data[index - 1])) {
          path += newRow
            ? svgCommand('M', column + marginSize, 0.5 + row + marginSize)
            : svgCommand('m', moveBy, 0);
          moveBy = 0;
          newRow = false;
        }

        if (!(column + 1 < moduleSize && data[index + 1])) {
          path += svgCommand('h', lineLength);
          lineLength = 0;
        }
      } else {
        moveBy += 1;
      }
    }

    return path;
  }

  function renderSvgData(
    modules: ArrayLike<boolean | number>,
    moduleSize: number,
    marginSize: number,
  ): { pathData: string; viewBox: string } {
    const qrSize = moduleSize + marginSize * 2;
    return {
      pathData: qrModulesToPath(modules, moduleSize, marginSize),
      viewBox: `0 0 ${qrSize} ${qrSize}`,
    };
  }

  const qrGenerationResult = $derived.by(() => {
    try {
      const qrData = QRCode.create(value, { errorCorrectionLevel });
      const svgData = renderSvgData(qrData.modules.data, qrData.modules.size, resolvedMargin);

      return {
        pathData: svgData.pathData,
        viewBox: svgData.viewBox,
        totalModules: qrData.modules.size + resolvedMargin * 2,
        generationFailed: false,
      };
    } catch {
      return {
        pathData: '',
        viewBox: '0 0 0 0',
        totalModules: 0,
        generationFailed: true,
      };
    }
  });
  const modulePixels = $derived(
    qrGenerationResult.totalModules > 0 ? resolvedSize / qrGenerationResult.totalModules : Infinity,
  );
  $effect(() => {
    if (modulePixels < MINIMUM_MODULE_PIXELS) {
      devWarn(
        `[cinder/QrCode] size ${resolvedSize}px draws modules ${modulePixels.toFixed(1)}px wide, which most scanners cannot read. Raise \`size\` or shorten \`value\`.`,
      );
    }
  });
  const pathData = $derived(qrGenerationResult.pathData);
  const viewBox = $derived(qrGenerationResult.viewBox);
  const generationFailed = $derived(qrGenerationResult.generationFailed);
  const resolvedRole = $derived(generationFailed ? 'status' : 'img');
  const resolvedAriaLabel = $derived(generationFailed ? 'Unable to render QR code' : safeLabel);
  const resolvedAriaLive = $derived(generationFailed ? 'polite' : undefined);
</script>

<span
  {...rest}
  class={mergedClassName}
  role={resolvedRole}
  aria-label={resolvedAriaLabel}
  aria-live={resolvedAriaLive}
  data-cinder-invalid={generationFailed ? 'true' : undefined}
  data-cinder-state={generationFailed ? 'error' : 'ready'}
  style:inline-size={`${resolvedSize}px`}
  style:block-size={`${resolvedSize}px`}
>
  {#if pathData.length > 0}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={resolvedSize}
      height={resolvedSize}
      {viewBox}
      shape-rendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <path fill="none" stroke="currentColor" d={pathData} />
    </svg>
  {:else}
    <span
      class="cinder-qr-code__placeholder"
      data-cinder-state={generationFailed ? 'error' : 'ready'}
      aria-hidden="true"
    >
      {#if generationFailed}
        <span class="cinder-qr-code__error-mark">!</span>
      {/if}
    </span>
    {#if generationFailed}
      <span class="cinder-sr-only">Unable to render QR code.</span>
    {/if}
  {/if}
</span>
