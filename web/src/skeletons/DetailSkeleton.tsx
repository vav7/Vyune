import { Show } from 'solid-js';

/** Album and playlist pages: artwork header, then the track list. */
export function DetailSkeleton(_props: { rows?: number; rowArtwork?: boolean; header?: boolean }) {
  return (
    <Show when={true}>
      <div class="grid min-h-[55vh] place-items-center" aria-busy="true" aria-label="Loading">
        <div class="size-7 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
      </div>
    </Show>
  );
}
