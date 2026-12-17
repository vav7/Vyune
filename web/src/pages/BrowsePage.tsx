/* BrowsePage.tsx — trending tracks and mood & genre categories. */

import { Show } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { PageHeader } from '@/components/PageHeader';
import { CategoryTiles } from '@/components/music/CategoryTiles';
import { TrackShelf } from '@/components/music/ShelfView';
import { LoadError } from '@/components/music/States';
import { api } from '@/lib/api';

export default function BrowsePage() {
  const charts = useQuery(() => ({ queryKey: ['charts'], queryFn: () => api.charts(), staleTime: 6 * 3600_000 }));
  const genres = useQuery(() => ({ queryKey: ['genres'], queryFn: () => api.genres(), staleTime: 24 * 3600_000 }));

  if (charts.isError && genres.isError) return <LoadError error={charts.error ?? genres.error} onRetry={() => void charts.refetch()} />;

  return (
    <>
      <PageHeader title="Browse" />
      <Show when={charts.isPending && !charts.data}>
        <div class="grid min-h-[45vh] place-items-center" aria-busy="true" aria-label="Loading browse">
          <div class="size-7 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
        </div>
      </Show>
      <Show when={(charts.data?.tracks?.length ?? 0) > 0}>
        <TrackShelf title="Trending Tracks" tracks={charts.data!.tracks} />
      </Show>
      <Show when={(genres.data?.categories?.length ?? 0) > 0}>
        <CategoryTiles categories={genres.data!.categories} title="All Moods & Genres" />
      </Show>
    </>
  );
}
