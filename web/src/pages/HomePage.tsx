/* HomePage.tsx — Times-Square-grade front page: a cinematic hero carousel, quick-play
 * track rows, panoramic album showcases, curated playlists, charts, and recently played.
 * Everything is linked: click any artwork to play. */

import { createMemo, onCleanup, onMount, Show } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { HomeHero } from '@/components/music/HomeHero';
import { Shelves, TrackShelf } from '@/components/music/ShelfView';
import { cardItem } from '@/components/music/types';
import { api } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { setNavHint } from '@/lib/navHint';
import { prewarmArtworkColor } from '@/lib/artworkColor';
import { playerStore } from '@/store/player';

/** A "Quick Play" banner row of the user's recently played tracks — instant recall. */
function RecentlyPlayed() {
  const history = () => playerStore.history.slice(0, 20);
  return (
    <Show when={history().length > 0}>
      <TrackShelf title="Recently Played" tracks={history()} />
    </Show>
  );
}

export default function HomePage() {
  // The hero's own wash is the page's light; the shell behind it is the app background.
  onMount(() => {
    const page = document.getElementById('scrollable-page');
    if (!page) return;
    page.dataset.home = 'true';
    onCleanup(() => {
      delete page.dataset.home;
    });
  });

  // One request for the whole page (charts, global top, genres, curated rows). It also seeds the per-section
  // query keys the Browse page reads, so opening Browse next is instant. Persisted: a repeat visit paints from it.
  const home = useQuery(() => ({
    queryKey: ['home'],
    queryFn: async () => {
      const data = await api.home();
      queryClient.setQueryData(['charts'], data.charts);
      queryClient.setQueryData(['genres'], data.genres);
      for (const row of data.curated?.rows || []) {
        for (const item of row.items || []) {
          if (item?.id && item?.title) {
            setNavHint('playlist', item.id, {
              title: item.title,
              thumb: item.thumb,
              subtitle: item.subtitle,
            });
            if (item.thumb) prewarmArtworkColor(item.thumb);
          }
        }
      }
      for (const item of data.apple?.playlists || []) {
        if (item?.id && item?.title) {
          setNavHint('playlist', item.id, {
            title: item.title,
            thumb: item.thumb,
            subtitle: item.subtitle,
          });
          if (item.thumb) prewarmArtworkColor(item.thumb);
        }
      }
      for (const item of (data as any).newReleases || []) {
        if (item?.id && item?.title) {
          setNavHint('album', item.id, {
            title: item.title,
            thumb: item.thumb,
            subtitle: item.subtitle,
          });
          if (item.thumb) prewarmArtworkColor(item.thumb);
        }
      }
      return data;
    },
    staleTime: 10 * 60_000,
    retry: 1,
  }));
  const charts = () => home.data?.charts;
  const globalTracks = () => home.data?.global?.tracks || [];

  // YouTube Music's own playlists, in four themed rows. The server groups and de-duplicates them.
  const curated = createMemo(() =>
    (home.data?.curated?.rows || []).map((row) => ({
      title: row.title,
      detail: row.detail,
      layout: 'square' as const,
      className: 'curated-row',
      items: row.items.map(cardItem),
    })),
  );

  const applePlaylists = createMemo(() => {
    const raw = (home.data as any)?.apple?.playlists || [];
    if (!raw.length) return [];
    return [
      {
        title: 'Apple Music Essentials',
        detail: 'Official global playlists and charts curated by Apple Music',
        layout: 'square' as const,
        items: raw.map(cardItem),
      },
    ];
  });

  // Latest albums from Apple Music Charts & YouTube Music New Releases.
  const newReleaseShelves = createMemo(() => {
    const albums = (home.data as any)?.newReleases || [];
    if (!albums.length) return [];
    return [
      {
        title: 'New Releases',
        detail: 'Latest albums from Apple Music & YouTube Music',
        layout: 'square' as const,
        className: 'new-releases-row',
        items: albums.map(cardItem),
      },
    ];
  });

  return (
    <>
      <h1 class="sr-only">Home</h1>
      <Show when={home.isPending && !home.data}>
        <div class="grid min-h-[60vh] place-items-center" aria-busy="true" aria-label="Loading Home">
          <div class="size-7 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
        </div>
      </Show>
      <HomeHero tracks={[...globalTracks(), ...(charts()?.tracks || [])]} />

      {/* Quick access: Recently played tracks */}
      <RecentlyPlayed />

      {/* Global top songs — live Apple Music & Global charts */}
      {globalTracks().length > 0 && <TrackShelf title="Global Top 20" tracks={globalTracks()} />}

      {/* Latest New Release Albums */}
      <Shelves shelves={newReleaseShelves()} />

      {/* Apple curated playlists */}
      <Shelves shelves={applePlaylists()} />

      {/* Platform curated rows */}
      <Shelves shelves={curated()} />
    </>
  );
}
