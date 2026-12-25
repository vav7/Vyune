import { createStore, unwrap } from 'solid-js/store';

const HOME_AMBIENT_KEY = 'vyune:home-ambient';

function readSavedHomeAmbient(): string | null {
  try {
    const v = localStorage.getItem(HOME_AMBIENT_KEY);
    return v && /^https?:\/\//i.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** The picture the page is currently frosted with (set by pages, drawn once by the layout). */
export interface PageArt {
  url: string | null;
  /** Last known Home hero artwork, used as the ambient tint fallback on empty/dark routes like Search. */
  fallbackUrl: string | null;
  motionVideo?: HTMLVideoElement | null;
  /** How light the picture is (0–1); pale posters get a deeper veil. */
  lum: number;
  /** An explicit veil strength (0–1) for pages that want their own. */
  dim?: number;
  palette?: string[];
  set: (art: { url: string | null; fallbackUrl?: string | null; motionVideo?: HTMLVideoElement | null; lum?: number; dim?: number; palette?: string[] }) => void;
}

export const [pageArtStore, setPageArtStore] = createStore<PageArt>({
  url: null,
  fallbackUrl: readSavedHomeAmbient(),
  motionVideo: null,
  lum: 0,
  dim: undefined,
  palette: undefined,
  set: ({ url, fallbackUrl, motionVideo = null, lum = 0, dim, palette }) => {
    const next: Partial<PageArt> = { url, motionVideo, lum, dim, palette };
    if (typeof fallbackUrl === 'string' && fallbackUrl) {
      next.fallbackUrl = fallbackUrl;
      try {
        localStorage.setItem(HOME_AMBIENT_KEY, fallbackUrl);
      } catch {
        // ignore storage quota errors
      }
    }
    setPageArtStore(next);
  },
});

/** The page artwork as a plain object — for code that must not track. */
export function getPageArtState(): PageArt {
  return unwrap(pageArtStore) as PageArt;
}
