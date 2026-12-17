import { createContext, createEffect, createSignal, onCleanup, onMount, useContext, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { autoUpdate, computePosition, flip, offset, shift, size, type Placement } from '@floating-ui/dom';
import { Check } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { animate, prefersReducedMotion, SPRING_MENU } from '@/lib/motion';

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
 * Apple's contextual menu: positioned cleanly via Floating UI (viewport flip/shift/size),
 * sprung in via GPU Motion transforms so opening/closing runs at a locked 60/120fps.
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
    const { x, y, placement: resolved, middlewareData } = await computePosition(props.anchor, panelRef, {
      strategy: 'fixed',
      placement: FLOATING_PLACEMENT[placement()],
      middleware: [
        offset(8),
        flip({ padding: 8 }),
        shift({ padding: 8 }),
        size({
          padding: 10,
          apply({ availableHeight, elements }) {
            elements.floating.style.maxHeight = `${Math.max(160, Math.floor(availableHeight))}px`;
          },
        }),
      ],
    });
    if (closed) return;
    void middlewareData;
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
    const anim = animate(
      panelRef,
      {
        opacity: [1, 0],
        scale: [1, 0.94],
        y: [0, isAbove() ? 4 : -4],
      },
      { duration: reduce ? 0.01 : 0.12, ease: [0.4, 0, 1, 1] },
    );
    anim.then(() => props.onClose(), () => props.onClose());
  };

  onMount(() => {
    void updatePosition().then(() => {
      if (closed || !panelRef?.isConnected) return;
      const reduce = prefersReducedMotion();
      animate(
        panelRef,
        {
          opacity: [0, 1],
          scale: [0.9, 1],
          y: [isAbove() ? 6 : -6, 0],
        },
        reduce ? { duration: 0.01 } : SPRING_MENU,
      );
      if (!reduce) {
        const children = [...panelRef.children].slice(0, 10) as HTMLElement[];
        children.forEach((child, i) => {
          animate(
            child,
            { opacity: [0, 1], y: [-3, 0] },
            { duration: 0.16, delay: 0.02 + i * 0.015, ease: [0.22, 1, 0.36, 1] },
          );
        });
      }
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
        data-glint
        class={`vy-menu fixed z-(--z-contextual-menus) max-w-[320px] min-w-[226px] overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden p-[5px] will-change-[transform,opacity] ${props.class ?? ''}`}
        style={position()}
        role="menu"
        aria-label={props.label}
      >
        <MenuCloseContext.Provider value={requestClose}>
          {props.children}
        </MenuCloseContext.Provider>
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
      class="flex min-h-[38px] w-full items-center gap-3 rounded-[11px] px-3 py-1.5 text-start text-[14px] font-[450] tracking-[-0.01em] text-primary enabled:hover:bg-white/[0.14] enabled:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] focus-visible:bg-white/[0.14] disabled:text-tertiary data-destructive:text-destructive"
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
      {props.icon && <span class="inline-grid w-5 flex-none place-items-center text-secondary">{props.icon}</span>}
      <span class="min-w-0 flex-1 truncate">{props.children}</span>
      {props.trailing && <span class="flex-none text-secondary">{props.trailing}</span>}
    </button>
  );
}

export function MenuSeparator() {
  return <div class="mx-2 my-[5px] border-t-[0.5px] border-t-vibrant-divider" role="separator" />;
}

/** A non-interactive heading inside a menu. */
export function MenuHeader(props: { children: JSX.Element }) {
  return <div class="px-2 pt-1.5 pb-1 type-subhead-emphasized text-secondary">{props.children}</div>;
}
