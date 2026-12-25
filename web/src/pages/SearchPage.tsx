/* SearchPage.tsx — Search, laid out with filter chips, typeahead and instant results.
 *
 *   field empty              → Recent searches (typed queries and opened results)
 *   field changed, unsent    → up to three suggestions, then live typeahead rows
 *   submitted                → filter chips, then
 *       All                  → the promoted Top result card, then Songs / Artists /
 *                              Albums / Playlists sections in YouTube's own order
 *       any other chip       → that one list
 *   the list grows as it is scrolled (the response's own continuation token).
 *
 * Nothing here scores or re-orders rows: what YouTube Music returns is shown. */

import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { useNavigate, useSearchParams } from '@solidjs/router';
import { ListEnd, Play, X } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { PrefetchLink } from '@/components/PrefetchLink';
import { ExplicitBadge } from '@/components/music/ExplicitBadge';
import { Artwork } from '@/components/music/Artwork';
import { TrackMenu } from '@/components/music/TrackMenu';
import { albumHref, formatDuration, hrefFor } from '@/components/music/links';
import { playTrack } from '@/components/music/play';
import { SearchBar } from '@/components/search/SearchBar';
import { api } from '@/lib/api';
import { useArtworkColor } from '@/lib/artworkColor';
import { pageArtStore } from '@/lib/pageArt';
import { usePageTint } from '@/lib/usePageTint';
import { playerStore } from '@/store/player';
import { searchHistory, type HistoryEntry } from '@/store/searchHistory';
import type { Card, SearchFilter, SearchRow, Track } from '@/lib/types';

type BrowseItem = Card & { kind: 'artist' | 'album' | 'playlist' };

const FILTERS: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'saavn', label: 'JioSaavn' },
  { id: 'songs', label: 'Songs' },
  { id: 'videos', label: 'Videos' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
];

const SUGGEST_DEBOUNCE_MS = 180;
const TYPEAHEAD_DEBOUNCE_MS = 350;

const isFilter = (value: unknown): value is SearchFilter => FILTERS.some((f) => f.id === value);

const rowKey = (row: SearchRow) => (row.kind === 'browse' ? `b:${row.item.id}` : `v:${row.track.id}`);

/* ---------------------------------------------------------------- */
/* Rows                                                              */
/* ---------------------------------------------------------------- */

const rowBase =
  'group relative flex w-full items-center gap-3.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-white/[0.07] focus-visible:bg-white/[0.07]';

function PlayingBars() {
  return (
    <span class="sr-bars" aria-label="Playing">
      <i /><i /><i />
    </span>
  );
}

function VideoThumb(props: { src?: string | null; size: number }) {
  return (
    <div
      class="relative flex-none overflow-hidden rounded-[6px] bg-white/[0.08]"
      style={{ width: `${Math.round(props.size * 1.78)}px`, height: `${props.size}px` }}
    >
      <Show when={props.src}>
        <img src={props.src!} alt="" loading="lazy" decoding="async" class="size-full object-cover" />
      </Show>
    </div>
  );
}

function SongRow(props: { track: Track; onPlay: () => void; active?: boolean }) {
  const current = () => playerStore.current?.id === props.track.id;
  const artists = () => (props.track.artists?.length ? props.track.artists.join(', ') : props.track.channel || '');
  const meta = () => [artists(), formatDuration(props.track.duration)].filter(Boolean).join(' · ');
  return (
    <div
      data-suggest-active={props.active ? 'true' : undefined}
      class={`${rowBase} ${
        current()
          ? 'bg-[color-mix(in_srgb,var(--keyColor)_20%,#ffffff0d)] shadow-[inset_0_0_0_0.5px_var(--cardStroke)]'
          : props.active
            ? 'bg-white/[0.12] shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.22)]'
            : ''
      }`}
    >
      <button class="flex min-w-0 flex-1 items-center gap-3.5 text-left outline-none" onClick={props.onPlay} aria-label={`Play ${props.track.title}`}>
        <div class="relative flex-none">
          <Show
            when={props.track.isVideo}
            fallback={
              <div class="w-12">
                <Artwork src={props.track.thumb} track={props.track} displayWidth={48} radius="6px" />
              </div>
            }
          >
            <VideoThumb src={props.track.thumb} size={48} />
          </Show>
          <Show when={current()}>
            <div class="absolute inset-0 grid place-items-center rounded-[6px] bg-black/45">
              <PlayingBars />
            </div>
          </Show>
        </div>
        <div class="flex min-w-0 flex-1 flex-col">
          <span class="inline-flex min-w-0 max-w-full items-center gap-1">
            <span class={`min-w-0 truncate type-body ${current() ? 'text-primary font-semibold' : ''}`}>{props.track.title}</span>
            <Show when={props.track.explicit}>
              <ExplicitBadge size={12} />
            </Show>
          </span>
          <span class="truncate type-callout text-secondary">{meta()}</span>
        </div>
      </button>
      <TrackMenu
        track={props.track}
        class="grid size-9 flex-none place-items-center rounded-full text-secondary opacity-0 transition-[transform,opacity,background-color,color] duration-150 hover:bg-white/[0.12] hover:text-primary active:scale-[0.94] group-hover:opacity-100 focus-visible:opacity-100 data-[open]:opacity-100 max-sm:opacity-100"
      />
    </div>
  );
}

function BrowseRow(props: { item: BrowseItem; onOpen?: () => void; active?: boolean }) {
  const href = () => hrefFor(props.item.kind, props.item.id) || '/';
  const label = () => ({ artist: 'Artist', album: 'Album', playlist: 'Playlist' })[props.item.kind];
  const subtitle = () => {
    const sub = (props.item.subtitle || '').trim();
    // The byline already starts with the kind ("Album • Artist • 2021"): don't say it twice.
    const lower = sub.toLowerCase();
    return lower.startsWith(label().toLowerCase()) ? sub : [label(), sub].filter(Boolean).join(' · ');
  };
  return (
    <PrefetchLink
      to={href()}
      hint={{ title: props.item.title, thumb: props.item.thumb, subtitle: subtitle() }}
      data-suggest-active={props.active ? 'true' : undefined}
      class={`${rowBase} ${props.active ? 'bg-white/[0.12] shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.22)]' : ''}`}
      onClick={() => props.onOpen?.()}
    >
      <div class="w-12 flex-none">
        <Artwork src={props.item.thumb} displayWidth={48} radius={props.item.kind === 'artist' ? '50%' : '6px'} />
      </div>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate type-body">{props.item.title}</span>
        <span class="truncate type-callout text-secondary">{subtitle()}</span>
      </div>
    </PrefetchLink>
  );
}

const SectionTitle = (props: { children: JSX.Element }) => (
  <h2 class="mx-2 mb-1 mt-5 type-title-3-emphasized">{props.children}</h2>
);

/* ---------------------------------------------------------------- */
/* Top result                                                        */
/* ---------------------------------------------------------------- */

function TopBrowseCard(props: { item: BrowseItem; onOpen: () => void }) {
  const href = () => hrefFor(props.item.kind, props.item.id) || '/';
  const label = () => ({ artist: 'Artist', album: 'Album', playlist: 'Playlist' })[props.item.kind];
  const subtitle = () => {
    const sub = (props.item.subtitle || '').trim();
    const lower = sub.toLowerCase();
    return lower.startsWith(label().toLowerCase()) ? sub : [label(), sub].filter(Boolean).join(' · ');
  };
  return (
    <PrefetchLink
      to={href()}
      hint={{ title: props.item.title, thumb: props.item.thumb, subtitle: subtitle() }}
      onClick={props.onOpen}
      data-search-drop
      style={{ '--i': 0 }}
      class="mt-1 flex flex-col justify-between rounded-[18px] vy-glass-pane p-5 transition-colors duration-150 hover:bg-white/[0.08]"
    >
      <div class="flex items-center gap-4">
        <div class="w-[88px] flex-none">
          <Artwork src={props.item.thumb} displayWidth={96} radius={props.item.kind === 'artist' ? '50%' : '8px'} />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <span class="line-clamp-2 type-title-2-emphasized text-primary">{props.item.title}</span>
          <span class="truncate type-callout text-secondary">{subtitle()}</span>
        </div>
      </div>
      <div class="mt-5 flex">
        <span class="inline-flex h-10 items-center justify-center rounded-pill vy-chip-glass px-5 type-body-emphasized text-white">
          Open {label()}
        </span>
      </div>
    </PrefetchLink>
  );
}

function TopResultCard(props: { track: Track; onPlay: () => void }) {
  const isCurrent = () => playerStore.current?.id === props.track.id;
  const artists = () => (props.track.artists || []).join(', ');
  return (
    <div
      data-search-drop
      style={{ '--i': 0 }}
      class={`mt-1 rounded-[18px] vy-glass-pane p-5 transition-colors duration-150 ${
        isCurrent() ? 'ring-1 ring-white/30 bg-white/[0.12]' : 'hover:bg-white/[0.06]'
      }`}
    >
      <div class="flex items-center gap-4">
        <div class="w-[88px] flex-none">
          <Artwork src={props.track.thumb} track={props.track} displayWidth={96} radius="8px" />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <span class={`line-clamp-2 type-title-2-emphasized ${isCurrent() ? 'text-primary' : ''}`}>{props.track.title}</span>
          <span class="truncate type-callout text-secondary">
            {['Song', artists()].filter(Boolean).join(' · ')}
          </span>
        </div>
      </div>
      <div class="mt-5 grid grid-cols-2 gap-2.5">
        <button
          class="inline-flex h-10 items-center justify-center gap-2 rounded-pill bg-white text-black type-body-emphasized shadow-md transition-colors hover:bg-white/90"
          onClick={props.onPlay}
        >
          <Icon of={Play} size={16} fill="currentColor" /> Play
        </button>
        <button
          class="inline-flex h-10 items-center justify-center gap-2 rounded-pill vy-chip-glass type-body-emphasized text-primary transition-colors hover:bg-white/[0.16]"
          onClick={() => playerStore.enqueue(props.track)}
        >
          <Icon of={ListEnd} size={16} /> Add to Queue
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Recent searches                                                   */
/* ---------------------------------------------------------------- */

function HistoryRow(props: { entry: HistoryEntry; onQuery: (q: string) => void; onTrack: (t: Track) => void }) {
  const e = () => props.entry;
  const open = () => {
    if (e().kind === 'query') return props.onQuery(e().title);
    if (e().kind === 'song' && e().track) return props.onTrack(e().track!);
  };
  const href = () => (e().kind === 'artist' || e().kind === 'album' || e().kind === 'playlist' ? hrefFor(e().kind as 'artist', e().id || '') : null);
  const inner = (
    <>
      <div class="grid size-12 flex-none place-items-center overflow-hidden" style={{ 'border-radius': e().kind === 'artist' ? '50%' : '6px' }}>
        <Show
          when={e().kind !== 'query'}
          fallback={
            <svg viewBox="0 0 24 24" class="size-6 text-secondary" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg>
          }
        >
          <Artwork src={e().thumb} displayWidth={48} radius={e().kind === 'artist' ? '50%' : '6px'} />
        </Show>
      </div>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate type-body">{e().title}</span>
        <Show when={e().subtitle}>
          <span class="truncate type-callout text-secondary">{e().subtitle}</span>
        </Show>
      </div>
    </>
  );
  return (
    <div class={rowBase}>
      <Show
        when={href()}
        fallback={<button class="flex min-w-0 flex-1 items-center gap-3.5 text-left outline-none" onClick={open}>{inner}</button>}
      >
        <PrefetchLink
          to={href()!}
          hint={{ title: e().title, thumb: e().thumb, subtitle: e().subtitle }}
          class="flex min-w-0 flex-1 items-center gap-3.5 outline-none"
        >
          {inner}
        </PrefetchLink>
      </Show>
      <button
        class="grid size-9 flex-none place-items-center rounded-full text-secondary hover:text-primary"
        aria-label={`Remove ${e().title} from recent searches`}
        onClick={() => searchHistory.remove(e().key)}
      >
        <Icon of={X} size={16} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Page                                                              */
/* ---------------------------------------------------------------- */

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();

  const submitted = () => (typeof params.q === 'string' ? params.q.trim() : '');
  const filter = (): SearchFilter => (isFilter(params.filter) ? params.filter : 'all');

  const [draft, setDraft] = createSignal(submitted());
  const [focused, setFocused] = createSignal(false);
  // Link-ins (/search?q=…) and back/forward move the URL: the field follows.
  createEffect(on(submitted, (q) => setDraft((d) => (d.trim() === q ? d : q)), { defer: true }));

  const hasResults = () => !!submitted();
  const suggestOpen = () => focused() && !!draft().trim() && draft().trim() !== submitted();

  const leave = () => {
    if (window.history.length > 1) nav(-1);
    else nav('/');
  };
  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="menu"], .command-palette')) return;
      if (suggestOpen()) {
        setFocused(false);
        return;
      }
      leave();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  const submit = (text: string) => {
    const q = text.trim();
    if (!q) return;
    suggestGen++;
    batch(() => {
      setFocused(false);
      setSuggestions([]);
      setTypeahead([]);
      setActiveIndex(-1);
      setDraft(q);
    });
    searchHistory.addQuery(q);
    setParams({ q, filter: filter() === 'all' ? undefined : filter() }, { replace: true });
  };

  /* ---- suggestions + typeahead while typing (stale-safe, separate debounces) ---- */
  const [suggestions, setSuggestions] = createSignal<string[]>([]);
  const [typeahead, setTypeahead] = createSignal<SearchRow[]>([]);
  let suggestGen = 0;

  const handleDraftInput = (next: string) => {
    suggestGen++;
    batch(() => {
      setActiveIndex(-1);
      setSuggestions([]);
      setTypeahead([]);
      setDraft(next);
      setFocused(true);
    });
  };

  createEffect(() => {
    const text = draft().trim();
    if (!suggestOpen()) {
      if (!text || text === submitted()) {
        batch(() => {
          setSuggestions([]);
          setTypeahead([]);
        });
      }
      return;
    }
    const gen = ++suggestGen;
    const suggestCtrl = new AbortController();
    const typeaheadCtrl = new AbortController();
    const suggestTimer = window.setTimeout(() => {
      api.suggest(text, suggestCtrl.signal)
        .then((r) => {
          if (suggestGen === gen) setSuggestions(r.items || []);
        })
        .catch(() => {
          if (suggestGen === gen) setSuggestions([]);
        });
    }, SUGGEST_DEBOUNCE_MS);
    const typeaheadTimer = window.setTimeout(() => {
      api.typeahead(text, typeaheadCtrl.signal)
        .then((r) => {
          if (suggestGen === gen) setTypeahead(r.rows || []);
        })
        .catch(() => {
          if (suggestGen === gen) setTypeahead([]);
        });
    }, TYPEAHEAD_DEBOUNCE_MS);
    onCleanup(() => {
      window.clearTimeout(suggestTimer);
      window.clearTimeout(typeaheadTimer);
      suggestCtrl.abort();
      typeaheadCtrl.abort();
    });
  });

  const shownSuggestions = createMemo(() => {
    const seen = new Set<string>([draft().trim().toLowerCase()]);
    const out: string[] = [];
    for (const raw of suggestions()) {
      const text = raw.trim();
      const key = text.toLowerCase();
      if (!text || seen.has(key)) continue;
      seen.add(key);
      out.push(text);
      if (out.length >= 6) break;
    }
    return out;
  });
  const typeaheadRows = createMemo(() => typeahead().slice(0, 8));

  const [activeIndex, setActiveIndex] = createSignal(-1);
  let typedDraft = '';
  const suggestTotal = () => (suggestOpen() ? shownSuggestions().length + typeaheadRows().length : 0);
  createEffect(() => {
    const total = suggestTotal();
    setActiveIndex((prev) => (prev >= total ? -1 : prev));
  });
  const scrollActiveIntoView = () => {
    requestAnimationFrame(() => {
      document.querySelector('[data-suggest-active="true"]')?.scrollIntoView({ block: 'nearest' });
    });
  };
  const labelForIndex = (idx: number): string => {
    if (idx < 0) return typedDraft;
    const s = shownSuggestions();
    if (idx < s.length) return s[idx] ?? '';
    const row = typeaheadRows()[idx - s.length];
    if (!row) return typedDraft;
    return row.kind === 'browse' ? (row.item as BrowseItem).title : row.track.title;
  };
  const applyPreviewInput = (idx: number, input?: HTMLInputElement | null) => {
    const next = labelForIndex(idx);
    if (input) input.value = next;
  };
  const onSearchKeyDown = (event: KeyboardEvent) => {
    if (!suggestOpen()) return;
    const total = suggestTotal();
    if (!total) return;
    const input = event.currentTarget as HTMLInputElement;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (activeIndex() === -1) typedDraft = draft();
      const nextIdx = activeIndex() < 0 ? 0 : (activeIndex() + 1) % total;
      setActiveIndex(nextIdx);
      applyPreviewInput(nextIdx, input);
      scrollActiveIntoView();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (activeIndex() === -1) typedDraft = draft();
      const cur = activeIndex();
      const nextIdx = cur <= 0 ? (cur === 0 ? -1 : total - 1) : cur - 1;
      setActiveIndex(nextIdx);
      applyPreviewInput(nextIdx, input);
      scrollActiveIntoView();
    } else if (event.key === 'Enter') {
      const idx = activeIndex();
      if (idx < 0 || idx >= total) return;
      event.preventDefault();
      const s = shownSuggestions();
      if (idx < s.length) {
        submit(s[idx]!);
        input.blur();
        return;
      }
      const row = typeaheadRows()[idx - s.length];
      if (!row) return;
      setFocused(false);
      if (row.kind === 'browse') {
        const item = row.item as BrowseItem;
        remember(item);
        nav(hrefFor(item.kind, item.id) || '/');
      } else {
        playFrom(row.track);
      }
    }
  };

  /* ---- results: the first page, then continuation pages ---- */
  const first = useQuery(() => ({
    queryKey: ['search-page', filter(), submitted()] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.searchPage(submitted(), filter(), signal),
    enabled: hasResults(),
    retry: 1,
    retryDelay: 700,
    staleTime: (q: { state: { error: unknown } }) => (q.state.error ? 10_000 : 5 * 60_000),
  }));

  const [extra, setExtra] = createSignal<SearchRow[]>([]);
  const [token, setToken] = createSignal<string | null>(null);
  const [loadingMore, setLoadingMore] = createSignal(false);
  createEffect(() => {
    const data = first.data;
    batch(() => {
      setExtra([]);
      setToken(data?.continuation ?? null);
      setLoadingMore(false);
    });
  });

  const rows = createMemo(() => {
    const seen = new Set<string>();
    const out: SearchRow[] = [];
    for (const row of [...(first.data?.rows || []), ...extra()]) {
      const key = rowKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
    return out;
  });

  const loadMore = async () => {
    const t = token();
    if (!t || loadingMore()) return;
    setLoadingMore(true);
    try {
      const page = await api.searchMore(t, filter());
      batch(() => {
        setExtra((prev) => [...prev, ...page.rows]);
        setToken(page.continuation);
      });
    } catch {
      setToken(null); // a failed page ends the list quietly rather than looping
    } finally {
      setLoadingMore(false);
    }
  };

  const [sentinelEl, setSentinelEl] = createSignal<HTMLDivElement | null>(null);
  createEffect(() => {
    const el = sentinelEl();
    if (!el || !hasResults()) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { root: el.closest('[data-search-scroll]'), rootMargin: '0px 0px 700px 0px' },
    );
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  // A short first page can leave the sentinel in view with nothing to scroll: keep filling.
  createEffect(() => {
    rows();
    const el = sentinelEl();
    if (token() && el && !loadingMore()) {
      requestAnimationFrame(() => {
        const box = el?.closest('[data-search-scroll]') as HTMLElement | null;
        if (box && el && el.getBoundingClientRect().top < box.getBoundingClientRect().bottom + 700) void loadMore();
      });
    }
  });

  /* ---- grouped for the All page ---- */
  const topRow = () => rows().find((r) => r.kind === 'top') ?? rows()[0] ?? null;
  const topTrack = () => {
    const r = topRow();
    return r && r.kind !== 'browse' ? r.track : null;
  };
  const topBrowse = () => {
    const r = topRow();
    return r?.kind === 'browse' ? (r.item as BrowseItem) : null;
  };
  const songs = () => {
    const top = topTrack()?.id;
    return rows().flatMap((r) => (r.kind === 'track' && r.track.id !== top ? [r.track] : []));
  };
  const browse = (kind: BrowseItem['kind']) => {
    const topId = topBrowse()?.id;
    return rows().flatMap((r) => (r.kind === 'browse' && r.item.kind === kind && r.item.id !== topId ? [r.item] : []));
  };

  const pageTintArt = createMemo(() => {
    // Only tint from the active playing track or a completed submitted search — never flash on live typing.
    if (hasResults()) {
      const firstRow = rows()[0];
      if (firstRow) {
        return firstRow.kind === 'browse' ? firstRow.item.thumb ?? null : firstRow.track.thumb ?? null;
      }
    }
    return playerStore.current?.thumb ?? pageArtStore.fallbackUrl ?? null;
  });
  usePageTint(useArtworkColor(pageTintArt), pageTintArt);

  const playFrom = (track: Track) => {
    searchHistory.addTrack(track);
    // Play selected track with search context and enable autoplay radio with similar music (YT-style)
    // rather than queuing the entire search results list (which has other covers/remixes of the same song).
    playerStore.setAutoDj(true);
    playTrack(track, { type: 'search', title: submitted() ? `"${submitted()}"` : track.title });
    playerStore.radioTopUp();
  };
  const remember = (item: BrowseItem) => searchHistory.addBrowse(item as Parameters<typeof searchHistory.addBrowse>[0]);

  const pickFilter = (next: SearchFilter) =>
    setParams({ q: submitted(), filter: next === 'all' ? undefined : next }, { replace: true });

  const Results = () => (
    <>
      <div class="sticky top-0 z-10 -mx-(--body-gutter) flex gap-2 overflow-x-auto px-(--body-gutter) py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Search filters">
        <For each={FILTERS}>
          {(f) => (
            <button
              role="tab"
              aria-selected={filter() === f.id}
              class={`h-8 flex-none rounded-pill px-4 type-callout-emphasized transition-colors ${
                filter() === f.id
                  ? 'bg-white text-black font-semibold shadow-md'
                  : 'vy-chip-glass text-white/90 hover:bg-white/[0.16]'
              }`}
              onClick={() => pickFilter(f.id)}
            >
              {f.label}
            </button>
          )}
        </For>
      </div>

      <Show when={!first.isError} fallback={
        <div data-search-drop class="mx-2 mt-10 rounded-[18px] vy-glass-pane p-6 text-center">
          <p class="type-title-3">Search is unavailable right now</p>
          <p class="mt-1 type-callout text-secondary">Check your connection and try again.</p>
          <button class="mt-4 inline-flex h-9 items-center rounded-pill bg-white text-black px-5 type-body-emphasized" onClick={() => void first.refetch()}>Try Again</button>
        </div>
      }>
        <Show when={!first.isPending || rows().length > 0}>
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={!first.isPending}>
                <div data-search-drop class="mx-2 mt-10 rounded-[18px] vy-glass-pane p-6 text-center">
                  <p class="type-title-3">No results</p>
                  <p class="mt-1 type-callout text-secondary">Try a different spelling, or another filter.</p>
                </div>
              </Show>
            }
          >
            <Show
              when={filter() === 'all'}
              fallback={
                <div data-search-drop class="mt-2 rounded-[18px] vy-glass-pane p-2 grid grid-cols-1 lg:grid-cols-2 gap-1">
                  <For each={rows()}>
                    {(row) =>
                      row.kind === 'browse' ? (
                        <BrowseRow item={row.item as BrowseItem} onOpen={() => remember(row.item as BrowseItem)} />
                      ) : (
                        <SongRow track={row.track} onPlay={() => playFrom(row.track)} />
                      )
                    }
                  </For>
                </div>
              }
            >
              <div class={`grid grid-cols-1 gap-6 items-start ${(topTrack() || topBrowse()) && songs().length ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]' : ''}`}>
                <Show when={topTrack() || topBrowse()}>
                  <div class="min-w-0">
                    <SectionTitle>Top result</SectionTitle>
                    <Show when={topTrack()} fallback={
                      <Show when={topBrowse()}>
                        {(item) => <TopBrowseCard item={item()} onOpen={() => remember(item())} />}
                      </Show>
                    }>
                      {(track) => <TopResultCard track={track()} onPlay={() => playFrom(track())} />}
                    </Show>
                  </div>
                </Show>
                <Show when={songs().length}>
                  <div class="min-w-0">
                    <SectionTitle>Songs</SectionTitle>
                    <div
                      data-search-drop
                      style={{ '--i': 1 }}
                      class={`mt-1 rounded-[18px] vy-glass-pane p-1.5 ${!(topTrack() || topBrowse()) ? 'grid grid-cols-1 lg:grid-cols-2 gap-1' : ''}`}
                    >
                      <For each={songs()}>{(t) => <SongRow track={t} onPlay={() => playFrom(t)} />}</For>
                    </div>
                  </div>
                </Show>
              </div>
              <For each={[['artist', 'Artists'], ['album', 'Albums'], ['playlist', 'Playlists']] as const}>
                {([kind, title], groupIdx) => (
                  <Show when={browse(kind).length}>
                    <SectionTitle>{title}</SectionTitle>
                    <div data-search-drop style={{ '--i': groupIdx() + 2 }} class="mt-1 rounded-[18px] vy-glass-pane p-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-1">
                      <For each={browse(kind)}>{(item) => <BrowseRow item={item} onOpen={() => remember(item)} />}</For>
                    </div>
                  </Show>
                )}
              </For>
            </Show>
            <div ref={setSentinelEl} class="h-px" aria-hidden="true" />
          </Show>
        </Show>
      </Show>
    </>
  );

  /* Exact Liquid Glass suggestions dropdown ported from vyune-—-feel-every-frequency */
  const SuggestDropdown = () => (
    <Show when={suggestOpen() && suggestTotal() > 0}>
      <div
        role="listbox"
        aria-label="Search suggestions"
        class="suggestions"
        onMouseDown={(e) => {
          // Keep focus long enough for click handlers on rows and nested album links to fire.
          e.preventDefault();
        }}
      >
        <For each={shownSuggestions()}>
          {(text, index) => {
            const active = () => activeIndex() === index();
            return (
              <div
                role="option"
                aria-selected={active()}
                data-suggest-active={active() ? 'true' : undefined}
                class="suggestion-row suggestion-query"
                onMouseEnter={() => setActiveIndex(index())}
                onClick={() => submit(text)}
              >
                <span class="suggestion-lens" aria-hidden="true">
                  <svg viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
                </span>
                <span class="suggestion-copy">
                  <span class="suggestion-title">
                    <strong>{text}</strong>
                  </span>
                </span>
              </div>
            );
          }}
        </For>
        <For each={typeaheadRows()}>
          {(row, index) => {
            const idx = () => shownSuggestions().length + index();
            const active = () => activeIndex() === idx();
            const isBrowse = row.kind === 'browse';
            const browseItem = isBrowse ? (row.item as BrowseItem) : null;
            const track = !isBrowse ? row.track : null;
            const isArtist = browseItem?.kind === 'artist';
            const title = browseItem ? browseItem.title : track!.title;
            const thumb = browseItem ? browseItem.thumb : track!.thumb;
            const albumTitle = track?.album || '';
            const albumLink = track?.albumId ? albumHref(track.albumId) : null;
            const artists = track?.artists?.length ? track.artists.join(', ') : track?.channel || '';
            return (
              <div
                role="option"
                aria-selected={active()}
                data-suggest-active={active() ? 'true' : undefined}
                class="suggestion-row"
                onMouseEnter={() => setActiveIndex(idx())}
                onPointerDown={() => {
                  if (track) playerStore.prefetch(track);
                }}
                onClick={() => {
                  setFocused(false);
                  setActiveIndex(-1);
                  if (browseItem) {
                    remember(browseItem);
                    nav(hrefFor(browseItem.kind, browseItem.id) || '/');
                  } else if (track) {
                    playFrom(track);
                  }
                }}
              >
                <span class="suggestion-art" data-round={isArtist ? 'true' : undefined}>
                  <Artwork src={thumb} track={track ?? undefined} displayWidth={48} radius={isArtist ? '50%' : '6px'} />
                </span>
                <span class="suggestion-copy">
                  <span class="suggestion-title">
                    <strong>{title}</strong>
                    <Show when={track?.explicit}>
                      <ExplicitBadge size={12} />
                    </Show>
                  </span>
                  <span class="suggestion-sub">
                    <Show
                      when={browseItem}
                      fallback={
                        <>
                          <span>{artists}</span>
                          <Show when={albumLink && albumTitle}>
                            <span aria-hidden="true"> · </span>
                            <a
                              class="artist-link"
                              href={albumLink!}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                                event.preventDefault();
                                setFocused(false);
                                setActiveIndex(-1);
                                nav(albumLink!);
                              }}
                            >
                              {albumTitle}
                            </a>
                          </Show>
                        </>
                      }
                    >
                      {(item) => (item().kind === 'artist' ? 'Artist' : item().subtitle || item().kind)}
                    </Show>
                  </span>
                </span>
                <small class="suggestion-kind">{browseItem ? browseItem.kind : 'song'}</small>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );

  const Recents = () => (
    <Show
      when={searchHistory.entries().length}
      fallback={
        <Show when={!suggestOpen()}>
          <div data-search-drop class="mx-auto mt-16 max-w-lg rounded-[20px] vy-glass-pane px-6 py-8 text-center select-none">
            <p class="type-title-2-emphasized text-white tracking-tight font-bold">Search</p>
            <p class="mt-1.5 type-callout text-white/60">Find songs, artists, albums and playlists.</p>
          </div>
        </Show>
      }
    >
      <div class="mx-2 mb-1 mt-4 flex items-center justify-between">
        <h2 class="type-title-2-emphasized">Recent searches</h2>
        <button class="type-callout-emphasized text-key hover:underline" onClick={() => searchHistory.clear()}>Clear</button>
      </div>
      <div data-search-drop class="mt-2 rounded-[18px] vy-glass-pane p-2 grid grid-cols-1 md:grid-cols-2 gap-1">
        <For each={searchHistory.entries()}>
          {(entry) => (
            <HistoryRow
              entry={entry}
              onQuery={(q) => submit(q)}
              onTrack={(t) => {
                searchHistory.addTrack(t);
                playTrack(t);
              }}
            />
          )}
        </For>
      </div>
    </Show>
  );

  // Normal page inside mc-col-page: stretched desktop VyuneHD liquid-glass layout.
  return (
    <div class="relative z-[1] flex flex-col pt-3 pb-10">
      <div class="sticky top-0 z-30 mx-auto flex h-[68px] w-full max-w-[1280px] flex-none items-center justify-center gap-3 px-(--body-gutter)">
        <SearchBar
          value={draft()}
          autofocus={!submitted()}
          onFocusChange={setFocused}
          onInput={handleDraftInput}
          onSubmit={submit}
          onKeyDown={onSearchKeyDown}
          onClear={() => {
            setDraft('');
            setParams({ q: undefined, filter: undefined }, { replace: true });
          }}
          dropdown={<SuggestDropdown />}
        />
      </div>
      <div class="mx-auto w-full max-w-[1280px] px-(--body-gutter) pt-1" data-search-scroll>
        <Show when={hasResults()} fallback={<Recents />}>
          <Results />
        </Show>
      </div>
    </div>
  );
}
