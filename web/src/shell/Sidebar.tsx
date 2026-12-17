import { createEffect, For, onCleanup, onMount, type JSX } from 'solid-js';
import { useLocation } from '@solidjs/router';
import { SidebarPlayer } from './SidebarPlayer';
import { ListMusic, Settings, Star } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { LogoMark } from '@/components/LogoMark';
import { PrefetchLink, PrefetchNavLink } from '@/components/PrefetchLink';
import {
  HomeIcon,
  NewIcon,
  SearchIcon,
  type NavIconProps,
} from '@/components/icons/NavIcons';
import { uiStore } from '@/store/ui';

interface NavItem {
  to: string;
  label: string;
  Icon: (props: NavIconProps) => JSX.Element;
  end?: boolean;
}

const PRIMARY: NavItem[] = [
  { to: '/search', label: 'Search', Icon: SearchIcon },
  { to: '/', label: 'Home', Icon: HomeIcon, end: true },
  { to: '/browse', label: 'Browse', Icon: NewIcon },
];

const LIBRARY: NavItem[] = [
  { to: '/favorites', label: 'Favorite Songs', Icon: StarNav },
  { to: '/queue', label: 'Up Next', Icon: QueueNav },
];

function StarNav(props: NavIconProps) {
  return <Icon of={Star} size={20} class={`m-[2px] ${props.class ?? ''}`} />;
}
function QueueNav(props: NavIconProps) {
  return <Icon of={ListMusic} size={20} class={`m-[2px] ${props.class ?? ''}`} />;
}

// A sidebar row; NavLink sets aria-current on the page's own row. (No nested backdrop-blur inside .sidebar-glass!)
const item =
  'group relative z-[1] flex h-9 w-full items-center gap-2.5 mb-0.5 px-3 rounded-[6px] border-0 shadow-none text-left type-[500_13.5px/18px] tracking-[-0.01em] text-secondary transition-colors duration-150 ease-out hover:bg-white/[0.06] hover:text-white active:scale-[0.985] aria-[current=page]:font-semibold aria-[current=page]:text-white';
// Apple's glyphs, drawn at 24px (their 24-unit box).
const icon = 'inline-grid size-6 flex-none place-items-center text-current transition-colors group-aria-[current=page]:text-key';
const navLabel = 'min-w-0 truncate';
// "Library" (report §1: 12px/15px 600, secondary, padding 4px 8px).
const sectionHeader = 'mt-5 px-2 py-1 type-[700_11px/14px] tracking-[0.12em] text-tertiary uppercase';
const list = 'flex flex-col';

function NavList(props: { items: NavItem[]; onNavigate: () => void }) {
  return (
    <ul class={list}>
      <For each={props.items}>
        {({ to, label, Icon, end }) => (
          <li>
            <PrefetchNavLink to={to} end={end} class={item} onClick={props.onNavigate}>
              <Icon size={24} class={icon} />
              <span class={navLabel}>{label}</span>
            </PrefetchNavLink>
          </li>
        )}
      </For>
    </ul>
  );
}

/** The left glass sidebar (report §1). */
export function Sidebar() {
  const location = useLocation();
  const drawerOpen = uiStore.drawerOpen;
  const setDrawerOpen = uiStore.setDrawerOpen;
  const close = () => setDrawerOpen(false);
  let navScrollRef!: HTMLDivElement;
  let indicatorRef!: HTMLSpanElement;

  const moveIndicator = () => {
    if (!navScrollRef || !indicatorRef) return;
    const active = navScrollRef.querySelector<HTMLElement>('[aria-current="page"]');
    if (!active) {
      indicatorRef.style.opacity = '0';
      return;
    }
    const containerRect = navScrollRef.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const top = activeRect.top - containerRect.top + navScrollRef.scrollTop;
    indicatorRef.style.opacity = '1';
    indicatorRef.style.height = `${activeRect.height}px`;
    indicatorRef.style.transform = `translate3d(0, ${top}px, 0)`;
  };

  createEffect(() => {
    void location.pathname;
    requestAnimationFrame(moveIndicator);
  });

  onMount(() => {
    requestAnimationFrame(moveIndicator);
    const ro = new ResizeObserver(moveIndicator);
    if (navScrollRef) ro.observe(navScrollRef);
    onCleanup(() => ro.disconnect());
  });

  return (
    <>
      {/* Below 484px the sidebar is a drawer opened from the top bar's menu button. */}
      <nav
        class="sidebar-glass absolute top-[2px] bottom-[2px] left-[2px] z-(--z-web-chrome) flex w-[calc(var(--web-navigation-width)-4px)] flex-col overflow-hidden rounded-[5px] max-sm:inset-y-0 max-sm:left-0 max-sm:w-[min(300px,82vw)] max-sm:-translate-x-full max-sm:rounded-none max-sm:rounded-r-[5px] max-sm:transition-transform max-sm:duration-(--duration-panel) max-sm:ease-panel max-sm:data-[open=true]:translate-none"
        data-open={drawerOpen}
        aria-label="Main"
        data-sidebar
      >
        <div class="mt-2 flex h-18 items-center px-6">
          <PrefetchLink to="/" class="group inline-flex items-center gap-2.5 rounded-[7px]" aria-label="VYUNE, Home" onClick={close}>
            <span class="brand-glass grid size-11 shrink-0 place-items-center rounded-[8px] transition-transform duration-300 group-hover:scale-[1.04]" data-glint><LogoMark size={26} /></span>
            <span class="flex min-w-0 flex-col">
              <span class="type-[650_18px/22px] tracking-[0.2em]">VYUNE</span>
              <span class="mt-0.5 whitespace-nowrap type-[500_7px/9px] tracking-[0.25em] text-secondary">FEEL EVERY FREQUENCY</span>
            </span>
          </PrefetchLink>
        </div>
        <div ref={navScrollRef} class="vy-nav-group min-h-0 flex-1 overflow-y-auto px-3 [scrollbar-width:none]">
          <span ref={indicatorRef} class="vy-nav-indicator mx-3 opacity-0" aria-hidden="true" />
          <NavList items={PRIMARY} onNavigate={close} />
          <h2 class={sectionHeader}>Library</h2>
          <NavList items={LIBRARY} onNavigate={close} />
        </div>
        <SidebarPlayer />
        <div class="flex flex-col gap-0.5 px-3 pt-3 pb-4">
          <button
            type="button"
            class={item}
            onClick={() => {
              close();
              window.dispatchEvent(new CustomEvent('mc:palette'));
            }}
          >
            <span class={icon}>
              <Icon of={Settings} size={18} />
            </span>
            <span class={navLabel}>Quick Actions</span>
          </button>
        </div>
      </nav>
      <div
        class={`absolute inset-0 z-[calc(var(--z-web-chrome)-1)] hidden bg-scrim transition-opacity duration-(--duration-panel) ease-out max-sm:block ${
          drawerOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={close}
        aria-hidden="true"
      />
    </>
  );
}
