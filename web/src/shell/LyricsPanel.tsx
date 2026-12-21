/* LyricsPanel.tsx — the side panel's (and full-screen player's) lyrics.
 *
 * Our server's engine decides the lyrics (10 providers, identity-matched,
 * word-sync > line-sync, never unsynced). The rendering is the am-lyrics
 * web component (AmLyricsView.tsx).
 * The clock is the steered LyricClock: readings dated by sample time, jumps
 * announced, nothing but an announced jump moves words backwards.
 */

import { ensureIndicFonts } from '@/lib/fonts';
import { LyricClock } from '@/lib/clock';
import { Check, ChevronDown, ChevronUp, Languages, RotateCw, Type } from 'lucide-solid';
import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { Icon } from '@/components/icons/Icon';
import { Menu, MenuHeader, MenuItem, MenuSeparator } from '@/components/Menu';
import { api } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import type { LyricsLine, LyricsResult } from '@/lib/types';
import { audio, playerStore } from '@/store/player';
import { lyricsOffsetKey, lyricsStore, type LyricsPick } from '@/store/lyrics';
// am-lyrics is loaded on first use: it stays out of the initial bundle.
const AmLyricsView = lazy(() => import('./AmLyricsView').then((m) => ({ default: m.AmLyricsView })));

/** The stable "nothing picked" answer. A fresh object every render would
 *  re-render the panel for ever. */
const NO_PICK: LyricsPick = { source: null, retry: 0, forceRefresh: false, upgradeAttempt: 0 };

function LoadingDots(props: { small?: boolean }) {
  return (
    <span class={`lyric-loading-dots${props.small ? ' lyric-loading-dots-small' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/**
 * The lyric typeface (Inter Variable, @font-face in index.css), then the Indic faces.
 *
 * The faces that follow it are the ones that carry the scripts the phone's
 * face does not: Inter is cut to Latin by its unicode-range, so Devanagari,
 * Arabic and Thai fall through to the next family in the list. Keep platform Indic fonts before the generic fallback,
 * so a missing bundled family does not split lyrics into inconsistent faces.
 */
const LYRIC_FONT =
  "'MC SF Pro Display', 'SF Pro Rounded', 'SF Pro Display', -apple-system, BlinkMacSystemFont, 'Inter Variable', 'Inter', system-ui, sans-serif";

let lyricFont: Promise<void> | null = null;
let lyricFontLoaded = false;

/**
 * Both weights, fetched once. The renderer measures its lines for the scroll
 * and the paint, so it's only built once the face is in; a slow network gives
 * up after 1.5 s and lets the fallback show.
 */
function loadLyricFont(): Promise<void> {
  ensureIndicFonts();
  lyricFont ??= Promise.race([
    Promise.all([document.fonts.load(`700 28px ${LYRIC_FONT}`), document.fonts.load(`400 28px ${LYRIC_FONT}`)]),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ])
    .catch(() => undefined)
    .then(() => {
      lyricFontLoaded = true;
    });
  return lyricFont;
}

/** Whether the lyric face is ready. Returns the accessor — call it. */
function useLyricFont(): () => boolean {
  const [ready, setReady] = createSignal(lyricFontLoaded);
  createEffect(() => {
    if (!ready()) void loadLyricFont().then(() => setReady(true));
  });
  return ready;
}



const ALL_KNOWN_PROVIDERS = [
  'LyricsPlus',
  'LRC.RED',
  'Lrcmux',
  'Lastwave',
  'BetterLyrics',
  'Unison',
  'BiniLyrics',
  'PaxSenix',
  'LrcApi',
  'LRCLIB',
  'BetterLyrics (QQ)',
  'YouTube Music',
  'NetEase',
  'KuGou',
  'AMLL',
];

/** Which sheet is showing, and the alternates the engine found for it. */
function ProviderPicker(props: {
  result: LyricsResult | null;
  picked: string | null;
  onPick: (source: string | null) => void;
  onFindBest: () => void;
  loading: boolean;
  full: boolean;
  inline?: boolean;
  placement?: 'above-start' | 'above-end' | 'below-start' | 'below-end';
  triggerClass?: string;
  romanization: boolean;
  translation: boolean;
  onRomanization: () => void;
  onTranslation: () => void;
}) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const label = createMemo(() => {
    const picked = props.picked;
    if (picked) {
      return picked;
    }
    return props.result?.primary?.source ?? 'Lyrics';
  });
  // Who is serving these words: the provider the listener chose, or the one
  // the engine settled on. It is ticked in the header as soon as it is known,
  // so the answer is readable without opening the menu.
  const serving = createMemo(() => props.picked || props.result?.primary?.source || null);
  const alternates = createMemo(() => props.result?.alternates ?? []);
  const close = () => setAnchor(null);

  const trigger = (
    <>
      <button
        type="button"
        class={
          props.triggerClass ||
          'vy-chip-glass inline-flex min-w-0 items-center gap-1.5 rounded-[12px] px-3 py-1.5 type-callout-emphasized text-white/95 hover:text-white hover:bg-white/[0.16] transition-colors duration-200'
        }
        data-glint={props.inline ? '' : undefined}
        aria-haspopup="menu"
        aria-label="Lyrics provider"
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        {serving() && <Icon of={Check} size={14} class="flex-none text-white" />}
        <span class="max-w-32 truncate">{label()}</span>
        {lyricsStore.syncOffsetMs !== 0 && (
          <span class="font-mono text-[10px] text-amber-300 font-bold px-1.5 py-0.5 rounded bg-amber-400/20 border border-amber-400/30">
            {lyricsStore.syncOffsetMs > 0 ? `+${(lyricsStore.syncOffsetMs / 1000).toFixed(2)}s` : `${(lyricsStore.syncOffsetMs / 1000).toFixed(2)}s`}
          </span>
        )}
        {props.loading ? (
          <LoadingDots small />
        ) : props.placement?.startsWith('above') ? (
          <Icon of={ChevronUp} size={14} />
        ) : (
          <Icon of={ChevronDown} size={14} />
        )}
      </button>
      {anchor() && (
        <Menu
          anchor={anchor()!}
          placement={props.placement ?? 'below-end'}
          onClose={close}
          label="Lyrics provider"
          class="max-w-[calc(100vw-24px)] overflow-x-hidden"
        >
          <MenuItem checked={!props.picked} onSelect={() => props.onPick(null)}>
            Best available
          </MenuItem>
          <MenuItem onSelect={() => props.onFindBest()}>
            Find best lyrics again
          </MenuItem>
          <MenuSeparator />
          <MenuHeader>Providers with this song</MenuHeader>
          {/* Only providers that actually answered are listed, so every row opens real lyrics. */}
          {[
            ...(props.result?.primary ? [{ source: props.result.primary.source, tier: props.result.primary.estimated ? 'estimated' : props.result.primary.isWordSynced ? 'word' : 'line' }] : []),
            ...alternates(),
          ].map((entry) => (
            <MenuItem
              checked={props.picked ? props.picked.toLowerCase() === entry.source.toLowerCase() : props.result?.primary?.source === entry.source}
              trailing={<span class="type-caption-2">{TIER_LABEL[entry.tier] ?? entry.tier}</span>}
              onSelect={() => props.onPick(entry.source)}
            >
              {entry.source}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuHeader>Switch to provider</MenuHeader>
          {ALL_KNOWN_PROVIDERS.filter((p) => {
            const currentSource = props.result?.primary?.source?.toLowerCase() || '';
            const alts = alternates().map((a) => a.source.toLowerCase());
            return !currentSource.includes(p.toLowerCase()) && !alts.some((a) => a.includes(p.toLowerCase()));
          }).map((p) => (
            <MenuItem
              checked={props.picked?.toLowerCase() === p.toLowerCase()}
              onSelect={() => props.onPick(p)}
            >
              {p}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuHeader>Lyrics Timing Offset</MenuHeader>
          <div class="flex w-full min-w-[236px] max-w-[258px] flex-col gap-3 overflow-hidden px-3 py-2.5 [font-family:var(--font-display)]">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-baseline gap-1.5">
                <span class="text-[14px] font-semibold tracking-tight tabular-nums text-white">
                  {lyricsStore.syncOffsetMs > 0 ? `+${(lyricsStore.syncOffsetMs / 1000).toFixed(2)}s` : `${(lyricsStore.syncOffsetMs / 1000).toFixed(2)}s`}
                </span>
                <span class="text-[11px] font-medium tabular-nums text-white/45">
                  {lyricsStore.syncOffsetMs > 0 ? `+${lyricsStore.syncOffsetMs}ms` : `${lyricsStore.syncOffsetMs}ms`}
                </span>
              </div>
              <button
                type="button"
                class="rounded-full bg-white/[0.08] hover:bg-white/[0.16] px-2.5 py-0.5 text-[11px] font-semibold text-white/80 hover:text-white transition-colors active:scale-95 cursor-pointer border border-white/10"
                onClick={() => lyricsStore.setSyncOffset(0)}
              >
                Reset
              </button>
            </div>
            <div class="flex items-center gap-2">
              <span class="text-[10px] font-medium tabular-nums text-white/45 w-6">-10s</span>
              <input
                type="range"
                min="-10000"
                max="10000"
                step="25"
                value={lyricsStore.syncOffsetMs}
                onInput={(e) => lyricsStore.setSyncOffset(parseInt(e.currentTarget.value, 10))}
                aria-label="Lyrics timing offset"
                class="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/15 outline-none [&::-webkit-slider-thumb]:size-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_1px_4px_rgba(0,0,0,0.6)] [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-125 [&::-moz-range-thumb]:size-2.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white"
              />
              <span class="text-[10px] font-medium tabular-nums text-white/45 w-6 text-right">+10s</span>
            </div>
            <div class="grid grid-cols-6 gap-1 pt-0.5 text-[11px] font-medium tabular-nums">
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.max(-10000, (lyricsStore.syncOffsetMs || 0) - 1000))}
                title="Shift lyrics earlier by 1s"
              >
                -1s
              </button>
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.max(-10000, (lyricsStore.syncOffsetMs || 0) - 500))}
                title="Shift lyrics earlier by 500ms"
              >
                -0.5s
              </button>
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.max(-10000, (lyricsStore.syncOffsetMs || 0) - 100))}
                title="Shift lyrics earlier by 100ms"
              >
                -100
              </button>
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.min(10000, (lyricsStore.syncOffsetMs || 0) + 100))}
                title="Shift lyrics later by 100ms"
              >
                +100
              </button>
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.min(10000, (lyricsStore.syncOffsetMs || 0) + 500))}
                title="Shift lyrics later by 500ms"
              >
                +0.5s
              </button>
              <button
                type="button"
                class="rounded-[6px] bg-white/[0.06] hover:bg-white/[0.14] py-1 text-center text-white/85 hover:text-white border border-white/[0.08] transition-colors active:scale-95"
                onClick={() => lyricsStore.setSyncOffset(Math.min(10000, (lyricsStore.syncOffsetMs || 0) + 1000))}
                title="Shift lyrics later by 1s"
              >
                +1s
              </button>
            </div>
          </div>
        </Menu>
      )}
    </>
  );

  if (props.inline) {
    return trigger;
  }

  return (
    <div
      class={
        props.full
          ? 'pointer-events-auto absolute top-4 left-0 z-20 flex items-center justify-between opacity-100 transition-opacity duration-500 group-data-[idle=true]:pointer-events-none group-data-[idle=true]:opacity-0'
          : 'flex items-center justify-between gap-2 overflow-hidden px-6 pt-4 pb-1'
      }
    >
      <div class="flex min-w-0 items-center gap-1.5">{trigger}</div>
      <Show when={!props.full}>
        <div class="flex items-center gap-1.5">
          <button
            class="grid size-8 place-items-center rounded-[10px] text-primary/80 bg-white/[0.11] backdrop-blur-xl backdrop-saturate-[1.85] border border-white/16 shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_2px_10px_rgba(0,0,0,0.26)] hover:text-white hover:bg-white/[0.20] transition-all duration-200 active:scale-90 aria-pressed:bg-white/[0.26] aria-pressed:border-white/35 aria-pressed:text-white aria-pressed:shadow-[inset_0_1px_0_rgba(255,255,255,0.42),0_4px_12px_rgba(0,0,0,0.3)]"
            aria-label="Toggle romanized lyrics"
            aria-pressed={props.romanization}
            title="Romanization"
            onClick={props.onRomanization}
          >
            <Icon of={Type} size={16} />
          </button>
          <button
            class="grid size-8 place-items-center rounded-[10px] text-primary/80 bg-white/[0.11] backdrop-blur-xl backdrop-saturate-[1.85] border border-white/16 shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_2px_10px_rgba(0,0,0,0.26)] hover:text-white hover:bg-white/[0.20] transition-all duration-200 active:scale-90 aria-pressed:bg-white/[0.26] aria-pressed:border-white/35 aria-pressed:text-white aria-pressed:shadow-[inset_0_1px_0_rgba(255,255,255,0.42),0_4px_12px_rgba(0,0,0,0.3)]"
            aria-label="Toggle lyric translation"
            aria-pressed={props.translation}
            title="Translation"
            onClick={props.onTranslation}
          >
            <Icon of={Languages} size={16} />
          </button>
        </div>
      </Show>
    </div>
  );
}

/** Compact provider & sync-offset trigger placed beside the fullscreen menu button. */
export function LyricsProviderButton(props: { class?: string }) {
  const { query, picked, pick, findBest } = useLyricsResult();
  const result = createMemo<LyricsResult | null>(() =>
    query.data?.status === 'ok' && query.data.primary?.lines?.length ? query.data : null,
  );
  return (
    <ProviderPicker
      result={result()}
      picked={picked()}
      onPick={pick}
      onFindBest={findBest}
      loading={query.isFetching}
      full={true}
      inline={true}
      placement="above-end"
      triggerClass={props.class}
      romanization={lyricsStore.showRomanization}
      translation={lyricsStore.showTranslation}
      onRomanization={() => lyricsStore.setShowRomanization(!lyricsStore.showRomanization)}
      onTranslation={() => lyricsStore.setShowTranslation(!lyricsStore.showTranslation)}
    />
  );
}

const TIER_LABEL: Record<string, string> = { word: 'word-synced', line: 'line-synced', plain: 'plain', estimated: 'estimated timing' };

/**
 * One timed-upgrade watcher per song.
 *
 * The side panel and the player's one-line preview read the same result, so
 * without this both would watch the same song and double the requests.
 */
const upgradeWatchers = new Set<string>();

/** The playing track's lyrics: the engine's best sheet, or the one picked for it. */
export function useLyricsResult() {
  const current = () => playerStore.current;
  const key = () => {
    const track = current();
    return track ? `${track.id}|${track.title}|${(track.artists || []).join(', ')}` : '';
  };
  const requestKey = () => {
    const track = current();
    return track ? `${key()}|${track.duration}|${track.originalVideoSound ? 'cap' : 'std'}` : '';
  };
  // The pick has to be *read from the store*, not read through a getter: a
  // getter returns the same function every time, so the panel never heard
  // about a change and the new provider was never asked for.
  const pick = createMemo(() => {
    const k = key();
    return (k ? lyricsStore.picks[k] : undefined) ?? NO_PICK;
  });
  const only = createMemo(() => pick().source);
  const retry = createMemo(() => pick().retry);
  const forceRefresh = createMemo(() => pick().forceRefresh);
  const upgradeAttempt = createMemo(() => pick().upgradeAttempt);

  const query = useQuery(() => ({
    queryKey: ['lyrics', requestKey(), only(), retry(), upgradeAttempt()],
    enabled: !!current(),
    // A timed sheet is final; a plain one is provisional, so it goes stale
    // quickly and the next look asks the engine for timing again.
    staleTime: (q: any) =>
      q.state.data?.upgrading ? 0 : q.state.data?.status === 'ok' && q.state.data.primary?.isSynced ? Infinity : 15_000,
    gcTime: 30 * 60_000,
    retry: (failureCount: number, failure: Error) =>
      failureCount < 1 && !(failure instanceof Error && failure.message === 'HTTP 404'),
    retryDelay: (attempt: number) => Math.min(600 * 2 ** attempt, 1500),
    // Keep a same-track timed sheet mounted during an upgrade lookup.
    placeholderData: (previous: any, previousQuery: any) =>
      previousQuery?.queryKey[1] === requestKey() ? previous : undefined,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.lyrics(current()!, { source: only() ?? undefined, refresh: forceRefresh() }, signal),
  }));


  // Sync active manual offset to this exact (song, provider) pair; defaults to 0 for any unsaved song/provider.
  createEffect(() => {
    const songKey = key();
    const activeSource =
      (query.data?.status === 'ok' ? query.data.primary?.source : null) ||
      only() ||
      null;
    const nextKey = lyricsOffsetKey(songKey, activeSource);
    lyricsStore.activateOffsetKey(nextKey);
  });

  // The server answers with its first sheet and keeps hunting for word timing behind it
  // (`upgrading: true`). Poll its cache every second until it says the hunt is over; the better sheet
  // is swapped in the moment it lands. A manual pick is the listener's answer and is never polled.
  createEffect(() => {
    const source = only();
    const upgrading = !!query.data?.upgrading;
    const rk = requestKey();
    // Direct MV/Live captions lock immediately onto the selected YouTube caption without polling override.
    if (source || !upgrading || !rk || current()?.originalVideoSound) return;
    if (upgradeWatchers.has(rk)) return;
    upgradeWatchers.add(rk);
    let cancelled = false;
    let timer = 0;
    let tries = 0;
    const tick = async () => {
      if (cancelled) return;
      await query.refetch();
      if (cancelled) return;
      const next = queryClient.getQueryData<LyricsResult | null>(['lyrics', requestKey(), only(), retry(), upgradeAttempt()]);
      if (!next?.upgrading || ++tries >= 16) return;
      timer = window.setTimeout(tick, 900);
    };
    timer = window.setTimeout(tick, 700);
    onCleanup(() => {
      cancelled = true;
      window.clearTimeout(timer);
      upgradeWatchers.delete(rk);
    });
  });

  // A provider picked by hand that has nothing for this song must not wipe the sheet already on
  // screen with a "not available" message: say so once, and go back to the best sheet (already cached).
  createEffect(() => {
    const source = only();
    const data = query.data;
    if (!source || query.isFetching || data?.status !== 'none' || data.reason !== 'source') return;
    const k = key();
    if (!k) return;
    playerStore.showToast?.(`${data.source || source} has no lyrics for this song`);
    lyricsStore.setPick(k, { source: null, forceRefresh: false, upgradeAttempt: 0 });
  });

  return {
    query,
    picked: only,
    pick: (source: string | null) => {
      const k = key();
      if (!k) return;
      // A new provider is a new sheet: the upgrade counter resets so the poll
      // starts over for it, and a stale refresh flag does not carry over.
      lyricsStore.setPick(k, { source, forceRefresh: false, upgradeAttempt: 0 });
    },
    findBest: () => {
      const k = key();
      if (!k) return;
      lyricsStore.setPick(k, { source: null, forceRefresh: true, retry: pick().retry + 1, upgradeAttempt: 0 });
    },
  };
}

const LOADING_MESSAGES = [
  'Syncing lyrics…',
  'Pulling the lyric sheet…',
  'Matching beat & bars…',
  'Fetching timed lyrics…',
];

const VOCAL_MESSAGES = [
  'Cue the vocals…',
  'Vocals incoming…',
  'Get ready to sing…',
  'Waiting for the verse…',
];

/** The one-line lyric that sits above the seek bar in the full-screen player. Synced sheets only. */
export function LyricPreview(props?: { cinema?: boolean }) {
  const { query } = useLyricsResult();
  const trackId = () => playerStore.current?.id;
  const duration = () => playerStore.current?.duration || 0;
  const playing = () => playerStore.playing;
  const [timeMs, setTimeMs] = createSignal(audio.currentTime * 1000);

  createEffect(() => {
    trackId();
    setTimeMs(audio.currentTime * 1000);
  });

  // Which line is current only needs a tenth of a second; the words are painted separately, every frame.
  createEffect(() => {
    trackId();
    const sync = () => setTimeMs(audio.currentTime * 1000);
    audio.addEventListener('seeking', sync);
    audio.addEventListener('seeked', sync);
    let timer = 0;
    if (playing()) timer = window.setInterval(sync, 100);
    onCleanup(() => {
      clearInterval(timer);
      audio.removeEventListener('seeking', sync);
      audio.removeEventListener('seeked', sync);
    });
  });

  const primary = createMemo(() =>
    query.data?.status === 'ok' && query.data.primary?.isSynced ? query.data.primary : null,
  );
  const lines = createMemo(() => {
    const sheet = primary();
    const vocals = (sheet?.lines || []).filter(
      (line) =>
        !line.section &&
        Number.isFinite(line.timestamp) &&
        (line.text?.some((part) => part.text?.trim()) || line.backgroundText?.some((part) => part.text?.trim())),
    );
    const isYt = /youtube/i.test(sheet?.source || '');
    return vocals.map((l, i) => {
      const limit = vocals[i + 1]?.timestamp ?? (duration() * 1000 || Infinity);
      let end = l.timestamp;
      const baseParts = l.text?.some((part) => part.text?.trim()) ? l.text : l.backgroundText || [];
      const text = baseParts.map((w, j) => {
        const timestamp = Math.max(end, Number.isFinite(w.timestamp) ? w.timestamp : end);
        const fallback = baseParts[j + 1]?.timestamp || l.endtime;
        const until = w.endtime > timestamp ? w.endtime : fallback;
        end = Math.max(
          timestamp + 1,
          Math.min(
            limit,
            Number.isFinite(until) && until > timestamp ? until : timestamp + 350,
            isYt && j === baseParts.length - 1 ? timestamp + 1400 : Infinity,
          ),
        );
        return { ...w, timestamp, endtime: end };
      });
      return {
        ...l,
        text,
        endtime: Math.min(limit, l.isWordSynced ? end : l.endtime > l.timestamp ? l.endtime : l.timestamp + 4000),
      };
    });
  });

  const effectiveMs = () => timeMs() + (lyricsStore.syncOffsetMs || 0);

  const findLastActive = (all: LyricsLine[], ms: number) => {
    let idx = -1;
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.timestamp <= ms) idx = i;
      else break;
    }
    return idx;
  };

  const state = createMemo<'lyric' | 'instrumental' | 'vocals' | 'loading' | 'unavailable' | null>(() => {
    const sheet = primary();
    const all = lines();
    const ms = effectiveMs();
    if (!trackId()) return null;
    let activeIndex = -1;
    if (sheet?.isSynced) {
      const idx = findLastActive(all, ms);
      const cur = idx >= 0 ? all[idx]! : null;
      if (cur && (cur.endtime <= cur.timestamp || ms < cur.endtime)) activeIndex = idx;
    }
    const nextIndex = sheet?.isSynced ? all.findIndex((line) => line.timestamp > ms) : -1;
    const lineIndex = sheet?.isSynced ? (activeIndex >= 0 ? activeIndex : nextIndex) : all.length ? 0 : -1;
    const line = lineIndex >= 0 ? all[lineIndex] : null;
    const parts = line?.text.filter((part) => part.text?.trim()) || [];
    const text = parts.map((part) => part.text).join('').replace(/\s+/g, ' ').trim();
    const isInstrumentalMarker = /^\s*[\[(]?(?:instrumental|music|♪+|♫+|♬+)[\])]?\s*$/i.test(text);

    if (line && (activeIndex >= 0 || !sheet?.isSynced)) return isInstrumentalMarker ? 'instrumental' : 'lyric';
    if (!sheet && (query.isPending || query.isFetching)) return 'loading';
    if (!sheet && (query.data || query.isError)) return 'unavailable';
    if (sheet && lineIndex >= 0 && nextIndex === 0) return 'vocals';
    if (sheet && lineIndex >= 0 && nextIndex > 0 && line!.timestamp - ms > 1700) return 'instrumental';
    if (sheet && nextIndex < 0 && duration() > 0 && ms < duration() * 1000 - 1200) return 'instrumental';
    if (line && activeIndex < 0 && nextIndex >= 0 && line.timestamp - ms <= 1700) return 'lyric';
    return null;
  });

  const lineIndex = createMemo(() => {
    const sheet = primary();
    const all = lines();
    const ms = effectiveMs();
    if (!sheet?.isSynced) return all.length ? 0 : -1;
    const idx = findLastActive(all, ms);
    const cur = idx >= 0 ? all[idx]! : null;
    if (cur && (cur.endtime <= cur.timestamp || ms < cur.endtime)) return idx;
    const nextIndex = all.findIndex((line) => line.timestamp > ms);
    return nextIndex >= 0 ? nextIndex : all.length - 1;
  });
  const line = createMemo(() => {
    const index = lineIndex();
    return index >= 0 ? lines()[index] : null;
  });
  const parts = createMemo(() => line()?.text.filter((part) => part.text?.trim()) || []);
  const wordTimced = createMemo(
    () =>
      state() === 'lyric' &&
      !!primary()?.isWordSynced &&
      parts().length > 1 &&
      parts().filter((part) => !part.lineSynced && part.endtime > part.timestamp).length > 1 &&
      new Set(parts().map((p) => `${p.timestamp}|${p.endtime}`)).size > 1,
  );
  let words: HTMLParagraphElement | undefined;
  // The sung part of each word, written straight to its element once per frame
  // while the song moves (and once when it is paused or sought).
  createEffect(() => {
    const el = words;
    const timed = wordTimced();
    const list = parts();
    const current = line();
    if (!el || !timed || !current) return;
    const spans = Array.from(el.children) as HTMLElement[];
    const written: number[] = [];
    const clock = new LyricClock(Math.trunc(audio.currentTime * 1000));
    let frame = 0;
    let discontinuity = 0;
    const draw = () => {
      frame = 0;
      const now = performance.now();
      const rawAudioMs = Math.max(0, Math.trunc(audio.currentTime * 1000) + (lyricsStore.syncOffsetMs || 0));
      const ms = clock.frame(now, rawAudioMs, now, discontinuity);
      list.forEach((part, i) => {
        const start = part.timestamp || current.timestamp;
        const end = part.endtime > start ? part.endtime : start + 1;
        const value = Math.max(0, Math.min(1, (ms - start) / (end - start)));
        const span = spans[i];
        if (span && Math.abs((written[i] ?? -1) - value) > 0.001) {
          written[i] = value;
          span.style.setProperty('--fill', value.toFixed(3));
        }
      });
      if (!audio.paused) frame = requestAnimationFrame(draw);
    };
    const wake = () => {
      if (!frame) {
        clock.restart();
        frame = requestAnimationFrame(draw);
      }
    };
    const onSeek = () => {
      discontinuity++;
      wake();
    };
    draw();
    audio.addEventListener('play', wake);
    audio.addEventListener('playing', wake);
    audio.addEventListener('seeked', onSeek);
    audio.addEventListener('seeking', onSeek);
    audio.addEventListener('timeupdate', wake);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      audio.removeEventListener('play', wake);
      audio.removeEventListener('playing', wake);
      audio.removeEventListener('seeked', onSeek);
      audio.removeEventListener('seeking', onSeek);
      audio.removeEventListener('timeupdate', wake);
    });
  });

  const text = createMemo(() => parts().map((part) => part.text).join('').replace(/\s+/g, ' ').trim());
  const adlibText = createMemo(() => {
    const cur = line();
    if (!cur?.backgroundText?.length || !cur.text?.some((p) => p.text?.trim())) return '';
    return cur.backgroundText
      .map((part) => part.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  });

  const loadingMsg = createMemo(() => {
    const id = trackId() || '';
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
    return LOADING_MESSAGES[Math.abs(hash) % LOADING_MESSAGES.length];
  });

  const vocalMsg = createMemo(() => {
    const id = trackId() || '';
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 37 + id.charCodeAt(i)) | 0;
    return VOCAL_MESSAGES[Math.abs(hash) % VOCAL_MESSAGES.length];
  });

  let outer: HTMLDivElement | undefined;
  let box: HTMLDivElement | undefined;

  // One line, always: the type steps down to fit the width (never below 12px), and what still
  // does not fit fades out at the edge instead of wrapping.
  const BASE = 15;

  const fit = () => {
    if (!outer || !box) return;
    box.style.fontSize = `${BASE}px`;
    const room = outer.clientWidth;
    const need = box.scrollWidth;
    if (!room || !need) return;
    const size = Math.max(12, Math.min(BASE, (BASE * room) / need));
    box.style.fontSize = `${size.toFixed(2)}px`;
    outer.dataset.overflow = box.scrollWidth > room + 1 ? 'true' : 'false';
  };
  onMount(() => {
    if (!outer) return;
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    onCleanup(() => observer.disconnect());
  });

  // Smooth motionless crossfade to the next line without any vertical jumping.
  createEffect(
    on(
      [lineIndex, state, trackId],
      () => {
        queueMicrotask(() => {
          fit();
          if (!box || matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
          box.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 5px, 0) scale(0.988)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            ],
            { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
        });
      },
      { defer: true },
    ),
  );

  return (
    <div
      ref={outer}
      class={props?.cinema ? 'fs-oneline fs-oneline--cinema' : 'fs-oneline'}
      role="status"
      aria-live="polite"
      aria-label={state() === 'lyric' ? 'Current lyric' : 'Lyrics'}
      data-overflow="false"
    >
      <div
        ref={box}
        class="fs-oneline-line"
        style={{
          'font-family': 'var(--font-lyrics)',
          'font-weight': '700',
          'letter-spacing': '-0.022em',
          'font-synthesis': 'none',
        }}
      >
        <Show when={state() === 'lyric'}>
          {wordTimced() ? (
            <p
              ref={words}
              class="fs-oneline-words"
              dir={line()!.direction === 'rtl' ? 'rtl' : undefined}
            >
              <For each={parts()}>
                {(part, i) => {
                  const arr = parts();
                  const txt =
                    !part.part && i() < arr.length - 1 && !/\s$/.test(part.text) && !/^\s/.test(arr[i() + 1]?.text || '')
                      ? `${part.text} `
                      : part.text;
                  return <span class="lyric-word">{txt}</span>;
                }}
              </For>
              <Show when={adlibText()}>
                <span class="ml-2 font-semibold text-white/60 text-[0.86em]">{adlibText()}</span>
              </Show>
            </p>
          ) : (
            <p class="fs-oneline-words fs-oneline-words--solid">
              {text()}
              <Show when={adlibText()}>
                <span class="ml-2 font-semibold text-white/60 text-[0.86em]">{adlibText()}</span>
              </Show>
            </p>
          )}
        </Show>
        <Show when={state() === 'instrumental'}>
          <div class={`inline-flex items-center gap-2 text-white/95 font-bold tracking-tight ${props?.cinema ? 'text-[18px] sm:text-[22px]' : 'text-[15px]'}`}>
            <svg class={`${props?.cinema ? 'size-5' : 'size-4'} text-white inline-block shrink-0`} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" fill="currentColor" />
              <circle cx="18" cy="16" r="3" fill="currentColor" />
            </svg>
            <span class={`fs-oneline-words fs-oneline-words--solid font-bold ${props?.cinema ? '!text-[18px] sm:!text-[22px]' : 'text-[15px]'}`}>Instrumental break</span>
          </div>
        </Show>
        <Show when={state() === 'vocals'}>
          <div class="inline-flex items-center gap-2 text-white/90 font-bold tracking-tight text-[15px]">
            <svg class="size-4 text-white/90 inline-block shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" fill="currentColor" />
              <circle cx="18" cy="16" r="3" fill="currentColor" />
            </svg>
            <span class="fs-oneline-words fs-oneline-words--solid text-[15px]">{vocalMsg()}</span>
          </div>
        </Show>
        <Show when={state() === 'loading'}>
          <div class="inline-flex items-center gap-2 text-white/75 font-semibold tracking-tight text-[14px]">
            <svg class="size-3.5 text-white/75 inline-block shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" fill="currentColor" />
              <circle cx="18" cy="16" r="3" fill="currentColor" />
            </svg>
            <span class="fs-oneline-words fs-oneline-words--solid text-[14px]">{loadingMsg()}</span>
          </div>
        </Show>
      </div>
    </div>
  );
}

/**
 * The next track's lyrics, warmed.
 *
 * The panel is already holding the words when the track changes, so the
 * switch from one song's lyrics to the next's is a fade rather than a wait.
 */
export function usePrefetchNextLyrics() {
  createEffect(() => {
    const next = playerStore.nextTrack();
    if (!next) return;
    const key = `${next.id}|${next.title}|${(next.artists || []).join(', ')}|${next.duration}`;
    void queryClient
      .prefetchQuery({
        // The key has to be the one the panel will ask for, or the warmed
        // sheet is stored under a name nothing ever reads.
        queryKey: ['lyrics', key, null, 0, 0],
        queryFn: ({ signal }) => api.lyrics(next, {}, signal),
        staleTime: 10 * 60_000,
      })
      .catch(() => {});
  });
}

/**
 * The plain sheet — the one with no timing behind it.
 *
 * A synced sheet is carried by the paint: the word lights up as the music
 * reaches it, and the eye needs no help. A plain sheet has nothing but the
 * words, so the column has to carry the reading itself: a measure of text
 * that is left alone, the song's own section headings given room to breathe,
 * a rule that marks the line in the middle of the frame, and edges that fade
 * instead of simply stopping.
 *
 * The middle line is found from cached offsets, not from live measurements:
 * reading forty boxes on every scroll frame is what makes a plain sheet feel
 * heavy, and the reader notices the stutter long before the highlight.
 */
function PlainLyrics(props: { lines: LyricsLine[]; source: string; full: boolean }) {
  let scroller!: HTMLDivElement;
  const rows: (HTMLParagraphElement | null)[] = [];
  let offsets: { top: number; height: number }[] = [];
  const [active, setActive] = createSignal(-1);

  const measure = () => {
    const base = scroller.getBoundingClientRect().top;
    offsets = rows.map((row) => {
      const box = row?.getBoundingClientRect();
      if (!box) return { top: 0, height: 0 };
      return { top: box.top - base + scroller.scrollTop, height: box.height };
    });
  };

  onMount(() => {
    let frame = 0;
    const pick = () => {
      frame = 0;
      const middle = scroller.scrollTop + scroller.clientHeight * 0.38;
      let found = -1;
      for (let i = 0; i < offsets.length; i++) {
        const row = offsets[i]!;
        if (!row.height) continue;
        if (middle >= row.top && middle <= row.top + row.height) {
          found = i;
          break;
        }
      }
      if (found < 0) {
        // Between two lines: keep the one that is closest.
        let best = -1;
        let distance = Infinity;
        for (let i = 0; i < offsets.length; i++) {
          const row = offsets[i]!;
          if (!row.height) continue;
          const gap = Math.abs(row.top + row.height / 2 - middle);
          if (gap < distance) {
            distance = gap;
            best = i;
          }
        }
        found = best;
      }
      setActive((current) => (current === found ? current : found));
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(pick);
    };
    const remeasure = () => {
      measure();
      pick();
    };
    remeasure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure);
    observer?.observe(scroller);
    // The lyric face arrives after the first paint and moves every line.
    void document.fonts?.ready.then(remeasure).catch(() => undefined);
    onCleanup(() => {
      scroller.removeEventListener('scroll', onScroll);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    });
  });

  const size = () =>
    props.full
      ? 'text-[clamp(40px,3.4vw,48px)] leading-[1.22] font-bold tracking-[-0.022em]'
      : 'text-[28px] leading-[1.22] font-bold tracking-[-0.022em]';

  return (
    <div class="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        class="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
      >
        <div
          class={`mx-auto w-full ${props.full ? 'max-w-[46rem] px-6 sm:px-8 pt-[34%] pb-40' : 'max-w-[34rem] px-3.5 sm:px-4 pt-4 pb-24'} antialiased`}
          style={{
            'font-family': 'var(--font-lyrics)',
            'font-synthesis': 'none',
            'font-optical-sizing': 'auto',
            'text-rendering': 'optimizeLegibility',
          }}
        >
          {props.lines.map((line, index) => {
            const text = line.text.map((part) => part.text).join('').trim();
            if (line.section) {
              return (
                <p class="pt-8 pb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-secondary/60 first:pt-0">
                  {text}
                </p>
              );
            }
            if (!text) return null;
            const isActive = () => active() === index;
            return (
              <p
                ref={(node) => {
                  rows[index] = node;
                }}
                class={`animate-lyric-rise ${props.full ? 'mb-[32px]' : 'mb-[24px]'} cursor-default transition-[color,text-shadow] duration-500 ease-out motion-reduce:animate-none ${size()} ${
                  isActive() ? 'text-white' : 'text-white/55 hover:text-white/85'
                }`}
                style={{ 'animation-delay': `${Math.min(index, 16) * 34}ms` }}
              >
                {text}
              </p>
            );
          })}

        </div>
      </div>
    </div>
  );
}

const panel = 'group/panel relative isolate flex min-h-0 flex-1 flex-col overflow-hidden';
// The full-screen player's column (report §7): lines 26px, then 30px from 980px, 36px from 1320px and 42px from 1680px.
const fullSizes =
  '[--mc-lyric-size:30px] min-[980px]:[--mc-lyric-size:36px] min-[1320px]:[--mc-lyric-size:42px] min-[1680px]:[--mc-lyric-size:48px]';

/**
 * The lyrics, with their provider picker and empty states: the side panel
 * (report §7), and the right-hand column of the full-screen player, where the
 * lines are larger and the player's mesh stands behind them.
 */
export function LyricsPanel(props: { variant?: 'panel' | 'full' }) {
  const hasTrack = createMemo(() => playerStore.current !== null);
  const fontReady = useLyricFont();
  const { query, picked, pick, findBest } = useLyricsResult();
  const romanization = () => lyricsStore.showRomanization;
  const translation = () => lyricsStore.showTranslation;
  // The next song's words, warmed while this one plays.
  usePrefetchNextLyrics();
  // Stale/provider-selected plain transcripts do not replace true timed lyrics.
  const result = createMemo<LyricsResult | null>(() =>
    query.data?.status === 'ok' && query.data.primary?.lines?.length ? query.data : null,
  );
  const full = () => props.variant === 'full';
  const empty = () =>
    full()
      ? 'flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center type-title-3 text-secondary'
      : 'flex flex-1 flex-col items-center justify-center gap-2 px-6 pb-20 text-center type-[400_12px/16px] text-secondary';
  const emptyTitle = () => (full() ? 'type-title-1-emphasized text-primary' : 'type-[600_12px/16px]');

  const timed = createMemo(() => (result()?.primary?.isSynced ? result()!.primary! : null));
  const timedLines = createMemo<LyricsLine[]>(() => timed()?.lines ?? []);

  return (
    <div class={`${panel} ${full() ? fullSizes : ''}`}>
      <Show when={!full()}>
        <ProviderPicker
          result={result()}
          picked={picked()}
          onPick={pick}
          onFindBest={findBest}
          loading={query.isFetching}
          full={false}
          romanization={romanization()}
          translation={translation()}
          onRomanization={() => lyricsStore.setShowRomanization(!romanization())}
          onTranslation={() => lyricsStore.setShowTranslation(!translation())}
        />
      </Show>
      <Show
        when={hasTrack()}
        fallback={
          <div class={empty()}>
            <p class={emptyTitle()}>No lyrics available</p>
            <p>Play a song to see its lyrics here.</p>
          </div>
        }
      >
        <Show
          when={!(query.isPending || (timed() && !fontReady()))}
          fallback={
            <div class={empty()} role="status" aria-live="polite">
              <div class="flex items-center gap-2">
                <p class="type-title-3-emphasized text-primary">Finding lyrics</p>
                <LoadingDots />
              </div>
              <p class="max-w-56 type-callout text-secondary">Searching lyric sources</p>
            </div>
          }
        >
          <Show
            when={timed()}
            fallback={
              <Show
                when={result()?.primary}
                fallback={
                  <Show
                    when={query.data?.reason === 'source'}
                    fallback={
                      <Show
                        when={query.isError}
                        fallback={
                          <div class={empty()}>
                            <p class={emptyTitle()}>No lyrics available</p>
                            <p>None of the lyric providers had a sheet for this song.</p>
                            <button
                              class="mt-2 inline-flex items-center gap-2 rounded-full bg-thin-material px-4 py-2 type-callout-emphasized text-primary hover:bg-quinary disabled:opacity-50"
                              disabled={query.isFetching}
                              onClick={findBest}
                            >
                              {query.isFetching ? (
                                <>
                                  <span>Searching sources</span>
                                  <LoadingDots small />
                                </>
                              ) : (
                                <>
                                  <Icon of={RotateCw} size={14} />
                                  <span>Find best lyrics</span>
                                </>
                              )}
                            </button>
                          </div>
                        }
                      >
                        <div class={empty()} role="alert">
                          <p class={emptyTitle()}>Lyrics couldn’t load</p>
                          <p>The lyric sources didn’t respond. Try again in a moment.</p>
                          <button
                            class="mt-2 inline-flex items-center gap-2 rounded-full bg-thin-material px-4 py-2 type-callout-emphasized text-primary hover:bg-quinary disabled:opacity-50"
                            disabled={query.isFetching}
                            onClick={findBest}
                          >
                            <Icon of={RotateCw} size={14} />
                            <span>Try again</span>
                          </button>
                        </div>
                      </Show>
                    }
                  >
                    <div class={empty()}>
                      <p class={emptyTitle()}>{query.data?.source || 'That provider'} has no lyrics for this song</p>
                      <p>Another provider may still have them.</p>
                      <button
                        class="mt-2 inline-flex items-center gap-2 rounded-full bg-thin-material px-4 py-2 type-callout-emphasized text-primary hover:bg-quinary disabled:opacity-50"
                        disabled={query.isFetching}
                        onClick={findBest}
                      >
                        {query.isFetching ? (
                          <>
                            <span>Finding lyrics</span>
                            <LoadingDots small />
                          </>
                        ) : (
                          <>
                            <Icon of={RotateCw} size={14} />
                            <span>Use the best available</span>
                          </>
                        )}
                      </button>
                    </div>
                  </Show>
                }
              >
                <Show
                  when={picked()}
                  fallback={
                    <div class={empty()}>
                      <p class={emptyTitle()}>No synced lyrics for this song</p>
                      <p>Pick a provider from the menu above to read plain, unsynced lyrics.</p>
                      <button
                        class="mt-2 inline-flex items-center gap-2 rounded-full bg-thin-material px-4 py-2 type-callout-emphasized text-primary hover:bg-quinary disabled:opacity-50"
                        disabled={query.isFetching}
                        onClick={findBest}
                      >
                        {query.isFetching ? (
                          <>
                            <span>Searching sources</span>
                            <LoadingDots small />
                          </>
                        ) : (
                          <>
                            <Icon of={RotateCw} size={14} />
                            <span>Find synced lyrics</span>
                          </>
                        )}
                      </button>
                    </div>
                  }
                >
                  <PlainLyrics
                    lines={result()!.primary!.lines}
                    source={result()!.primary!.source}
                    full={full()}
                  />
                </Show>
              </Show>
            }
          >
            <Suspense fallback={<div class={empty()} role="status"><LoadingDots /></div>}>
              <AmLyricsView
                lines={timedLines()}
                full={full()}
                fontFamily={LYRIC_FONT}
                translation={translation()}
                romanization={romanization()}
                source={timed()?.source}
              />
            </Suspense>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
