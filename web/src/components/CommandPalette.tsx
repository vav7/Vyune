/* CommandPalette.tsx — the ⌘K quick-actions panel. */

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Key,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { animate, prefersReducedMotion, SPRING_MENU } from '@/lib/motion';
import { A, useNavigate } from '@solidjs/router';
import { playerStore } from '@/store/player';
import { uiStore } from '@/store/ui';
import { ART_MODE_LABEL, artModeStore } from '@/store/artMode';
import { albumVideoStore } from '@/store/albumVideo';
import { preloadRoute } from '@/pageRegistry';

/** A quick action, with the state it reads as a function so it stays live. */
interface Action {
  label: () => string;
  keywords: () => string[];
  icon: () => JSX.Element;
  perform: () => void;
  when: () => boolean;
  /** A route to open instead of performing an action. */
  href?: string;
}

/** Every keyword character must appear, in order, in the query. */
function score(action: Action, query: string): number {
  const keywords = action.keywords();
  let best = 0;
  for (const keyword of keywords) {
    let i = 0;
    for (const character of query.toLowerCase()) {
      if (character === keyword[i]) i++;
      if (i === keyword.length) break;
    }
    if (i === keyword.length) return keyword.length;
    best = Math.max(best, i);
  }
  return best;
}

export function CommandPalette() {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [selected, setSelected] = createSignal(0);
  let backdropRef: HTMLDivElement | undefined;
  let dialogRef: HTMLDivElement | undefined;
  let closing = false;

  const actions = createMemo<Action[]>(() => [
    {
      label: () => 'Search',
      keywords: () => ['search', 'find'],
      icon: () => <Icon of={Search} size={16} />,
      perform: () => {
        if (location.pathname !== '/search') navigate('/search');
        requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('global-search')?.focus()));
      },
      when: () => true,
    },
    {
      label: () => 'Settings',
      keywords: () => ['settings', 'prefs', 'preferences'],
      icon: () => <Icon of={Settings} size={16} />,
      perform: () => playerStore.showToast('All audio & visual settings are active'),
      when: () => true,
    },
    {
      label: () => 'Open Lyrics',
      keywords: () => ['lyrics', 'words', 'sing'],
      icon: () => <Icon of={Sparkles} size={16} />,
      perform: () => uiStore.toggleSidePanel('lyrics'),
      when: () => !!playerStore.current,
    },
    {
      label: () => (playerStore.shuffle ? 'Shuffle: On' : 'Shuffle: Off'),
      keywords: () => ['shuffle', 'random'],
      icon: () => <Icon of={Sparkles} size={16} />,
      perform: () => playerStore.toggleShuffle(),
      when: () => true,
    },
    {
      label: () => (playerStore.muted ? 'Unmute audio' : 'Mute audio'),
      keywords: () => ['mute', 'unmute', 'sound', 'volume'],
      icon: () => <Icon of={Volume2} size={16} />,
      perform: () => playerStore.toggleMute(),
      when: () => true,
    },
    {
      label: () => 'Browse',
      keywords: () => ['browse', 'genres', 'charts'],
      icon: () => <Icon of={ChevronRight} size={16} />,
      perform: () => {},
      href: '/browse',
      when: () => true,
    },
    {
      label: () => 'Favorites',
      keywords: () => ['favorites', 'liked', 'songs'],
      icon: () => <Icon of={Sparkles} size={16} />,
      perform: () => {},
      href: '/favorites',
      when: () => true,
    },
    {
      label: () => 'Up Next',
      keywords: () => ['queue', 'up next'],
      icon: () => <Icon of={ChevronDown} size={16} />,
      perform: () => {},
      href: '/queue',
      when: () => true,
    },
    {
      label: () => (playerStore.playing ? 'Pause' : 'Play'),
      keywords: () => ['play', 'pause', 'space'],
      icon: () => (playerStore.playing ? <Icon of={X} size={16} /> : <Icon of={Check} size={16} />),
      perform: () => playerStore.toggle(),
      when: () => !!playerStore.current,
    },
    {
      label: () => 'Next track',
      keywords: () => ['next', 'skip'],
      icon: () => <Icon of={ChevronRight} size={16} />,
      perform: () => playerStore.next(false),
      when: () => !!playerStore.current,
    },
    {
      label: () => (uiStore.sidebarHidden ? 'Show sidebar' : 'Hide sidebar'),
      keywords: () => ['sidebar', 'menu', 'nav'],
      icon: () => <Icon of={Key} size={16} />,
      perform: () => uiStore.toggleSidebar(),
      when: () => true,
    },
    {
      label: () => (playerStore.fullscreen ? 'Exit full screen' : 'Enter full screen'),
      keywords: () => ['fullscreen', 'full', 'screen'],
      icon: () => <Icon of={ExternalLink} size={16} />,
      perform: () => playerStore.setFullscreen(!playerStore.fullscreen),
      when: () => !!playerStore.current,
    },
    {
      label: () => `Player mode: ${ART_MODE_LABEL[artModeStore.mode] || artModeStore.mode}`,
      keywords: () => ['art', 'mode', 'artwork', 'visual', 'visualizer', 'mv', 'video'],
      icon: () => <Icon of={Sparkles} size={16} />,
      perform: () => artModeStore.cycle(),
      when: () =>
        !!playerStore.current &&
        !playerStore.current.originalVideoSound &&
        artModeStore.cinemaVideoForTrack?.trackId !== playerStore.current.id,
    },
    {
      label: () => (albumVideoStore.on ? 'Disable album videos' : 'Enable album videos'),
      keywords: () => ['video', 'mv', 'album'],
      icon: () => <Icon of={ExternalLink} size={16} />,
      perform: () => albumVideoStore.toggle(),
      when: () => !!playerStore.current,
    },
    {
      label: () => 'Clear queue',
      keywords: () => ['clear', 'queue', 'empty'],
      icon: () => <Icon of={Trash2} size={16} />,
      perform: () => playerStore.clearQueue(),
      when: () => playerStore.queue.length > 0,
    },
    {
      label: () => 'Copy the share link',
      keywords: () => ['copy', 'link', 'share'],
      icon: () => <Icon of={Copy} size={16} />,
      perform: () => {
        const id = playerStore.current?.id;
        if (!id) return;
        const url = `${location.origin}/t/${id}`;
        void navigator.clipboard?.writeText(url);
        playerStore.showToast('Link copied');
      },
      when: () => !!playerStore.current?.id,
    },
  ]);

  const items = createMemo(() => {
    const q = query().toLowerCase().trim();
    return actions()
      .filter((action) => action.when())
      .map((action) => ({ action, score: q ? score(action, q) : 1 }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((entry) => entry.action);
  });

  const finishClose = () => {
    closing = false;
    setOpen(false);
    setQuery('');
    setSelected(0);
  };

  const close = () => {
    if (!open() || closing) return;
    closing = true;
    if (!dialogRef?.isConnected) return finishClose();
    const reduce = prefersReducedMotion();
    if (backdropRef) {
      animate(backdropRef, { opacity: [1, 0] }, { duration: reduce ? 0.01 : 0.13, ease: 'easeOut' });
    }
    const anim = animate(
      dialogRef,
      { opacity: [1, 0], scale: [1, 0.96], y: [0, -6] },
      { duration: reduce ? 0.01 : 0.13, ease: [0.4, 0, 1, 1] },
    );
    anim.then(finishClose, finishClose);
  };

  createEffect(() => {
    if (!open() || !dialogRef) return;
    closing = false;
    const reduce = prefersReducedMotion();
    if (backdropRef) {
      animate(backdropRef, { opacity: [0, 1] }, { duration: reduce ? 0.01 : 0.18, ease: 'easeOut' });
    }
    animate(
      dialogRef,
      { opacity: [0, 1], scale: [0.96, 1], y: [-8, 0] },
      reduce ? { duration: 0.01 } : SPRING_MENU,
    );
  });

  const choose = (action: Action) => {
    if (action.href) {
      preloadRoute(action.href);
      close();
      navigate(action.href);
      return;
    }
    action.perform();
    close();
  };

  createEffect(() => {
    if (!open()) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelected((value) => Math.min(value + 1, items().length - 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelected((value) => Math.max(value - 1, 0));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const action = items()[selected()];
        if (action) choose(action);
      }
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  onMount(() => {
    const onToggle = () => {
      if (open()) {
        close();
      } else {
        setQuery('');
        setSelected(0);
        setOpen(true);
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onToggle();
      }
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('mc:palette', onToggle);

    onCleanup(() => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mc:palette', onToggle);
    });
  });

  return (
    <Show when={open()}>
      <div class="command-palette fixed inset-0 z-[var(--z-modal)] flex items-start justify-center pt-[14vh] px-4" role="dialog" aria-modal="true" aria-label="Command palette">
        <div ref={backdropRef} class="fixed inset-0 bg-black/55 backdrop-blur-[16px]" onClick={close} />
        <GlassPanel
          ref={(el) => (dialogRef = el)}
          tier="thick"
          radius={20}
          glint
          class="relative w-full max-w-[580px] overflow-hidden"
        >
          <div class="flex items-center gap-3 px-4 py-3.5 border-b border-white/12 bg-white/[0.04]">
            <Icon of={Search} size={18} class="text-white/70" />
            <input
              class="w-full bg-transparent text-[15px] font-medium text-white placeholder-white/40 outline-none"
              placeholder="Type a command or jump to page…"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
              aria-label="Command palette"
              autofocus
            />
          </div>
          <div class="max-h-[380px] overflow-y-auto p-2 [scrollbar-width:none]">
            <Show
              when={items().length > 0}
              fallback={<div class="py-8 text-center text-[13px] text-white/40">No matching commands</div>}
            >
              <For each={items()}>
                {(action, index) => (
                  <div
                    class={`flex items-center gap-3 px-3.5 py-2.5 rounded-[12px] text-[14px] transition-[transform,opacity,background-color,color] duration-150 cursor-pointer ${
                      index() === selected()
                        ? 'bg-white/[0.16] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_4px_16px_rgba(0,0,0,0.4)] scale-[1.01]'
                        : 'text-white/70 hover:bg-white/[0.09] hover:text-white'
                    }`}
                    onMouseEnter={() => setSelected(index())}
                    onClick={() => choose(action)}
                  >
                    <span class={`flex size-7 items-center justify-center rounded-[8px] ${index() === selected() ? 'bg-white/22 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]' : 'bg-white/8 text-white/60'}`}>
                      {action.icon()}
                    </span>
                    <Show
                      when={action.href}
                      fallback={<span class="font-medium text-current">{action.label()}</span>}
                    >
                      <A
                        href={action.href!}
                        class="font-medium text-current"
                        onClick={(event) => {
                          event.preventDefault();
                          choose(action);
                        }}
                      >
                        {action.label()}
                      </A>
                    </Show>
                    <span class="ml-auto text-[11px] text-white/40">{action.keywords().join(', ')}</span>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </GlassPanel>
      </div>
    </Show>
  );
}
