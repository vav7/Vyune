import { createSignal } from 'solid-js';
import { useNavigate } from '@solidjs/router';
import { Disc3, Link2, ListEnd, ListStart, MicVocal, MoreHorizontal, Radio } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { Menu, MenuItem, MenuSeparator } from '@/components/Menu';
import { albumHref, artistLink } from '@/components/music/links';
import type { Track } from '@/lib/types';
import { playerStore } from '@/store/player';

/**
 * Track ⋯ dropdown menu — exact options, icons, and Liquid Glass metrics
 * ported from vyune-—-feel-every-frequency/src/experience/TrackMenu.tsx.
 */
export function TrackMenu(props: { track: Track; class?: string }) {
  const nav = useNavigate();
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const artistUrl = () => artistLink(props.track.artistIds?.[0], props.track.artists?.[0] || '');
  const albumUrl = () => albumHref(props.track.albumId);

  return (
    <>
      <button
        type="button"
        class={`vy-more ${props.class ?? ''}`}
        aria-label={`More options for ${props.track.title}`}
        aria-haspopup="menu"
        aria-expanded={anchor() !== null}
        data-open={anchor() !== null || undefined}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor() ? null : event.currentTarget);
        }}
        onDblClick={(event) => event.stopPropagation()}
      >
        <Icon of={MoreHorizontal} size={18} />
      </button>
      {anchor() && (
        <Menu anchor={anchor()!} onClose={close} label="Player options">
          <MenuItem icon={<Icon of={ListStart} size={18} />} onSelect={() => playerStore.enqueueNext(props.track)}>
            Play next
          </MenuItem>
          <MenuItem icon={<Icon of={ListEnd} size={18} />} onSelect={() => playerStore.enqueue(props.track)}>
            Add to queue
          </MenuItem>
          <MenuItem icon={<Icon of={Radio} size={18} />} onSelect={() => void playerStore.startRadio(props.track)}>
            Start radio
          </MenuItem>
          <MenuSeparator />
          {artistUrl() && (
            <MenuItem
              icon={<Icon of={MicVocal} size={18} />}
              onSelect={() => {
                playerStore.setFullscreen(false);
                nav(artistUrl()!);
              }}
            >
              Go to artist
            </MenuItem>
          )}
          {albumUrl() && (
            <MenuItem
              icon={<Icon of={Disc3} size={18} />}
              onSelect={() => {
                playerStore.setFullscreen(false);
                nav(albumUrl()!);
              }}
            >
              Go to album
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem
            icon={<Icon of={Link2} size={18} />}
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(`${location.origin}/t/${encodeURIComponent(props.track.id)}`);
                playerStore.showToast('Link copied');
              } catch {
                playerStore.showToast('Could not copy link');
              }
            }}
          >
            Copy song link
          </MenuItem>
        </Menu>
      )}
    </>
  );
}
