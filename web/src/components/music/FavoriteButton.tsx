import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { StarFilledIcon, StarIcon } from '@/components/icons/Transport';
import type { Track } from '@/lib/types';
import { playerStore } from '@/store/player';

interface FavoriteButtonProps {
  track: Track | null;
  class?: string;
  size?: number;
}

/**
 * Apple's Favorite star with spring fill + burst ring, backed by this device's favorites list.
 */
export function FavoriteButton(props: FavoriteButtonProps) {
  const liked = createMemo(() =>
    props.track ? playerStore.favorites.some((f) => f.id === props.track!.id) : false,
  );
  const [burst, setBurst] = createSignal(false);
  let wasLiked = liked();
  let lastTrackId = props.track?.id;
  let burstTimer = 0;

  createEffect(() => {
    const id = props.track?.id;
    const now = liked();
    if (id !== lastTrackId) {
      lastTrackId = id;
      wasLiked = now;
      setBurst(false);
      return;
    }
    if (now && !wasLiked) {
      setBurst(true);
      clearTimeout(burstTimer);
      burstTimer = window.setTimeout(() => setBurst(false), 550);
    }
    wasLiked = now;
  });

  onCleanup(() => clearTimeout(burstTimer));

  return (
    <Show when={props.track}>
      {(track) => (
        <button
          class={props.class}
          aria-label={liked() ? 'Unfavorite' : 'Favorite'}
          aria-pressed={liked()}
          title={liked() ? 'Unfavorite' : 'Favorite'}
          onClick={(event) => {
            event.stopPropagation();
            const added = playerStore.toggleFavorite(track());
            playerStore.showToast(added ? `♥ ${track().title}` : `Removed ${track().title}`);
          }}
        >
          <span class="vy-star" data-liked={liked() || undefined} data-burst={burst() || undefined}>
            <StarIcon size={props.size ?? 18} class="vy-star-outline" />
            <StarFilledIcon size={props.size ?? 18} class="vy-star-fill" />
          </span>
        </button>
      )}
    </Show>
  );
}
