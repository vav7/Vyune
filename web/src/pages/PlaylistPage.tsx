/* PlaylistPage.tsx — a playlist (report §14): header, then the artwork track
 * list. */

import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { useParams } from '@solidjs/router';
import { useQuery } from '@tanstack/solid-query';
import { DetailHeader } from '@/components/music/DetailHeader';
import { TrackList } from '@/components/music/TrackList';
import { LoadError } from '@/components/music/States';
import { playList, shuffleList } from '@/components/music/play';
import { api } from '@/lib/api';
import { useArtworkColor } from '@/lib/artworkColor';
import { usePageTint } from '@/lib/usePageTint';
import { detailFooter } from '@/pages/pageStyles';
import { getNavHint } from '@/lib/navHint';
import { queryClient } from '@/lib/queryClient';

/** The whole running time, as a listener reads it: "42 min, 18 sec". */
function totalRuntime(tracks: { duration?: number }[]): string | null {
  const seconds = tracks.reduce((sum, track) => sum + (track.duration || 0), 0);
  if (!seconds) return null;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ${minutes % 60} min`;
}

export default function PlaylistPage() {
  const params = useParams();
  const id = () => params.id ?? '';

  const query = useQuery(() => ({
    queryKey: ['playlist', id()],
    queryFn: () => api.playlist(id()),
    staleTime: 30 * 60_000,
    retry: false,
    enabled: !!id(),
  }));

  // The server answers with the first page at once and completes long lists behind it.
  // Ask for the finished list as soon as page one is on screen; it is normally already cached.
  createEffect(() => {
    const first = query.data;
    const pid = id();
    if (!first?.partial || !pid) return;
    void api.playlist(pid, true).then((full) => {
      if (full?.tracks?.length && id() === pid) queryClient.setQueryData(['playlist', pid], { ...full, partial: false });
    }).catch(() => {});
  });

  const hint = () => getNavHint('playlist', id());
  const title = () => query.data?.title ?? hint()?.title ?? '';
  const thumb = () => query.data?.thumb ?? hint()?.thumb ?? null;
  const meta = () => {
    const d = query.data;
    if (d) {
      return [tracks().length ? `${tracks().length} songs` : null, runtime(), d.subtitle].filter(Boolean).join(' · ') || null;
    }
    return hint()?.subtitle ?? null;
  };
  const hasContent = () => !!query.data || !!hint();

  usePageTint(useArtworkColor(() => query.data?.thumb ?? hint()?.thumb), () => query.data?.thumb ?? hint()?.thumb);

  const ORDER_KEY = () => `vyune_playlist_order_v1:${id()}`;
  const [customOrder, setCustomOrder] = createSignal<string[] | null>(null);
  createEffect(() => {
    const pid = id();
    if (!pid) {
      setCustomOrder(null);
      return;
    }
    try {
      const saved = localStorage.getItem(`vyune_playlist_order_v1:${pid}`);
      setCustomOrder(saved ? (JSON.parse(saved) as string[]) : null);
    } catch {
      setCustomOrder(null);
    }
  });

  const tracks = createMemo(() => {
    const raw = query.data?.tracks || [];
    const order = customOrder();
    if (!order || !order.length || !raw.length) return raw;
    const byId = new Map(raw.map((t) => [t.id, t]));
    const sorted = order.map((tid) => byId.get(tid)).filter((t): t is typeof raw[number] => !!t);
    const seen = new Set(sorted.map((t) => t.id));
    for (const t of raw) if (!seen.has(t.id)) sorted.push(t);
    return sorted;
  });

  const handleReorder = (from: number, to: number) => {
    const list = [...tracks()];
    if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved!);
    const nextOrder = list.map((t) => t.id);
    setCustomOrder(nextOrder);
    try {
      localStorage.setItem(ORDER_KEY(), JSON.stringify(nextOrder));
    } catch {}
  };
  const runtime = createMemo(() => totalRuntime(tracks()));

  return (
    <Show when={query.isError} fallback={
      <Show when={hasContent()}>
        <div class="relative z-[1]">
          <DetailHeader
            title={title()}
            subtitle="Playlist"
            meta={meta()}
            description={query.data?.description}
            thumbnail={thumb()}
            canPlay={tracks().length > 0}
            onPlay={() => playList(tracks(), 0, { type: 'playlist', title: title() })}
            onShuffle={() => shuffleList(tracks(), { type: 'playlist', title: title() })}
          />
          <Show when={tracks().length > 0}>
            <TrackList
              tracks={tracks()}
              variant="playlist"
              onPlayRow={(i) => playList(tracks(), i, { type: 'playlist', title: title() })}
              onReorder={handleReorder}
            />
            <Show when={query.data?.subtitle}>
              <footer class={detailFooter}>
                <p>{query.data!.subtitle}</p>
              </footer>
            </Show>
          </Show>
        </div>
      </Show>
    }>
      <LoadError error={query.error} onRetry={() => void query.refetch()} />
    </Show>
  );
}
