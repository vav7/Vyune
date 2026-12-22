import { createContext, createEffect, createSignal, onCleanup, onMount, useContext, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { autoUpdate, computePosition, flip, offset, shift, size, type Placement } from '@floating-ui/dom';
import { Check } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { animate, prefersReducedMotion } from '@/lib/motion';

export type MenuPlacement = 'above-start' | 'above-end' | 'below-start' | 'below-end';

const FLOATING_PLACEMENT: Record<MenuPlacement, Placement> = {
  'above-start': 'top-start',
  'above-end': 'top-end',
  'below-start': 'bottom-start',
  'below-end': 'bottom-end',
};

function transformOriginFor(resolved: Placement): string {
  const [side, align] = resolved.split('-');
  const y = side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : 'center';
  const x = align === 'start' ? 'left' : align === 'end' ? 'right' : 'center';
  return `${y} ${x}`;
}

interface MenuProps {
  /** The element the menu opens from. */
  anchor: HTMLElement;
  placement?: MenuPlacement;
  onClose: () => void;
  label: string;
  class?: string;
  children: JSX.Element;
}

const MenuCloseContext = createContext<(() => void) | null>(null);

/** Request the enclosing Menu to play its exit animation and close. */
export function useMenuClose() {
  return useContext(MenuCloseContext);
}

/**
 * Liquid Glass contextual menu ported from vyune-—-feel-every-frequency
 * (`menus.css` + `Options.tsx` calibrated spring timing and metrics):
 *  - Positioned cleanly via Floating UI (viewport flip/shift/size).
 *  - `min-width: 276px`, `max-width: 306px`, `16px` radius, `6px` pad, `10px` concentric items.
 *  - `opacity 140ms ease-out`, `scale 0.88 -> 1` & `y ±4px -> 0` over `360ms cubic-bezier(0.2, 1.12, 0.35, 1)`.
 */
export function Menu(props: MenuProps) {
  const [position, setPosition] = createSignal<JSX.CSSProperties>({
    visibility: 'hidden',
    position: 'fixed',
    top: '0px',
    left: '0px',
  });
  let panelRef!: HTMLDivElement;
  let closed = false;

  const placement = () => props.placement ?? 'below-end';
  const isAbove = () => placement().startsWith('above');

  const updatePosition = async () => {
    if (!panelRef || !props.anchor?.isConnected || closed) return;
    const { x, y, placement: resolved } = await computePosition(props.anchor, panelRef, {
      strategy: 'fixed',
      placement: FLOATING_PLACEMENT[placement()],
      middleware: [
        offset(10),
        flip({ padding: 12 }),
        shift({ padding: 12 }),
        size({
          padding: 12,
          apply({ availableHeight, elements }) {
            elements.floating.style.maxHeight = `${Math.max(140, Math.min(520, Math.floor(availableHeight)))}px`;
          },
        }),
      ],
    });
    if (closed) return;
    setPosition({
      position: 'fixed',
      left: `${Math.round(x)}px`,
      top: `${Math.round(y)}px`,
      visibility: 'visible',
      'transform-origin': transformOriginFor(resolved),
    });
  };

  /** Every dismiss path goes through here: animate OUT on the compositor, then unmount. */
  const requestClose = () => {
    if (closed) return;
    closed = true;
    if (!panelRef?.isConnected) {
      props.onClose();
      return;
    }
    const reduce = prefersReducedMotion();
    if (reduce) {
      const anim = animate(panelRef, { opacity: [1, 0] }, { duration: 0.12, ease: 'easeIn' });
      anim.then(() => props.onClose(), () => props.onClose());
      return;
    }
    const anim = animate(
      panelRef,
      {
        opacity: [1, 0],
        scale: [1, 0.94],
        y: [0, isAbove() ? 2 : -2],
      },
      {
        duration: 0.22,
        ease: [0.4, 0, 1, 1],
      },
    );
    anim.then(() => props.onClose(), () => props.onClose());
  };

  onMount(() => {
    void updatePosition().then(() => {
      if (closed || !panelRef?.isConnected) return;
      const reduce = prefersReducedMotion();
      if (reduce) {
        animate(panelRef, { opacity: [0, 1] }, { duration: 0.12, ease: 'easeOut' });
        return;
      }
      animate(panelRef, { opacity: [0, 1] }, { duration: 0.14, ease: 'easeOut' });
      animate(
        panelRef,
        {
          scale: [0.88, 1],
          y: [isAbove() ? 4 : -4, 0],
        },
        { duration: 0.36, ease: [0.2, 1.12, 0.35, 1] },
      );
    });

    const stopAutoUpdate = autoUpdate(props.anchor, panelRef, () => {
      void updatePosition();
    }, { ancestorScroll: false });
    onCleanup(stopAutoUpdate);
  });

  createEffect(() => {
    panelRef?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const getItems = () => [...(panelRef?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        requestClose();
        props.anchor.focus({ preventScroll: true });
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = getItems();
        if (!items.length) return;
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
        items[(next + items.length) % items.length]?.focus({ preventScroll: true });
      } else if (event.key === 'Home') {
        event.preventDefault();
        getItems()[0]?.focus({ preventScroll: true });
      } else if (event.key === 'End') {
        event.preventDefault();
        const items = getItems();
        items[items.length - 1]?.focus({ preventScroll: true });
      } else if (event.key === 'Tab') {
        requestClose();
      }
    };
    const onScroll = (event: Event) => {
      if (!panelRef?.contains(event.target as Node)) requestClose();
    };
    const onResize = () => requestClose();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    onCleanup(() => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    });
  });

  return (
    <Portal>
      <div
        class="fixed inset-0 z-[calc(var(--z-contextual-menus)-1)]"
        onPointerDown={(e) => {
          e.preventDefault();
          requestClose();
        }}
        aria-hidden="true"
      />
      <div
        ref={(el) => (panelRef = el)}
        class={`song-menu fixed z-(--z-contextual-menus) will-change-[transform,opacity] ${props.class ?? ''}`}
        style={position()}
        role="menu"
        aria-label={props.label}
        onWheel={(e) => e.stopPropagation()}
      >
        <div data-glass-list>
          <MenuCloseContext.Provider value={requestClose}>
            {props.children}
          </MenuCloseContext.Provider>
        </div>
      </div>
    </Portal>
  );
}

interface MenuItemProps {
  onSelect: () => void;
  icon?: JSX.Element;
  /** Shows a checkmark (a radio-style choice); null leaves the space empty. */
  checked?: boolean | null;
  destructive?: boolean;
  disabled?: boolean;
  /** Keep the menu open after selecting (e.g. live display previews). */
  keepOpen?: boolean;
  /** Extra text at the trailing edge. */
  trailing?: JSX.Element;
  children: JSX.Element;
}

export function MenuItem(props: MenuItemProps) {
  const closeMenu = useMenuClose();
  return (
    <button
      type="button"
      role={props.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={props.checked === undefined ? undefined : !!props.checked}
      data-destructive={props.destructive || undefined}
      disabled={props.disabled}
      onClick={() => {
        props.onSelect();
        if (!props.keepOpen) closeMenu?.();
      }}
    >
      {props.checked !== undefined && (
        <span class="inline-grid w-4 flex-none place-items-center text-white">
          {props.checked && <Icon of={Check} size={14} />}
        </span>
      )}
      {props.icon && <span class="inline-grid w-[18px] flex-none place-items-center">{props.icon}</span>}
      <span class="min-w-0 flex-1 truncate">{props.children}</span>
      {props.trailing && <span class="flex-none text-secondary">{props.trailing}</span>}
    </button>
  );
}

export function MenuSeparator() {
  return <hr aria-hidden="true" />;
}

/** A non-interactive heading inside a menu. */
export function MenuHeader(props: { children: JSX.Element }) {
  return (
    <div class="px-2.5 pt-2 pb-1 text-[12px] font-semibold tracking-[-0.01em] text-white/55">
      {props.children}
    </div>
  );
}
