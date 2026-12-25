/*
 * AppBackground.tsx — exact vyuneHD ambient artwork wash behind the app shell.
 */

import { ArtworkBackdrop } from '@/shell/ArtworkBackdrop';
import { pageArtStore } from '@/lib/pageArt';
import { playerStore } from '@/store/player';

export function AppBackground() {
  const artwork = () => pageArtStore.url || playerStore.current?.thumb || pageArtStore.fallbackUrl || null;

  return (
    <div aria-hidden="true" class="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#080808]">
      <ArtworkBackdrop artworkUrl={artwork()} variant="page" />
    </div>
  );
}
