import { createStore, unwrap } from 'solid-js/store';

/**
 * The 3 player presentation modes:
 * - 'art': Album Art (static high-resolution artwork)
 * - 'motion': Live Art (Apple Music animated artwork)
 * - 'mv': Music Video (official 1080p music video)
 */
export type ArtMode = 'art' | 'motion' | 'mv';
export const ART_MODES: ArtMode[] = ['art', 'motion', 'mv'];
export const ART_MODE_LABEL: Record<ArtMode, string> = {
  art: 'Album Art',
  motion: 'Live Art',
  mv: 'Music Video',
};

const KEY = 'mc_artmode_v5';
const read = (): ArtMode => {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'art' || saved === 'motion' || saved === 'mv') return saved;
    return 'art';
  } catch {
    return 'art';
  }
};
const write = (mode: ArtMode) => {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // storage can be unavailable
  }
};

export interface ArtModeState {
  mode: ArtMode;
  setMode: (mode: ArtMode) => void;
  /** True when FullScreenPlayer expands the Music Video into full-viewport Cinema Mode. */
  cinema: boolean;
  setCinema: (cinema: boolean) => void;
  /** Direct videoId override when launched from an Artist Music Video or Live Performance card. */
  cinemaVideoForTrack: { trackId: string; videoId: string } | null;
  setCinemaVideo: (trackId: string, videoId: string | null) => void;
  /** Tapping the poster: art → motion → mv → art. */
  cycle: () => ArtMode;
}

export const [artModeStore, setArtModeStore] = createStore<ArtModeState>({
  mode: read(),
  cinema: false,
  cinemaVideoForTrack: null,
  setCinema: (cinema) => setArtModeStore({ cinema }),
  setCinemaVideo: (trackId, videoId) =>
    setArtModeStore({ cinemaVideoForTrack: videoId ? { trackId, videoId } : null }),
  setMode: (mode) => {
    write(mode);
    setArtModeStore((state) => ({
      mode,
      cinema: mode === 'mv' ? state.cinema : false,
    }));
  },
  cycle: () => {
    const next = ART_MODES[(ART_MODES.indexOf(artModeStore.mode) + 1) % ART_MODES.length]!;
    artModeStore.setMode(next);
    return next;
  },
});

/** The art-mode state as a plain object — for code that must not track. */
export function getArtModeState(): ArtModeState {
  return unwrap(artModeStore) as ArtModeState;
}

if (typeof window !== 'undefined') {
  (window as unknown as { __artModeStore: typeof artModeStore }).__artModeStore = artModeStore;
}

