import { createStore } from 'solid-js/store';
import { persistSlice, readLS, writeLS } from './persist';

/** Per-song lyrics provider pick. The key is the same identity the lyrics query uses. */
export type LyricsPick = {
  source: string | null; // null = "Best available"
  retry: number;
  forceRefresh: boolean;
  upgradeAttempt: number;
};

const DEFAULT_PICK: LyricsPick = { source: null, retry: 0, forceRefresh: false, upgradeAttempt: 0 };
const KEY = 'vyune-lyrics-picks';
const OFFSET_KEY = 'vyune-lyrics-offset';
const OFFSETS_KEY = 'vyune-lyrics-offsets-v1';
const TRANS_KEY = 'vyune-lyrics-translation';
const ROMAN_KEY = 'vyune-lyrics-romanization';

// Clear any legacy global offset saved before offsets became per-song/provider.
try {
  localStorage.removeItem(OFFSET_KEY);
} catch {}

/** Build a stable per-song + per-provider key for saved manual timing offsets. */
export const lyricsOffsetKey = (songKey: string, source: string | null | undefined): string => {
  const s = (songKey || '').trim();
  const p = (source || '').toLowerCase().trim();
  return s && p ? `${s}||${p}` : '';
};

export interface LyricsStore {
  /** The picks, keyed by song identity. */
  picks: Record<string, LyricsPick>;
  /** Saved manual timing offsets (ms), keyed by `${songKey}||${provider}`. */
  offsets: Record<string, number>;
  /** The active `${songKey}||${provider}` currently playing. */
  activeOffsetKey: string;
  /** Current active timing offset (ms) for the active song + provider. */
  syncOffsetMs: number;
  showTranslation: boolean;
  showRomanization: boolean;
  getPick: (key: string) => LyricsPick;
  setPick: (key: string, patch: Partial<LyricsPick>) => void;
  clearPick: (key: string) => void;
  activateOffsetKey: (key: string) => void;
  setSyncOffset: (offset: number) => void;
  setShowTranslation: (on: boolean) => void;
  setShowRomanization: (on: boolean) => void;
}

/**
 * Shared across the full-screen player and the side lyrics panel.
 * Persisted so a reload keeps the user's choice.
 */
export const [lyricsStore, setLyricsStore] = createStore<LyricsStore>({
  picks: readLS<Record<string, LyricsPick>>(KEY, {}),
  offsets: readLS<Record<string, number>>(OFFSETS_KEY, {}),
  activeOffsetKey: '',
  syncOffsetMs: 0,
  showTranslation: readLS<boolean>(TRANS_KEY, false),
  showRomanization: readLS<boolean>(ROMAN_KEY, false),

  getPick: (key) => lyricsStore.picks[key] ?? DEFAULT_PICK,

  setPick: (key, patch) =>
    setLyricsStore('picks', key, (current) => ({ ...(current ?? DEFAULT_PICK), ...patch })),

  clearPick: (key) => setLyricsStore('picks', key, undefined!),

  activateOffsetKey: (key) => {
    const nextOffset = key ? (lyricsStore.offsets[key] ?? 0) : 0;
    if (lyricsStore.activeOffsetKey !== key) setLyricsStore('activeOffsetKey', key);
    if (lyricsStore.syncOffsetMs !== nextOffset) setLyricsStore('syncOffsetMs', nextOffset);
  },

  setSyncOffset: (offset) => {
    setLyricsStore('syncOffsetMs', offset);
    const k = lyricsStore.activeOffsetKey;
    if (!k) return;
    if (offset === 0) {
      setLyricsStore('offsets', k, undefined!);
    } else {
      setLyricsStore('offsets', k, offset);
    }
  },

  setShowTranslation: (on) => {
    setLyricsStore('showTranslation', on);
    writeLS(TRANS_KEY, on);
  },

  setShowRomanization: (on) => {
    setLyricsStore('showRomanization', on);
    writeLS(ROMAN_KEY, on);
  },
});

persistSlice(
  KEY,
  () => lyricsStore.picks,
  (value) => writeLS(KEY, value),
  600,
);

persistSlice(
  OFFSETS_KEY,
  () => lyricsStore.offsets,
  (value) => writeLS(OFFSETS_KEY, value),
  300,
);
