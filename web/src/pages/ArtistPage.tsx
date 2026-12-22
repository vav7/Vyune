/* ArtistPage.tsx — an artist (report §4): full-bleed hero with the name and
 * Play, Top Songs, the catalogue's shelves, the year-wise discography, and
 * About. The page takes the artwork's colour behind it, as Apple's does. */

import { createEffect, createMemo, createSignal, onCleanup, Show, For } from 'solid-js';
import { useParams } from '@solidjs/router';
import { useQuery } from '@tanstack/solid-query';
import { PlayIcon } from '@/components/icons/Transport';
import { ArrowUpRight, Film, Globe, Info, Radio, Star, Tv } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { Artwork } from '@/components/music/Artwork';
import { CircleLockup, SquareLockup, TrackLockup, VideoLockup } from '@/components/music/Lockups';
import { ShelfScroller } from '@/components/music/ShelfView';
import { LoadError } from '@/components/music/States';
import { cardItem, trackItem, type MusicItem } from '@/components/music/types';
import { albumHref } from '@/components/music/links';
import { PrefetchLink } from '@/components/PrefetchLink';
import { openCinemaVideo, playList } from '@/components/music/play';
import { api } from '@/lib/api';
import { useArtworkColor } from '@/lib/artworkColor';
import { usePageTint } from '@/lib/usePageTint';
import { playerStore } from '@/store/player';
import type { ArtistVideoItem, DiscoItem, Track } from '@/lib/types';
import { AppleArtistBanner } from '@/components/music/AppleArtistBanner';
import { setPageArtStore } from '@/lib/pageArt';
import { getNavHint } from '@/lib/navHint';

const FILTERS = ['All', 'Albums', 'Singles'] as const;

function SocialBrandGlyph(props: { kind: string }) {
  switch (props.kind) {
    case 'youtube':
      return (
        <svg viewBox="0 0 24 24" class="size-5" fill="currentColor" aria-hidden="true">
          <path d="M21.8 8.001a2.75 2.75 0 0 0-1.94-1.95C18.14 5.58 12 5.58 12 5.58s-6.14 0-7.86.47A2.75 2.75 0 0 0 2.2 8C1.73 9.73 1.73 12 1.73 12s0 2.27.47 4a2.75 2.75 0 0 0 1.94 1.95c1.72.47 7.86.47 7.86.47s6.14 0 7.86-.47a2.75 2.75 0 0 0 1.94-1.95c.47-1.73.47-4 .47-4s0-2.27-.47-4ZM9.95 14.95V9.05L15.15 12l-5.2 2.95Z" />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 24 24" class="size-[19px]" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5.2" />
          <circle cx="12" cy="12" r="4.1" />
          <circle cx="17.4" cy="6.6" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'x':
      return (
        <svg viewBox="0 0 24 24" class="size-[17px]" fill="currentColor" aria-hidden="true">
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
        </svg>
      );
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" class="size-[18px]" fill="currentColor" aria-hidden="true">
          <path d="M16.6 5.82s.51.5 0 0A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6 0-1.72 1.66-3.01 3.37-2.48V9.66c-3.45-.46-6.47 2.22-6.47 5.64 0 3.33 2.76 5.7 5.69 5.7 3.14 0 5.69-2.55 5.69-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3s-1.88.09-3.24-1.48Z" />
        </svg>
      );
    case 'spotify':
      return (
        <svg viewBox="0 0 24 24" class="size-5" fill="currentColor" aria-hidden="true">
          <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.58 14.42a.62.62 0 0 1-.86.21c-2.36-1.44-5.33-1.77-8.83-.97a.62.62 0 1 1-.28-1.22c3.83-.87 7.11-.5 9.76 1.12.29.18.38.57.21.86Zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.7-1.66-6.82-2.14-10.01-1.17a.78.78 0 1 1-.46-1.49c3.65-1.11 8.19-.57 11.29 1.33.36.22.48.7.25 1.07Zm.11-2.83c-3.24-1.92-8.58-2.1-11.67-1.16a.93.93 0 1 1-.54-1.79c3.55-1.08 9.45-.87 13.17 1.34a.93.93 0 0 1-.96 1.61Z" />
        </svg>
      );
    case 'apple':
      return (
        <svg viewBox="0 0 24 24" class="size-[18px]" fill="currentColor" aria-hidden="true">
          <path d="M19.5 4.2c0-.66-.6-1.15-1.25-1.01L9.6 5.05c-.62.13-1.07.68-1.07 1.31v9.56a3.48 3.48 0 0 0-1.6-.38c-1.88 0-3.4 1.35-3.4 3.01s1.52 3.01 3.4 3.01c1.82 0 3.31-1.28 3.39-2.89l.01-8.89 7.37-1.59v6.29a3.48 3.48 0 0 0-1.6-.38c-1.88 0-3.4 1.35-3.4 3.01s1.52 3.01 3.4 3.01c1.86 0 3.37-1.32 3.4-2.97V4.2Z" />
        </svg>
      );
    case 'facebook':
      return (
        <svg viewBox="0 0 24 24" class="size-[18px]" fill="currentColor" aria-hidden="true">
          <path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5Z" />
        </svg>
      );
    case 'soundcloud':
      return (
        <svg viewBox="0 0 24 24" class="size-5" fill="currentColor" aria-hidden="true">
          <path d="M11.5 7.5a5 5 0 0 1 4.78 3.55A3.25 3.25 0 0 1 21 14.25 3.25 3.25 0 0 1 17.75 17.5H11.5V7.5ZM8.5 17.5h1.5v-9H8.5v9Zm-3 0H7v-7H5.5v7Zm-2.5 0h1.5v-4.5H3v4.5Z" />
        </svg>
      );
    case 'threads':
      return (
        <svg viewBox="0 0 24 24" class="size-[18px]" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
        </svg>
      );
    default:
      return <Icon of={Globe} size={18} />;
  }
}

const sectionHeading = 'text-[27px] sm:text-[28px] leading-[1.15] font-bold tracking-[-0.028em] text-primary';

/** The discography's segmented control (report §6 tokens). */
function Segmented(props: { value: string; onChange: (v: (typeof FILTERS)[number]) => void }) {
  return (
    <div class="inline-flex items-center gap-1 rounded-full vy-chip-glass p-1" role="tablist" aria-label="Discography filter">
      <For each={FILTERS}>
        {(f) => (
          <button
            role="tab"
            aria-selected={props.value === f}
            class={`rounded-full px-3.5 py-1.5 type-callout-emphasized transition-all duration-200 active:scale-95 ${
              props.value === f ? 'bg-white text-black font-bold shadow-[0_2px_10px_rgba(0,0,0,0.3)]' : 'text-secondary hover:text-primary hover:bg-white/[0.08]'
            }`}
            onClick={() => props.onChange(f)}
          >
            {f}
          </button>
        )}
      </For>
    </div>
  );
}

export default function ArtistPage() {
  const params = useParams();
  const id = () => params.id ?? '';

  const query = useQuery(() => ({
    queryKey: ['artist', id()],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.artist(id(), signal),
    staleTime: 12 * 3600_000,
    retry: (failureCount, failure) => failureCount < 1 && !(failure instanceof Error && failure.message === 'HTTP 404'),
    retryDelay: (attempt) => Math.min(700 * 2 ** attempt, 1800),
    enabled: !!id(),
  }));

  const hint = () => getNavHint('artist', id());
  const thumb = () => query.data?.thumb ?? hint()?.thumb ?? null;

  const [artistPalette, setArtistPalette] = createSignal<{ artistId: string; artwork: string | null } | null>(null);
  const pagePalette = createMemo(() => artistPalette()?.artistId === id() ? artistPalette() : null);
  const paletteArtwork = createMemo(() => pagePalette()?.artwork ?? thumb());
  // Use the exact same sampling/tint path as album pages so the artist
  // background follows the actual artwork, not Apple's separate color hint.
  usePageTint(useArtworkColor(paletteArtwork), paletteArtwork);

  const onArtistPalette = ({ artwork }: { artwork: string | null }) => {
    setArtistPalette({ artistId: id(), artwork });
  };

  const [filter, setFilter] = createSignal<(typeof FILTERS)[number]>('All');
  const [bioExpanded, setBioExpanded] = createSignal(false);
  // The playing motion clip, once it is on screen. The whole page frosts a
  // blurred copy of it, and the stills' colour washes step aside.
  const [motionVideo, setMotionVideo] = createSignal<HTMLVideoElement | null>(null);
  let lastArtistId = id();
  createEffect(() => {
    const nextId = id();
    if (!nextId || nextId === lastArtistId) return;
    lastArtistId = nextId;
    setArtistPalette(null);
    setMotionVideo(null);
    setFilter('All');
    setBioExpanded(false);
    const page = document.getElementById('scrollable-page');
    if (page) page.scrollTop = 0;
  });

  const appleArtQuery = useQuery(() => ({
    queryKey: ['apple-art', query.data?.name || ''],
    queryFn: () => api.appleArtist(query.data!.name),
    enabled: !!query.data?.name,
    staleTime: 24 * 3600_000,
    retry: false,
  }));
  createEffect(() => {
    const page = document.getElementById('scrollable-page');
    const video = motionVideo();
    setPageArtStore('motionVideo', video);
    if (!page) return;
    if (video) page.dataset.motion = 'true';
    else delete page.dataset.motion;
    onCleanup(() => {
      delete page.dataset.motion;
      setPageArtStore('motionVideo', null);
    });
  });

  const years = createMemo(() => {
    const disco = (query.data?.discography || []).filter((d: DiscoItem) => {
      if (filter() === 'All') return true;
      const type = (d.type || '').toLowerCase();
      return filter() === 'Albums' ? type.includes('album') : type.includes('single') || type.includes('ep');
    });
    const groups = new Map<string, DiscoItem[]>();
    for (const item of disco) {
      const year = item.year ? String(item.year) : 'Other';
      const list = groups.get(year);
      if (list) list.push(item);
      else groups.set(year, [item]);
    }
    return [...groups.entries()].sort((a, b) => {
      if (a[0] === 'Other') return 1;
      if (b[0] === 'Other') return -1;
      return parseInt(b[0], 10) - parseInt(a[0], 10);
    });
  });

  return (
    <Show
      when={query.data?.id === id() ? query.data : undefined}
      keyed
      fallback={
        <Show when={!query.isError} fallback={<LoadError error={query.error} onRetry={() => void query.refetch()} />}>
          <Show
            when={hint()}
            fallback={
              <div class="grid min-h-[55vh] place-items-center" aria-busy="true" aria-label="Loading artist">
                <div class="size-7 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
              </div>
            }
          >
            {(h) => (
              <div class="relative z-[1] animate-fade-in">
                <div class="relative max-sm:-mt-[var(--mobile-top-bar-height)]">
                  <AppleArtistBanner name={h().title} thumb={h().thumb} onMotionVideo={setMotionVideo} onPalette={onArtistPalette} />
                </div>
              </div>
            )}
          </Show>
        </Show>
      }
    >
      {(artist) => {
        const audience = [artist.listeners ? `${artist.listeners} monthly listeners` : null, artist.subscribers ? `${artist.subscribers} subscribers` : null]
          .filter(Boolean)
          .join(' · ');

        const smallButton =
          'grid size-9 place-items-center rounded-full text-white transition-all duration-200 hover:scale-108 active:scale-92 shadow-[0_4px_16px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.35)]';

        const videoToTrack = (v: ArtistVideoItem): Track => ({
          id: v.id,
          source: 'yt',
          title: v.title,
          artists: [artist.name],
          artistIds: [artist.id],
          duration: 0,
          thumb: v.thumb ?? artist.thumb ?? null,
          isVideo: true,
          originalVideoSound: true,
        });

        const videoToItem = (v: ArtistVideoItem): MusicItem => ({
          kind: 'song',
          id: v.id,
          title: v.title,
          subtitle: v.subtitle || (v.kind === 'live' ? 'Live Performance' : 'Music Video'),
          artists: [artist.name],
          artistIds: [artist.id],
          thumbnail: v.thumb ?? artist.thumb ?? null,
          track: videoToTrack(v),
        });

        const linkPlatform = (url: string, label: string) => {
          const u = url.toLowerCase();
          let domain = '';
          try {
            domain = new URL(url).hostname.replace(/^www\./i, '');
          } catch {}
          const appleTile =
            'bg-white/[0.08] text-white/90 ring-1 ring-inset ring-white/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_12px_rgba(0,0,0,0.28)] transition-colors duration-200';
          if (u.includes('youtube.com') || u.includes('youtu.be')) {
            return { kind: 'youtube', badge: `${appleTile} group-hover/link:bg-[#FF0033]/22 group-hover/link:ring-[#FF0033]/40 group-hover/link:text-white`, label: u.includes('music.youtube') ? 'YouTube Music' : 'YouTube', domain };
          }
          if (u.includes('instagram.com')) {
            return { kind: 'instagram', badge: `${appleTile} group-hover/link:bg-[#E1306C]/22 group-hover/link:ring-[#E1306C]/40 group-hover/link:text-white`, label: 'Instagram', domain };
          }
          if (u.includes('x.com') || u.includes('twitter.com')) {
            return { kind: 'x', badge: `${appleTile} group-hover/link:bg-white/[0.18] group-hover/link:ring-white/[0.3] group-hover/link:text-white`, label: 'X', domain };
          }
          if (u.includes('tiktok.com')) {
            return { kind: 'tiktok', badge: `${appleTile} group-hover/link:bg-white/[0.18] group-hover/link:ring-white/[0.3] group-hover/link:text-white`, label: 'TikTok', domain };
          }
          if (u.includes('spotify.com')) {
            return { kind: 'spotify', badge: `${appleTile} group-hover/link:bg-[#1DB954]/22 group-hover/link:ring-[#1DB954]/40 group-hover/link:text-white`, label: 'Spotify', domain };
          }
          if (u.includes('music.apple.com')) {
            return { kind: 'apple', badge: `${appleTile} group-hover/link:bg-[#FA243C]/22 group-hover/link:ring-[#FA243C]/40 group-hover/link:text-white`, label: 'Apple Music', domain };
          }
          if (u.includes('facebook.com')) {
            return { kind: 'facebook', badge: `${appleTile} group-hover/link:bg-[#1877F2]/22 group-hover/link:ring-[#1877F2]/40 group-hover/link:text-white`, label: 'Facebook', domain };
          }
          if (u.includes('soundcloud.com')) {
            return { kind: 'soundcloud', badge: `${appleTile} group-hover/link:bg-[#FF5500]/22 group-hover/link:ring-[#FF5500]/40 group-hover/link:text-white`, label: 'SoundCloud', domain };
          }
          if (u.includes('threads.net')) {
            return { kind: 'threads', badge: `${appleTile} group-hover/link:bg-white/[0.18] group-hover/link:ring-white/[0.3] group-hover/link:text-white`, label: 'Threads', domain };
          }
          return { kind: 'web', badge: `${appleTile} group-hover/link:bg-white/[0.16] group-hover/link:ring-white/[0.28] group-hover/link:text-white`, label: label || domain || 'Official Website', domain };
        };

        const cleanDescription = (artist.description || '')
          .replace(/(?:\r?\n|\s)*(?:Description\s+provided\s+by|From)\s+Wikipedia[\s\S]*$/i, '')
          .replace(/(?:\r?\n|\s)*Wikipedia\.?\s*$/i, '')
          .trim();

        const newest = () =>
          [...(artist.discography || [])].sort((a, b) => Number(b.year || 0) - Number(a.year || 0))[0] ?? null;

        const displayedSongs = () => artist.topSongs.slice(0, 10);

        const aboutPhoto = () =>
          appleArtQuery.data?.hero ||
          appleArtQuery.data?.square ||
          appleArtQuery.data?.preview ||
          artist.thumb ||
          null;

        const [favArtist, setFavArtist] = createSignal(false);

        return (
          <div class="relative">
            <div class="relative z-[1]">
              {/* Full-bleed hero with centered artist signature logo and exact 3 action buttons */}
              <div class="relative max-sm:-mt-[var(--mobile-top-bar-height)]">
                <AppleArtistBanner
                  name={artist.name}
                  thumb={artist.thumb}
                  subtitle={audience || null}
                  onMotionVideo={setMotionVideo}
                  onPalette={onArtistPalette}
                  actions={
                    <>
                      <button
                        type="button"
                        class="grid size-10 place-items-center rounded-full border border-white/25 bg-[linear-gradient(145deg,rgba(255,255,255,0.19),rgba(255,255,255,0.07))] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_3px_10px_rgba(0,0,0,0.15)] transition-all duration-150 hover:bg-white/20 active:scale-95"
                        aria-label={`About ${artist.name}`}
                        title={`About ${artist.name}`}
                        onClick={() => document.getElementById('artist-about')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                      >
                        <Icon of={Info} size={18} />
                      </button>
                      <button
                        type="button"
                        class="grid size-12 place-items-center rounded-full bg-white text-[#161616] shadow-[0_6px_22px_rgba(0,0,0,0.35)] transition-all duration-150 hover:scale-105 active:scale-95"
                        aria-label={`Play ${artist.name}`}
                        title={`Play ${artist.name}`}
                        onClick={() => playList(artist.topSongs, 0)}
                      >
                        <PlayIcon size={20} />
                      </button>
                      <button
                        type="button"
                        class={`grid size-10 place-items-center rounded-full border border-white/25 bg-[linear-gradient(145deg,rgba(255,255,255,0.19),rgba(255,255,255,0.07))] shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_3px_10px_rgba(0,0,0,0.15)] transition-all duration-150 hover:bg-white/20 active:scale-95 ${
                          favArtist() ? 'text-[#FF375F]' : 'text-white'
                        }`}
                        aria-label={favArtist() ? `Unfavorite ${artist.name}` : `Favorite ${artist.name}`}
                        aria-pressed={favArtist()}
                        title={favArtist() ? 'Favorited' : 'Favorite'}
                        onClick={() => setFavArtist((v) => !v)}
                      >
                        <Icon of={Star} size={18} />
                      </button>
                    </>
                  }
                />
              </div>

              <Show when={artist.topSongs.length > 0 || newest()}>
                <section class="artist-rise -mt-4 max-sm:mt-0 mx-(--body-gutter)" style={{ '--i': 0 }} aria-label="Top Songs and Latest Release">
                  <div class={`grid gap-6 ${newest() && artist.topSongs.length > 0 ? 'lg:grid-cols-[minmax(0,1fr)_232px] items-start' : 'grid-cols-1'}`}>
                    <Show when={artist.topSongs.length > 0}>
                      <div class="min-w-0 flex flex-col">
                        <div class="mb-4 flex min-h-[34px] flex-wrap items-center justify-between gap-3">
                          <div class="flex min-w-0 items-center gap-2.5">
                            <h2 class={sectionHeading}>Top Songs</h2>
                            <button
                              class={`${smallButton} bg-key-bg glance shadow-[0_8px_20px_rgba(var(--keyColor-rgb),0.5),inset_0_1px_0_rgba(255,255,255,0.45)]`}
                              aria-label={`Play ${artist.name}`}
                              onClick={() => playList(artist.topSongs, 0)}
                            >
                              <PlayIcon size={16} />
                            </button>
                            {artist.radioId && (
                              <button
                                class={`${smallButton} glance vy-chip-glass`}
                                aria-label={`Start ${artist.name} radio`}
                                title="Start radio"
                                onClick={() => void playerStore.startRadio(artist.topSongs[0]!)}
                              >
                                <Icon of={Radio} size={16} />
                              </button>
                            )}
                            {audience && <span class="truncate type-callout text-secondary">{audience}</span>}
                          </div>
                        </div>
                        <ul class="grid grid-cols-1 gap-x-3 gap-y-1.5 sm:grid-cols-2">
                          <For each={displayedSongs()}>
                            {(track, i) => (
                              <li>
                                <TrackLockup
                                  item={trackItem(track)}
                                  onPlay={() => playList(displayedSongs(), i())}
                                />
                              </li>
                            )}
                          </For>
                        </ul>
                      </div>
                    </Show>

                    <Show when={newest()}>
                      {(latest) => (
                        <aside class="min-w-0 flex flex-col mt-4 lg:mt-9" aria-label="Latest Release">
                          <h2 class={`mb-4 flex min-h-[34px] items-center ${sectionHeading}`}>Latest Release</h2>
                          <PrefetchLink
                            to={albumHref(latest().id) ?? '#'}
                            hint={{ title: latest().title, thumb: latest().thumb, subtitle: latest().subtitle }}
                            class="group/latest vy-glass-pane flex flex-col gap-2.5 rounded-[14px] px-3.5 pt-4 pb-3.5 transition-colors duration-200 hover:bg-white/[0.10] max-lg:flex-row max-lg:items-center max-lg:p-3"
                          >
                            <div class="w-full overflow-hidden rounded-[8px] max-lg:w-24 max-lg:shrink-0">
                              <Artwork
                                src={latest().thumb}
                                displayWidth={232}
                                aspect={1}
                                radius="8px"
                                class="size-full transition-transform duration-300 group-hover/latest:scale-[1.03]"
                              />
                            </div>
                            <div class="min-w-0 flex flex-col gap-0.5">
                              <Show when={latest().year || latest().type}>
                                <span class="type-caption-1 font-semibold uppercase tracking-[0.08em] text-secondary">
                                  {[latest().year, latest().type].filter(Boolean).join(' · ')}
                                </span>
                              </Show>
                              <span class="line-clamp-2 text-[15px] leading-[1.25] font-bold text-primary group-hover/latest:underline">
                                {latest().title}
                              </span>
                            </div>
                          </PrefetchLink>
                        </aside>
                      )}
                    </Show>
                  </div>
                </section>
              </Show>

              {(artist.sections || []).map((section, sectionIndex) =>
                section.items?.length ? (
                  <section class="artist-rise pt-9" style={{ '--i': sectionIndex + 1 }} aria-label={section.title}>
                    <div class="mx-(--body-gutter) mb-4 flex min-h-[26px] items-center">
                      <h2 class={sectionHeading}>{section.title}</h2>
                    </div>
                    <ShelfScroller kind="square">
                      <For each={section.items}>
                        {(item) => (
                          <li>
                            <SquareLockup item={cardItem(item)} hideMenu />
                          </li>
                        )}
                      </For>
                    </ShelfScroller>
                  </section>
                ) : null,
              )}

              {years().length > 0 && (
                <section class="artist-rise pt-9" style={{ '--i': (artist.sections || []).length + 1 }} aria-label="Discography">
                  <div class="mx-(--body-gutter) mb-4 flex min-h-[28px] flex-wrap items-center justify-between gap-2">
                    <h2 class={sectionHeading}>Discography</h2>
                    <Segmented value={filter()} onChange={setFilter} />
                  </div>
                  <For each={years()}>
                    {([year, items]) => (
                      <div class="mb-6">
                        <h3 class="disco-year mx-(--body-gutter) mb-2 type-title-3-emphasized text-secondary">{year}</h3>
                        <ShelfScroller kind="square">
                          <For each={items}>
                            {(item) => (
                              <li>
                                <SquareLockup item={cardItem(item)} hideMenu />
                              </li>
                            )}
                          </For>
                        </ShelfScroller>
                      </div>
                    )}
                  </For>
                </section>
              )}

              {(artist.videos || []).length > 0 && (
                <section class="artist-rise pt-9" style={{ '--i': (artist.sections || []).length + 2 }} aria-label="Music Videos">
                  <div class="mx-(--body-gutter) mb-4 flex min-h-[26px] items-center gap-2.5">
                    <Icon of={Film} size={24} class="text-secondary" />
                    <h2 class={sectionHeading}>Music Videos</h2>
                  </div>
                  <ShelfScroller kind="video">
                    <For each={artist.videos}>
                      {(video) => (
                        <li>
                          <VideoLockup
                            item={videoToItem(video)}
                            onPlay={() => openCinemaVideo(videoToTrack(video), video.id, { type: 'artist', title: artist.name })}
                          />
                        </li>
                      )}
                    </For>
                  </ShelfScroller>
                </section>
              )}

              {(artist.liveVideos || []).length > 0 && (
                <section class="artist-rise pt-9" style={{ '--i': (artist.sections || []).length + 3 }} aria-label="Live Performances">
                  <div class="mx-(--body-gutter) mb-4 flex min-h-[26px] items-center gap-2.5">
                    <Icon of={Tv} size={24} class="text-secondary" />
                    <h2 class={sectionHeading}>Live Performances</h2>
                  </div>
                  <ShelfScroller kind="video">
                    <For each={artist.liveVideos}>
                      {(video) => (
                        <li>
                          <VideoLockup
                            item={videoToItem(video)}
                            onPlay={() => openCinemaVideo(videoToTrack(video), video.id, { type: 'artist', title: artist.name })}
                          />
                        </li>
                      )}
                    </For>
                  </ShelfScroller>
                </section>
              )}

              {(cleanDescription || (artist.links && artist.links.length > 0) || audience) && (
                <section class="artist-rise mx-(--body-gutter) mt-10 mb-12" style={{ '--i': (artist.sections || []).length + 4 }} aria-label={`About ${artist.name}`}>
                  <div class="vy-glass-pane overflow-hidden rounded-[18px] p-6 sm:p-8">
                    <div class="flex flex-col gap-6 md:flex-row md:items-start">
                      <Show when={aboutPhoto()}>
                        {(photoSrc) => (
                          <div class="w-44 shrink-0 overflow-hidden rounded-[12px] border border-white/16 shadow-[0_14px_34px_rgba(0,0,0,0.45)] max-md:w-36">
                            <img
                              src={photoSrc()}
                              alt={artist.name}
                              referrerPolicy="no-referrer"
                              decoding="async"
                              class="aspect-square w-full object-cover object-top"
                            />
                          </div>
                        )}
                      </Show>

                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center justify-between gap-4">
                          <div>
                            <p class="type-caption-1 font-semibold uppercase tracking-[0.14em] text-secondary/80">Artist Profile</p>
                            <h2 class={`mt-1 ${sectionHeading}`}>About {artist.name}</h2>
                          </div>
                          <Show when={audience || artist.aboutMeta?.views || artist.aboutMeta?.country}>
                            <div class="flex flex-wrap items-center gap-2">
                              <Show when={artist.listeners}>
                                <span class="vy-glass-pane rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-white">
                                  {artist.listeners} monthly listeners
                                </span>
                              </Show>
                              <Show when={artist.subscribers}>
                                <span class="vy-glass-pane rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-white">
                                  {artist.subscribers} subscribers
                                </span>
                              </Show>
                              <Show when={artist.aboutMeta?.views}>
                                <span class="vy-glass-pane rounded-full px-3.5 py-1.5 text-[12px] font-medium text-white/85">
                                  {artist.aboutMeta!.views} views
                                </span>
                              </Show>
                              <Show when={artist.aboutMeta?.country}>
                                <span class="vy-glass-pane rounded-full px-3.5 py-1.5 text-[12px] font-medium text-white/85">
                                  {artist.aboutMeta!.country}
                                </span>
                              </Show>
                            </div>
                          </Show>
                        </div>

                        <Show when={cleanDescription}>
                          <div class="mt-4 max-w-[820px]">
                            <p class={`type-body-tall whitespace-pre-line text-white/85 leading-relaxed ${bioExpanded() ? '' : 'line-clamp-5'}`}>
                              {cleanDescription}
                            </p>
                            <Show when={cleanDescription.length > 240}>
                              <button
                                type="button"
                                class="vy-chip-glass mt-2.5 inline-flex items-center rounded-full px-3.5 py-1 type-caption-1 font-semibold text-white transition-colors hover:bg-white/[0.18]"
                                onClick={() => setBioExpanded((v) => !v)}
                              >
                                {bioExpanded() ? 'Show less' : 'Read more'}
                              </button>
                            </Show>
                          </div>
                        </Show>
                      </div>
                    </div>

                    <Show when={(artist.links || []).length > 0}>
                      <div class="mt-6 border-t border-white/12 pt-5">
                        <p class="mb-3.5 type-caption-1 font-semibold uppercase tracking-[0.12em] text-white/60">
                          Official Profiles &amp; Socials
                        </p>
                        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                          <For each={artist.links}>
                            {(item) => {
                              const meta = linkPlatform(item.url, item.title);
                              let handle = '';
                              try {
                                const p = new URL(item.url).pathname.match(/^\/([^/]+)/)?.[1];
                                if (p && ['instagram.com', 'x.com', 'twitter.com', 'tiktok.com', 'threads.net', 'facebook.com', 'youtube.com', 'soundcloud.com'].includes(meta.domain)) {
                                  handle = '@' + p.replace(/^@/, '');
                                }
                              } catch {}
                              return (
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  class="group/link vy-glass-pane flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 transition-colors duration-150 hover:bg-white/[0.14]"
                                >
                                  <span class={`grid size-9 flex-none place-items-center rounded-[11px] backdrop-blur-md ${meta.badge}`}>
                                    <SocialBrandGlyph kind={meta.kind} />
                                  </span>
                                  <span class="flex min-w-0 flex-1 flex-col">
                                    <span class="truncate text-[13.5px] font-semibold text-white leading-tight">{meta.label}</span>
                                    <Show when={handle || meta.domain}>
                                      <span class="truncate text-[11.5px] text-white/65 leading-tight mt-0.5">{handle || meta.domain}</span>
                                    </Show>
                                  </span>
                                  <Icon of={ArrowUpRight} size={14} class="flex-none text-white/45 transition-colors duration-150 group-hover/link:text-white" />
                                </a>
                              );
                            }}
                          </For>
                        </div>
                      </div>
                    </Show>
                  </div>
                </section>
              )}

              {(artist.similar || []).length > 0 && (
                <section class="artist-rise artist-recommendations pt-9" style={{ '--i': (artist.sections || []).length + 3 }} aria-label="Similar Artists">
                  <div class="mx-(--body-gutter) mb-4 flex min-h-[26px] items-center">
                    <h2 class={sectionHeading}>Similar Artists</h2>
                  </div>
                  <ShelfScroller kind="circle">
                    <For each={artist.similar || []}>
                      {(item, i) => (
                        <li class="artist-recommendation" style={{ 'animation-delay': `${Math.min(i(), 8) * 45}ms` }}>
                          <CircleLockup item={{ ...cardItem(item), kind: 'artist' }} />
                        </li>
                      )}
                    </For>
                  </ShelfScroller>
                </section>
              )}
            </div>
          </div>
        );
      }}
    </Show>
  );
}
