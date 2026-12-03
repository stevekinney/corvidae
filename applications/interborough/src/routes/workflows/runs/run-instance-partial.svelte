<script lang="ts">
  /**
   * The output a streaming step has written so far, under that step in What happened (row 54m).
   * It reads the step's durable stream the way the Timeline's stream view does: once, again when
   * the fleet feed announces a chunk of the stream, and on a timer only while the feed is not live
   * and the run can still write. The text grows in place with a cursor after its last character.
   *
   * Nothing here is a live region: the label and the text are plain content, so assistive
   * technology reads them when a person reaches them and not again on every chunk. The cursor is
   * decoration (`aria-hidden`) and holds still under `prefers-reduced-motion`.
   */
  import { onDestroy, untrack } from 'svelte';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import {
    getFleetEventSource,
    hasFleetEventSource,
  } from '~/src/application/engine-status.svelte.ts';
  import { useFleetEventsLive } from '~/src/application/live-polling.svelte.ts';
  import {
    appendNewChunks,
    readStreamChunks,
    STREAM_POLL_INTERVAL_MS,
    TOKENS_STREAM_KEY,
    type StreamChunk,
    type StreamChunksClient,
  } from '../detail/streams/stream-chunks-data.ts';
  import { partialOutputOf } from './run-instance-partial.ts';

  interface RunInstancePartialProps {
    readonly client: StreamChunksClient;
    readonly workflowId: string;
    /** The key of the stream the active step writes its output to. */
    readonly streamKey: string;
    /** Whether the run can still write, which keeps the output growing and the cursor drawn. */
    readonly live: boolean;
  }

  let { client, workflowId, streamKey, live }: RunInstancePartialProps = $props();

  let chunks = $state<readonly StreamChunk[]>([]);
  const text = $derived(partialOutputOf(chunks));

  const fleetLive = useFleetEventsLive();
  const fleetSource = hasFleetEventSource() ? getFleetEventSource() : undefined;

  let disposed = false;
  let reading = false;
  let readAgain = false;

  /** Reads the chunks after the last held, one read at a time. */
  async function load(): Promise<void> {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    try {
      do {
        readAgain = false;
        try {
          const incoming = await readStreamChunks(
            client,
            workflowId,
            streamKey,
            chunks.at(-1)?.sequence,
          );
          if (disposed) return;
          chunks = appendNewChunks(chunks, incoming);
        } catch {
          // What is held stays on screen: a failed read is not a reason to take the text back, and
          // the next chunk or poll reads again.
          if (disposed) return;
        }
      } while (readAgain);
    } finally {
      reading = false;
    }
  }

  $effect(() => {
    untrack(() => void load());
    return () => {
      disposed = true;
    };
  });

  $effect(() => {
    if (fleetSource === undefined) return;
    return fleetSource.subscribe((frame) => {
      if (frame.kind === 'fleet:gap') {
        void load();
        return;
      }
      if (frame.kind !== 'stream:chunk' || frame.workflowId !== workflowId) return;
      const key: unknown =
        typeof frame.payload === 'object' && frame.payload !== null
          ? Reflect.get(frame.payload, 'key')
          : undefined;
      if (key === streamKey) void load();
    });
  });

  $effect(() => {
    // The feed never announces the `tokens` key, so its timer never rests while the run writes.
    if (!live || (streamKey !== TOKENS_STREAM_KEY && fleetLive())) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule(): void {
      // poll-reason: fallback
      timer = setTimeout(() => void poll(), STREAM_POLL_INTERVAL_MS);
    }
    async function poll(): Promise<void> {
      await load();
      if (current && !disposed) schedule();
    }
    schedule();
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  });

  onDestroy(() => {
    disposed = true;
  });
</script>

{#if text !== ''}
  <div class="ib-run-happened__partial" data-partial-output data-live={live ? '' : undefined}>
    <span class="ib-run-happened__partial-label">{RUN_DETAIL_COPY.happened.partialOutput}</span>
    <p class="ib-run-happened__partial-text">
      {text}{#if live}<span class="ib-run-happened__cursor" aria-hidden="true" data-partial-cursor
        ></span>{/if}
    </p>
  </div>
{/if}
